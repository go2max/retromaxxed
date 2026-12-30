/**
 * A copy of the old card that the person already has (issue #365): a whole-card file, for example made with dd.
 *
 * Read only. This module opens the file for reading and never writes to it, renames it, locks it or puts a file
 * beside it. Nothing from this check is stored in the file's folder.
 *
 * Each check has its own plain sentence, in this order. The first one that fails is the one shown:
 *   1. a plain file: no link, no folder, no device;
 *   2. not a compressed file (.xz, .gz, .zip): the person unpacks it first;
 *   3. readable;
 *   4. a whole number of 512-byte sectors;
 *   5. a partition table that parses, with every partition inside the file (a cut-off copy is refused, naming what is missing);
 *   6. a handheld's system on it: a start-up (FAT) partition before the games partition, read with the FAT reader;
 *   7. a record beside it, when there is one, fits the file and names no unreadable place in the system part.
 *
 * Labels: the partition table holds no labels, and the existing readers give labels only from a mounted card. So the
 * print made here has no labels (label: null), and the old card itself is usually NOT recognised by it (labels are compared).
 * What protects the old card then is judgeCard: the system step takes only an empty card, and the games step refuses a
 * card with a system.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import type { Partition } from './types'
import { parseMbr, SystemPartError, SECTOR, type MbrEntry } from './system-part'
import { readFat32Geometry } from './fat32-dir'
import { HEAD_BYTES } from './flash/write'
import { readCopyGaps } from './flash/compose'
import { checkCopyRecord } from './fill-source'

/** The partition list of a card, as the write checks compare it. Labels are null here (see the header). */
export interface OwnCopyPrint {
  size: number
  partitions: Partition[]
}

export interface OwnCopyFacts {
  file: string
  cardBytes: number
  /** SHA-256 of the first MB of the file. Same rule as the page's own copy (headHash). */
  head: string
  /** The file's modified time, so a later change to any byte is noticed (copyIsGood). */
  mtimeMs: number
  /** The card as the file's table says it is. */
  print: OwnCopyPrint
  /** Bytes before the games partition: the system part. */
  systemBytes: number
}

export type OwnCopyVerdict = { ok: true; facts: OwnCopyFacts } | { ok: false; reason: string }

const COMPRESSED: Array<{ ext: RegExp; name: string; magic: number[] }> = [
  { ext: /\.xz$/i, name: 'xz', magic: [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00] },
  { ext: /\.gz$/i, name: 'gzip', magic: [0x1f, 0x8b] },
  { ext: /\.zip$/i, name: 'zip', magic: [0x50, 0x4b, 0x03, 0x04] }
]

const FS_NAME: Record<MbrEntry['kind'], string> = { fat: 'vfat', exfat: 'exfat', linux: 'ext4', swap: 'swap' }

const mb = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`

/** Checks the file the person chose. Read only. Returns the first failed check's sentence, or the facts. */
export async function checkOwnCopy(file: string): Promise<OwnCopyVerdict> {
  const refuse = (reason: string): OwnCopyVerdict => ({ ok: false, reason })

  // 1. A plain file: never a link, a folder or a device.
  const info = await lstat(file).catch(() => null)
  if (!info) return refuse("I couldn't find this file. Choose it again.")
  if (info.isSymbolicLink()) return refuse('This is a link to a file, not the file itself. Choose the file itself.')
  if (!info.isFile()) return refuse('This is not a plain file. Choose the card image file itself, not a folder or a disk.')

  // 2. Compressed files are refused, with the hint to unpack them first. Checked by name and by the first bytes.
  const head = await readAt(file, 0, Math.min(8, info.size))
  if (head === null) return refuse("I can't read this file. Check that it is yours and that no other program is using it.")
  for (const c of COMPRESSED) {
    const byName = c.ext.test(file)
    const byBytes = c.magic.every((b, i) => head[i] === b)
    if (byName || byBytes) {
      return refuse(`This file is packed (${c.name}). Unpack it first, then choose the .img file it makes. The app doesn't read packed copies.`)
    }
  }

  // 3. Readable: the first sector is read now, and every later read goes through the same open-and-close helper.
  const first = await readAt(file, 0, SECTOR)
  if (!first || first.length < SECTOR) return refuse("I can't read this file. Check that it is yours and that no other program is using it.")

  // 4. A whole number of 512-byte sectors, and at least one head (1 MB), the same span the copy check hashes.
  if (info.size === 0 || info.size % SECTOR !== 0) {
    return refuse('This file is not a whole number of 512-byte sectors, so it is not a full copy of a card. Make the copy again.')
  }
  if (info.size < HEAD_BYTES) return refuse('This file is too small to be a copy of a card.')

  // 5. The partition table parses, and every partition is inside the file (a cut-off copy is refused, with what is missing).
  let table: ReturnType<typeof parseMbr>
  try {
    table = parseMbr(first, info.size)
  } catch (e) {
    if (e instanceof SystemPartError && e.reason === 'unfinished') {
      const whole = parseMbr(first, Number.MAX_SAFE_INTEGER)
      const missing = whole.gamesEndBytes - info.size
      return refuse(`This copy is cut off. Its games partition ends ${mb(missing)} after the end of the file, so ${mb(missing)} is missing. Make the copy again.`)
    }
    if (e instanceof SystemPartError && e.reason === 'gpt') return refuse('This card uses a GPT partition table, which the app does not read. Choose a copy of a card with an MBR table.')
    return refuse("I can't read a partition table in this file, so it is not a copy of a card I can check.")
  }
  const outside = table.entries.find((e) => (e.startSector + e.sectorCount) * SECTOR > info.size)
  if (outside) {
    return refuse(`This copy is cut off. Partition ${outside.index} ends after the end of the file, so the copy is incomplete. Make the copy again.`)
  }

  // 6. A handheld's system: the first partition is a start-up (FAT) partition the FAT reader can read.
  const startUp = table.entries.find((e) => e.kind === 'fat' && e !== table.games)
  if (!startUp) return refuse("I can't find a handheld's system on this copy: there is no start-up partition before the games partition. Choose the copy of your old card.")
  const startUpSector = await readAt(file, startUp.startSector * SECTOR, SECTOR)
  if (!startUpSector || readFat32Geometry(startUpSector, startUp.sectorCount * SECTOR) === null) {
    return refuse("I can't find a handheld's system on this copy: its start-up partition can't be read. Choose the copy of your old card.")
  }

  // 7. A record beside it, as the app's own copies have, counts: an unfinished copy, or one with unreadable places in the
  // system part, is refused here and again before a write (compose.ts). No record: nothing is known, and the page says so.
  if (existsSync(`${file}.json`)) {
    const record = await checkCopyRecord(file)
    if (!record.ok) return refuse(record.reason)
    const gaps = await readCopyGaps(file).catch(() => null)
    if (gaps === null) return refuse('The record next to this copy is damaged, so the copy may be unfinished.')
    if (gaps.some((g) => g.offset < table.systemBytes)) return refuse("This copy has places in the system part that couldn't be read from the old card, so it can't make a system card. Choose another copy.")
  }

  const hashHead = await readAt(file, 0, HEAD_BYTES)
  if (!hashHead || hashHead.length < HEAD_BYTES) return refuse("I can't read this file. Check that it is yours and that no other program is using it.")
  const headHash = createHash('sha256').update(hashHead).digest('hex')

  return {
    ok: true,
    facts: {
      file,
      cardBytes: info.size,
      head: headHash,
      mtimeMs: info.mtimeMs,
      print: {
        size: info.size,
        partitions: table.entries.map((e) => ({
          label: null,
          filesystem: FS_NAME[e.kind],
          size: e.sectorCount * SECTOR,
          mountPath: null,
          device: null,
          volumeId: null
        }))
      },
      systemBytes: table.systemBytes
    }
  }
}

async function readAt(file: string, offset: number, length: number): Promise<Uint8Array | null> {
  const handle = await open(file, 'r').catch(() => null)
  if (!handle) return null
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return new Uint8Array(buffer.subarray(0, bytesRead))
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}
