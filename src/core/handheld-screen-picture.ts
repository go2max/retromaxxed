import { makePng } from './sample'

/**
 * Turns one frame of the handheld's screen into a PNG, as the screen shows it.
 * Pure: no ssh, no files. The handheld side is not built yet (see docs/maintainers/work-log/358-screen-picture.md).
 */

export type ScreenFormat = 'rgb565' | 'xrgb8888'
/** Clockwise quarter turns the screen shows the frame at, as the handheld's own rotation setting gives them. */
export type Turn = 0 | 90 | 180 | 270

export interface FrameSpec {
  /** Pixels across and down, as the frame is stored (before any turn). */
  width: number
  height: number
  format: ScreenFormat
  /** Bytes from the start of one row to the start of the next. Can be more than width times bytes per pixel. */
  stride: number
  turn: Turn
}

export const FRAME_LIMITS = {
  maxSide: 1920,
  maxStride: 8192,
  /** About a 1920 by 1080 frame at 4 bytes a pixel. Anything bigger is not a handheld screen. */
  maxBytes: 8_400_000
} as const

const BYTES_PER_PIXEL: Record<ScreenFormat, number> = { rgb565: 2, xrgb8888: 4 }
const TURNS: readonly number[] = [0, 90, 180, 270]

export type SpecResult = { ok: true; bytes: number } | { ok: false; reason: string }

/** Checks the numbers before any byte is read. Refuses, with one sentence, anything that does not fit. */
export function checkFrameSpec(spec: FrameSpec): SpecResult {
  const { width, height, format, stride, turn } = spec
  const whole = (n: number) => Number.isSafeInteger(n)
  if (!whole(width) || !whole(height) || width < 1 || height < 1 || width > FRAME_LIMITS.maxSide || height > FRAME_LIMITS.maxSide) {
    return { ok: false, reason: 'The screen size is not a sensible size, so nothing was read.' }
  }
  if (!Object.prototype.hasOwnProperty.call(BYTES_PER_PIXEL, format)) {
    return { ok: false, reason: 'Only the screen formats RGB565 and XRGB8888 can be read.' }
  }
  const pixel = BYTES_PER_PIXEL[format]
  if (!whole(stride) || stride < width * pixel || stride > FRAME_LIMITS.maxStride || stride % pixel !== 0) {
    return { ok: false, reason: 'The row length does not match the screen size and format, so nothing was read.' }
  }
  if (!TURNS.includes(turn)) {
    return { ok: false, reason: 'The screen turn is not 0, 90, 180 or 270 degrees, so nothing was read.' }
  }
  const bytes = stride * height
  if (bytes > FRAME_LIMITS.maxBytes) {
    return { ok: false, reason: 'The screen is bigger than a handheld screen, so nothing was read.' }
  }
  return { ok: true, bytes }
}

/** Colour of the stored pixel at (x, y), as 8-bit red, green and blue. Assumes the spec was checked. */
function storedPixel(frame: Buffer, spec: FrameSpec, x: number, y: number): [number, number, number] {
  const at = y * spec.stride + x * BYTES_PER_PIXEL[spec.format]
  if (spec.format === 'rgb565') {
    const v = frame[at]! | (frame[at + 1]! << 8)
    const r5 = (v >> 11) & 31
    const g6 = (v >> 5) & 63
    const b5 = v & 31
    return [(r5 << 3) | (r5 >> 2), (g6 << 2) | (g6 >> 4), (b5 << 3) | (b5 >> 2)]
  }
  // XRGB8888 is stored little-endian: blue, green, red, then one unused byte.
  return [frame[at + 2]!, frame[at + 1]!, frame[at]!]
}

/** Where on the stored frame the screen's pixel (x, y) comes from, for a frame shown at @turn clockwise. */
function sourceOf(turn: Turn, width: number, height: number, x: number, y: number): [number, number] {
  switch (turn) {
    case 0:
      return [x, y]
    case 90:
      return [y, height - 1 - x]
    case 180:
      return [width - 1 - x, height - 1 - y]
    case 270:
      return [width - 1 - y, x]
  }
}

export type PictureResult = { ok: true; png: Buffer; width: number; height: number } | { ok: false; reason: string }

/**
 * The frame as the screen shows it, as a PNG. A quarter turn swaps the width and the height.
 * Refuses when the frame is shorter than its size says: a short read is never drawn as a picture.
 */
export function framePicture(frame: Buffer, spec: FrameSpec, options?: { maxSide?: number }): PictureResult {
  const check = checkFrameSpec(spec)
  if (!check.ok) return check
  if (frame.length < check.bytes) {
    return { ok: false, reason: 'The picture from the handheld is shorter than its size says, so it was not drawn.' }
  }
  const sideways = spec.turn === 90 || spec.turn === 270
  const fullWidth = sideways ? spec.height : spec.width
  const fullHeight = sideways ? spec.width : spec.height
  // A smaller picture (the live view) keeps every n-th pixel. Without maxSide the picture is the whole frame.
  const step = options?.maxSide ? Math.max(1, Math.ceil(Math.max(fullWidth, fullHeight) / options.maxSide)) : 1
  const width = Math.ceil(fullWidth / step)
  const height = Math.ceil(fullHeight / step)
  const png = makePng(width, height, (x, y) => {
    const [sx, sy] = sourceOf(spec.turn, spec.width, spec.height, x * step, y * step)
    return storedPixel(frame, spec, sx, sy)
  })
  return { ok: true, png, width, height }
}
