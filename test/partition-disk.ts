/**
 * Makes pretend cards: plain files with an MBR or GPT table written into them. Tests only.
 * Nothing here opens a real disk.
 */
import { createHash } from 'node:crypto'
import { open, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { crc32 } from '../src/core/partition-table'

export const SECTOR = 512
export const MB = 1024 * 1024

/** A reader over a regular file that returns exactly what it can, like a real device read. */
export function fileReader(path: string) {
  return async (position: number, length: number): Promise<Buffer> => {
    const handle = await open(path, 'r')
    try {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buf, 0, length, position)
      return buf.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  }
}

export async function hashFile(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

/** Writes the GUID text form into the 16-byte mixed-endian layout GPT uses. */
export function guidBytes(text: string): Buffer {
  const hex = text.replace(/-/g, '')
  const b = Buffer.from(hex, 'hex')
  const out = Buffer.alloc(16)
  out.writeUInt32LE(b.readUInt32BE(0), 0)
  out.writeUInt16LE(b.readUInt16BE(4), 4)
  out.writeUInt16LE(b.readUInt16BE(6), 6)
  b.copy(out, 8, 8, 16)
  return out
}

export interface MbrSpec {
  type: number
  start: number
  count: number
}

/** A card of `bytes` size with an MBR table holding up to four entries. */
export function mbrImage(bytes: number, entries: MbrSpec[]): Buffer {
  const img = Buffer.alloc(bytes)
  entries.forEach((e, i) => {
    const at = 446 + i * 16
    img[at + 4] = e.type
    img.writeUInt32LE(e.start, at + 8)
    img.writeUInt32LE(e.count, at + 12)
  })
  img.writeUInt16LE(0xaa55, 510)
  return img
}

export interface GptSpec {
  /** Type GUID text, e.g. "ebd0a0a2-b9e5-4433-87c0-68b6b72699c7". */
  type: string
  first: number
  last: number
  /** Name as text. Stored as UTF-16LE in 72 bytes. */
  name: string
}

export interface GptOptions {
  /** Entries in the list. The default is 128, the usual count. */
  entryCount?: number
  /** Corrupts one thing, for the damaged-table tests. */
  damage?: 'header-crc' | 'entries-crc' | 'signature' | 'none'
  /** Overrides the entry list's start sector. */
  entriesStart?: number
}

/** A card of `bytes` size with a protective MBR and a GPT table, with the backup header at the end. */
export function gptImage(bytes: number, parts: GptSpec[], options: GptOptions = {}): Buffer {
  const img = Buffer.alloc(bytes)
  const total = bytes / SECTOR
  const entryCount = options.entryCount ?? 128
  const entrySize = 128
  const entriesStart = options.entriesStart ?? 2
  const entriesBytes = entryCount * entrySize
  const entries = Buffer.alloc(entriesBytes)
  parts.forEach((p, i) => {
    const at = i * entrySize
    guidBytes(p.type).copy(entries, at)
    guidBytes('11111111-2222-4333-8444-555555555555').copy(entries, at + 16)
    entries.writeBigUInt64LE(BigInt(p.first), at + 32)
    entries.writeBigUInt64LE(BigInt(p.last), at + 40)
    entries.write(p.name, at + 56, 'utf16le')
  })
  // Protective MBR: one entry of type 0xEE covering the disk.
  img[446 + 4] = 0xee
  img.writeUInt32LE(1, 446 + 8)
  img.writeUInt32LE(total - 1, 446 + 12)
  img.writeUInt16LE(0xaa55, 510)

  const lastUsable = total - 34
  const header = (myLba: number, altLba: number, entriesAt: number) => {
    const h = Buffer.alloc(SECTOR)
    h.write('EFI PART', 0, 'latin1')
    h.writeUInt32LE(0x00010000, 8)
    h.writeUInt32LE(92, 12)
    h.writeBigUInt64LE(BigInt(myLba), 24)
    h.writeBigUInt64LE(BigInt(altLba), 32)
    h.writeBigUInt64LE(34n, 40)
    h.writeBigUInt64LE(BigInt(lastUsable), 48)
    guidBytes('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee').copy(h, 56)
    h.writeBigUInt64LE(BigInt(entriesAt), 72)
    h.writeUInt32LE(entryCount, 80)
    h.writeUInt32LE(entrySize, 84)
    h.writeUInt32LE(crc32(entries), 88)
    h.writeUInt32LE(crc32(h.subarray(0, 92)), 16)
    return h
  }
  const primary = header(1, total - 1, entriesStart)
  const backup = header(total - 1, 1, total - 33)
  primary.copy(img, SECTOR)
  entries.copy(img, entriesStart * SECTOR)
  backup.copy(img, (total - 1) * SECTOR)
  entries.copy(img, (total - 33) * SECTOR)

  if (options.damage === 'header-crc') img[SECTOR + 20]! ^= 0xff
  if (options.damage === 'entries-crc') img[entriesStart * SECTOR + 5]! ^= 0xff
  if (options.damage === 'signature') img[SECTOR] = 0x58
  return img
}

/** Writes a fake card file into `dir` and returns its path. The file name has no characters Windows refuses. */
export async function writeCard(dir: string, name: string, image: Buffer): Promise<string> {
  const inside = relative(await realpath(tmpdir()), await realpath(dir))
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new Error('Fake cards are only written into a temporary folder.')
  const path = join(dir, name)
  await writeFile(path, image)
  return path
}

/** Standard type GUIDs, as text. */
export const EFI_SYSTEM = 'c12a7328-f81f-11d2-ba4b-00a0c93ec93b'
export const BASIC_DATA = 'ebd0a0a2-b9e5-4433-87c0-68b6b72699c7'
export const LINUX_FS = '0fc63daf-8483-4772-8e79-3d69d8477de4'
