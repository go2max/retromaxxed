import { readdir, lstat } from 'node:fs/promises'
import { checkDrive } from './safety'
import { freeBytesOf } from './archives'
import { gamesPartitions } from './scan'
import type { Drive, SystemFamily } from './types'

/*
 * Personal photos for the handheld: the owner's own pictures, made small enough for the screen and copied to the
 * `photos` folder on the games partition. This file reads only and does the pixel and header work. The conversion
 * itself (decode, resize, encode) runs in src/main/tools/personal-photos.ts, which always writes a fresh picture, so
 * camera and location data in the original never reaches the copy. Copies go through src/core/changes.ts.
 */

export const PHOTO_FOLDER = 'photos'
/** Copies this app makes start with this, so the list and removal never touch other files in the folder. */
export const PHOTO_PREFIX = 'rk-photo-'
export const SCREEN_WIDTH = 640
export const SCREEN_HEIGHT = 480
/** Largest file the window may send for one picture. */
export const MAX_SOURCE_BYTES = 40 * 1024 * 1024
/** Refused before decoding when the picture is bigger than this many pixels (about 30 megapixels). */
export const MAX_SOURCE_PIXELS = 30_000_000
/** Refused before decoding when one side is longer than this. */
export const MAX_SIDE = 20_000
/** Pictures in one batch, and total bytes read for one batch. */
export const MAX_PICKED = 50
export const MAX_BATCH_BYTES = 256 * 1024 * 1024
/** Most photos listed. A folder with more is cut short and the list says so. */
export const MAX_LISTED = 2000
/** Space kept free on the card after the copies are written. */
export const SPACE_MARGIN = 16 * 1024 * 1024

export type FitMode = 'fit' | 'fill'

export interface PictureHeader {
  type: 'jpeg' | 'png'
  width: number
  height: number
  /** EXIF orientation 1 to 8. 1 when there is none or it is not understood. */
  orientation: number
}

/**
 * Reads a picture's size and EXIF orientation from its first bytes, without decoding it. Null when the bytes are
 * not a JPEG or PNG that could be read. A picture with a size over the limits gets a plain reason in `refused`.
 */
export function readPictureHeader(bytes: Uint8Array): PictureHeader | { refused: string } | null {
  let header: { type: 'jpeg' | 'png'; width: number; height: number; orientation: number } | null
  if (isJpeg(bytes)) header = readJpegHeader(bytes)
  else if (isPng(bytes)) header = readPngHeader(bytes)
  else return null
  if (header === null) return null
  const refused = sizeRefusal(header.width, header.height)
  if (refused !== null) return { refused }
  return header
}

function isJpeg(b: Uint8Array): boolean {
  return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
}

function isPng(b: Uint8Array): boolean {
  return b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
}

/** Why a picture of this size is refused, in plain words, or null when it may be decoded. */
export function sizeRefusal(width: number, height: number): string | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return 'has no picture in it'
  if (width > MAX_SIDE || height > MAX_SIDE) return 'is too large to use'
  if (width * height > MAX_SOURCE_PIXELS) return 'is too large to use'
  return null
}

function readJpegHeader(b: Uint8Array): { type: 'jpeg'; width: number; height: number; orientation: number } | null {
  let orientation = 1
  let width = 0
  let height = 0
  let sawFrame = false
  let i = 2
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]!
    if (marker === 0xff) {
      i += 1
      continue
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    if (marker === 0xda) break
    const len = (b[i + 2]! << 8) | b[i + 3]!
    if (len < 2 || i + 2 + len > b.length) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof && !sawFrame) {
      if (len < 8) return null
      sawFrame = true
      height = (b[i + 5]! << 8) | b[i + 6]!
      width = (b[i + 7]! << 8) | b[i + 8]!
    }
    if (marker === 0xe1 && len > 8 && startsWith(b, i + 4, 'Exif\0\0')) {
      orientation = tiffOrientation(b, i + 10, i + 2 + len)
    }
    i += 2 + len
  }
  if (!sawFrame) return null
  return { type: 'jpeg', width, height, orientation }
}

function readPngHeader(b: Uint8Array): { type: 'png'; width: number; height: number; orientation: number } | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (startsWith(b, 12, 'IHDR') === false) return null
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  let orientation = 1
  let i = 8
  while (i + 12 <= b.length) {
    const len = view.getUint32(i)
    const type = String.fromCharCode(b[i + 4]!, b[i + 5]!, b[i + 6]!, b[i + 7]!)
    if (type === 'IEND') break
    if (type === 'eXIf' && i + 8 + len <= b.length) orientation = tiffOrientation(b, i + 8, i + 8 + len)
    i += 12 + len
  }
  return { type: 'png', width, height, orientation }
}

function startsWith(b: Uint8Array, at: number, text: string): boolean {
  for (let k = 0; k < text.length; k++) if (b[at + k] !== text.charCodeAt(k)) return false
  return true
}

/** The orientation tag (0x0112) in the first image directory of a TIFF block. 1 when missing or out of range. */
export function tiffOrientation(b: Uint8Array, start: number, end: number): number {
  if (start + 8 > end || end > b.length) return 1
  const little = b[start] === 0x49 && b[start + 1] === 0x49
  const big = b[start] === 0x4d && b[start + 1] === 0x4d
  if (!little && !big) return 1
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const u16 = (at: number) => view.getUint16(at, little)
  const u32 = (at: number) => view.getUint32(at, little)
  const ifd = start + u32(start + 4)
  if (ifd + 2 > end) return 1
  const count = u16(ifd)
  for (let n = 0; n < count; n++) {
    const entry = ifd + 2 + n * 12
    if (entry + 12 > end) return 1
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8)
      return value >= 1 && value <= 8 ? value : 1
    }
  }
  return 1
}

/** The size of a picture after its orientation is applied. Orientations 5 to 8 swap width and height. */
export function orientedSize(width: number, height: number, orientation: number): { width: number; height: number } {
  return orientation >= 5 ? { width: height, height: width } : { width, height }
}

/**
 * Turns a picture upright. `px` is BGRA, row by row, as Electron's bitmaps are. Returns a new buffer. The mapping
 * follows the EXIF orientation table: for each output pixel, the source pixel it comes from.
 */
export function orientPixels(
  px: Uint8Array,
  width: number,
  height: number,
  orientation: number
): { px: Uint8Array; width: number; height: number } {
  const out = orientedSize(width, height, orientation)
  const dst = new Uint8Array(out.width * out.height * 4)
  if (orientation === 1 || orientation < 1 || orientation > 8) {
    dst.set(px.subarray(0, dst.length))
    return { px: dst, width, height }
  }
  for (let dy = 0; dy < out.height; dy++) {
    for (let dx = 0; dx < out.width; dx++) {
      let sx: number
      let sy: number
      switch (orientation) {
        case 2:
          sx = width - 1 - dx
          sy = dy
          break
        case 3:
          sx = width - 1 - dx
          sy = height - 1 - dy
          break
        case 4:
          sx = dx
          sy = height - 1 - dy
          break
        case 5:
          sx = dy
          sy = dx
          break
        case 6:
          sx = dy
          sy = height - 1 - dx
          break
        case 7:
          sx = width - 1 - dy
          sy = height - 1 - dx
          break
        default:
          sx = width - 1 - dy
          sy = dx
      }
      const from = (sy * width + sx) * 4
      const to = (dy * out.width + dx) * 4
      dst[to] = px[from]!
      dst[to + 1] = px[from + 1]!
      dst[to + 2] = px[from + 2]!
      dst[to + 3] = px[from + 3]!
    }
  }
  return { px: dst, width: out.width, height: out.height }
}

/** Where a picture of this size goes on the screen. x and y may be negative when the picture is cropped (fill). */
export function placement(
  srcWidth: number,
  srcHeight: number,
  mode: FitMode,
  canvas: Canvas = { width: SCREEN_WIDTH, height: SCREEN_HEIGHT }
): { width: number; height: number; x: number; y: number } {
  const scale = mode === 'fill' ? Math.max(canvas.width / srcWidth, canvas.height / srcHeight) : Math.min(canvas.width / srcWidth, canvas.height / srcHeight)
  const width = Math.max(1, Math.round(srcWidth * scale))
  const height = Math.max(1, Math.round(srcHeight * scale))
  return {
    width,
    height,
    x: Math.floor((canvas.width - width) / 2),
    y: Math.floor((canvas.height - height) / 2)
  }
}

/** A picture's size in pixels. Used for the screen and for the start-up logo, which can be another size. */
export interface Canvas {
  width: number
  height: number
}

/**
 * A screen-sized BGRA picture: `px` (already scaled to `place.width` by `place.height`) set at its place on black.
 * Transparent pixels turn black, because the copy is a JPG. Parts that fall off the screen are cut.
 */
export function onBlackScreen(
  px: Uint8Array,
  place: { width: number; height: number; x: number; y: number },
  canvas: Canvas = { width: SCREEN_WIDTH, height: SCREEN_HEIGHT }
): Uint8Array {
  const out = new Uint8Array(canvas.width * canvas.height * 4)
  for (let i = 3; i < out.length; i += 4) out[i] = 255
  for (let sy = 0; sy < place.height; sy++) {
    const dy = sy + place.y
    if (dy < 0 || dy >= canvas.height) continue
    for (let sx = 0; sx < place.width; sx++) {
      const dx = sx + place.x
      if (dx < 0 || dx >= canvas.width) continue
      const from = (sy * place.width + sx) * 4
      const to = (dy * canvas.width + dx) * 4
      const a = px[from + 3]!
      out[to] = Math.round((px[from]! * a) / 255)
      out[to + 1] = Math.round((px[from + 1]! * a) / 255)
      out[to + 2] = Math.round((px[from + 2]! * a) / 255)
    }
  }
  return out
}

/**
 * True when the bytes still carry camera or location data: an EXIF, XMP or other text block, or a GPS tag name.
 * Used to check the copies. A fresh JPG or PNG from the conversion has none.
 */
export function carriesPrivateData(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes).toString('latin1')
  return /Exif\0\0|GPS|ns\.adobe\.com\/xap|eXIf|tEXt|iTXt|zTXt|\xff\xe1|\xff\xed/.test(text)
}

/** The card path of one copy, with "/" separators. `number` starts at 1. */
export function photoCardPath(number: number): string {
  return `${PHOTO_FOLDER}/${PHOTO_PREFIX}${String(number).padStart(3, '0')}.jpg`
}

const OWN_NAME = /^rk-photo-(\d{3,})\.jpg$/i

/** The number after the highest copy this app already made, so nothing is ever overwritten. */
export function nextPhotoNumber(names: string[]): number {
  let highest = 0
  for (const name of names) {
    const m = OWN_NAME.exec(name)
    if (m) highest = Math.max(highest, Number(m[1]))
  }
  return highest + 1
}

/**
 * What to tell the owner about seeing the copies on the handheld. No steps are checked on a real handheld yet for any
 * system, so `steps` is empty and the text says so. Add steps here only after they were tried on that system's card,
 * and name where they came from in the work log.
 */
export interface PhotoViewingNote {
  family: SystemFamily
  /** Where the copies are, on the games partition. */
  folder: string
  /** Plain sentences that say what is known and what is not. */
  lines: string[]
  /** Numbered steps, only for systems where they were checked. Empty for now. */
  steps: string[]
}

export function photoViewingNote(family: SystemFamily): PhotoViewingNote {
  const folder = `${PHOTO_FOLDER}/`
  const system =
    family === 'arkos-family'
      ? 'This card holds an ArkOS-family system. We have no checked steps for viewing photos on it yet.'
      : family === 'emuelec-family'
        ? 'This card holds an EmuELEC-type system. We have no checked steps for viewing photos on it yet.'
        : 'We could not tell which system this card holds, so there are no steps for viewing photos.'
  return {
    family,
    folder,
    lines: [
      `The copies are in the ${folder} folder on the games partition.`,
      system,
      'Nothing here sets a slideshow. An image viewer, such as RetroArch\'s, may open the copies; that is not checked on a real handheld.'
    ],
    steps: []
  }
}

export interface PhotoListing {
  /** ok: read. no-folder: there is no photos folder yet. unreadable: it couldn't be read. refused: the card is not allowed. */
  state: 'ok' | 'no-folder' | 'unreadable' | 'refused'
  photos: { name: string; bytes: number }[]
  /** Files in the folder this app did not make. They are never listed for removal. */
  otherFiles: number
  cut: boolean
  message: string | null
  /** What to tell the owner about viewing the copies. Set by the window's list action. */
  viewing?: PhotoViewingNote
}

/** The games partition's folder, or a plain reason there isn't exactly one. */
export function gamesRootFor(drive: Drive): { root: string } | { refused: string } {
  const safety = checkDrive(drive)
  if (!safety.ok) return { refused: safety.reason }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) {
    return { refused: "The games partition couldn't be found, or the card has more than one. Nothing was read." }
  }
  return { root: partitions[0]!.mountPath! }
}

/** Lists the copies this app made. Only reads. A folder that can't be read says so; it is never shown as empty. */
export async function listPhotos(drive: Drive): Promise<PhotoListing> {
  const empty = { photos: [], otherFiles: 0, cut: false }
  const found = gamesRootFor(drive)
  if ('refused' in found) return { ...empty, state: 'refused', message: found.refused }
  const dir = `${found.root}/${PHOTO_FOLDER}`
  let info
  try {
    info = await lstat(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ...empty, state: 'no-folder', message: 'There is no photos folder on the games partition yet. Copying pictures creates it.' }
    }
    return { ...empty, state: 'unreadable', message: "The photos folder couldn't be read. Nothing is shown as missing." }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return { ...empty, state: 'unreadable', message: 'The photos folder is not a plain folder, so it is not read.' }
  }
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return { ...empty, state: 'unreadable', message: "The photos folder couldn't be read. Nothing is shown as missing." }
  }
  const photos: { name: string; bytes: number }[] = []
  let otherFiles = 0
  let cut = false
  for (const name of names) {
    if (!OWN_NAME.test(name)) {
      otherFiles += 1
      continue
    }
    if (photos.length >= MAX_LISTED) {
      cut = true
      break
    }
    try {
      const st = await lstat(`${dir}/${name}`)
      if (!st.isFile()) {
        otherFiles += 1
        continue
      }
      photos.push({ name, bytes: st.size })
    } catch {
      otherFiles += 1
    }
  }
  photos.sort((a, b) => a.name.localeCompare(b.name))
  return { state: 'ok', photos, otherFiles, cut, message: null }
}

/** Names already in the photos folder, for numbering. Null when the folder can't be read. */
export async function existingPhotoNames(drive: Drive): Promise<string[] | null> {
  const found = gamesRootFor(drive)
  if ('refused' in found) return null
  try {
    return await readdir(`${found.root}/${PHOTO_FOLDER}`)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

/** Free bytes on the games partition, or null when they can't be read. */
export async function freeOnGames(drive: Drive): Promise<number | null> {
  const found = gamesRootFor(drive)
  if ('refused' in found) return null
  return freeBytesOf(found.root)
}

/** Space the copies need, with a margin kept free. */
export function spaceNeeded(bytes: number): number {
  return bytes + SPACE_MARGIN
}
