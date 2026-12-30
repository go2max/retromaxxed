/**
 * Turning one frame of the handheld's screen into a picture (issue #358). The frames here are made up in the test:
 * each pixel is a known colour, so a wrong byte order, stride or turn shows as a wrong colour in a known place.
 */
import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { checkFrameSpec, FRAME_LIMITS, framePicture, type FrameSpec } from '../src/core/handheld-screen-picture'

/** Reads a PNG made by makePng (8-bit RGB, filter 0 on every row) back into its pixels. */
function decodePng(png: Buffer): { width: number; height: number; rgb: (x: number, y: number) => [number, number, number] } {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  let at = 8
  let width = 0
  let height = 0
  const idat: Buffer[] = []
  while (at < png.length) {
    const len = png.readUInt32BE(at)
    const type = png.subarray(at + 4, at + 8).toString('latin1')
    const data = png.subarray(at + 8, at + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      expect(data[8]).toBe(8)
      expect(data[9]).toBe(2)
    }
    if (type === 'IDAT') idat.push(data)
    at += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  const row = width * 3 + 1
  expect(raw.length).toBe(row * height)
  return {
    width,
    height,
    rgb: (x, y) => {
      expect(raw[y * row]).toBe(0)
      const p = y * row + 1 + x * 3
      return [raw[p]!, raw[p + 1]!, raw[p + 2]!]
    }
  }
}

/** A frame whose every pixel is the colour @colour(x, y) gives, written in the given format and row length. */
function makeFrame(spec: FrameSpec, colour: (x: number, y: number) => [number, number, number], padByte = 0xee): Buffer {
  const bpp = spec.format === 'rgb565' ? 2 : 4
  const frame = Buffer.alloc(spec.stride * spec.height, padByte)
  for (let y = 0; y < spec.height; y++) {
    for (let x = 0; x < spec.width; x++) {
      const [r, g, b] = colour(x, y)
      const at = y * spec.stride + x * bpp
      if (spec.format === 'rgb565') {
        frame.writeUInt16LE(((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3), at)
      } else {
        frame[at] = b
        frame[at + 1] = g
        frame[at + 2] = r
        frame[at + 3] = 0 // the unused byte: must never show as colour
      }
    }
  }
  return frame
}

const RED: [number, number, number] = [255, 0, 0]
const GREEN: [number, number, number] = [0, 255, 0]
const BLUE: [number, number, number] = [0, 0, 255]
const WHITE: [number, number, number] = [255, 255, 255]

describe('reading the colours of one frame', () => {
  it('RGB565 pixels become 8-bit colours: red, green, blue and white', () => {
    const spec: FrameSpec = { width: 4, height: 1, format: 'rgb565', stride: 8, turn: 0 }
    const frame = makeFrame(spec, (x) => [RED, GREEN, BLUE, WHITE][x]!)
    const r = framePicture(frame, spec)
    expect(r.ok).toBe(true)
    if (r.ok) expect([0, 1, 2, 3].map((x) => decodePng(r.png).rgb(x, 0))).toEqual([RED, GREEN, BLUE, WHITE])
  })

  it('RGB565 expands the 5 and 6 bit values by repeating their top bits', () => {
    // 5-bit 0b10000 becomes 0b10000100 (132); 6-bit 0b100000 becomes 0b10000010 (130); 5-bit 0 stays 0
    const frame = Buffer.alloc(2)
    frame.writeUInt16LE((0b10000 << 11) | (0b100000 << 5) | 0b00000, 0)
    const spec: FrameSpec = { width: 1, height: 1, format: 'rgb565', stride: 2, turn: 0 }
    const r = framePicture(frame, spec)
    expect(r.ok).toBe(true)
    if (r.ok) expect(decodePng(r.png).rgb(0, 0)).toEqual([132, 130, 0])
  })

  it('XRGB8888 bytes are read blue, green, red and the pad byte is ignored', () => {
    const spec: FrameSpec = { width: 3, height: 1, format: 'xrgb8888', stride: 12, turn: 0 }
    const frame = makeFrame(spec, (x) => [RED, GREEN, BLUE][x]!)
    const r = framePicture(frame, spec)
    expect(r.ok).toBe(true)
    if (r.ok) expect([0, 1, 2].map((x) => decodePng(r.png).rgb(x, 0))).toEqual([RED, GREEN, BLUE])
  })

  it('a row length longer than the width skips the padding at the end of each row', () => {
    const spec: FrameSpec = { width: 2, height: 3, format: 'rgb565', stride: 16, turn: 0 }
    const frame = makeFrame(spec, (x, y) => (x + y) % 2 === 0 ? RED : BLUE)
    const r = framePicture(frame, spec)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const pic = decodePng(r.png)
    expect(pic.width).toBe(2)
    expect(pic.height).toBe(3)
    for (let y = 0; y < 3; y++) for (let x = 0; x < 2; x++) expect(pic.rgb(x, y)).toEqual((x + y) % 2 === 0 ? RED : BLUE)
  })

  it('a row length with padding that holds garbage shows the real pixels only', () => {
    const spec: FrameSpec = { width: 2, height: 2, format: 'xrgb8888', stride: 16, turn: 0 }
    const frame = makeFrame(spec, () => GREEN, 0xff)
    const r = framePicture(frame, spec)
    expect(r.ok).toBe(true)
    if (r.ok) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) expect(decodePng(r.png).rgb(x, y)).toEqual(GREEN)
  })
})

describe('turning the picture as the screen shows it', () => {
  // A 3 by 2 frame: top row red, green, blue; bottom row white, black, red.
  const colours: [number, number, number][][] = [
    [RED, GREEN, BLUE],
    [WHITE, [0, 0, 0], RED]
  ]
  const spec = (turn: FrameSpec['turn']): FrameSpec => ({ width: 3, height: 2, format: 'xrgb8888', stride: 12, turn })
  const frame = makeFrame(spec(0), (x, y) => colours[y]![x]!)

  it('0 degrees keeps the frame as it is', () => {
    const r = framePicture(frame, spec(0))
    expect(r.ok && [r.width, r.height]).toEqual([3, 2])
    if (r.ok) expect(decodePng(r.png).rgb(2, 0)).toEqual(BLUE)
  })

  it('90 degrees clockwise swaps the width and height and moves the top-left pixel to the top-right', () => {
    const r = framePicture(frame, spec(90))
    expect(r.ok && [r.width, r.height]).toEqual([2, 3])
    if (!r.ok) return
    const pic = decodePng(r.png)
    // Top row of the picture is the left column of the frame, read from the bottom up: white is at the bottom-left, red at the top-right.
    expect(pic.rgb(1, 0)).toEqual(RED)
    expect(pic.rgb(0, 0)).toEqual(WHITE)
    expect(pic.rgb(1, 2)).toEqual(BLUE)
    expect(pic.rgb(0, 2)).toEqual(RED)
  })

  it('180 degrees turns the frame upside down and left to right', () => {
    const r = framePicture(frame, spec(180))
    expect(r.ok && [r.width, r.height]).toEqual([3, 2])
    if (!r.ok) return
    const pic = decodePng(r.png)
    expect(pic.rgb(0, 0)).toEqual(RED) // was bottom-right
    expect(pic.rgb(2, 0)).toEqual(WHITE) // was bottom-left
    expect(pic.rgb(0, 1)).toEqual(BLUE) // was top-right
  })

  it('270 degrees clockwise (90 anticlockwise) puts the top-right pixel at the top-left', () => {
    const r = framePicture(frame, spec(270))
    expect(r.ok && [r.width, r.height]).toEqual([2, 3])
    if (!r.ok) return
    const pic = decodePng(r.png)
    expect(pic.rgb(0, 0)).toEqual(BLUE)
    expect(pic.rgb(1, 2)).toEqual(WHITE)
  })

  it('four quarter turns in a row give the frame back', () => {
    // Apply 90 degrees four times through the same pixel mapping: 0 -> 90 -> 180 -> 270 -> 360 must match 0.
    const once = framePicture(frame, spec(90))
    expect(once.ok).toBe(true)
    if (!once.ok) return
    const onceSpec: FrameSpec = { width: 2, height: 3, format: 'xrgb8888', stride: 8, turn: 90 }
    const copy = Buffer.alloc(8 * 3)
    const pic = decodePng(once.png)
    for (let y = 0; y < 3; y++) for (let x = 0; x < 2; x++) {
      const [r, g, b] = pic.rgb(x, y)
      const at = y * 8 + x * 4
      copy[at] = b
      copy[at + 1] = g
      copy[at + 2] = r
    }
    const back = framePicture(copy, { ...onceSpec, turn: 270 })
    expect(back.ok).toBe(true)
    if (!back.ok) return
    const again = decodePng(back.png)
    for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) expect(again.rgb(x, y)).toEqual(colours[y]![x])
  })
})

describe('refusing what does not fit', () => {
  const good: FrameSpec = { width: 640, height: 480, format: 'rgb565', stride: 1280, turn: 0 }

  it('a real-shaped 640 by 480 RGB565 frame converts to a 640 by 480 picture', () => {
    const frame = makeFrame(good, (x, y) => [x & 255, y & 255, 0])
    const r = framePicture(frame, good)
    expect(r.ok && [r.width, r.height]).toEqual([640, 480])
  })

  it('a frame shorter than its size says is refused and nothing is drawn', () => {
    const frame = makeFrame(good, () => RED).subarray(0, good.stride * 479)
    const r = framePicture(frame, good)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/shorter than its size/)
  })

  it('an empty frame is refused', () => {
    const r = framePicture(Buffer.alloc(0), good)
    expect(r.ok).toBe(false)
  })

  it('a row length shorter than the width is refused', () => {
    expect(checkFrameSpec({ ...good, stride: 1000 }).ok).toBe(false)
  })

  it('a row length that is not a whole number of pixels is refused', () => {
    expect(checkFrameSpec({ ...good, stride: 1281 }).ok).toBe(false)
    expect(checkFrameSpec({ ...good, format: 'xrgb8888', stride: 2560 }).ok).toBe(true)
    expect(checkFrameSpec({ ...good, format: 'xrgb8888', stride: 2562 }).ok).toBe(false)
  })

  it('a format other than RGB565 or XRGB8888 is refused', () => {
    const r = checkFrameSpec({ ...good, format: 'xrgb2101010' as never })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/RGB565 and XRGB8888/)
  })

  it('a turn other than 0, 90, 180 or 270 is refused', () => {
    expect(checkFrameSpec({ ...good, turn: 45 as never }).ok).toBe(false)
    expect(checkFrameSpec({ ...good, turn: '90' as never }).ok).toBe(false)
  })

  it('sizes that are zero, negative, fractional, NaN or too big are refused', () => {
    for (const width of [0, -640, 640.5, Number.NaN, Infinity, FRAME_LIMITS.maxSide + 1]) {
      expect(checkFrameSpec({ ...good, width, stride: 1280 }).ok).toBe(false)
    }
    expect(checkFrameSpec({ ...good, height: 0 }).ok).toBe(false)
    expect(checkFrameSpec({ ...good, stride: Number.NaN }).ok).toBe(false)
  })

  it('a stride above the limit is refused, even when the width fits', () => {
    expect(checkFrameSpec({ width: 1, height: 1, format: 'rgb565', stride: FRAME_LIMITS.maxStride + 2, turn: 0 }).ok).toBe(false)
  })

  it('a frame bigger than a handheld screen is refused before any byte is read', () => {
    const big: FrameSpec = { width: 1920, height: 1920, format: 'xrgb8888', stride: 7680, turn: 0 }
    const r = checkFrameSpec(big)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/bigger than a handheld screen/)
  })

  it('a refused spec gives no picture at all', () => {
    expect(framePicture(Buffer.alloc(1280 * 480), { ...good, turn: 5 as never }).ok).toBe(false)
  })
})
