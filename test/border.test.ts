import { describe, expect, it } from 'vitest'
import { BORDER_CORES, borderCfgText, borderSlug, checkBorder, gameArea, parseBorderList, formatBorderList, type DecodedPicture } from '../src/core/border'

// Pure border checks, on decoded pixels (the main process decodes the PNG; these tests pass the pixels in).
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
  it('is the native size fitted to 640 by 480 and centred, for each console', () => {
    expect(gameArea('FCEUmm')).toEqual({ x: 64, y: 0, width: 512, height: 480 })
    expect(gameArea('Gambatte')).toEqual({ x: 53, y: 0, width: 533, height: 480 })
    expect(gameArea('Genesis Plus GX')).toEqual({ x: 0, y: 16, width: 640, height: 448 })
    expect(gameArea('Not a console')).toBeNull()
  })

  it('every console has a slug that is a plain name', () => {
    for (const c of BORDER_CORES) expect(borderSlug(c.core)).toMatch(/^[a-z0-9_]+$/)
    expect(borderSlug('Genesis Plus GX')).toBe('genesis_plus_gx')
  })
})

describe('borders: checks', () => {
  const area = gameArea('Snes9x')!

  it('a 640 by 480 picture with a clear middle at least as big as the game picture passes', () => {
    expect(checkBorder('Snes9x', picture(640, 480, area), 1000)).toEqual({ ok: true, area })
  })

  it('a clear middle smaller than the game picture is refused, with the count of solid pixels', () => {
    const small = { x: area.x + 10, y: area.y, width: area.width - 20, height: area.height }
    const r = checkBorder('Snes9x', picture(640, 480, small), 1000)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('not see-through')
  })

  it('no see-through middle at all is refused', () => {
    const r = checkBorder('Snes9x', picture(640, 480, null), 1000)
    expect(r.ok).toBe(false)
  })

  it('a wrong size is refused with both sizes', () => {
    const r = checkBorder('Snes9x', picture(320, 240, area), 1000)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('The picture is 320 by 240. A border must be 640 by 480.')
  })

  it('a file over 2 MB is refused before the picture is looked at', () => {
    const r = checkBorder('Snes9x', picture(640, 480, area), 3 * 1024 * 1024)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('too big')
  })

  it('a picture that could not be decoded is refused as damaged', () => {
    const r = checkBorder('Snes9x', null, 1000)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('damaged')
  })

  it('picture data that is cut short is refused', () => {
    const p = picture(640, 480, area)
    const r = checkBorder('Snes9x', { ...p, bgra: p.bgra.subarray(0, 100) }, 1000)
    expect(r.ok).toBe(false)
  })

  it('a console that takes no border is refused', () => {
    expect(checkBorder('PSX', picture(640, 480, area), 1000).ok).toBe(false)
  })
})

describe('borders: the .cfg and the list', () => {
  it('the .cfg is one full-screen overlay named after the PNG', () => {
    expect(borderCfgText('Snes9x')).toBe('overlays = 1\noverlay0_overlay = "snes9x.png"\noverlay0_full_screen = true\noverlay0_descs = 0\n')
  })

  it('the list round-trips, and an unknown console or a repeat is handled', () => {
    expect(parseBorderList(formatBorderList(['Snes9x', 'Gambatte']))).toEqual(['Snes9x', 'Gambatte'])
    expect(parseBorderList('Snes9x\nPSX\n')).toBeNull()
    expect(parseBorderList('Snes9x\nSnes9x\n')).toEqual(['Snes9x'])
  })
})
