import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bootRefusal, bootWriteRefusal, listChanges, undoChange } from '../src/core/changes'
import {
  applyStartLogo,
  decodeLogo,
  encodeLogo,
  GUESS_SHAPE,
  planStartLogo,
  readLogoHeader,
  readStartLogo,
  renderLogo,
  rowBytes,
  turnPixels,
  type LogoShape,
  type Pixels
} from '../src/core/start-logo'
import type { Drive } from '../src/core/types'
import { cardOf, cleanup, put } from './saves-helpers'

/*
 * The start-up picture (issue #38). Every card here is a fake under a temp folder. Pictures are built by hand so the
 * BMP shape (size, depth, padding, row order) is known exactly.
 */

// The start-up writer renames through node:fs/promises. A test can break that step once, to see a check fail.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to))
  }
})

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

/** A BMP built by hand: the header, then rows (bottom first unless topDown), padded to 4 bytes. */
function makeBmp(width: number, height: number, bpp: 24 | 32, topDown: boolean, colour: (x: number, y: number) => [number, number, number]): Buffer {
  const row = rowBytes(width, bpp)
  const out = Buffer.alloc(54 + row * height)
  out.write('BM', 0, 'ascii')
  out.writeUInt32LE(out.length, 2)
  out.writeUInt32LE(54, 10)
  out.writeUInt32LE(40, 14)
  out.writeInt32LE(width, 18)
  out.writeInt32LE(topDown ? -height : height, 22)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(bpp, 28)
  out.writeUInt32LE(0, 30)
  out.writeUInt32LE(row * height, 34)
  out.writeInt32LE(2835, 38)
  out.writeInt32LE(2835, 42)
  for (let stored = 0; stored < height; stored++) {
    const y = topDown ? stored : height - 1 - stored
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colour(x, y)
      const at = 54 + stored * row + x * (bpp / 8)
      out[at] = b
      out[at + 1] = g
      out[at + 2] = r
    }
  }
  return out
}

const stripes = (x: number, y: number): [number, number, number] => [(x * 37 + y * 11) % 256, (y * 53) % 256, (x * 19 + 7) % 256]

/** A picture of the same width and height as a canvas, all one colour. */
function solid(width: number, height: number, rgb: [number, number, number]): Pixels {
  const px = new Uint8Array(width * height * 4)
  for (let i = 0; i < px.length; i += 4) {
    px[i] = rgb[2]
    px[i + 1] = rgb[1]
    px[i + 2] = rgb[0]
    px[i + 3] = 255
  }
  return { px, width, height }
}

function at(p: Pixels, x: number, y: number): number[] {
  const i = (y * p.width + x) * 4
  return [p.px[i + 2]!, p.px[i + 1]!, p.px[i]!]
}

describe('reading a logo header', () => {
  it('reads a usual 640 by 480, 24 bit, bottom-first file', () => {
    const bmp = makeBmp(640, 480, 24, false, () => [1, 2, 3])
    expect(readLogoHeader(bmp)).toEqual({ ok: true, shape: { width: 640, height: 480, bpp: 24, topDown: false } })
  })

  it.each([
    ['24 bit, odd width, bottom first', 5, 3, 24, false],
    ['24 bit, odd width, top first', 7, 4, 24, true],
    ['32 bit, top first', 9, 5, 32, true],
    ['32 bit, bottom first, odd width', 3, 6, 32, false],
    ['24 bit, width that is a multiple of 4', 8, 2, 24, false]
  ] as const)('reads %s', (_name, width, height, bpp, topDown) => {
    const bmp = makeBmp(width, height, bpp, topDown, stripes)
    expect(readLogoHeader(bmp)).toEqual({ ok: true, shape: { width, height, bpp, topDown } })
  })

  it.each([
    ['24 bit, odd width, bottom first', 5, 3, 24, false],
    ['24 bit, odd width, top first', 7, 4, 24, true],
    ['32 bit, top first', 9, 5, 32, true],
    ['32 bit, bottom first, odd width', 3, 6, 32, false]
  ] as const)('round trip gives identical bytes: %s', (_name, width, height, bpp, topDown) => {
    const bmp = makeBmp(width, height, bpp, topDown, stripes)
    const shape: LogoShape = { width, height, bpp, topDown }
    expect(Buffer.from(encodeLogo(shape, decodeLogo(bmp, shape)))).toEqual(bmp)
  })

  it('the round trip keeps the padding bytes at zero and the row order', () => {
    const shape: LogoShape = { width: 5, height: 2, bpp: 24, topDown: false }
    const pixels = decodeLogo(makeBmp(5, 2, 24, false, () => [9, 8, 7]), shape)
    const bytes = encodeLogo(shape, pixels)
    expect(bytes.length).toBe(54 + 16 * 2)
    // Row padding: 5 pixels use 15 bytes, the 16th is zero.
    expect(bytes[54 + 15]).toBe(0)
    expect(bytes[54 + 16 + 15]).toBe(0)
  })

  it('a top-first and a bottom-first file of one picture decode to the same picture', () => {
    const colour = (_x: number, y: number): [number, number, number] => (y === 0 ? [255, 0, 0] : [0, 0, 255])
    const top = makeBmp(2, 2, 24, true, colour)
    const bottom = makeBmp(2, 2, 24, false, colour)
    // The first stored row of a top-first file is the top row (red); of a bottom-first file, the bottom row (blue).
    expect(top[54 + 2]).toBe(255)
    expect(bottom[54]).toBe(255)
    const topShape: LogoShape = { width: 2, height: 2, bpp: 24, topDown: true }
    const bottomShape: LogoShape = { width: 2, height: 2, bpp: 24, topDown: false }
    expect(Array.from(decodeLogo(top, topShape))).toEqual(Array.from(decodeLogo(bottom, bottomShape)))
    expect(at({ px: decodeLogo(bottom, bottomShape), width: 2, height: 2 }, 0, 0)).toEqual([255, 0, 0])
  })

  const refusals: [string, (b: Buffer) => Buffer, RegExp][] = [
    ['not a BMP', (b) => (b.write('PN', 0, 'ascii'), b), /isn't a BMP/],
    ['too short', (b) => b.subarray(0, 30), /isn't a BMP/],
    ['a 40-byte header with compression', (b) => (b.writeUInt32LE(3, 30), b), /compressed/],
    ['an 8-bit picture', (b) => (b.writeUInt16LE(8, 28), b), /8 bit/],
    ['a 16-bit picture', (b) => (b.writeUInt16LE(16, 28), b), /16 bit/],
    ['a header that is not 40 bytes', (b) => (b.writeUInt32LE(124, 14), b), /header type/],
    ['extra data before the picture', (b) => (b.writeUInt32LE(70, 10), b), /extra data/],
    ['zero planes', (b) => (b.writeUInt16LE(0, 26), b), /damaged header/],
    ['a zero width', (b) => (b.writeInt32LE(0, 18), b), /size this app will not use/],
    ['a picture too large', (b) => (b.writeInt32LE(100000, 18), b), /size this app will not use/],
    ['a picture cut short', (b) => b.subarray(0, b.length - 40), /cut short/]
  ]
  it.each(refusals)('refuses %s with a plain reason', (_name, damage, why) => {
    const bmp = damage(makeBmp(16, 8, 24, false, stripes))
    const result = readLogoHeader(bmp)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(why)
  })
})

describe('turning and placing', () => {
  it('a turn of 90 moves the left picture to the top, as a clockwise turn does', () => {
    const left = [255, 0, 0] as const
    const right = [0, 0, 255] as const
    const two: Pixels = { px: new Uint8Array([0, 0, 255, 255, 255, 0, 0, 255]), width: 2, height: 1 }
    expect(at(two, 0, 0)).toEqual([...left])
    const turned = turnPixels(two, 90)
    expect([turned.width, turned.height]).toEqual([1, 2])
    expect(at(turned, 0, 0)).toEqual([...left])
    expect(at(turned, 0, 1)).toEqual([...right])
  })

  it('four quarter turns give back the same picture, and 90 then 270 cancels', () => {
    const p = solid(3, 2, [10, 20, 30])
    p.px[0] = 200
    const once = turnPixels(p, 90)
    expect(Array.from(turnPixels(turnPixels(turnPixels(once, 90), 90), 90).px)).toEqual(Array.from(p.px))
    expect(Array.from(turnPixels(turnPixels(p, 270), 90).px)).toEqual(Array.from(p.px))
    expect(Array.from(turnPixels(turnPixels(p, 180), 180).px)).toEqual(Array.from(p.px))
  })

  it('the stored file is the shape size, and the picture as it will be seen is upright after the turn', () => {
    const shape: LogoShape = { width: 64, height: 48, bpp: 24, topDown: false }
    // A source 100 by 50 with red on the left and blue on the right.
    const src = new Uint8Array(100 * 50 * 4)
    for (let y = 0; y < 50; y++)
      for (let x = 0; x < 100; x++) {
        const i = (y * 100 + x) * 4
        const red = x < 50
        src[i] = red ? 0 : 255
        src[i + 1] = 0
        src[i + 2] = red ? 255 : 0
        src[i + 3] = 255
      }
    for (const turn of [0, 90, 180, 270] as const) {
      const shown = turn === 90 || turn === 270 ? { width: 48, height: 64 } : { width: 64, height: 48 }
      const scaled = solid(shown.width, shown.height, [0, 0, 0])
      // Put the picture into the shown size with a simple nearest copy, so the test does not depend on the resize.
      const place = { width: shown.width, height: shown.height, x: 0, y: 0 }
      for (let y = 0; y < shown.height; y++)
        for (let x = 0; x < shown.width; x++) {
          const sx = Math.floor((x * 100) / shown.width)
          const sy = Math.floor((y * 50) / shown.height)
          const i = (sy * 100 + sx) * 4
          const o = (y * shown.width + x) * 4
          scaled.px[o] = src[i]!
          scaled.px[o + 1] = src[i + 1]!
          scaled.px[o + 2] = src[i + 2]!
          scaled.px[o + 3] = 255
        }
      const { stored, seen } = renderLogo(scaled, place, shape, turn)
      expect([stored.width, stored.height]).toEqual([64, 48])
      expect([seen.width, seen.height]).toEqual([shown.width, shown.height])
      // As seen: the left edge is red, the right edge blue, whatever the turn the file was stored with.
      expect(at(seen, 1, Math.floor(shown.height / 2))).toEqual([255, 0, 0])
      expect(at(seen, shown.width - 2, Math.floor(shown.height / 2))).toEqual([0, 0, 255])
    }
  })
})

/* The card: a games partition and a BOOT partition under a temp folder. */

let root: string
let games: string
let boot: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-logo-'))
  games = join(root, 'EASYROMS')
  boot = join(root, 'BOOT')
  await mkdir(games, { recursive: true })
  await mkdir(boot, { recursive: true })
  await put(games, 'gba/Zelda.gba', 'rom')
  await put(boot, 'boot.ini', 'load mmc 0:1 ${fdt_addr} screen-a.dtb\r\n')
  await put(boot, 'screen-a.dtb', 'dtb screen A')
  drive = cardOf('Logo test card', [
    { label: 'EASYROMS', mountPath: games },
    { label: 'BOOT', mountPath: boot }
  ])
})

afterEach(async () => {
  hooks.rename = null
  await cleanup(root)
})

/** Every file in BOOT, by name, with its bytes: the "identical" check. */
async function bootFiles(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(boot, { withFileTypes: true })) {
    if (entry.isFile()) out[entry.name] = sha(await readFile(join(boot, entry.name)))
  }
  return out
}

/** A stored canvas for the card's shape: the picture, as renderLogo would make it, but a plain solid colour. */
function canvasFor(shape: LogoShape, rgb: [number, number, number]): Pixels {
  return solid(shape.width, shape.height, rgb)
}

describe('start-up picture on the card', () => {
  it('replaces the card logo with the same shape, keeps the old file for Undo, and Undo restores it exactly', async () => {
    const original = makeBmp(64, 32, 24, false, stripes)
    await put(boot, 'logo.bmp', original)
    const before = await bootFiles()
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 64, height: 32, bpp: 24, topDown: false }, [200, 30, 30]), guessed: false })
    expect(plan.blocked).toBeNull()
    expect(plan.shape).toEqual({ width: 64, height: 32, bpp: 24, topDown: false })
    const out = await applyStartLogo(drive, plan.planId)
    expect(out, JSON.stringify(out)).toMatchObject({ status: 'done', changed: true })
    const written = await readFile(join(boot, 'logo.bmp'))
    expect(written.length).toBe(original.length)
    expect(readLogoHeader(written)).toEqual({ ok: true, shape: { width: 64, height: 32, bpp: 24, topDown: false } })
    expect(written.equals(original)).toBe(false)

    const change = (await listChanges(drive)).find((c) => c.title.includes('start-up picture'))
    expect(change).toBeDefined()
    expect((await undoChange(drive, change!.id)).status).toBe('done')
    expect(await bootFiles()).toEqual(before)
    expect(await readFile(join(boot, 'logo.bmp'))).toEqual(original)
  })

  it('keeps the card name when the file is written, even with other letter case, and writes only that one file', async () => {
    await put(boot, 'Logo.BMP', makeBmp(16, 16, 32, true, stripes))
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 16, height: 16, bpp: 32, topDown: true }, [1, 2, 3]), guessed: false })
    expect(plan.name).toBe('Logo.BMP')
    const out = await applyStartLogo(drive, plan.planId)
    expect(out).toMatchObject({ status: 'done' })
    expect((await readdir(boot)).filter((n) => /^logo\.bmp$/i.test(n))).toEqual(['Logo.BMP'])
  })

  it('with no logo.bmp, refuses unless a guess is asked for, and says it is a guess when asked', async () => {
    const before = await bootFiles()
    const refused = await planStartLogo(drive, { stored: canvasFor(GUESS_SHAPE, [5, 5, 5]), guessed: false })
    expect(refused.blocked).toMatch(/no logo\.bmp/)
    expect(refused.planId).toBe('')
    expect(await bootFiles()).toEqual(before)

    const guess = await planStartLogo(drive, { stored: canvasFor(GUESS_SHAPE, [5, 5, 5]), guessed: true })
    expect(guess.blocked).toBeNull()
    expect(guess.guessed).toBe(true)
    expect(guess.notes.join(' ')).toMatch(/is a guess/)
    expect(await applyStartLogo(drive, guess.planId)).toMatchObject({ status: 'done' })
    const made = await readFile(join(boot, 'logo.bmp'))
    expect(readLogoHeader(made)).toEqual({ ok: true, shape: GUESS_SHAPE })

    const change = (await listChanges(drive)).find((c) => c.title.includes('start-up picture'))
    expect((await undoChange(drive, change!.id)).status).toBe('done')
    expect(await bootFiles()).toEqual(before)
  })

  it('refuses a picture of another size than the card file, and does not guess when the card has a logo', async () => {
    await put(boot, 'logo.bmp', makeBmp(32, 16, 24, false, stripes))
    const other = await planStartLogo(drive, { stored: canvasFor({ width: 64, height: 16, bpp: 24, topDown: false }, [1, 1, 1]), guessed: false })
    expect(other.blocked).toMatch(/another size/)
    const guessed = await planStartLogo(drive, { stored: canvasFor(GUESS_SHAPE, [1, 1, 1]), guessed: true })
    expect(guessed.blocked).toMatch(/nothing to guess/)
  })

  it('an unreadable or damaged card logo is shown as refused, and nothing is written over it', async () => {
    await put(boot, 'logo.bmp', 'this is not a picture')
    const status = await readStartLogo(drive)
    expect(status).toMatchObject({ state: 'refused' })
    const before = await bootFiles()
    const plan = await planStartLogo(drive, { stored: canvasFor(GUESS_SHAPE, [1, 1, 1]), guessed: false })
    expect(plan.blocked).toMatch(/isn't a BMP/)
    expect(await bootFiles()).toEqual(before)
  })

  it('a logo folder or two logo files with one name are refused, not guessed at', async () => {
    await mkdir(join(boot, 'logo.bmp'))
    expect(await readStartLogo(drive)).toMatchObject({ state: 'refused' })
    await rm(join(boot, 'logo.bmp'), { recursive: true })
    await put(boot, 'logo.bmp', makeBmp(8, 8, 24, false, stripes))
    await put(boot, 'LOGO.BMP', makeBmp(8, 8, 24, false, stripes))
    // Windows and Mac disks can't hold both names: there the second one replaced the first, and one file is no problem.
    const both = (await readdir(boot)).filter((n) => n.toLowerCase() === 'logo.bmp').length === 2
    expect(await readStartLogo(drive)).toMatchObject({ state: both ? 'refused' : 'found' })
  })

  it('a full start-up partition leaves the old picture in place and says how much room is needed', async () => {
    const original = makeBmp(64, 32, 24, false, stripes)
    await put(boot, 'logo.bmp', original)
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 64, height: 32, bpp: 24, topDown: false }, [9, 9, 9]), guessed: false }, { freeBytes: 1000 })
    expect(plan.blocked).toMatch(/needs .* Nothing was changed/)
    expect(plan.planId).toBe('')
    expect(await readFile(join(boot, 'logo.bmp'))).toEqual(original)
  })

  it('a picture that changed on the card after the preview is not written', async () => {
    await put(boot, 'logo.bmp', makeBmp(16, 8, 24, false, stripes))
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 16, height: 8, bpp: 24, topDown: false }, [4, 4, 4]), guessed: false })
    await put(boot, 'logo.bmp', makeBmp(16, 8, 24, false, () => [7, 7, 7]))
    const changed = await readFile(join(boot, 'logo.bmp'))
    const out = await applyStartLogo(drive, plan.planId)
    expect(out).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await readFile(join(boot, 'logo.bmp'))).toEqual(changed)
  })

  it('a read-back that differs is reported as a failure, and the old picture stays', async () => {
    const original = makeBmp(16, 8, 24, false, stripes)
    await put(boot, 'logo.bmp', original)
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 16, height: 8, bpp: 24, topDown: false }, [4, 4, 4]), guessed: false })
    hooks.rename = async (from, to, real) => {
      await writeFile(from, 'not what was meant to be written')
      await real(from, to)
    }
    const out = await applyStartLogo(drive, plan.planId)
    expect(out.status).not.toBe('done')
    expect(await readFile(join(boot, 'logo.bmp'))).toEqual(original)
  })

  it.each([2, 3])('a card pulled out at step %i is reported as interrupted, never done', async (step) => {
    await put(boot, 'logo.bmp', makeBmp(16, 8, 24, false, stripes))
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 16, height: 8, bpp: 24, topDown: false }, [4, 4, 4]), guessed: false })
    let count = 0
    hooks.rename = async (from, to, real) => {
      count++
      if (count === step) {
        await rm(boot, { recursive: true, force: true })
        throw Object.assign(new Error('card gone'), { code: 'ENOENT' })
      }
      await real(from, to)
    }
    const out = await applyStartLogo(drive, plan.planId)
    expect(out.status).not.toBe('done')
  })

  it('a BMPs folder is reported in the notes, since it may win over the choice', async () => {
    await put(boot, 'logo.bmp', makeBmp(16, 8, 24, false, stripes))
    await mkdir(join(boot, 'BMPs'))
    const plan = await planStartLogo(drive, { stored: canvasFor({ width: 16, height: 8, bpp: 24, topDown: false }, [4, 4, 4]), guessed: false })
    expect(plan.bmpsFolder).toBe(true)
    expect(plan.notes.join(' ')).toMatch(/BMPs folder/)
  })

  it('the restore from a backup still refuses logo.bmp, and the start-up writer accepts only that one new name', () => {
    expect(bootRefusal('logo.bmp')).not.toBeNull()
    expect(bootWriteRefusal('logo.bmp')).toBeNull()
    expect(bootWriteRefusal('LOGO.BMP')).toBeNull()
    expect(bootWriteRefusal('other.bmp')).not.toBeNull()
    expect(bootWriteRefusal('sub/logo.bmp')).not.toBeNull()
    expect(bootWriteRefusal('../logo.bmp')).not.toBeNull()
    expect(bootWriteRefusal('screen-a.dtb')).toBeNull()
  })
})
