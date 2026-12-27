import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { consoleInfo } from './consoles'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * Shrinks big pictures in each console's "images" folder. Pure logic apart from reading file headers:
 * decoding and encoding come from a codec the caller passes in (Electron's nativeImage in the app, a fake in tests).
 *
 * Only PNG and JPEG are read, and only their headers, so a picture is never decoded just to be counted.
 * Pictures are treated as untrusted: anything over the limits is refused with a plain reason.
 */

export const MAX_PICTURE_BYTES = 40 * 1024 * 1024
export const MAX_MEGAPIXELS = 64
export const MAX_HEIGHT = 480
export const WIDTH_CHOICES = [320, 480] as const
export type WidthChoice = (typeof WIDTH_CHOICES)[number]
export const DEFAULT_WIDTH: WidthChoice = 480

export type PictureType = 'image/png' | 'image/jpeg'

export interface PictureHeader {
  type: PictureType
  width: number
  height: number
  /** True when the picture can be see-through: a PNG with an alpha channel or a tRNS chunk. */
  transparent: boolean
  /** EXIF orientation, or null when there is none. Only 1 (or none) means the picture is upright. */
  orientation: number | null
}

/** Reads bytes at a position. Returns fewer bytes than asked at the end of the file. */
export interface ByteSource {
  size: number
  read(offset: number, length: number): Promise<Buffer>
}

export type HeaderResult = { ok: true; header: PictureHeader } | { ok: false; reason: string }

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const DAMAGED = 'Damaged, or not a picture this app can read. Left as it is.'
const MAX_PNG_CHUNKS = 512
const MAX_JPEG_SEGMENTS = 512
const MAX_SEGMENT_READ = 64 * 1024

/** Reads only the header of a PNG or JPEG. Never decodes the pixels. */
export async function readHeader(source: ByteSource): Promise<HeaderResult> {
  try {
    const first = await source.read(0, 8)
    if (first.length >= 8 && first.equals(PNG_SIGNATURE)) return pngHeader(source)
    if (first.length >= 3 && first[0] === 0xff && first[1] === 0xd8 && first[2] === 0xff) return jpegHeader(source)
    return { ok: false, reason: DAMAGED }
  } catch {
    return { ok: false, reason: DAMAGED }
  }
}

/** Header of a picture held in memory (for example, a picture that has just been encoded). */
export function headerOfBytes(bytes: Uint8Array): Promise<HeaderResult> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return readHeader({ size: buf.length, read: async (offset, length) => buf.subarray(offset, offset + length) })
}

async function pngHeader(source: ByteSource): Promise<HeaderResult> {
  const head = await source.read(0, 33)
  if (head.length < 33 || head.toString('ascii', 12, 16) !== 'IHDR') return { ok: false, reason: DAMAGED }
  const width = head.readUInt32BE(16)
  const height = head.readUInt32BE(20)
  const colourType = head[25]!
  let transparent = colourType === 4 || colourType === 6
  let orientation: number | null = null
  let offset = 33
  for (let i = 0; i < MAX_PNG_CHUNKS && offset + 8 <= source.size; i++) {
    const chunk = await source.read(offset, 8)
    if (chunk.length < 8) break
    const length = chunk.readUInt32BE(0)
    const type = chunk.toString('ascii', 4, 8)
    if (type === 'IDAT' || type === 'IEND') break
    if (type === 'tRNS') transparent = true
    if (type === 'eXIf' && length <= MAX_SEGMENT_READ) {
      orientation = tiffOrientation(await source.read(offset + 8, length))
    }
    offset += 12 + length
  }
  if (width === 0 || height === 0) return { ok: false, reason: DAMAGED }
  return { ok: true, header: { type: 'image/png', width, height, transparent, orientation } }
}

async function jpegHeader(source: ByteSource): Promise<HeaderResult> {
  let offset = 2
  let orientation: number | null = null
  for (let i = 0; i < MAX_JPEG_SEGMENTS; i++) {
    const marker = await source.read(offset, 4)
    if (marker.length < 4 || marker[0] !== 0xff) return { ok: false, reason: DAMAGED }
    const code = marker[1]!
    if (code === 0xff) {
      offset += 1
      continue
    }
    if (code === 0xd8 || code === 0x01 || (code >= 0xd0 && code <= 0xd7)) {
      offset += 2
      continue
    }
    // End of image or start of scan before any size: the size is unknown, so the picture is not usable.
    if (code === 0xd9 || code === 0xda) return { ok: false, reason: DAMAGED }
    const length = marker.readUInt16BE(2)
    if (length < 2) return { ok: false, reason: DAMAGED }
    if (isFrameMarker(code)) {
      const frame = await source.read(offset + 4, 5)
      if (frame.length < 5) return { ok: false, reason: DAMAGED }
      const height = frame.readUInt16BE(1)
      const width = frame.readUInt16BE(3)
      if (width === 0 || height === 0) return { ok: false, reason: DAMAGED }
      return { ok: true, header: { type: 'image/jpeg', width, height, transparent: false, orientation } }
    }
    if (code === 0xe1 && orientation === null && length - 2 <= MAX_SEGMENT_READ) {
      const data = await source.read(offset + 4, length - 2)
      if (data.toString('latin1', 0, 6) === 'Exif\0\0') orientation = tiffOrientation(data.subarray(6))
    }
    offset += 2 + length
    if (offset >= source.size) break
  }
  return { ok: false, reason: DAMAGED }
}

function isFrameMarker(code: number): boolean {
  return code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc
}

/** The orientation tag (0x0112) from the first folder of an EXIF block that starts with the TIFF header. */
function tiffOrientation(tiff: Buffer): number | null {
  try {
    if (tiff.length < 8) return null
    const order = tiff.toString('latin1', 0, 2)
    if (order !== 'II' && order !== 'MM') return null
    const le = order === 'II'
    const u16 = (at: number) => (le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
    const u32 = (at: number) => (le ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at))
    const ifd = u32(4)
    if (ifd + 2 > tiff.length) return null
    const count = u16(ifd)
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12
      if (entry + 12 > tiff.length) break
      if (u16(entry) === 0x0112) return u16(entry + 8)
    }
    return null
  } catch {
    return null
  }
}

/** Why a picture must be left alone whatever its size, or null when it may be considered. */
export function refusalFor(size: number, header: PictureHeader): string | null {
  if (size > MAX_PICTURE_BYTES) return 'Over 40 MB. Left as it is.'
  if (header.width * header.height > MAX_MEGAPIXELS * 1_000_000) return 'Over 64 megapixels. Left as it is.'
  if (header.orientation !== null && header.orientation !== 1) {
    return 'Rotated photo. Left as it is, so it is never saved the wrong way round.'
  }
  return null
}

/**
 * The size a picture is made to. Null when it is already small enough. Never enlarges.
 * Keeps the proportions; the width is at most `maxWidth` and the height at most MAX_HEIGHT.
 */
export function targetSize(width: number, height: number, maxWidth: number): { width: number; height: number } | null {
  if (width <= maxWidth && height <= MAX_HEIGHT) return null
  const scale = Math.min(maxWidth / width, MAX_HEIGHT / height, 1)
  return {
    width: Math.max(1, Math.min(maxWidth, Math.round(width * scale))),
    height: Math.max(1, Math.min(MAX_HEIGHT, Math.round(height * scale)))
  }
}

// ---- Finding the pictures ----

export interface FoundPicture {
  /** Shown to the person: "gba/images/Game-image.png". Never a computer path. */
  name: string
  /** Full path on the computer. Stays in the main process. */
  path: string
  size: number
}

export interface FindResult {
  pictures: FoundPicture[]
  /** Plain sentences about folders that were left out. */
  notes: string[]
}

/**
 * Lists the pictures directly inside each known console's images folder on one games partition.
 * Links, other folders and other files are never followed or listed. Only reads.
 */
export async function findArtPictures(partitionRoot: string): Promise<FindResult> {
  const pictures: FoundPicture[] = []
  const notes: string[] = []
  const consoles = await readdir(partitionRoot, { withFileTypes: true }).catch(() => null)
  if (!consoles) return { pictures, notes: ["The games folder couldn't be read."] }
  for (const entry of consoles) {
    const folder = entry.name.toLowerCase()
    if (!consoleInfo(folder) || !(await isRealFolder(join(partitionRoot, entry.name)))) continue
    const images = join(partitionRoot, entry.name, 'images')
    if (!(await isRealFolder(images))) continue
    const files = await readdir(images, { withFileTypes: true }).catch(() => null)
    if (!files) {
      notes.push(`The images folder for ${entry.name} couldn't be read.`)
      continue
    }
    for (const file of files) {
      if (!file.isFile() || !/\.(png|jpe?g)$/i.test(file.name)) continue
      const path = join(images, file.name)
      const info = await lstat(path).catch(() => null)
      if (!info || !info.isFile()) continue
      pictures.push({ name: `${entry.name}/images/${file.name}`, path, size: info.size })
    }
  }
  return { pictures, notes }
}

async function isRealFolder(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch {
    return false
  }
}

/** A ByteSource over a file on disk. The caller closes the handle. */
export async function fileSource(path: string, size: number): Promise<{ source: ByteSource; close: () => Promise<void> }> {
  const handle = await open(path, 'r')
  return {
    source: {
      size,
      async read(offset, length) {
        const buf = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buf, 0, length, offset)
        return buf.subarray(0, bytesRead)
      }
    },
    close: () => handle.close()
  }
}

// ---- Preview ----

/** What the codec can do. The app's codec is Electron's nativeImage; tests use a fake. */
export interface PictureCodec {
  /** Width and height the picture decodes to, or null when it can't be decoded. */
  decodeSize(bytes: Uint8Array): Promise<{ width: number; height: number } | null>
  /** Re-encodes the picture at the new size, same type. Null when it can't be decoded or encoded. */
  resize(bytes: Uint8Array, type: PictureType, width: number, height: number): Promise<Uint8Array | null>
}

export interface Skipped {
  name: string
  reason: string
}

export interface Candidate extends FoundPicture {
  header: PictureHeader
  target: { width: number; height: number }
}

export interface ArtPlan {
  found: number
  totalBytes: number
  candidates: Candidate[]
  unchanged: number
  skipped: Skipped[]
}

export interface PlanOptions {
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

/**
 * Reads each picture's header and sorts it: to shrink, already small, or left alone with a reason.
 * Stops between pictures when `signal` is aborted; the plan then covers only the pictures looked at so far.
 */
export async function planArt(pictures: FoundPicture[], maxWidth: WidthChoice, options: PlanOptions = {}): Promise<ArtPlan> {
  const plan: ArtPlan = { found: pictures.length, totalBytes: 0, candidates: [], unchanged: 0, skipped: [] }
  for (let i = 0; i < pictures.length; i++) {
    if (options.signal?.aborted) break
    const picture = pictures[i]!
    options.onProgress?.(i, pictures.length)
    plan.totalBytes += picture.size
    if (picture.size > MAX_PICTURE_BYTES) {
      plan.skipped.push({ name: picture.name, reason: refusalFor(picture.size, unknownHeader)! })
      continue
    }
    const opened = await fileSource(picture.path, picture.size).catch(() => null)
    if (!opened) {
      plan.skipped.push({ name: picture.name, reason: DAMAGED })
      continue
    }
    const result = await readHeader(opened.source).finally(() => opened.close().catch(() => {}))
    if (!result.ok) {
      plan.skipped.push({ name: picture.name, reason: result.reason })
      continue
    }
    const refusal = refusalFor(picture.size, result.header)
    if (refusal) {
      plan.skipped.push({ name: picture.name, reason: refusal })
      continue
    }
    const target = targetSize(result.header.width, result.header.height, maxWidth)
    if (!target) {
      plan.unchanged++
      continue
    }
    plan.candidates.push({ ...picture, header: result.header, target })
  }
  options.onProgress?.(pictures.length, pictures.length)
  return plan
}

const unknownHeader: PictureHeader = { type: 'image/png', width: 0, height: 0, transparent: false, orientation: null }

/** One sampled picture: its size before and after. */
export interface Sample {
  before: number
  after: number
}

/**
 * Estimated total size after shrinking, from the samples. Not a promise: say so wherever it is shown.
 * Null when no sample could be measured.
 */
export function estimateAfter(samples: Sample[], candidateBytes: number): number | null {
  const before = samples.reduce((sum, s) => sum + s.before, 0)
  const after = samples.reduce((sum, s) => sum + s.after, 0)
  if (samples.length === 0 || before <= 0) return null
  return Math.round(candidateBytes * (after / before))
}

/** Up to `count` candidates spread evenly across the list, for measuring. */
export function sampleEvenly<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items.slice()
  const out: T[] = []
  for (let i = 0; i < count; i++) out.push(items[Math.floor((i * items.length) / count)]!)
  return out
}

// ---- Shrinking one picture (pure) ----

export type ShrinkOutcome =
  | { status: 'shrunk'; bytes: Uint8Array; width: number; height: number }
  | { status: 'unchanged' }
  | { status: 'skipped'; reason: string }

/**
 * Makes one picture smaller in memory and checks the result before anything is written:
 * the size is as expected, the type is the same, transparency is kept, and the file is smaller.
 */
export async function shrinkBytes(
  bytes: Uint8Array,
  header: PictureHeader,
  maxWidth: WidthChoice,
  codec: PictureCodec
): Promise<ShrinkOutcome> {
  const target = targetSize(header.width, header.height, maxWidth)
  if (!target) return { status: 'unchanged' }
  const out = await codec.resize(bytes, header.type, target.width, target.height)
  if (!out) return { status: 'skipped', reason: DAMAGED }
  if (out.length >= bytes.length) return { status: 'skipped', reason: "The new picture wouldn't be smaller. Left as it is." }
  const check = await headerOfBytes(out)
  if (!check.ok || check.header.type !== header.type) return { status: 'skipped', reason: "The new picture couldn't be checked. Left as it is." }
  if (header.transparent && !check.header.transparent) return { status: 'skipped', reason: 'Transparency would be lost. Left as it is.' }
  const decoded = await codec.decodeSize(out)
  if (!decoded || decoded.width !== target.width || decoded.height !== target.height) {
    return { status: 'skipped', reason: "The new picture couldn't be checked. Left as it is." }
  }
  return { status: 'shrunk', bytes: out, width: target.width, height: target.height }
}

// ---- Running over many pictures ----

export interface RunItem {
  name: string
  size: number
  header: PictureHeader
  /** Reads the picture's current bytes. Throws when they can't be read. */
  read(): Promise<Uint8Array>
}

/** Writes to the card. `replace` must keep the original until the caller says it can go (see runShrink). */
export interface RunIo {
  /** Writes the new bytes. Returns the bytes read back from the card. */
  replace(item: RunItem, bytes: Uint8Array): Promise<Uint8Array>
  /** Puts the original back, after a new picture failed the read-back check. */
  restore(item: RunItem): Promise<void>
}

export type RunResult =
  | { name: string; status: 'shrunk'; before: number; after: number; width: number; height: number }
  | { name: string; status: 'unchanged' | 'skipped' | 'damaged' | 'restored' | 'not-saved'; reason?: string }

export interface RunReport {
  results: RunResult[]
  cancelled: boolean
}

/**
 * Shrinks each item in turn. One damaged picture is reported and the rest carry on. Stops between pictures
 * when `signal` is aborted. A new picture is only kept when it reads back at the expected size; otherwise the
 * original is put back.
 */
export async function runShrink(
  items: RunItem[],
  options: { maxWidth: WidthChoice; codec: PictureCodec; io: RunIo; signal?: AbortSignal; onProgress?: (done: number, total: number) => void }
): Promise<RunReport> {
  const results: RunResult[] = []
  let cancelled = false
  for (let i = 0; i < items.length; i++) {
    if (options.signal?.aborted) {
      cancelled = true
      break
    }
    const item = items[i]!
    results.push(await shrinkItem(item, options))
    options.onProgress?.(i + 1, items.length)
  }
  return { results, cancelled }
}

async function shrinkItem(
  item: RunItem,
  options: { maxWidth: WidthChoice; codec: PictureCodec; io: RunIo }
): Promise<RunResult> {
  const { maxWidth, codec, io } = options
  if (!targetSize(item.header.width, item.header.height, maxWidth)) return { name: item.name, status: 'unchanged' }
  let bytes: Uint8Array
  try {
    bytes = await item.read()
  } catch {
    return { name: item.name, status: 'damaged', reason: DAMAGED }
  }
  let outcome: ShrinkOutcome
  try {
    outcome = await shrinkBytes(bytes, item.header, maxWidth, codec)
  } catch {
    return { name: item.name, status: 'damaged', reason: DAMAGED }
  }
  if (outcome.status === 'unchanged') return { name: item.name, status: 'unchanged' }
  if (outcome.status === 'skipped') {
    const damaged = outcome.reason === DAMAGED
    return { name: item.name, status: damaged ? 'damaged' : 'skipped', reason: outcome.reason }
  }
  let back: Uint8Array
  try {
    back = await io.replace(item, outcome.bytes)
  } catch {
    return { name: item.name, status: 'not-saved', reason: "The new picture couldn't be saved. The original is still there." }
  }
  const check = await codec.decodeSize(back)
  if (!check || check.width !== outcome.width || check.height !== outcome.height || !sameBytes(back, outcome.bytes)) {
    await io.restore(item).catch(() => {})
    return { name: item.name, status: 'restored', reason: "The saved picture didn't read back correctly, so the original was put back." }
  }
  return { name: item.name, status: 'shrunk', before: item.size, after: outcome.bytes.length, width: outcome.width, height: outcome.height }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// ---- Preview for the person ----

export interface PreviewDeps {
  codec: PictureCodec
  /** Free bytes on the games folder's disk, or null when unknown. */
  freeSpace(root: string): Promise<number | null>
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

/** How many samples are measured for the estimate. More is slower, and the estimate is only an estimate. */
export const ESTIMATE_SAMPLES = 8

export interface ArtPreview {
  width: WidthChoice
  found: number
  totalBytes: number
  shrinkCount: number
  shrinkBytes: number
  unchangedCount: number
  skipped: Skipped[]
  /** An estimate of the total after shrinking, from `samples` measured pictures. Null when none could be measured. */
  estimateAfterBytes: number | null
  samples: number
  /** Bytes needed on the card for undo copies plus the new pictures (an upper bound). */
  neededBytes: number
  freeBytes: number | null
  enoughSpace: boolean | null
  notes: string[]
}

export type PreviewResult = { ok: true; preview: ArtPreview } | { ok: false; reason: string }

/**
 * What would happen, without changing anything. Refused for a drive that isn't a handheld card (see checkDrive).
 * Reads headers and measures a few sample pictures; never writes.
 */
export async function previewArt(drive: Drive, maxWidth: WidthChoice, deps: PreviewDeps): Promise<PreviewResult> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { ok: false, reason: safety.reason }
  const partition = gamesPartitions(drive)[0]
  if (!partition?.mountPath) return { ok: false, reason: 'No games folder was found on this card.' }
  const root = partition.mountPath

  const found = await findArtPictures(root)
  const plan = await planArt(found.pictures, maxWidth, { signal: deps.signal, onProgress: deps.onProgress })
  if (deps.signal?.aborted) return { ok: false, reason: 'Stopped.' }
  const candidateBytes = plan.candidates.reduce((sum, c) => sum + c.size, 0)

  const samples: Sample[] = []
  for (const candidate of sampleEvenly(plan.candidates, ESTIMATE_SAMPLES)) {
    if (deps.signal?.aborted) break
    try {
      const bytes = new Uint8Array(await readFile(candidate.path))
      const out = await shrinkBytes(bytes, candidate.header, maxWidth, deps.codec)
      if (out.status === 'shrunk') samples.push({ before: bytes.length, after: out.bytes.length })
    } catch {
      // A sample that can't be measured is left out of the estimate.
    }
  }
  if (deps.signal?.aborted) return { ok: false, reason: 'Stopped.' }

  const estimate = estimateAfter(samples, candidateBytes)
  const neededBytes = 2 * candidateBytes + (estimate ?? candidateBytes)
  const freeBytes = await deps.freeSpace(root).catch(() => null)
  const notes = [...found.notes]
  if (plan.candidates.length > 0 && freeBytes === null) notes.push("Free space on the card couldn't be read, so the space check was skipped.")

  return {
    ok: true,
    preview: {
      width: maxWidth,
      found: plan.found,
      totalBytes: plan.totalBytes,
      shrinkCount: plan.candidates.length,
      shrinkBytes: candidateBytes,
      unchangedCount: plan.unchanged,
      skipped: plan.skipped,
      estimateAfterBytes: estimate,
      samples: samples.length,
      neededBytes,
      freeBytes,
      enoughSpace: freeBytes === null ? null : freeBytes >= neededBytes,
      notes
    }
  }
}
