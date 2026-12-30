import { describe, expect, it } from 'vitest'
import {
  BORDER_CORES,
  borderCfgText,
  borderScreenOf,
  borderSlug,
  checkBorder,
  formatBorderList,
  gameArea,
  parseBorderList,
  type BorderScreen,
  type DecodedPicture
} from '../src/core/border'
import { goodBorderPng } from './border-png'

// Pure border checks, on decoded pixels (the main process decodes the PNG; these tests pass the pixels in).
const S640: BorderScreen = { width: 640, height: 480 }
const S480: BorderScreen = { width: 480, height: 320 }

function picture(width: number, height: number, clearRect: { x: number; y: number; width: number; height: number } | null): DecodedPicture {
  const bgra = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const clear = clearRect && x >= clearRect.x && x < clearRect.x + clearRect.width && y >= clearRect.y && y < clearRect.y + clearRect.height
      bgra[o] = 40
      bgra[o + 1] = 40
      bgra[o + 2] = 40
      bgra[o + 3] = clear ? 0 : 255
    }
  }
  return { width, height, bgra }
}

describe('borders: the game picture area', () => {
  it('on 640 by 480, original shape is the native size fitted and centred, for each console', () => {
    expect(gameArea('FCEUmm', S640, 'original')).toEqual({ x: 64, y: 0, width: 512, height: 480 })
    expect(gameArea('Gambatte', S640, 'original')).toEqual({ x: 53, y: 0, width: 533, height: 480 })
    expect(gameArea('Genesis Plus GX', S640, 'original')).toEqual({ x: 0, y: 16, width: 640, height: 448 })
    expect(gameArea('Not a console', S640, 'original')).toBeNull()
  })

  it('on 480 by 320, the same rule gives its own box (not the 640 by 480 one)', () => {
    expect(gameArea('FCEUmm', S480, 'original')).toEqual({ x: 69, y: 0, width: 341, height: 320 })
    expect(gameArea('Snes9x', S480, 'original')).toEqual({ x: 57, y: 0, width: 365, height: 320 })
  })

  it('sharp pixels uses whole-number steps, so the box is smaller than original shape', () => {
    expect(gameArea('Gambatte', S640, 'integer')).toEqual({ x: 80, y: 24, width: 480, height: 432 })
    expect(gameArea('Genesis Plus GX', S480, 'integer')).toEqual({ x: 80, y: 48, width: 320, height: 224 })
  })

  it('fill the screen is the whole screen', () => {
    expect(gameArea('Snes9x', S480, 'fill')).toEqual({ x: 0, y: 0, width: 480, height: 320 })
  })

  it('only the two handheld screens are accepted', () => {
    expect(borderScreenOf(640, 480)).toEqual(S640)
    expect(borderScreenOf(480, 320)).toEqual(S480)
    expect(borderScreenOf(800, 600)).toBeNull()
    expect(borderScreenOf(480, 640)).toBeNull()
  })

  it('every console has a slug that is a plain name', () => {
    for (const c of BORDER_CORES) expect(borderSlug(c.core)).toMatch(/^[a-z0-9_]+$/)
    expect(borderSlug('Genesis Plus GX')).toBe('genesis_plus_gx')
  })
})

describe('borders: checks on 640 by 480', () => {
  const area = gameArea('Snes9x', S640, 'original')!

  it('a 640 by 480 picture with a clear middle at least as big as the game picture passes', () => {
    expect(checkBorder('Snes9x', picture(640, 480, area), 1000, S640, 'original')).toEqual({ ok: true, area })
  })

  it('a clear middle smaller than the game picture is refused, with the count of solid pixels', () => {
    const small = { x: area.x + 10, y: area.y, width: area.width - 20, height: area.height }
    const r = checkBorder('Snes9x', picture(640, 480, small), 1000, S640, 'original')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('not see-through')
  })

  it('no see-through middle at all is refused', () => {
    expect(checkBorder('Snes9x', picture(640, 480, null), 1000, S640, 'original').ok).toBe(false)
  })

  it('a wrong size is refused with both sizes, and the screen it must be for', () => {
    const r = checkBorder('Snes9x', picture(320, 240, area), 1000, S640, 'original')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('The picture is 320 by 240. A border for this screen must be 640 by 480.')
  })

  it('a file over 2 MB is refused before the picture is looked at', () => {
    const r = checkBorder('Snes9x', picture(640, 480, area), 3 * 1024 * 1024, S640, 'original')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('too big')
  })

  it('a picture that could not be decoded is refused as damaged', () => {
    const r = checkBorder('Snes9x', null, 1000, S640, 'original')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('damaged')
  })

  it('picture data that is cut short is refused', () => {
    const p = picture(640, 480, area)
    expect(checkBorder('Snes9x', { ...p, bgra: p.bgra.subarray(0, 100) }, 1000, S640, 'original').ok).toBe(false)
  })

  it('a console that takes no border is refused', () => {
    expect(checkBorder('PSX', picture(640, 480, area), 1000, S640, 'original').ok).toBe(false)
  })
})

describe('borders: checks on 480 by 320', () => {
  it('a 480 by 320 picture passes for its own game picture box', () => {
    const area = gameArea('Snes9x', S480, 'original')!
    const r = checkBorder('Snes9x', picture(480, 320, area), 1000, S480, 'original')
    expect(r).toEqual({ ok: true, area })
  })

  it('a 640 by 480 picture is refused on a 480 by 320 screen, with that screen named', () => {
    const area = gameArea('Snes9x', S480, 'original')!
    const r = checkBorder('Snes9x', picture(640, 480, area), 1000, S480, 'original')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('The picture is 640 by 480. A border for this screen must be 480 by 320.')
  })

  it('the PNG written for a screen is read back the same size (test PNG helper)', () => {
    const area = gameArea('FCEUmm', S480, 'original')!
    const png = goodBorderPng(area, S480)
    expect(png.readUInt32BE(16)).toBe(480)
    expect(png.readUInt32BE(20)).toBe(320)
  })
})

describe('borders: the screen shape it was checked with', () => {
  it('a border that clears only the sharp-pixels box passes for sharp pixels, and not for original shape', () => {
    const sharp = gameArea('Gambatte', S640, 'integer')!
    const original = gameArea('Gambatte', S640, 'original')!
    const pic = picture(640, 480, sharp)
    expect(checkBorder('Gambatte', pic, 1000, S640, 'integer').ok).toBe(true)
    expect(checkBorder('Gambatte', pic, 1000, S640, 'original').ok).toBe(false)
    expect(original.width).toBeGreaterThan(sharp.width)
  })

  it('fill the screen is refused: the game picture leaves no room for a border, and says so', () => {
    const r = checkBorder('Snes9x', picture(640, 480, null), 1000, S640, 'fill')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('Fill the screen')
  })
})

describe('borders: the .cfg and the list', () => {
  it('the .cfg is one full-screen overlay named after the PNG', () => {
    expect(borderCfgText('Snes9x')).toBe('overlays = 1\noverlay0_overlay = "snes9x.png"\noverlay0_full_screen = true\noverlay0_descs = 0\n')
  })

  it('the list round-trips with the screen and the shape of each row', () => {
    const rows = [
      { core: 'Snes9x' as const, screen: S480, shape: 'original' as const },
      { core: 'Genesis Plus GX' as const, screen: S640, shape: 'integer' as const }
    ]
    expect(formatBorderList(rows)).toBe('Snes9x\t480x320\toriginal\nGenesis Plus GX\t640x480\tinteger\n')
    expect(parseBorderList(formatBorderList(rows))).toEqual(rows)
  })

  it('a row this app did not write is refused: a name only, a screen it does not know, an unknown shape, an extra column', () => {
    expect(parseBorderList('Snes9x\n')).toBeNull()
    expect(parseBorderList('Snes9x\t320x240\toriginal\n')).toBeNull()
    expect(parseBorderList('Snes9x\t640x480\tstretch\n')).toBeNull()
    expect(parseBorderList('Snes9x\t640x480\toriginal\textra\n')).toBeNull()
    expect(parseBorderList('PSX\t640x480\toriginal\n')).toBeNull()
  })

  it('a console listed twice is refused', () => {
    expect(parseBorderList('Snes9x\t640x480\toriginal\nSnes9x\t480x320\toriginal\n')).toBeNull()
  })
})
