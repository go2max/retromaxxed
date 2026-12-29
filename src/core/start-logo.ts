/*
 * The start-up picture: logo.bmp on the card's BOOT partition (issue #38). The picture the person chooses is made the
 * same shape as the card's own logo.bmp (width, height, 24 or 32 bit, row order), then written by the start-up writer
 * (applyBootFiles), which copies the old file first so History can put it back.
 *
 * This file holds the BMP reading and writing, the turning and placing, the card reading, and the plan and apply.
 * The picture itself is decoded and scaled in the main process (one resize, the same one as personal photos).
 *
 * What this cannot tell: whether the handheld shows the picture upright or sideways, or at half width. The "as it will
 * be seen" preview uses the turn the person chose. It is their guess, never a fact the app knows.
 */
import { createHash, randomBytes } from 'node:crypto'
import { lstat, readdir, readFile, statfs } from 'node:fs/promises'
import { applyBootFiles, bootPartitions, ROOM_MARGIN_BYTES } from './changes'
import { checkDrive } from './safety'
import { fingerprintOf } from './save-vault'
import { onBlackScreen, orientPixels, placement, type Canvas, type FitMode } from './personal-photos'
import type { ApplyOutcome, BackupProgress, ChangeFailure, Drive } from './types'

export const LOGO_NAME = 'logo.bmp'
/** The usual size on the handheld screens this app knows of. Used only when the person asks for a guess. */
export const GUESS_SHAPE: LogoShape = { width: 640, height: 480, bpp: 24, topDown: false }
/** Largest logo file read or written, and the largest picture size allowed. Keeps the copies small. */
export const MAX_LOGO_BYTES = 8 * 1024 * 1024
const MAX_SIDE = 2048
const MAX_PIXELS = 1_100_000
const HEADER_BYTES = 54
const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000

export type Turn = 0 | 90 | 180 | 270
export type LogoFit = FitMode

export interface LogoShape {
  width: number
  height: number
  bpp: 24 | 32
  /** True when the rows are stored top first (a negative height in the file). False for the usual bottom-first order. */
  topDown: boolean
}

export type LogoReading = { ok: true; shape: LogoShape } | { ok: false; reason: string }

/** Canvas of BGRA bytes, rows top first. */
export interface Pixels {
  px: Uint8Array
  width: number
  height: number
}

/**
 * Reads a BMP's header and checks the file holds the whole picture. Accepts only the plain shape this app writes: a
 * 40-byte info header, no compression, 1 plane, 24 or 32 bits, and pixel data right after the 54-byte header.
 * Everything else is refused with a plain reason. Only the first bytes and the size are used.
 */
export function readLogoHeader(bytes: Uint8Array): LogoReading {
  if (bytes.length < HEADER_BYTES || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return { ok: false, reason: "isn't a BMP picture" }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const offset = view.getUint32(10, true)
  const infoSize = view.getUint32(14, true)
  if (infoSize !== 40) return { ok: false, reason: 'uses a header type this app does not read' }
  const width = view.getInt32(18, true)
  const rawHeight = view.getInt32(22, true)
  const planes = view.getUint16(26, true)
  const bpp = view.getUint16(28, true)
  const compression = view.getUint32(30, true)
  if (planes !== 1) return { ok: false, reason: 'has a damaged header' }
  if (compression !== 0) return { ok: false, reason: 'is compressed or uses colour masks, so its shape cannot be copied' }
  if (bpp !== 24 && bpp !== 32) return { ok: false, reason: `is ${bpp} bit; only 24 and 32 bit pictures can be used` }
  if (offset !== HEADER_BYTES) return { ok: false, reason: 'has extra data before the picture, so it cannot be copied' }
  const height = Math.abs(rawHeight)
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    return { ok: false, reason: 'has a size this app will not use' }
  }
  const need = HEADER_BYTES + rowBytes(width, bpp) * height
  if (bytes.length < need) return { ok: false, reason: 'is cut short: the picture data is incomplete' }
  return { ok: true, shape: { width, height, bpp, topDown: rawHeight < 0 } }
}

/** Bytes in one row, padded to a multiple of 4. */
export function rowBytes(width: number, bpp: number): number {
  return Math.floor((bpp * width + 31) / 32) * 4
}

/** The file for a canvas, with the same shape as `shape`: same size, depth and row order. Padding bytes are zero. */
export function encodeLogo(shape: LogoShape, canvas: Uint8Array): Uint8Array {
  const { width, height, bpp } = shape
  if (canvas.length !== width * height * 4) throw new Error('canvas size does not match the shape')
  const row = rowBytes(width, bpp)
  const out = new Uint8Array(HEADER_BYTES + row * height)
  const view = new DataView(out.buffer)
  out[0] = 0x42
  out[1] = 0x4d
  view.setUint32(2, out.length, true)
  view.setUint32(10, HEADER_BYTES, true)
  view.setUint32(14, 40, true)
  view.setInt32(18, width, true)
  view.setInt32(22, shape.topDown ? -height : height, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, bpp, true)
  view.setUint32(30, 0, true)
  view.setUint32(34, row * height, true)
  view.setInt32(38, 2835, true)
  view.setInt32(42, 2835, true)
  for (let stored = 0; stored < height; stored++) {
    const y = shape.topDown ? stored : height - 1 - stored
    const start = HEADER_BYTES + stored * row
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4
      const to = start + x * (bpp / 8)
      out[to] = canvas[from]!
      out[to + 1] = canvas[from + 1]!
      out[to + 2] = canvas[from + 2]!
      if (bpp === 32) out[to + 3] = 0
    }
  }
  return out
}

/** The canvas of a logo file, rows top first, fully opaque. The file must have passed readLogoHeader. */
export function decodeLogo(bytes: Uint8Array, shape: LogoShape): Uint8Array {
  const { width, height, bpp } = shape
  const row = rowBytes(width, bpp)
  const px = new Uint8Array(width * height * 4)
  for (let stored = 0; stored < height; stored++) {
    const y = shape.topDown ? stored : height - 1 - stored
    const start = HEADER_BYTES + stored * row
    for (let x = 0; x < width; x++) {
      const from = start + x * (bpp / 8)
      const to = (y * width + x) * 4
      px[to] = bytes[from]!
      px[to + 1] = bytes[from + 1]!
      px[to + 2] = bytes[from + 2]!
      px[to + 3] = 255
    }
  }
  return px
}

/** The two choices the window may send for the turn, and the fit. Anything else is refused. */
export function parseTurn(raw: unknown): Turn | null {
  return raw === 0 || raw === 90 || raw === 180 || raw === 270 ? raw : null
}

export function parseFit(raw: unknown): LogoFit | null {
  return raw === 'fit' || raw === 'fill' ? raw : null
}

/** The EXIF orientation that turns a picture clockwise by `turn`. Reusing orientPixels keeps one set of turns. */
const TURN_ORIENTATION: Record<Turn, number> = { 0: 1, 90: 6, 180: 3, 270: 8 }

/** Turns pixels clockwise by a quarter-turn step. Returns a new buffer. */
export function turnPixels(pixels: Pixels, turn: Turn): Pixels {
  if (turn === 0) return { px: pixels.px.slice(), width: pixels.width, height: pixels.height }
  return orientPixels(pixels.px, pixels.width, pixels.height, TURN_ORIENTATION[turn])
}

/** The size the picture is shown at when the handheld turns the stored file by `seenTurn`: swapped for 90 and 270. */
export function shownSize(shape: LogoShape, seenTurn: Turn): Canvas {
  return seenTurn === 90 || seenTurn === 270 ? { width: shape.height, height: shape.width } : { width: shape.width, height: shape.height }
}

/** Where a picture of this size goes on the shown picture (fit leaves black bars, fill crops the edges). */
export function logoPlacement(srcWidth: number, srcHeight: number, mode: LogoFit, shape: LogoShape, seenTurn: Turn) {
  return placement(srcWidth, srcHeight, mode, shownSize(shape, seenTurn))
}

/**
 * Makes the stored canvas from an upright picture already scaled to its place. The picture is set on black at its
 * place in the shown size, then turned the other way by `seenTurn`, so the handheld turning the file by that much shows
 * it upright. Returns the stored canvas (the shape's size) and the shown picture (for the "as it will be seen" preview).
 */
export function renderLogo(
  scaled: Pixels,
  place: { width: number; height: number; x: number; y: number },
  shape: LogoShape,
  seenTurn: Turn
): { stored: Pixels; seen: Pixels } {
  const shown = shownSize(shape, seenTurn)
  const screen: Pixels = { px: onBlackScreen(scaled.px, place, shown), width: shown.width, height: shown.height }
  const stored = turnPixels(screen, ((360 - seenTurn) % 360) as Turn)
  const seen = turnPixels(stored, seenTurn)
  return { stored, seen }
}

/** A card path, built with "/" on every computer (never path.join). */
function cardPath(mount: string, name: string): string {
  return `${mount}/${name}`
}

export type LogoStatus =
  | { state: 'no-boot' }
  | { state: 'unreadable'; reason: string }
  | { state: 'refused'; reason: string; bmpsFolder: boolean }
  | { state: 'missing'; bmpsFolder: boolean; freeBytes: number | null }
  | {
      state: 'found'
      name: string
      shape: LogoShape
      bytes: number
      sha256: string
      bmpsFolder: boolean
      freeBytes: number | null
      pixels: Pixels
    }

/** Free bytes on the start-up partition, or null when it can't be told. */
async function freeOn(mount: string): Promise<number | null> {
  try {
    const info = await statfs(mount)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return null
  }
}

/** Reads the card's BOOT folder: its logo.bmp, whether a BMPs folder exists, and the free space. Only reads. */
export async function readStartLogo(drive: Drive): Promise<LogoStatus> {
  if (!checkDrive(drive).ok) return { state: 'unreadable', reason: "The card's start-up partition couldn't be checked, so nothing was changed." }
  const boots = bootPartitions(drive)
  if (boots.length !== 1) return { state: 'no-boot' }
  const mount = boots[0]!.mountPath!
  let entries: { name: string; isFile: boolean; isLink: boolean; isDir: boolean; size: number }[]
  try {
    entries = []
    for (const d of await readdir(mount, { withFileTypes: true })) {
      const info = await lstat(cardPath(mount, d.name))
      entries.push({ name: d.name, isFile: info.isFile(), isLink: info.isSymbolicLink(), isDir: info.isDirectory(), size: info.size })
    }
  } catch {
    return { state: 'unreadable', reason: "The card's start-up partition couldn't be read, so nothing was changed." }
  }
  // A BMPs folder holds pictures the handheld can use instead of logo.bmp. Its presence is reported, never acted on.
  const bmpsFolder = entries.some((e) => e.isDir && /^bmps$/i.test(e.name))
  const freeBytes = await freeOn(mount)
  const logos = entries.filter((e) => e.name.toLowerCase() === LOGO_NAME)
  if (logos.length > 1) return { state: 'refused', reason: 'The card has two logo files with this name, so nothing was changed.', bmpsFolder }
  if (logos.length === 0) return { state: 'missing', bmpsFolder, freeBytes }
  const logo = logos[0]!
  if (!logo.isFile || logo.isLink) return { state: 'refused', reason: "The card's logo.bmp is a folder or a link, so nothing was changed.", bmpsFolder }
  if (logo.size > MAX_LOGO_BYTES) return { state: 'refused', reason: "The card's logo.bmp is too big to be a start-up logo, so nothing was changed.", bmpsFolder }
  let bytes: Buffer
  try {
    bytes = await readFile(cardPath(mount, logo.name))
  } catch {
    return { state: 'unreadable', reason: "The card's logo.bmp couldn't be read, so nothing was changed." }
  }
  const reading = readLogoHeader(bytes)
  if (!reading.ok) return { state: 'refused', reason: `The card's logo.bmp ${reading.reason}, so nothing was changed.`, bmpsFolder }
  const shape = reading.shape
  return {
    state: 'found',
    name: logo.name,
    shape,
    bytes: bytes.length,
    sha256: sha256(bytes),
    bmpsFolder,
    freeBytes,
    pixels: { px: decodeLogo(bytes, shape), width: shape.width, height: shape.height }
  }
}

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export interface LogoPlanView {
  /** Empty when nothing can be changed. */
  planId: string
  /** Set when nothing can be changed. Plain sentence. */
  blocked: string | null
  name: string
  guessed: boolean
  shape: LogoShape | null
  /** Bytes the new file takes. */
  bytes: number
  /** Bytes the card needs free for the change: the new file, the old one (kept for Undo), and a margin. */
  neededBytes: number
  freeBytes: number | null
  bmpsFolder: boolean
  notes: string[]
}

interface StoredLogoPlan {
  cardId: string
  name: string
  sha256: string
  data: Uint8Array
  previousSha: string | null
  createdMs: number
}

const plans = new Map<string, StoredLogoPlan>()

function remember(plan: StoredLogoPlan): string {
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  const now = Date.now()
  for (const [key, value] of plans) if (now - value.createdMs > PLAN_MAX_AGE_MS) plans.delete(key)
  while (plans.size > PLAN_LIMIT) plans.delete(plans.keys().next().value!)
  return id
}

const BMPS_NOTE =
  'The card has a BMPs folder. Pictures there may be shown instead of logo.bmp, so the new picture may not be the one that appears.'
const GUESS_NOTE =
  'There is no logo.bmp on this card, so this size is a guess (640 by 480, 24 bit, bottom first). Check it on the handheld.'

/**
 * Makes the file to write and says what it would do. Writes nothing. `stored` is the canvas from renderLogo.
 * Refuses when the card has no logo.bmp and the person did not ask for a guess, or when the shape differs from the
 * card's own file. `freeBytes` may be given by a test; otherwise the card is asked.
 */
export async function planStartLogo(
  drive: Drive,
  input: { stored: Pixels; guessed: boolean },
  options: { freeBytes?: number | null } = {}
): Promise<LogoPlanView> {
  const empty = (blocked: string, extra: Partial<LogoPlanView> = {}): LogoPlanView => ({
    planId: '',
    blocked,
    name: LOGO_NAME,
    guessed: input.guessed,
    shape: null,
    bytes: 0,
    neededBytes: 0,
    freeBytes: null,
    bmpsFolder: false,
    notes: [],
    ...extra
  })
  const cardId = fingerprintOf(drive)
  if (cardId === null) return empty("The card's identity couldn't be read, so nothing was changed.")
  const status = await readStartLogo(drive)
  if (status.state === 'no-boot') return empty('This card has no single BOOT partition, so nothing was changed.')
  if (status.state === 'unreadable') return empty(status.reason)
  if (status.state === 'refused') return empty(status.reason, { bmpsFolder: status.bmpsFolder })

  let shape: LogoShape
  let name: string
  let previousSha: string | null
  let current: number
  const notes: string[] = []
  if (status.state === 'missing') {
    if (!input.guessed) return empty('There is no logo.bmp on this card. Nothing was changed unless you choose a guess.', { bmpsFolder: status.bmpsFolder })
    shape = GUESS_SHAPE
    name = LOGO_NAME
    previousSha = null
    current = 0
    notes.push(GUESS_NOTE)
    if (status.bmpsFolder) notes.push(BMPS_NOTE)
    if (input.stored.width !== shape.width || input.stored.height !== shape.height) return empty('The picture was made for another size. Choose again.')
  } else {
    if (input.guessed) return empty('This card has a logo.bmp, so there is nothing to guess. Choose again.', { bmpsFolder: status.bmpsFolder })
    shape = status.shape
    name = status.name
    previousSha = status.sha256
    current = status.bytes
    if (status.bmpsFolder) notes.push(BMPS_NOTE)
    if (input.stored.width !== shape.width || input.stored.height !== shape.height) return empty('The picture was made for another size. Choose again.', { bmpsFolder: status.bmpsFolder })
  }

  const data = encodeLogo(shape, input.stored.px)
  // The new file, the old one (kept for Undo) and a margin: the same room the start-up writer asks for.
  const neededBytes = data.length + current + ROOM_MARGIN_BYTES
  const freeBytes = options.freeBytes !== undefined ? options.freeBytes : status.freeBytes
  const bmpsFolder = status.bmpsFolder
  if (freeBytes !== null && freeBytes < neededBytes) {
    return empty(
      `The start-up partition has ${mb(freeBytes)} free, and the new picture needs ${mb(neededBytes)}. Nothing was changed. Free some space on the card and try again.`,
      { shape, bmpsFolder, freeBytes, neededBytes }
    )
  }
  if (freeBytes === null) notes.push("Couldn't tell how much space the start-up partition has. The write checks it again.")

  const planId = remember({ cardId, name, sha256: sha256(data), data, previousSha, createdMs: Date.now() })
  return {
    planId,
    blocked: null,
    name,
    guessed: input.guessed,
    shape,
    bytes: data.length,
    neededBytes,
    freeBytes,
    bmpsFolder,
    notes
  }
}

export type StartLogoOutcome =
  | { status: 'done'; changeId: string | null; changed: boolean }
  | { status: 'interrupted'; changeId: string; reason: ChangeFailure }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; reason: ChangeFailure }

/**
 * Writes the planned logo.bmp as one undoable change. The card's file must still be what the preview saw. The start-up
 * writer copies the old file first, writes by a temporary name, reads back and compares. One Undo in History puts the
 * old file back exactly (or removes the new file when there was none).
 */
export async function applyStartLogo(
  drive: Drive,
  planId: string,
  onProgress: (progress: BackupProgress) => void = () => {},
  signal?: AbortSignal
): Promise<StartLogoOutcome> {
  const stored = plans.get(planId)
  plans.delete(planId)
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return { status: 'failed', reason: 'changed-since-preview' }
  const status = await readStartLogo(drive)
  if (status.state === 'no-boot') return { status: 'failed', reason: 'other' }
  if (status.state === 'unreadable' || status.state === 'refused') return { status: 'refused', reason: status.reason }
  const nowSha = status.state === 'found' ? status.sha256 : null
  if (nowSha !== stored.previousSha) return { status: 'failed', reason: 'changed-since-preview' }
  if (nowSha === stored.sha256) return { status: 'done', changeId: null, changed: false }
  const name = status.state === 'found' ? status.name : stored.name
  const outcome: ApplyOutcome = await applyBootFiles(
    drive,
    [{ path: name, sha256: stored.sha256, data: Buffer.from(stored.data) }],
    'Change the start-up picture (logo.bmp)',
    onProgress,
    signal
  )
  if (outcome.status === 'done') return { status: 'done', changeId: outcome.changeId ?? null, changed: true }
  if (outcome.status === 'interrupted') return { status: 'interrupted', changeId: outcome.changeId, reason: outcome.reason }
  return { status: 'failed', reason: outcome.reason }
}

function mb(bytes: number): string {
  return `${Math.max(0.1, Math.round((bytes / (1024 * 1024)) * 10) / 10).toLocaleString()} MB`
}
