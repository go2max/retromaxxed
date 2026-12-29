/**
 * Reads the partition table of an ArkOS-family card image (MBR, 512-byte sectors) and works out the table for a new,
 * bigger card. Pure, except readCardTable(), which only reads from a byte source it is given.
 *
 * Words used here:
 * - The system part is every byte before the games partition, the first sector of which is the games start. On
 *   the owner's stock card that is 7,159,676,928 bytes: sector 13,983,744 times 512. It holds the FAT boot
 *   partition, the Linux root and anything else placed before the games.
 * - The games partition is the last partition in the table. It must be exFAT or FAT. The new card gets exFAT
 *   (type 7) there, as the rest of the app expects.
 *
 * Disk signature: the Linux root is often found by PARTUUID, and PARTUUID is the disk signature (four bytes at
 * offset 440) plus "-" and the partition number. The new table therefore keeps the old signature exactly, so the
 * same boot line still finds the same root. The test "keeps the disk signature" checks that.
 *
 * Boot flags and the boot code (bytes 0 to 439) are kept from the old card's first sector too. Only the games
 * entry changes: its size, its type, and its end in CHS form, which is set to the "beyond CHS" marker.
 *
 * Every refusal has a typed reason. Nothing here guesses: a table that is not understood is refused.
 */
import type { ByteSource } from './exfat-check'

export const SECTOR = 512
const MB = 1024 * 1024
export const MIN_EXTRA_BYTES = 1024 * 1024 * 1024
export const MAX_TARGET_BYTES = 2 * 1024 ** 4
const TABLE_OFFSET = 446
const SIGNATURE_OFFSET = 510
const DISK_SIGNATURE_OFFSET = 440
export const EXFAT_TYPE = 0x07
const FAT_TYPES = new Set([0x01, 0x04, 0x06, 0x0b, 0x0c, 0x0e])
const LINUX_TYPE = 0x83
const SWAP_TYPE = 0x82
const EXTENDED_TYPES = new Set([0x05, 0x0f, 0x85])
const GPT_PROTECTIVE = 0xee

export type SystemPartReason =
  | 'not-mbr'
  | 'gpt'
  | 'logical'
  | 'games-not-last'
  | 'no-games'
  | 'unknown-type'
  | 'strange-table'
  | 'overlap'
  | 'unfinished'
  | 'unreadable'
  | 'target-too-small'
  | 'target-too-big'
  | 'bad-target'

export class SystemPartError extends Error {
  constructor(
    readonly reason: SystemPartReason,
    message: string
  ) {
    super(message)
    this.name = 'SystemPartError'
  }
}

export type EntryKind = 'fat' | 'linux' | 'swap' | 'exfat'

export interface MbrEntry {
  /** 1 to 4, the slot in the table. */
  index: number
  /** Partition type byte, e.g. 0x0b FAT32, 0x07 exFAT, 0x83 Linux. */
  type: number
  /** 0x80 when the entry is marked bootable. */
  bootable: boolean
  startSector: number
  sectorCount: number
  kind: EntryKind
}

export interface CardTable {
  diskSignature: number
  /** Used entries, sorted by start. */
  entries: MbrEntry[]
  /** The last entry: the games partition. */
  games: MbrEntry
  /** Bytes before the games partition: the system part. */
  systemBytes: number
  /** Bytes up to the end of the games partition. An image must be at least this long. */
  gamesEndBytes: number
  /** The first sector as read, kept so the new table can keep its boot code. */
  sector0: Uint8Array
}

export interface TargetTable {
  targetBytes: number
  diskSignature: number
  gamesStartSector: number
  gamesSectorCount: number
  /** Bytes the new games partition takes, after the 1 MB alignment. */
  gamesBytes: number
  /** The table entries in order, with the games entry replaced. */
  entries: MbrEntry[]
  /** The whole first sector to write: old boot code, new table, signature. */
  sector0: Uint8Array
}

const ws = (b: Uint8Array, at: number): number => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16) | ((b[at + 3] ?? 0) << 24)
const u32 = (b: Uint8Array, at: number): number => ws(b, at) >>> 0

function kindOf(type: number): EntryKind | null {
  if (type === EXFAT_TYPE) return 'exfat'
  if (FAT_TYPES.has(type)) return 'fat'
  if (type === LINUX_TYPE) return 'linux'
  if (type === SWAP_TYPE) return 'swap'
  return null
}

/** Reads the four slots of an MBR sector. Refuses anything not understood. */
export function parseMbr(sector0: Uint8Array, imageBytes: number): CardTable {
  if (sector0.length < SECTOR || sector0[SIGNATURE_OFFSET] !== 0x55 || sector0[SIGNATURE_OFFSET + 1] !== 0xaa) {
    throw new SystemPartError('not-mbr', 'The first sector does not end with the MBR signature.')
  }
  const slots: MbrEntry[] = []
  for (let i = 0; i < 4; i++) {
    const at = TABLE_OFFSET + i * 16
    const flag = sector0[at] ?? 0
    const type = sector0[at + 4] ?? 0
    const start = u32(sector0, at + 8)
    const count = u32(sector0, at + 12)
    if (flag !== 0x00 && flag !== 0x80) throw new SystemPartError('strange-table', `Slot ${i + 1} has an unknown boot flag.`)
    if (type === GPT_PROTECTIVE) throw new SystemPartError('gpt', 'The card uses GPT, not MBR. This is not supported.')
    if (type === 0) {
      if (flag !== 0 || start !== 0 || count !== 0) throw new SystemPartError('strange-table', `Slot ${i + 1} is empty but not all zero.`)
      continue
    }
    if (EXTENDED_TYPES.has(type)) throw new SystemPartError('logical', 'The card has an extended partition. Logical partitions are not supported.')
    const kind = kindOf(type)
    if (kind === null) throw new SystemPartError('unknown-type', `Slot ${i + 1} has partition type 0x${type.toString(16).padStart(2, '0')}, which is not known.`)
    if (start === 0 || count === 0) throw new SystemPartError('strange-table', `Slot ${i + 1} has no start or no size.`)
    slots.push({ index: i + 1, type, bootable: flag === 0x80, startSector: start, sectorCount: count, kind })
  }
  if (slots.length === 0) throw new SystemPartError('no-games', 'The card has no partitions.')

  const entries = [...slots].sort((a, b) => a.startSector - b.startSector)
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i - 1]
    const cur = entries[i]
    if (prev && cur && prev.startSector + prev.sectorCount > cur.startSector) {
      throw new SystemPartError('overlap', 'Two partitions overlap.')
    }
  }
  const games = entries[entries.length - 1]
  if (!games) throw new SystemPartError('no-games', 'The card has no partitions.')
  if (games.kind !== 'exfat' && games.kind !== 'fat') {
    throw new SystemPartError('no-games', 'The last partition is not an exFAT or FAT games partition.')
  }
  if (entries.slice(0, -1).some((e) => e.kind === 'exfat')) {
    throw new SystemPartError('games-not-last', 'A second exFAT partition comes before the games partition.')
  }
  const gamesEndBytes = (games.startSector + games.sectorCount) * SECTOR
  if (gamesEndBytes > imageBytes) {
    throw new SystemPartError('unfinished', 'The image is shorter than its partition table says. The copy may be incomplete.')
  }
  return {
    diskSignature: u32(sector0, DISK_SIGNATURE_OFFSET),
    entries,
    games,
    systemBytes: games.startSector * SECTOR,
    gamesEndBytes,
    sector0: sector0.slice(0, SECTOR)
  }
}

/** Reads sector 0 (and sector 1, to catch GPT) from a byte source, then parses it. The reads may throw: callers map that to "unreadable". */
export async function readCardTable(source: ByteSource): Promise<CardTable> {
  let sector0: Uint8Array
  let sector1: Uint8Array
  try {
    sector0 = await source.read(0, SECTOR)
    sector1 = await source.read(SECTOR, SECTOR)
  } catch {
    throw new SystemPartError('unreadable', 'The first sectors of the card could not be read.')
  }
  // "EFI PART" at the start of sector 1 is a GPT header.
  if (String.fromCharCode(...sector1.subarray(0, 8)) === 'EFI PART') {
    throw new SystemPartError('gpt', 'The card uses GPT, not MBR. This is not supported.')
  }
  return parseMbr(sector0, source.size)
}

/**
 * The table for a new card of `targetBytes`. The games partition keeps its start, becomes type 7 (exFAT), runs to
 * the last whole MB of the card, and keeps every other byte of the old first sector.
 */
export function planTarget(table: CardTable, targetBytes: number): TargetTable {
  if (!Number.isSafeInteger(targetBytes) || targetBytes <= 0 || targetBytes % SECTOR !== 0) {
    throw new SystemPartError('bad-target', 'The new card size is not a whole number of sectors.')
  }
  if (targetBytes > MAX_TARGET_BYTES) {
    throw new SystemPartError('target-too-big', 'The new card is bigger than 2 TB. The MBR table cannot describe it.')
  }
  if (targetBytes < table.systemBytes + MIN_EXTRA_BYTES) {
    throw new SystemPartError('target-too-small', 'The new card must hold the system part and at least 1 GB more.')
  }
  const endBytes = Math.floor(targetBytes / MB) * MB
  const gamesStart = table.games.startSector
  const gamesSectors = endBytes / SECTOR - gamesStart
  if (gamesSectors <= 0 || gamesSectors > 0xffffffff) {
    throw new SystemPartError('target-too-small', 'The games partition would have no room.')
  }
  const games: MbrEntry = { ...table.games, type: EXFAT_TYPE, kind: 'exfat', sectorCount: gamesSectors }
  const entries = table.entries.map((e) => (e.index === games.index ? games : e))

  const sector0 = table.sector0.slice(0, SECTOR)
  // Slot 4 onward is empty in the old table too; only the games slot is rewritten, and its CHS end is "beyond CHS".
  const at = TABLE_OFFSET + (games.index - 1) * 16
  sector0[at] = table.games.bootable ? 0x80 : 0x00
  sector0[at + 4] = EXFAT_TYPE
  sector0[at + 5] = 0xfe
  sector0[at + 6] = 0xff
  sector0[at + 7] = 0xff
  writeU32(sector0, at + 12, gamesSectors)
  // Keep the disk signature exactly as it was (see the note at the top of this file).
  writeU32(sector0, DISK_SIGNATURE_OFFSET, table.diskSignature)
  sector0[SIGNATURE_OFFSET] = 0x55
  sector0[SIGNATURE_OFFSET + 1] = 0xaa

  return {
    targetBytes,
    diskSignature: table.diskSignature,
    gamesStartSector: gamesStart,
    gamesSectorCount: gamesSectors,
    gamesBytes: gamesSectors * SECTOR,
    entries,
    sector0
  }
}

function writeU32(b: Uint8Array, at: number, value: number): void {
  b[at] = value & 0xff
  b[at + 1] = (value >>> 8) & 0xff
  b[at + 2] = (value >>> 16) & 0xff
  b[at + 3] = (value >>> 24) & 0xff
}

/** The PARTUUID a Linux boot line would use for partition `index`: disk signature, dash, two hex digits. */
export function partUuid(diskSignature: number, index: number): string {
  return `${diskSignature.toString(16).padStart(8, '0')}-${index.toString(16).padStart(2, '0')}`
}
