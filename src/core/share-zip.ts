import { deflateRawSync, inflateRawSync } from 'node:zlib'

/*
 * A small zip reader and writer for shared saves. No packages: only what a shared save needs. The reader is for files
 * from strangers, so every size is checked before anything is unpacked, and a file that claims a small size but
 * unpacks larger is refused. Only "stored" and "deflate" entries are read. Encryption, zip64 and split archives are refused.
 */

export interface ZipEntry {
  name: string
  data: Buffer
}

export interface ZipLimits {
  maxFileBytes: number
  maxTotalBytes: number
  maxEntries: number
  maxZipBytes: number
}

export type ZipRead = { ok: true; entries: ZipEntry[] } | { ok: false; reason: string }

const SIG_LOCAL = 0x04034b50
const SIG_CENTRAL = 0x02014b50
const SIG_END = 0x06054b50

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** Writes a zip with deflated entries. Names are written as given: the caller has checked them. */
export function buildZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const packed = deflateRawSync(entry.data, { level: 6 })
    const crc = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // names are UTF-8
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, packed)
    centrals.push(central, name)
    offset += local.length + name.length + packed.length
  }
  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(SIG_END, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, end])
}

/** Reads a zip from an untrusted buffer. Every size is checked before its bytes are unpacked. */
export function readZip(zip: Buffer, limits: ZipLimits): ZipRead {
  if (zip.length > limits.maxZipBytes) return { ok: false, reason: 'The file is too big to open.' }
  if (zip.length < 22) return { ok: false, reason: 'The file is damaged.' }
  // The end record sits in the last 64 KB plus its 22 bytes, at most.
  let end = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (zip.readUInt32LE(i) === SIG_END) {
      end = i
      break
    }
  }
  if (end < 0) return { ok: false, reason: 'The file is damaged.' }
  const diskEntries = zip.readUInt16LE(end + 8)
  const count = zip.readUInt16LE(end + 10)
  const cdSize = zip.readUInt32LE(end + 12)
  const cdOffset = zip.readUInt32LE(end + 16)
  if (zip.readUInt16LE(end + 4) !== 0 || zip.readUInt16LE(end + 6) !== 0 || diskEntries !== count) {
    return { ok: false, reason: 'The file is split or damaged.' }
  }
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return { ok: false, reason: 'The file uses a format this app does not open.' }
  if (count > limits.maxEntries) return { ok: false, reason: 'The file holds too many files.' }
  if (cdOffset + cdSize > end) return { ok: false, reason: 'The file is damaged.' }

  // The sizes the file claims are added up before anything is unpacked.
  type Head = { name: string; method: number; crc: number; packed: number; size: number; localOffset: number }
  const heads: Head[] = []
  let claimed = 0
  let pos = cdOffset
  for (let n = 0; n < count; n++) {
    if (pos + 46 > cdOffset + cdSize || zip.readUInt32LE(pos) !== SIG_CENTRAL) return { ok: false, reason: 'The file is damaged.' }
    const flags = zip.readUInt16LE(pos + 8)
    const method = zip.readUInt16LE(pos + 10)
    const crc = zip.readUInt32LE(pos + 16)
    const packed = zip.readUInt32LE(pos + 20)
    const size = zip.readUInt32LE(pos + 24)
    const nameLen = zip.readUInt16LE(pos + 28)
    const extraLen = zip.readUInt16LE(pos + 30)
    const commentLen = zip.readUInt16LE(pos + 32)
    const localOffset = zip.readUInt32LE(pos + 42)
    if (pos + 46 + nameLen > zip.length) return { ok: false, reason: 'The file is damaged.' }
    if (flags & 0x0001) return { ok: false, reason: 'The file is locked with a password, which this app does not open.' }
    if (method !== 0 && method !== 8) return { ok: false, reason: 'The file uses a packing method this app does not open.' }
    if (size === 0xffffffff || packed === 0xffffffff) return { ok: false, reason: 'The file uses a format this app does not open.' }
    claimed += size
    if (claimed > limits.maxTotalBytes) return { ok: false, reason: 'The file unpacks to more than this app will open.' }
    const name = zip.subarray(pos + 46, pos + 46 + nameLen).toString('utf8')
    heads.push({ name, method, crc, packed, size, localOffset })
    pos += 46 + nameLen + extraLen + commentLen
  }

  const seen = new Set<string>()
  const entries: ZipEntry[] = []
  let total = 0
  for (const head of heads) {
    if (head.name.endsWith('/')) return { ok: false, reason: 'The file holds a folder, which is not allowed.' }
    const lower = head.name.toLowerCase()
    if (seen.has(lower)) return { ok: false, reason: 'Two files in the file have the same name.' }
    seen.add(lower)
    if (head.localOffset + 30 > cdOffset || zip.readUInt32LE(head.localOffset) !== SIG_LOCAL) return { ok: false, reason: 'The file is damaged.' }
    const nameLen = zip.readUInt16LE(head.localOffset + 26)
    const extraLen = zip.readUInt16LE(head.localOffset + 28)
    const start = head.localOffset + 30 + nameLen + extraLen
    if (start + head.packed > cdOffset) return { ok: false, reason: 'The file is damaged.' }
    const raw = zip.subarray(start, start + head.packed)
    let data: Buffer
    try {
      // maxOutputLength stops an entry that unpacks bigger than it claims, before it fills memory.
      data = head.method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: head.size + 1 })
    } catch {
      return { ok: false, reason: `The file "${head.name}" is damaged or unpacks to more than it says.` }
    }
    if (data.length !== head.size) return { ok: false, reason: `The file "${head.name}" doesn't match its size.` }
    if (data.length > limits.maxFileBytes) return { ok: false, reason: 'A file in it is too big to open.' }
    if (crc32(data) !== head.crc) return { ok: false, reason: `The file "${head.name}" is damaged.` }
    total += data.length
    if (total > limits.maxTotalBytes) return { ok: false, reason: 'The file unpacks to more than this app will open.' }
    entries.push({ name: head.name, data })
  }
  return { ok: true, entries }
}
