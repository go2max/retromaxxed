import { createHash } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { open, type FileHandle } from 'node:fs/promises'

/*
 * Writes and reads CHD version 5 files that hold CD-ROM tracks, with the "cdzl" codec (zlib for sectors and for
 * subcode). Written by hand from the format's public description, checked against chdman in the tests.
 *
 * Deflate streams are raw (no zlib header), as MAME's CHD codecs write them.
 *
 * Layout used (what chdman 0.264 writes for raw CD images):
 *   - a frame is 2448 bytes: 2352 bytes of sector, then 96 bytes of subcode (zeros here);
 *   - each track is padded with zero frames to a multiple of 4 frames;
 *   - a hunk is 8 frames (19584 bytes); the last hunk is padded with zero frames;
 *   - a compressed hunk is: ECC bitmap (one bit per frame), 2-byte length of the zlib sectors, zlib sectors,
 *     zlib subcode. A frame whose bit is set has its sync header and P/Q parity left out; the reader works them out;
 *   - a hunk that does not get smaller is stored as it is (codec type 4);
 *   - the map is a Huffman-coded list of the hunks, with a CRC-16 of each hunk and of the map itself.
 *
 * Nothing here loads a whole image into memory: frames are read in groups and hunks are written in order.
 * Sources: the public CHD and CD-ROM descriptions in MAME (src/lib/util/chd.cpp, cdrom.cpp) and libchdr
 * (src/libchdr_chd.c, src/libchdr_cdrom.c, src/libchdr_huffman.c), both BSD-3-Clause. The code here is written
 * from those facts, not copied.
 */

export const SECTOR_BYTES = 2352
export const SUBCODE_BYTES = 96
export const FRAME_BYTES = SECTOR_BYTES + SUBCODE_BYTES
export const FRAMES_PER_HUNK = 8
export const HUNK_BYTES = FRAME_BYTES * FRAMES_PER_HUNK
export const TRACK_PAD_FRAMES = 4
export const HEADER_BYTES = 124
const MAGIC = 'MComprHD'
const CODEC_CDZL = 0x63647a6c // "cdzl"
const CHT2 = 0x43485432 // "CHT2"
const CHGD = 0x43484744 // "CHGD": track metadata of a GD-ROM (Dreamcast) image
const CHECKSUM_FLAG = 1
const TYPE_CODEC0 = 0
const TYPE_NONE = 4
/** A hunk that is the same as an earlier hunk of this file (chdman writes these for repeated hunks, such as zero padding). */
const TYPE_SELF = 5
const SYNC = Uint8Array.from([0x00, ...Array(10).fill(0xff), 0x00])
const ECC_P_AT = 0x81c // 2076
const ECC_Q_AT = ECC_P_AT + 2 * 86 // 2248

export type TrackType = 'MODE1_RAW' | 'MODE2_RAW' | 'AUDIO'

/** A run of frames in one source file. Frames are 2352 bytes each. */
export interface Segment {
  file: number
  /** First frame inside the file. */
  start: number
  frames: number
}

export interface TrackPlan {
  number: number
  type: TrackType
  /** Frames in the image's data, not counting the padding. Includes an in-file pregap. */
  frames: number
  /** Pregap frames that are not in the data (a PREGAP line in the cue). */
  virtualPregap: number
  /** Pregap frames that are in the data (INDEX 00 before INDEX 01). */
  filePregap: number
  /**
   * GD-ROM only: zero frames after the track's data, up to the next track's start (chdman's PAD). They are counted
   * in frames, as chdman counts them. Zero for a CUE sheet.
   */
  gap?: number
  segments: Segment[]
}

export interface DiscPlan {
  tracks: TrackPlan[]
  /** Frames after padding: what the hunks cover. */
  logicalFrames: number
  /** True for a GD-ROM (.gdi) image: its tracks are stored under the CHGD tag, with their gaps (PAD). */
  gdrom?: boolean
}

/** Reads frames from the source files. Called with a count, returns exactly count * 2352 bytes. */
export type FrameSource = (file: number, start: number, count: number) => Promise<Uint8Array>

export interface WriteProgress {
  framesDone: number
  framesTotal: number
}

export class ChdError extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function pad4(n: number): number {
  return (TRACK_PAD_FRAMES - (n % TRACK_PAD_FRAMES)) % TRACK_PAD_FRAMES
}

/** Number of bits needed to hold values up to n. */
function bitsFor(n: number): number {
  let bits = 0
  while (2 ** bits <= n) bits++
  return bits
}

/** CRC-16/CCITT-FALSE, as CHD uses it (initial value 0xffff, no reflection). */
export function crc16(data: Uint8Array, crc = 0xffff): number {
  let c = crc
  for (let i = 0; i < data.length; i++) {
    c ^= (data[i] as number) << 8
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
  }
  return c
}

function put48(out: Uint8Array, at: number, value: number): void {
  const v = BigInt(value)
  for (let i = 0; i < 6; i++) out[at + i] = Number((v >> BigInt(8 * (5 - i))) & 0xffn)
}

function get48(buf: Uint8Array, at: number): number {
  let v = 0
  for (let i = 0; i < 6; i++) v = v * 256 + (buf[at + i] as number)
  return v
}

function putU32(out: Uint8Array, at: number, v: number): void {
  out[at] = (v >>> 24) & 0xff
  out[at + 1] = (v >>> 16) & 0xff
  out[at + 2] = (v >>> 8) & 0xff
  out[at + 3] = v & 0xff
}

function getU32(buf: Uint8Array, at: number): number {
  return ((buf[at] as number) * 0x1000000 + (((buf[at + 1] as number) << 16) | ((buf[at + 2] as number) << 8) | (buf[at + 3] as number)))
}

function putU64(out: Uint8Array, at: number, v: number): void {
  putU32(out, at, Math.floor(v / 0x100000000))
  putU32(out, at + 4, v % 0x100000000)
}

function getU64(buf: Uint8Array, at: number): number {
  return getU32(buf, at) * 0x100000000 + getU32(buf, at + 4)
}

function tagBytes(tag: number): Uint8Array {
  const out = new Uint8Array(4)
  putU32(out, 0, tag)
  return out
}

function ascii(s: string): Uint8Array {
  return Uint8Array.from(Buffer.from(s, 'latin1'))
}

// ---------------------------------------------------------------------------------------------------------------
// Error correction (P and Q parity of a CD-ROM sector), as the format defines it.

const XT = new Uint8Array(256)
const INV3 = new Uint8Array(256)
for (let x = 0; x < 256; x++) XT[x] = ((x << 1) & 0xff) ^ (x & 0x80 ? 0x1d : 0)
for (let x = 0; x < 256; x++) INV3[(XT[x] as number) ^ x] = x

/** For each P parity byte: the 24 sector offsets it covers. P byte r (0..85) covers r + 86c. */
const P_OFFSETS: Int32Array = (() => {
  const out = new Int32Array(86 * 24)
  for (let r = 0; r < 86; r++) for (let c = 0; c < 24; c++) out[r * 24 + c] = r + 86 * c
  return out
})()
/** For each Q parity byte: the 43 sector offsets it covers. */
const Q_OFFSETS: Int32Array = (() => {
  const out = new Int32Array(52 * 43)
  for (let r = 0; r < 52; r++) for (let c = 0; c < 43; c++) out[r * 43 + c] = (86 * (r >> 1) + (r & 1) + 88 * c) % 2236
  return out
})()

function eccRow(sector: Uint8Array, offsets: Int32Array, from: number, count: number, mode2: boolean): [number, number] {
  let v1 = 0
  let v2 = 0
  for (let c = 0; c < count; c++) {
    const o = offsets[from + c] as number
    // Offsets count from byte 12, just after the sync header; in mode 2 the four address bytes count as zero.
    const byte = mode2 && o < 4 ? 0 : (sector[12 + o] as number)
    v1 = XT[v1 ^ byte] as number
    v2 ^= byte
  }
  const p = INV3[(XT[v1] as number) ^ v2] as number
  return [p, v2 ^ p]
}

/** Writes the P and Q parity of a 2352-byte sector in place. */
export function eccFill(sector: Uint8Array): void {
  const mode2 = sector[15] === 2
  for (let r = 0; r < 86; r++) {
    const [a, b] = eccRow(sector, P_OFFSETS, r * 24, 24, mode2)
    sector[ECC_P_AT + r] = a
    sector[ECC_P_AT + 86 + r] = b
  }
  for (let r = 0; r < 52; r++) {
    const [a, b] = eccRow(sector, Q_OFFSETS, r * 43, 43, mode2)
    sector[ECC_Q_AT + r] = a
    sector[ECC_Q_AT + 52 + r] = b
  }
}

/** True when the sector starts with the standard sync header and its parity bytes are the ones the format would make. */
export function eccMatches(sector: Uint8Array): boolean {
  for (let i = 0; i < SYNC.length; i++) if (sector[i] !== SYNC[i]) return false
  const copy = Uint8Array.from(sector)
  for (let i = ECC_P_AT; i < SECTOR_BYTES; i++) copy[i] = 0
  eccFill(copy)
  for (let i = ECC_P_AT; i < SECTOR_BYTES; i++) if (copy[i] !== sector[i]) return false
  return true
}

// ---------------------------------------------------------------------------------------------------------------
// Plan: from frame counts to tracks

/**
 * Turns track descriptions into the layout the writer needs. Tracks must be in order and cover their files.
 * Pure: it only checks numbers.
 */
export function planDisc(tracks: TrackPlan[]): DiscPlan {
  let logical = 0
  for (const t of tracks) {
    if (t.frames <= 0) throw new ChdError(`Track ${t.number} is empty.`)
    if (!['MODE1_RAW', 'MODE2_RAW', 'AUDIO'].includes(t.type)) throw new ChdError(`Track ${t.number} is a kind this app can\'t write.`)
    const got = t.segments.reduce((n, s) => n + s.frames, 0)
    const gap = t.gap ?? 0
    if (got + gap !== t.frames) throw new ChdError(`Track ${t.number} has ${got} frames in its files, expected ${t.frames}.`)
    logical += t.frames + pad4(t.frames)
  }
  return { tracks, logicalFrames: logical }
}

// ---------------------------------------------------------------------------------------------------------------
// Writer

interface HunkRecord {
  type: number
  length: number
  offset: number
  crc: number
}

/** Metadata text for one track, the way chdman writes it (with the terminating zero). */
export function trackMetadata(t: TrackPlan): string {
  const pgtype = t.filePregap > 0 ? `V${t.type}` : 'MODE1'
  return `TRACK:${t.number} TYPE:${t.type} SUBTYPE:NONE FRAMES:${t.frames} PREGAP:${t.virtualPregap + t.filePregap} PGTYPE:${pgtype} PGSUB:NONE POSTGAP:0`
}

/** Metadata text for one GD-ROM track, the way chdman writes it under the CHGD tag (with the terminating zero). */
export function gdromTrackMetadata(t: TrackPlan): string {
  return `TRACK:${t.number} TYPE:${t.type} SUBTYPE:NONE FRAMES:${t.frames} PAD:${t.gap ?? 0} PREGAP:${t.virtualPregap + t.filePregap} PGTYPE:MODE1 PGSUB:NONE POSTGAP:0`
}

/**
 * Writes the plan to outPath. Reads the sources through readFrames, in groups, and writes hunks in order. Throws
 * ChdError when a source is short. The output is complete only when this resolves; callers delete it on failure.
 */
export async function writeChd(
  plan: DiscPlan,
  readFrames: FrameSource,
  outPath: string,
  opts: { signal?: AbortSignal; onProgress?: (p: WriteProgress) => void } = {}
): Promise<{ rawSha1: string; sha1: string; hunks: number }> {
  const logicalBytes = plan.logicalFrames * FRAME_BYTES
  const hunkCount = Math.ceil(plan.logicalFrames / FRAMES_PER_HUNK)
  const handle: FileHandle = await open(outPath, 'w')
  try {
    // Metadata goes right after the header, so the header can be written last.
    const tag = plan.gdrom ? CHGD : CHT2
    const metaTexts = plan.tracks.map((t) => ascii((plan.gdrom ? gdromTrackMetadata(t) : trackMetadata(t)) + '\0'))
    const metaBlocks: Uint8Array[] = []
    const metaEntries: { tag: number; sha: Uint8Array }[] = []
    let metaAt = HEADER_BYTES
    metaTexts.forEach((text, i) => {
      const next = i + 1 < metaTexts.length ? metaAt + 16 + text.length : 0
      const head = new Uint8Array(16)
      putU32(head, 0, tag)
      putU32(head, 4, ((CHECKSUM_FLAG << 24) | text.length) >>> 0)
      putU64(head, 8, next)
      metaBlocks.push(head, text)
      metaEntries.push({ tag, sha: sha1(text) })
      metaAt = next || metaAt
    })
    const dataStart = HEADER_BYTES + metaBlocks.reduce((n, b) => n + b.length, 0)
    await writeAll(handle, metaBlocks, HEADER_BYTES)

    // Hunks, in order. Frames come in groups; a hunk is cut from them as soon as eight are ready.
    const raw = createHash('sha1')
    const records: HunkRecord[] = []
    let at = dataStart
    let framesDone = 0
    const emit = async (hunk: Uint8Array, usedFrames: number): Promise<void> => {
      raw.update(hunk.subarray(0, usedFrames * FRAME_BYTES))
      const rec = encodeHunk(hunk)
      if (rec.type === TYPE_NONE) {
        await writeAll(handle, [hunk], at)
        records.push({ type: TYPE_NONE, length: HUNK_BYTES, offset: at, crc: crc16(hunk) })
        at += HUNK_BYTES
      } else {
        await writeAll(handle, [rec.bytes], at)
        records.push({ type: TYPE_CODEC0, length: rec.bytes.length, offset: at, crc: crc16(hunk) })
        at += rec.bytes.length
      }
      framesDone += usedFrames
      opts.onProgress?.({ framesDone, framesTotal: plan.logicalFrames })
    }
    let pending: Uint8Array = new Uint8Array(0)
    for await (const chunk of frameStream(plan, readFrames, FRAMES_PER_HUNK * 64)) {
      if (opts.signal?.aborted) throw new ChdError('Cancelled.')
      pending = pending.length ? concat([pending, chunk]) : chunk
      while (pending.length >= HUNK_BYTES) {
        await emit(pending.subarray(0, HUNK_BYTES), FRAMES_PER_HUNK)
        pending = pending.subarray(HUNK_BYTES)
      }
    }
    if (pending.length > 0) {
      const used = pending.length / FRAME_BYTES
      const hunk = new Uint8Array(HUNK_BYTES)
      hunk.set(pending)
      await emit(hunk, used)
    }
    if (records.length !== hunkCount || framesDone !== plan.logicalFrames) throw new ChdError('Internal error: the frames do not match the plan.')
    const rawSha1 = raw.digest()

    // Map.
    const mapAt = at
    const map = buildMap(records, hunkCount)
    await writeAll(handle, [map], mapAt)

    // Overall SHA-1: the raw SHA-1 plus the checksummed metadata, sorted.
    const entries = metaEntries
      .map((e) => Buffer.concat([tagBytes(e.tag), e.sha]))
      .sort(Buffer.compare)
    const overall = createHash('sha1').update(rawSha1)
    for (const e of entries) overall.update(e)
    const sha = overall.digest()

    // Header, last.
    const header = new Uint8Array(HEADER_BYTES)
    header.set(ascii(MAGIC), 0)
    putU32(header, 8, HEADER_BYTES)
    putU32(header, 12, 5)
    putU32(header, 16, CODEC_CDZL)
    putU64(header, 32, logicalBytes)
    putU64(header, 40, mapAt)
    putU64(header, 48, HEADER_BYTES)
    putU32(header, 56, HUNK_BYTES)
    putU32(header, 60, FRAME_BYTES)
    header.set(rawSha1, 64)
    header.set(sha, 84)
    await writeAll(handle, [header], 0)
    await handle.sync()
    return { rawSha1: rawSha1.toString('hex'), sha1: sha.toString('hex'), hunks: hunkCount }
  } finally {
    await handle.close()
  }
}

/** Yields raw frames (2448 bytes each) in logical order, with zero padding. Reads each source in groups. */
async function* frameStream(plan: DiscPlan, readFrames: FrameSource, group: number): AsyncGenerator<Uint8Array> {
  for (const t of plan.tracks) {
    for (const seg of t.segments) {
      let done = 0
      while (done < seg.frames) {
        const count = Math.min(group, seg.frames - done)
        const data = await readFrames(seg.file, seg.start + done, count)
        if (data.length !== count * SECTOR_BYTES) throw new ChdError('A source file is shorter than its track says.')
        if (t.type === 'AUDIO') swapPairs(data)
        yield withSubcode(data, count)
        done += count
      }
    }
    // GD-ROM gap: zero frames, made in groups so a long gap never sits in memory at once.
    for (let left = t.gap ?? 0; left > 0; ) {
      const n = Math.min(left, group)
      yield new Uint8Array(n * FRAME_BYTES)
      left -= n
    }
    const pad = pad4(t.frames)
    if (pad > 0) yield new Uint8Array(pad * FRAME_BYTES)
  }
}

/**
 * CD audio is stored with each pair of bytes swapped, as chdman stores it (libchdr does not swap it back). Swaps in
 * place. The reader returns the stored bytes, so a comparison with the source must swap audio first too.
 */
export function swapPairs(data: Uint8Array): void {
  for (let i = 0; i + 1 < data.length; i += 2) {
    const a = data[i] as number
    data[i] = data[i + 1] as number
    data[i + 1] = a
  }
}

/** Adds the 96 zero subcode bytes after each 2352-byte sector. */
function withSubcode(data: Uint8Array, count: number): Uint8Array {
  const out = new Uint8Array(count * FRAME_BYTES)
  for (let i = 0; i < count; i++) out.set(data.subarray(i * SECTOR_BYTES, (i + 1) * SECTOR_BYTES), i * FRAME_BYTES)
  return out
}

function concat(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * Encodes one hunk (8 frames, or fewer frames padded with zeros). Returns the codec type and the bytes stored.
 * A hunk that would not get smaller is stored as it is.
 */
function encodeHunk(hunk: Uint8Array): { type: number; bytes: Uint8Array } {
  const frames = FRAMES_PER_HUNK
  const base = new Uint8Array(frames * SECTOR_BYTES)
  const sub = new Uint8Array(frames * SUBCODE_BYTES)
  const ecc = new Uint8Array(Math.ceil(frames / 8))
  for (let f = 0; f < frames; f++) {
    const src = hunk.subarray(f * FRAME_BYTES, f * FRAME_BYTES + SECTOR_BYTES)
    const sector = Uint8Array.from(src)
    if (eccMatches(sector)) {
      ecc[f >> 3] = (ecc[f >> 3] as number) | (1 << (f & 7))
      for (let i = 0; i < SYNC.length; i++) sector[i] = 0
      for (let i = ECC_P_AT; i < SECTOR_BYTES; i++) sector[i] = 0
    }
    base.set(sector, f * SECTOR_BYTES)
  }
  const baseZ = deflateRawSync(base, { level: 9 })
  const subZ = deflateRawSync(sub, { level: 9 })
  const complenBytes = HUNK_BYTES < 65536 ? 2 : 3
  const header = new Uint8Array(ecc.length + complenBytes)
  header.set(ecc, 0)
  header[ecc.length] = (baseZ.length >> 8) & 0xff
  header[ecc.length + 1] = baseZ.length & 0xff
  const body = concat([header, baseZ, subZ])
  if (body.length >= HUNK_BYTES) return { type: TYPE_NONE, bytes: hunk }
  return { type: TYPE_CODEC0, bytes: body }
}

/** Builds the Huffman-coded map and its header. Only the two codec types this writer uses are coded. */
function buildMap(records: HunkRecord[], hunkCount: number): Uint8Array {
  const lengthbits = bitsFor(HUNK_BYTES)
  // No hunk refers to another hunk, so the self and parent fields are 0 bits wide, as chdman writes them.
  const selfbits = 0
  const parentbits = 0
  // Raw map: 12 bytes per hunk. Its CRC is stored in the map header.
  const raw = new Uint8Array(hunkCount * 12)
  records.forEach((r, i) => {
    raw[i * 12] = r.type
    raw[i * 12 + 1] = (r.length >>> 16) & 0xff
    raw[i * 12 + 2] = (r.length >>> 8) & 0xff
    raw[i * 12 + 3] = r.length & 0xff
    put48(raw, i * 12 + 4, r.offset)
    raw[i * 12 + 10] = (r.crc >> 8) & 0xff
    raw[i * 12 + 11] = r.crc & 0xff
  })
  const mapCrc = crc16(raw)
  // Huffman lengths for 16 symbols: codec 0 and none (4) get one bit each; all others are unused.
  const used = new Set(records.map((r) => r.type))
  const lens = new Array<number>(16).fill(0)
  if (used.size === 1) lens[[...used][0]!] = 1
  else for (const s of used) lens[s] = 1
  if (used.size === 1) {
    // A single symbol still needs a complete code. Give the other codec a code too.
    const only = [...used][0]!
    const other = only === TYPE_NONE ? TYPE_CODEC0 : TYPE_NONE
    lens[other] = 1
  }
  const codes = canonicalCodes(lens)
  const bw = new BitWriter()
  // Tree: 4 bits per symbol; a length of 1 is written as a double 1.
  for (let s = 0; s < 16; s++) {
    if (lens[s] === 1) {
      bw.write(1, 4)
      bw.write(1, 4)
    } else bw.write(lens[s] as number, 4)
  }
  // All hunk types first, then the lengths and CRCs, as the reader expects.
  for (const r of records) {
    const code = codes[r.type]!
    bw.write(code.bits, code.len)
  }
  for (const r of records) {
    if (r.type === TYPE_CODEC0) bw.write(r.length, lengthbits)
    bw.write(r.crc, 16)
  }
  const coded = bw.finish()
  const head = new Uint8Array(16)
  putU32(head, 0, coded.length)
  put48(head, 4, records.length ? records[0]!.offset : 0)
  head[10] = (mapCrc >> 8) & 0xff
  head[11] = mapCrc & 0xff
  head[12] = lengthbits
  head[13] = selfbits
  head[14] = parentbits
  head[15] = 0
  return concat([head, coded])
}

/** Canonical codes as the reader assigns them: longer codes get the lower values. */
function canonicalCodes(lens: number[]): { bits: number; len: number }[] {
  const histo = new Array<number>(33).fill(0)
  for (const l of lens) if (l > 0) histo[l]!++
  let start = 0
  for (let len = 32; len > 0; len--) {
    const next = (start + histo[len]!) >> 1
    histo[len] = start
    start = next
  }
  const out: { bits: number; len: number }[] = []
  for (let s = 0; s < lens.length; s++) {
    const l = lens[s]!
    if (l > 0) {
      out[s] = { bits: histo[l]!, len: l }
      histo[l]!++
    } else out[s] = { bits: 0, len: 0 }
  }
  return out
}

class BitWriter {
  private bytes: number[] = []
  private acc = 0
  private n = 0
  write(value: number, bits: number): void {
    for (let i = bits - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >>> i) & 1)
      this.n++
      if (this.n === 8) {
        this.bytes.push(this.acc)
        this.acc = 0
        this.n = 0
      }
    }
  }
  finish(): Uint8Array {
    if (this.n > 0) {
      this.bytes.push(this.acc << (8 - this.n))
      this.acc = 0
      this.n = 0
    }
    return Uint8Array.from(this.bytes)
  }
}

async function writeAll(handle: FileHandle, parts: Uint8Array[], at: number): Promise<void> {
  let pos = at
  for (const p of parts) {
    let off = 0
    while (off < p.length) {
      const { bytesWritten } = await handle.write(p, off, p.length - off, pos)
      if (bytesWritten <= 0) throw new ChdError('The card or disk stopped accepting data.')
      off += bytesWritten
      pos += bytesWritten
    }
  }
}

function sha1(data: Uint8Array): Uint8Array {
  return createHash('sha1').update(data).digest()
}

// ---------------------------------------------------------------------------------------------------------------
// Reader

export interface ChdTrack {
  number: number
  type: string
  frames: number
  pregap: number
  /** GD-ROM gap frames (PAD); zero for a CUE image. */
  pad: number
  pgType: string
}

export interface ChdInfo {
  version: number
  compression: number[]
  logicalBytes: number
  hunkBytes: number
  unitBytes: number
  hunkCount: number
  rawSha1: string
  sha1: string
  tracks: ChdTrack[]
  logicalFrames: number
}

/** Decodes the header, map and track list from a file. Throws ChdError when the file isn't one this reader handles. */
export class ChdReader {
  private constructor(
    private readonly fh: FileHandle,
    readonly info: ChdInfo,
    private readonly hunks: { type: number; length: number; offset: number; crc: number }[]
  ) {}

  static async open(path: string): Promise<ChdReader> {
    const fh = await open(path, 'r')
    try {
      const head = await readExact(fh, 0, HEADER_BYTES)
      if (Buffer.from(head.subarray(0, 8)).toString('latin1') !== MAGIC) throw new ChdError('Not a CHD file.')
      const version = getU32(head, 12)
      if (version !== 5) throw new ChdError(`CHD version ${version} isn\'t read here.`)
      const compression = [0, 1, 2, 3].map((i) => getU32(head, 16 + 4 * i))
      if (compression[0] !== CODEC_CDZL) throw new ChdError('This CHD uses a codec this app doesn\'t read.')
      for (const c of compression.slice(1)) if (c !== 0) throw new ChdError('This CHD uses more than one codec, which this app doesn\'t read.')
      const logicalBytes = getU64(head, 32)
      const mapOffset = getU64(head, 40)
      const metaOffset = getU64(head, 48)
      const hunkBytes = getU32(head, 56)
      const unitBytes = getU32(head, 60)
      if (hunkBytes !== HUNK_BYTES || unitBytes !== FRAME_BYTES) throw new ChdError('Hunk or unit size isn\'t the CD layout this app reads.')
      const hunkCount = Math.ceil(logicalBytes / hunkBytes)
      const rawSha1 = Buffer.from(head.subarray(64, 84)).toString('hex')
      const sha1Hex = Buffer.from(head.subarray(84, 104)).toString('hex')
      const hunks = await readMap(fh, mapOffset, hunkCount, hunkBytes)
      const tracks = await readTracks(fh, metaOffset)
      const info: ChdInfo = {
        version,
        compression,
        logicalBytes,
        hunkBytes,
        unitBytes,
        hunkCount,
        rawSha1,
        sha1: sha1Hex,
        tracks,
        logicalFrames: logicalBytes / FRAME_BYTES
      }
      return new ChdReader(fh, info, hunks)
    } catch (error) {
      await fh.close()
      throw error
    }
  }

  async close(): Promise<void> {
    await this.fh.close()
  }

  /** Decodes one hunk (19584 bytes, the frame layout). Throws when the stored CRC doesn't match. */
  async readHunk(index: number): Promise<Uint8Array> {
    const h = this.hunks[index]
    if (!h) throw new ChdError('Hunk out of range.')
    // A self reference is the same bytes as an earlier hunk, which was checked when it was read.
    if (h.type === TYPE_SELF) {
      if (h.offset >= index) throw new ChdError('A hunk refers to a later hunk, which this app doesn\'t read.')
      return this.readHunk(h.offset)
    }
    const out = new Uint8Array(HUNK_BYTES)
    if (h.type === TYPE_NONE) {
      const raw = await readExact(this.fh, h.offset, HUNK_BYTES)
      out.set(raw)
    } else if (h.type === TYPE_CODEC0) {
      const packed = await readExact(this.fh, h.offset, h.length)
      decodeHunk(packed, out)
    } else throw new ChdError('Unknown hunk type in map.')
    if (crc16(out) !== h.crc) throw new ChdError(`Hunk ${index} doesn\'t match its checksum.`)
    return out
  }
}

async function readExact(fh: FileHandle, at: number, length: number): Promise<Uint8Array> {
  const buf = Buffer.alloc(length)
  let off = 0
  while (off < length) {
    const { bytesRead } = await fh.read(buf, off, length - off, at + off)
    if (bytesRead === 0) throw new ChdError('The file ends early.')
    off += bytesRead
  }
  return buf
}

/** Unpacks one part of a hunk. Damaged bytes make zlib throw; that is a damaged copy, so it gets our own words. Never unpacks more than fits. */
function unpack(packed: Uint8Array, size: number): Buffer {
  try {
    return inflateRawSync(packed, { maxOutputLength: size })
  } catch {
    throw new ChdError('Part of the copy is damaged.')
  }
}

function decodeHunk(packed: Uint8Array, out: Uint8Array): void {
  const frames = FRAMES_PER_HUNK
  const eccBytes = Math.ceil(frames / 8)
  const complenBytes = HUNK_BYTES < 65536 ? 2 : 3
  const headerBytes = eccBytes + complenBytes
  if (packed.length < headerBytes + 1) throw new ChdError('Compressed hunk is cut short.')
  let complen = ((packed[eccBytes] as number) << 8) | (packed[eccBytes + 1] as number)
  if (complenBytes > 2) complen = (complen << 8) | (packed[eccBytes + 2] as number)
  if (packed.length < headerBytes + complen) throw new ChdError('Compressed hunk is cut short.')
  const base = unpack(packed.subarray(headerBytes, headerBytes + complen), frames * SECTOR_BYTES)
  if (base.length !== frames * SECTOR_BYTES) throw new ChdError('Compressed hunk has the wrong size.')
  const sub = unpack(packed.subarray(headerBytes + complen), frames * SUBCODE_BYTES)
  if (sub.length !== frames * SUBCODE_BYTES) throw new ChdError('Compressed hunk has the wrong subcode size.')
  for (let f = 0; f < frames; f++) {
    const sector = out.subarray(f * FRAME_BYTES, f * FRAME_BYTES + SECTOR_BYTES)
    sector.set(base.subarray(f * SECTOR_BYTES, (f + 1) * SECTOR_BYTES))
    out.set(sub.subarray(f * SUBCODE_BYTES, (f + 1) * SUBCODE_BYTES), f * FRAME_BYTES + SECTOR_BYTES)
    if (((packed[f >> 3] as number) >> (f & 7)) & 1) {
      sector.set(SYNC, 0)
      eccFill(sector)
    }
  }
}

async function readMap(fh: FileHandle, mapOffset: number, hunkCount: number, hunkBytes: number): Promise<{ type: number; length: number; offset: number; crc: number }[]> {
  const head = await readExact(fh, mapOffset, 16)
  const mapBytes = getU32(head, 0)
  const firstOffset = get48(head, 4)
  const mapCrc = ((head[10] as number) << 8) | (head[11] as number)
  const lengthbits = head[12] as number
  const selfbits = head[13] as number
  const parentbits = head[14] as number
  if (lengthbits > 32 || selfbits > 32 || parentbits > 32) throw new ChdError('Map header is damaged.')
  const coded = await readExact(fh, mapOffset + 16, mapBytes)
  const br = new BitReader(coded)
  // Tree: 16 symbols, 4 bits each, with the same double-1 escape the writer uses.
  const lens = new Array<number>(16).fill(0)
  for (let s = 0; s < 16; ) {
    const nb = br.read(4)
    if (nb !== 1) lens[s++] = nb
    else {
      const second = br.read(4)
      if (second === 1) lens[s++] = 1
      else {
        const count = br.read(4) + 3
        if (s + count > 16) throw new ChdError('Map tree is damaged.')
        for (let k = 0; k < count; k++) lens[s++] = second
      }
    }
  }
  const decoder = buildDecoder(lens)
  // Hunk types. Symbols 7 and 8 repeat the last type; their counts are Huffman-coded too.
  const types: number[] = []
  let lastType = 0
  let repeat = 0
  while (types.length < hunkCount) {
    if (repeat > 0) {
      types.push(lastType)
      repeat--
      continue
    }
    const sym = decoder.decode(br)
    if (sym === 7) {
      types.push(lastType)
      repeat = 2 + decoder.decode(br)
    } else if (sym === 8) {
      types.push(lastType)
      repeat = 2 + 16 + (decoder.decode(br) << 4)
      repeat += decoder.decode(br)
    } else {
      types.push(sym)
      lastType = sym
    }
  }
  const rawmap = new Uint8Array(hunkCount * 12)
  const out: { type: number; length: number; offset: number; crc: number }[] = []
  let cur = firstOffset
  // As MAME reads the v5 map: symbols 9 and 10 repeat or step the last self reference; 11 to 13 are parent references.
  let lastSelf = 0
  for (let i = 0; i < hunkCount; i++) {
    let type = types[i] as number
    let length = 0
    let crc = 0
    let offset = cur
    if (type === TYPE_CODEC0) {
      length = br.read(lengthbits)
      crc = br.read(16)
      cur += length
    } else if (type === TYPE_NONE) {
      length = hunkBytes
      crc = br.read(16)
      cur += length
    } else if (type === TYPE_SELF) {
      offset = br.read(selfbits)
      lastSelf = offset
    } else if (type === 9 || type === 10) {
      // Same as the last self reference (9), or the one after it (10). Stored as a plain self reference from here on.
      if (type === 10) lastSelf++
      offset = lastSelf
      type = TYPE_SELF
    } else if (type >= 6 && type <= 13) {
      throw new ChdError('This CHD refers to a parent file, which this app doesn\'t read.')
    } else throw new ChdError('This map uses a hunk type this app doesn\'t read.')
    out.push({ type, length, offset, crc })
    rawmap[i * 12] = type
    rawmap[i * 12 + 1] = (length >>> 16) & 0xff
    rawmap[i * 12 + 2] = (length >>> 8) & 0xff
    rawmap[i * 12 + 3] = length & 0xff
    put48(rawmap, i * 12 + 4, offset)
    rawmap[i * 12 + 10] = (crc >> 8) & 0xff
    rawmap[i * 12 + 11] = crc & 0xff
  }
  if (crc16(rawmap) !== mapCrc) throw new ChdError('The map doesn\'t match its checksum.')
  return out
}

class BitReader {
  private pos = 0
  constructor(private readonly data: Uint8Array) {}
  read(bits: number): number {
    let v = 0
    for (let i = 0; i < bits; i++) {
      const byte = this.data[this.pos >> 3]
      if (byte === undefined) throw new ChdError('Map is cut short.')
      v = v * 2 + ((byte >> (7 - (this.pos & 7))) & 1)
      this.pos++
    }
    return v
  }
}

function buildDecoder(lens: number[]): { decode(br: BitReader): number } {
  const codes = canonicalCodes(lens)
  const table = new Map<string, number>()
  codes.forEach((c, sym) => {
    if (c.len > 0) table.set(`${c.len}:${c.bits}`, sym)
  })
  return {
    decode(br: BitReader): number {
      let code = 0
      for (let len = 1; len <= 8; len++) {
        code = code * 2 + br.read(1)
        const sym = table.get(`${len}:${code}`)
        if (sym !== undefined) return sym
      }
      throw new ChdError('Map code is not valid.')
    }
  }
}

async function readTracks(fh: FileHandle, metaOffset: number): Promise<ChdTrack[]> {
  const tracks: ChdTrack[] = []
  let at = metaOffset
  let guard = 0
  while (at !== 0) {
    if (++guard > 10000) throw new ChdError('Metadata chain is too long.')
    const head = await readExact(fh, at, 16)
    const tag = getU32(head, 0)
    const len = getU32(head, 4) & 0xffffff
    const next = getU64(head, 8)
    if (tag === CHT2 || tag === CHGD) {
      const text = Buffer.from(await readExact(fh, at + 16, len)).toString('latin1').replace(/\0+$/, '')
      const m =
        tag === CHT2
          ? /^TRACK:(\d+) TYPE:(\S+) SUBTYPE:\S+ FRAMES:(\d+) PREGAP:(\d+) PGTYPE:(\S+) PGSUB:\S+ POSTGAP:\d+$/.exec(text)
          : /^TRACK:(\d+) TYPE:(\S+) SUBTYPE:\S+ FRAMES:(\d+) PAD:(\d+) PREGAP:(\d+) PGTYPE:(\S+) PGSUB:\S+ POSTGAP:\d+$/.exec(text)
      if (!m) throw new ChdError('A track entry has a form this app doesn\'t read.')
      if (tag === CHT2) tracks.push({ number: Number(m[1]), type: m[2]!, frames: Number(m[3]), pregap: Number(m[4]), pad: 0, pgType: m[5]! })
      else tracks.push({ number: Number(m[1]), type: m[2]!, frames: Number(m[3]), pad: Number(m[4]), pregap: Number(m[5]), pgType: m[6]! })
    }
    at = next
  }
  return tracks
}



// ---------------------------------------------------------------------------------------------------------------
// Reading the source in logical order (for the estimate and for the check after writing)

interface Run {
  /** First logical frame of the run. */
  logical: number
  count: number
  /** Source file, or -1 for zero padding. */
  file: number
  /** First frame inside the file. */
  start: number
  audio: boolean
}

/** The logical image as runs: track data and the zero padding after each track. */
export function planRuns(plan: DiscPlan): Run[] {
  const runs: Run[] = []
  let at = 0
  for (const t of plan.tracks) {
    let inTrack = 0
    for (const seg of t.segments) {
      runs.push({ logical: at + inTrack, count: seg.frames, file: seg.file, start: seg.start, audio: t.type === 'AUDIO' })
      inTrack += seg.frames
    }
    if ((t.gap ?? 0) > 0) runs.push({ logical: at + inTrack, count: t.gap!, file: -1, start: 0, audio: false })
    const pad = pad4(t.frames)
    if (pad > 0) runs.push({ logical: at + t.frames, count: pad, file: -1, start: 0, audio: false })
    at += t.frames + pad
  }
  return runs
}

/**
 * Logical frames [from, from + count) as 2448-byte frames, the way the CHD holds them (audio swapped, subcode zero).
 * Frames past the end of the image are zero. Reads only what the range needs.
 */
export async function readLogical(readFrames: FrameSource, runs: Run[], from: number, count: number): Promise<Uint8Array> {
  const out = new Uint8Array(count * FRAME_BYTES)
  for (const run of runs) {
    const lo = Math.max(from, run.logical)
    const hi = Math.min(from + count, run.logical + run.count)
    if (lo >= hi) continue
    const n = hi - lo
    if (run.file < 0) continue
    const data = await readFrames(run.file, run.start + (lo - run.logical), n)
    if (data.length !== n * SECTOR_BYTES) throw new ChdError('A source file is shorter than its track says.')
    if (run.audio) swapPairs(data)
    const framed = withSubcode(data, n)
    out.set(framed, (lo - from) * FRAME_BYTES)
  }
  return out
}

/** Estimated CHD size for a plan, measured by compressing evenly spaced hunks. About, not exact. */
export async function estimateChd(plan: DiscPlan, readFrames: FrameSource, samples = 48): Promise<{ bytes: number; ratio: number; sampled: number }> {
  const runs = planRuns(plan)
  const hunkCount = Math.ceil(plan.logicalFrames / FRAMES_PER_HUNK)
  const n = Math.min(samples, hunkCount)
  let stored = 0
  for (let i = 0; i < n; i++) {
    const h = Math.floor((i * hunkCount) / n)
    const from = h * FRAMES_PER_HUNK
    const count = Math.min(FRAMES_PER_HUNK, plan.logicalFrames - from)
    const hunk = new Uint8Array(HUNK_BYTES)
    hunk.set(await readLogical(readFrames, runs, from, count))
    stored += encodeHunk(hunk).bytes.length
  }
  const perHunk = stored / n
  const logical = plan.logicalFrames * FRAME_BYTES
  // The header, metadata and map add a few hundred bytes plus about 6 bytes per hunk.
  const bytes = Math.round(perHunk * hunkCount + HEADER_BYTES + 200 + hunkCount * 6)
  return { bytes, ratio: bytes / logical, sampled: n }
}

/**
 * Reads the whole CHD back and compares it with the source, track by track, frame by frame. Each hunk's stored CRC
 * is checked by the reader; the raw SHA-1 in the header is checked against the decoded frames. Returns the first
 * difference, never a guess.
 */
export async function verifyAgainstSource(
  chdPath: string,
  plan: DiscPlan,
  readFrames: FrameSource,
  onProgress?: (done: number, total: number) => void
): Promise<{ ok: true; frames: number } | { ok: false; reason: string }> {
  let reader: ChdReader
  try {
    reader = await ChdReader.open(chdPath)
  } catch (error) {
    if (error instanceof ChdError) return { ok: false, reason: error.message }
    throw error
  }
  try {
    const info = reader.info
    if (info.logicalFrames !== plan.logicalFrames) return { ok: false, reason: 'The copy holds a different number of frames.' }
    const want = plan.tracks.map((t) => `${t.number}|${t.type}|${t.frames}|${t.virtualPregap + t.filePregap}|${t.gap ?? 0}`)
    const got = info.tracks.map((t) => `${t.number}|${t.type}|${t.frames}|${t.pregap}|${t.pad}`)
    if (want.join(',') !== got.join(',')) return { ok: false, reason: 'The copy lists different tracks from the disc.' }
    const runs = planRuns(plan)
    const sha = createHash('sha1')
    const batch = FRAMES_PER_HUNK * 8
    for (let from = 0; from < plan.logicalFrames; from += batch) {
      const count = Math.min(batch, plan.logicalFrames - from)
      const expected = await readLogical(readFrames, runs, from, count)
      const hunkFirst = from / FRAMES_PER_HUNK
      const hunkLast = Math.floor((from + count - 1) / FRAMES_PER_HUNK)
      const decoded = new Uint8Array((hunkLast - hunkFirst + 1) * HUNK_BYTES)
      for (let h = hunkFirst; h <= hunkLast; h++) decoded.set(await reader.readHunk(h), (h - hunkFirst) * HUNK_BYTES)
      for (let i = 0; i < count; i++) {
        const at = i * FRAME_BYTES
        const got2 = decoded.subarray(at, at + SECTOR_BYTES)
        const want2 = expected.subarray(at, at + SECTOR_BYTES)
        if (!Buffer.from(got2).equals(Buffer.from(want2))) {
          return { ok: false, reason: `Track ${trackOfFrame(plan, from + i)} doesn't match the disc. Nothing was changed.` }
        }
        for (let k = 0; k < SUBCODE_BYTES; k++) {
          if (decoded[at + SECTOR_BYTES + k] !== 0) return { ok: false, reason: 'The copy\'s subcode doesn\'t match the disc. Nothing was changed.' }
        }
      }
      sha.update(decoded.subarray(0, count * FRAME_BYTES))
      onProgress?.(from + count, plan.logicalFrames)
    }
    if (sha.digest('hex') !== info.rawSha1) return { ok: false, reason: "The copy's checksum doesn't match the disc. Nothing was changed." }
    return { ok: true, frames: plan.logicalFrames }
  } catch (error) {
    if (error instanceof ChdError) return { ok: false, reason: error.message }
    throw error
  } finally {
    await reader.close()
  }
}

/** Track number holding a logical frame (padding counts as its track). */
function trackOfFrame(plan: DiscPlan, frame: number): number {
  let at = 0
  for (const t of plan.tracks) {
    const span = t.frames + pad4(t.frames)
    if (frame < at + span) return t.number
    at += span
  }
  return plan.tracks[plan.tracks.length - 1]?.number ?? 0
}
