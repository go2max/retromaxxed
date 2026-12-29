/*
 * Patch formats: IPS, BPS and UPS, written by hand. Pure functions on buffers. Nothing here touches a file.
 *
 * Patch files come from strangers, so every offset and length is checked against the buffer it is used on,
 * every loop moves forward through the patch, and nothing is written past the output size. A bad patch throws
 * a PatchError whose message is a plain sentence that can be shown as it is. xdelta is recognised and refused.
 */
import { crc32 } from 'node:zlib'

/** Largest file this app will build or read in memory. Bigger output is refused before anything is allocated. */
export const MAX_OUTPUT_BYTES = 256 * 1024 * 1024

export type PatchKind = 'ips' | 'bps' | 'ups'
export type PatchProblem = 'unknown' | 'unsupported' | 'damaged' | 'mismatch' | 'too-big' | 'failed'

export class PatchError extends Error {
  constructor(
    readonly problem: PatchProblem,
    message: string
  ) {
    super(message)
    this.name = 'PatchError'
  }
}

export interface PatchInfo {
  kind: PatchKind
  /** Name to show people, such as "BPS". */
  label: string
  /** Checksum the source file must have, or null when the format stores none (IPS). */
  sourceCrc: number | null
  /** Checksum the new file must have, or null when the format stores none (IPS). */
  targetCrc: number | null
  /** Size the source must have (BPS, UPS), or null (IPS). */
  sourceSize: number | null
  /** Size of the new file (BPS, UPS), or null when it depends on the source (IPS). */
  targetSize: number | null
  /** One plain sentence about how far the match can be checked. */
  checkNote: string
}

const DAMAGED = 'This patch file is damaged, so it was not used.'
const DIFFERENT_VERSION = 'This patch is for a different version of this game, so no copy was made.'
const WRONG_RESULT = 'The new file did not match its checksum, so no copy was made.'
const MAX_SAFE = Number.MAX_SAFE_INTEGER
const IPS_EOF = 0x454f46

function damaged(): PatchError {
  return new PatchError('damaged', DAMAGED)
}

function startsWith(bytes: Buffer, text: string): boolean {
  return bytes.length >= text.length && bytes.subarray(0, text.length).toString('latin1') === text
}

/** Which format the bytes are, by their first bytes (never by the file name). Null when none is known. */
export function detectPatch(bytes: Buffer): PatchKind | 'xdelta' | null {
  if (startsWith(bytes, 'PATCH')) return 'ips'
  if (startsWith(bytes, 'BPS1')) return 'bps'
  if (startsWith(bytes, 'UPS1')) return 'ups'
  // xdelta 3 (VCDIFF) starts with 0xD6 0xC3 0xC4 0x00. xdelta 1 starts with "%XD".
  if (bytes.length >= 4 && bytes[0] === 0xd6 && bytes[1] === 0xc3 && bytes[2] === 0xc4 && bytes[3] === 0x00) return 'xdelta'
  if (startsWith(bytes, '%XD')) return 'xdelta'
  return null
}

function crcOf(bytes: Uint8Array): number {
  return crc32(bytes) >>> 0
}

/** Reads numbers from a patch, never past `end`. BPS and UPS store numbers in this variable-length form. */
class Reader {
  constructor(
    readonly buf: Buffer,
    public pos: number,
    readonly end: number
  ) {}

  byte(): number {
    if (this.pos >= this.end) throw damaged()
    return this.buf.readUInt8(this.pos++)
  }

  varint(): number {
    let data = 0
    let shift = 1
    for (;;) {
      const x = this.byte()
      data += (x & 0x7f) * shift
      if (x & 0x80) return data
      shift *= 128
      data += shift
      if (shift > MAX_SAFE) throw damaged()
    }
  }

  /** A relative offset: the lowest bit is the sign. */
  signed(): number {
    const d = this.varint()
    const magnitude = Math.floor(d / 2)
    return d % 2 === 1 ? -magnitude : magnitude
  }
}

function checkLimit(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new PatchError('too-big', 'The new file would be bigger than 256 MB, so no copy was made.')
  }
}

/** Reads the header and checks the patch's own checksum. Cheap: does not need the game file. */
export function describePatch(bytes: Buffer, maxBytes = MAX_OUTPUT_BYTES): PatchInfo {
  const kind = detectPatch(bytes)
  if (kind === null) {
    throw new PatchError('unknown', "This isn't a patch this version can read. It reads IPS, BPS and UPS files.")
  }
  if (kind === 'xdelta') {
    throw new PatchError('unsupported', 'This is an xdelta patch. Xdelta patches are not supported yet.')
  }
  if (kind === 'ips') {
    parseIps(bytes, maxBytes) // throws if the records are damaged or the result would be too big
    return {
      kind,
      label: 'IPS',
      sourceCrc: null,
      targetCrc: null,
      sourceSize: null,
      targetSize: null,
      checkNote:
        "This kind of patch can't be checked. IPS patches have no checksum, so nothing can confirm this is the right version of the game. Make sure the patch was made for this version."
    }
  }
  if (bytes.length < 19) throw damaged()
  if (crcOf(bytes.subarray(0, bytes.length - 4)) !== bytes.readUInt32LE(bytes.length - 4)) throw damaged()
  const footer = bytes.length - 12
  if (kind === 'bps') {
    const r = new Reader(bytes, 4, footer)
    const sourceSize = r.varint()
    const targetSize = r.varint()
    r.varint() // metadata size, which is skipped
    checkLimit(targetSize, maxBytes)
    return {
      kind,
      label: 'BPS',
      sourceCrc: bytes.readUInt32LE(footer),
      targetCrc: bytes.readUInt32LE(footer + 4),
      sourceSize,
      targetSize,
      checkNote: 'The game is checked against the patch before anything is saved, and the new file is checked afterwards.'
    }
  }
  const r = new Reader(bytes, 4, footer)
  const sourceSize = r.varint()
  const targetSize = r.varint()
  checkLimit(targetSize, maxBytes)
  return {
    kind,
    label: 'UPS',
    sourceCrc: bytes.readUInt32LE(footer),
    targetCrc: bytes.readUInt32LE(footer + 4),
    sourceSize,
    targetSize,
    checkNote: 'The game is checked against the patch before anything is saved, and the new file is checked afterwards.'
  }
}

/**
 * Applies a patch to a source buffer and returns the new bytes. Throws PatchError when the patch is damaged, is for
 * another version of the game, would make a file bigger than maxBytes, or gives a result with the wrong checksum.
 * The source is never changed.
 */
export function applyPatch(source: Buffer, patch: Buffer, maxBytes = MAX_OUTPUT_BYTES): Buffer {
  const info = describePatch(patch, maxBytes)
  if (info.kind === 'ips') return applyIps(source, patch, maxBytes)
  if (info.kind === 'bps') return applyBps(source, patch, info)
  return applyUps(source, patch, info)
}

// ---- IPS ----

interface IpsRecord {
  offset: number
  /** Where the data starts in the patch, or -1 for a run of one byte. */
  start: number
  length: number
  fill: number
}

function parseIps(buf: Buffer, maxBytes: number): { records: IpsRecord[]; truncate: number | null; span: number } {
  if (!startsWith(buf, 'PATCH')) throw damaged()
  const records: IpsRecord[] = []
  let pos = 5
  let span = 0
  for (;;) {
    if (pos + 3 > buf.length) throw damaged()
    const offset = buf.readUIntBE(pos, 3)
    pos += 3
    if (offset === IPS_EOF) break
    if (pos + 2 > buf.length) throw damaged()
    const size = buf.readUInt16BE(pos)
    pos += 2
    if (size === 0) {
      // A run: the same byte repeated.
      if (pos + 3 > buf.length) throw damaged()
      const count = buf.readUInt16BE(pos)
      records.push({ offset, start: -1, length: count, fill: buf.readUInt8(pos + 2) })
      pos += 3
      span = Math.max(span, offset + count)
    } else {
      if (pos + size > buf.length) throw damaged()
      records.push({ offset, start: pos, length: size, fill: -1 })
      pos += size
      span = Math.max(span, offset + size)
    }
  }
  // After EOF there is either nothing, or a three-byte size the file is cut or padded to (the IPS "truncate" extension).
  let truncate: number | null = null
  const rest = buf.length - pos
  if (rest === 3) {
    truncate = buf.readUIntBE(pos, 3)
  } else if (rest !== 0) {
    throw damaged()
  }
  checkLimit(truncate ?? span, maxBytes)
  return { records, truncate, span }
}

function applyIps(source: Buffer, patch: Buffer, maxBytes: number): Buffer {
  const { records, truncate, span } = parseIps(patch, maxBytes)
  const size = truncate ?? Math.max(source.length, span)
  checkLimit(size, maxBytes)
  const out = Buffer.alloc(size)
  source.copy(out, 0, 0, Math.min(source.length, size))
  for (const r of records) {
    // Anything past the final size is dropped, the same as a cut at the end.
    const end = Math.min(r.offset + r.length, size)
    if (r.offset >= end) continue
    if (r.start < 0) out.fill(r.fill, r.offset, end)
    else patch.copy(out, r.offset, r.start, r.start + (end - r.offset))
  }
  return out
}

// ---- BPS ----

function applyBps(source: Buffer, patch: Buffer, info: PatchInfo): Buffer {
  const footer = patch.length - 12
  const targetSize = info.targetSize!
  // The header numbers were read in describePatch; here only the position after them is needed.
  const r = new Reader(patch, 4, footer)
  r.varint() // source size
  r.varint() // target size
  const metadataSize = r.varint()
  if (r.pos + metadataSize > footer) throw damaged()
  r.pos += metadataSize

  if (source.length !== info.sourceSize || crcOf(source) !== info.sourceCrc) throw new PatchError('mismatch', DIFFERENT_VERSION)

  const out = Buffer.alloc(targetSize)
  let outPos = 0
  let sourceRel = 0
  let targetRel = 0
  while (r.pos < footer) {
    const data = r.varint()
    const action = data % 4
    const length = Math.floor(data / 4) + 1
    if (outPos + length > targetSize) throw damaged()
    if (action === 0) {
      // SourceRead: the bytes at the same place in the source.
      if (outPos + length > source.length) throw damaged()
      source.copy(out, outPos, outPos, outPos + length)
    } else if (action === 1) {
      // TargetRead: literal bytes stored in the patch.
      if (r.pos + length > footer) throw damaged()
      patch.copy(out, outPos, r.pos, r.pos + length)
      r.pos += length
    } else if (action === 2) {
      // SourceCopy: bytes from another place in the source.
      sourceRel += r.signed()
      if (sourceRel < 0 || sourceRel + length > source.length) throw damaged()
      source.copy(out, outPos, sourceRel, sourceRel + length)
      sourceRel += length
    } else {
      // TargetCopy: bytes already written to the new file, copied one at a time so overlaps work.
      targetRel += r.signed()
      if (targetRel < 0 || targetRel + length > targetSize) throw damaged()
      for (let i = 0; i < length; i++) out.writeUInt8(out.readUInt8(targetRel + i), outPos + i)
      targetRel += length
    }
    outPos += length
  }
  if (outPos !== targetSize) throw damaged()
  if (crcOf(out) !== info.targetCrc) throw new PatchError('mismatch', WRONG_RESULT)
  return out
}

// ---- UPS ----

function applyUps(source: Buffer, patch: Buffer, info: PatchInfo): Buffer {
  const footer = patch.length - 12
  const targetSize = info.targetSize!
  const sourceCrc = crcOf(source)
  if (source.length !== info.sourceSize || sourceCrc !== info.sourceCrc) {
    // A UPS patch can also be read backwards, but this version only applies it forwards.
    const already = sourceCrc === info.targetCrc
    throw new PatchError(
      'mismatch',
      already
        ? 'This file already looks patched, so no copy was made.'
        : DIFFERENT_VERSION
    )
  }

  const out = Buffer.alloc(targetSize)
  source.copy(out, 0, 0, Math.min(source.length, targetSize))
  const r = new Reader(patch, 4, footer)
  r.varint() // source size, checked above
  r.varint() // target size, checked above
  let offset = 0
  while (r.pos < footer) {
    offset += r.varint()
    // Each hunk is a run of XOR bytes, ended by a zero byte. The position moves past every byte, the zero included.
    for (;;) {
      const x = r.byte()
      if (offset < targetSize) out.writeUInt8(out.readUInt8(offset) ^ x, offset)
      // When the new file is shorter, the patch still lists the old file's extra bytes. Past both files is damage.
      else if (x !== 0 && offset >= source.length) throw damaged()
      if (x === 0) break
      offset++
    }
    offset++
  }
  if (crcOf(out) !== info.targetCrc) throw new PatchError('mismatch', WRONG_RESULT)
  return out
}
