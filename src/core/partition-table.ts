/**
 * Reads a card's partition table (MBR or GPT) from its first and last sectors.
 *
 * It only reads. The caller passes a reader function; this file never opens a disk. Every offset and
 * count is checked against the card size before it is used. If the table is unknown or fails a check,
 * the result is "could-not-parse" and the raw sectors are still kept. A failed read is "read-failed",
 * never "empty" or "fine".
 */

export const SECTOR = 512
/** The sectors kept from each end of the card: the MBR, the GPT header and its entries, and the backup copies. */
export const TABLE_SECTORS = 34
const MAX_GPT_ENTRY_BYTES = 1024 * 1024
const MAX_GPT_ENTRIES = 1024

/** Reads exactly `length` bytes at byte `position`. Rejects on failure. Returning fewer bytes counts as a failed read. */
export type SectorReader = (position: number, length: number) => Promise<Buffer>

export interface TablePartition {
  /** 1-based, in the order the table lists them. */
  number: number
  startSector: number
  sectorCount: number
  /** MBR: a hex code such as "0x0c". GPT: the type's GUID, in lower case. */
  type: string
  /** A readable name for the type, or "unknown type" when the table names none we know. */
  typeName: string
  /** GPT name, cleaned of control characters. Empty for MBR. */
  label: string
}

export type TableKind = 'mbr' | 'gpt'

export type TableOutcome =
  | { status: 'parsed'; kind: TableKind; diskSectors: number; partitions: TablePartition[]; notes: string[] }
  | { status: 'empty'; diskSectors: number; notes: string[] }
  | { status: 'could-not-parse'; diskSectors: number; reason: string }
  | { status: 'read-failed'; reason: string }

export interface TableReadResult {
  outcome: TableOutcome
  /** The first sectors, as read. Null when that read failed. */
  head: Buffer | null
  /** The last sectors, as read. Null when that read failed. */
  tail: Buffer | null
}

const KNOWN_GPT_TYPES: Record<string, string> = {
  'c12a7328-f81f-11d2-ba4b-00a0c93ec93b': 'EFI System',
  'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7': 'Windows / FAT / exFAT data',
  '0fc63daf-8483-4772-8e79-3d69d8477de4': 'Linux file system',
  '0657fd6d-a4ab-43c4-84e5-0933c84b4f4f': 'Linux swap',
  'e3c9e316-0b5c-4db8-817d-f92df00215ae': 'Microsoft reserved'
}

const MBR_TYPES: Record<number, string> = {
  0x01: 'FAT12',
  0x04: 'FAT16 (small)',
  0x05: 'Extended (contents not read)',
  0x06: 'FAT16',
  0x07: 'NTFS / exFAT',
  0x0b: 'FAT32',
  0x0c: 'FAT32 (LBA)',
  0x0e: 'FAT16 (LBA)',
  0x0f: 'Extended, LBA (contents not read)',
  0x82: 'Linux swap',
  0x83: 'Linux file system',
  0xee: 'GPT protective',
  0xef: 'EFI System'
}

// CRC-32 as used by GPT (the same as zlib's crc32).
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

class Unparseable extends Error {}
const fail = (reason: string): never => {
  throw new Unparseable(reason)
}

/** GPT stores the first three parts of a GUID little-endian. This turns the 16 bytes into the usual text form. */
export function guidText(b: Buffer): string {
  const h = (from: number, to: number) => b.subarray(from, to).toString('hex')
  const data1 = b.readUInt32LE(0).toString(16).padStart(8, '0')
  const data2 = b.readUInt16LE(4).toString(16).padStart(4, '0')
  const data3 = b.readUInt16LE(6).toString(16).padStart(4, '0')
  return `${data1}-${data2}-${data3}-${h(8, 10)}-${h(10, 16)}`
}

/** A name from the card is untrusted text: keep printable characters only, and cap its length. */
export function cleanLabel(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').trim().slice(0, 72)
}

function u64Safe(b: Buffer, at: number, what: string): number {
  const v = b.readBigUInt64LE(at)
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail(`${what} is too large`)
  return Number(v)
}

function isZero(b: Buffer): boolean {
  for (let i = 0; i < b.length; i++) if (b[i] !== 0) return false
  return true
}

/** Parses the table from the sectors already read. Throws Unparseable when anything is unknown or fails a check. */
async function parseHead(head: Buffer, diskSectors: number, read: SectorReader): Promise<TableOutcome> {
  if (head.readUInt16LE(510) !== 0xaa55) fail('no MBR signature (0x55 0xAA at byte 510)')
  const entries: { type: number; start: number; count: number }[] = []
  for (let i = 0; i < 4; i++) {
    const at = 446 + i * 16
    const type = head[at + 4]!
    if (type === 0) continue
    entries.push({ type, start: head.readUInt32LE(at + 8), count: head.readUInt32LE(at + 12) })
  }
  if (entries.some((e) => e.type === 0xee)) return parseGpt(head, diskSectors, read)

  const partitions: TablePartition[] = []
  const notes: string[] = []
  entries.forEach((e, index) => {
    if (e.count === 0) fail(`partition ${index + 1} has no size`)
    if (e.start === 0) fail(`partition ${index + 1} starts at sector 0`)
    if (e.start + e.count > diskSectors) fail(`partition ${index + 1} runs past the end of the card`)
    partitions.push({
      number: index + 1,
      startSector: e.start,
      sectorCount: e.count,
      type: `0x${e.type.toString(16).padStart(2, '0')}`,
      typeName: MBR_TYPES[e.type] ?? 'unknown type',
      label: ''
    })
  })
  if (partitions.length === 0) fail('the MBR table has no partitions')
  notes.push('MBR table. Labels are not stored in MBR.')
  return { status: 'parsed', kind: 'mbr', diskSectors, partitions, notes }
}

async function parseGpt(head: Buffer, diskSectors: number, read: SectorReader): Promise<TableOutcome> {
  const notes: string[] = []
  const hdr = head.subarray(SECTOR, SECTOR * 2)
  if (hdr.subarray(0, 8).toString('latin1') !== 'EFI PART') fail('GPT header signature is missing at sector 1')
  const headerSize = hdr.readUInt32LE(12)
  if (headerSize < 92 || headerSize > SECTOR) fail('GPT header size is wrong')
  const stored = hdr.readUInt32LE(16)
  const copy = Buffer.from(hdr.subarray(0, headerSize))
  copy.writeUInt32LE(0, 16)
  if (crc32(copy) !== stored) fail('GPT header checksum does not match')
  if (u64Safe(hdr, 24, 'GPT header position') !== 1) fail('GPT header is not at sector 1')
  const firstUsable = u64Safe(hdr, 40, 'first usable sector')
  const lastUsable = u64Safe(hdr, 48, 'last usable sector')
  const entriesStart = u64Safe(hdr, 72, 'partition entries position')
  const entryCount = hdr.readUInt32LE(80)
  const entrySize = hdr.readUInt32LE(84)
  const entriesCrc = hdr.readUInt32LE(88)
  if (entrySize < 128 || entrySize > 4096 || entrySize % 8 !== 0) fail('partition entry size is wrong')
  if (entryCount < 1 || entryCount > MAX_GPT_ENTRIES) fail('partition entry count is wrong')
  const bytes = entryCount * entrySize
  if (bytes > MAX_GPT_ENTRY_BYTES) fail('partition entry table is too large')
  if (entriesStart < 2 || entriesStart * SECTOR + bytes > diskSectors * SECTOR) fail('partition entries run past the end of the card')
  if (firstUsable < 2 || lastUsable >= diskSectors || firstUsable > lastUsable) fail('usable sector range is wrong')

  const entryBytes = await read(entriesStart * SECTOR, bytes)
  if (entryBytes.length !== bytes) throw new Error('short read')
  if (crc32(entryBytes) !== entriesCrc) fail('partition entry checksum does not match')

  const partitions: TablePartition[] = []
  for (let i = 0; i < entryCount; i++) {
    const at = i * entrySize
    const type = entryBytes.subarray(at, at + 16)
    if (isZero(type)) continue
    const first = u64Safe(entryBytes, at + 32, `partition ${partitions.length + 1} start`)
    const last = u64Safe(entryBytes, at + 40, `partition ${partitions.length + 1} end`)
    if (first < firstUsable || last > lastUsable || first > last) fail(`partition ${i + 1} is outside the usable sectors`)
    const guid = guidText(type)
    partitions.push({
      number: partitions.length + 1,
      startSector: first,
      sectorCount: last - first + 1,
      type: guid,
      typeName: KNOWN_GPT_TYPES[guid] ?? 'unknown type',
      label: cleanLabel(entryBytes.subarray(at + 56, at + 128).toString('utf16le').split('\u0000')[0] ?? '')
    })
  }
  if (partitions.length === 0) notes.push('GPT table with no partitions.')
  notes.push('GPT table. Checksums of the header and the partition list were checked.')
  return { status: 'parsed', kind: 'gpt', diskSectors, partitions, notes }
}

/**
 * Reads the first and last sectors of a card through `read` and works out its partition table.
 * `cardBytes` is the size the card reports. Never writes.
 */
export async function readPartitionTable(read: SectorReader, cardBytes: number): Promise<TableReadResult> {
  const diskSectors = Math.floor(cardBytes / SECTOR)
  if (!Number.isSafeInteger(diskSectors) || diskSectors < 2) {
    return { outcome: { status: 'read-failed', reason: 'the card is too small to hold a partition table' }, head: null, tail: null }
  }
  const headCount = Math.min(TABLE_SECTORS, diskSectors)
  let head: Buffer
  let tail: Buffer
  try {
    head = await read(0, headCount * SECTOR)
    if (head.length !== headCount * SECTOR) throw new Error('short read')
  } catch (error) {
    return { outcome: { status: 'read-failed', reason: `the first sectors could not be read (${reasonOf(error)})` }, head: null, tail: null }
  }
  try {
    const tailStart = diskSectors - headCount
    tail = await read(tailStart * SECTOR, headCount * SECTOR)
    if (tail.length !== headCount * SECTOR) throw new Error('short read')
  } catch (error) {
    return { outcome: { status: 'read-failed', reason: `the last sectors could not be read (${reasonOf(error)})` }, head, tail: null }
  }

  if (isZero(head)) {
    return { outcome: { status: 'empty', diskSectors, notes: ['The first sectors are all zeros: no partition table was found.'] }, head, tail }
  }
  try {
    const outcome = await parseHead(head, diskSectors, read)
    if (outcome.status === 'parsed' && outcome.kind === 'gpt') {
      const lastSector = tail.subarray(tail.length - SECTOR)
      outcome.notes.push(lastSector.subarray(0, 8).toString('latin1') === 'EFI PART'
        ? 'The backup GPT header at the end of the card was found.'
        : 'The backup GPT header at the end of the card was not found. This can happen on a damaged card. Nothing to do unless the card also shows errors.')
    }
    return { outcome, head, tail }
  } catch (error) {
    if (error instanceof Unparseable) {
      return { outcome: { status: 'could-not-parse', diskSectors, reason: error.message }, head, tail }
    }
    return { outcome: { status: 'read-failed', reason: `the table could not be read (${reasonOf(error)})` }, head, tail }
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}
