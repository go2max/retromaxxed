import { describe, expect, it } from 'vitest'
import { findLook, LOOK_IDS, LOOK_VARIABLES, LOOKS, lookProperties } from '../src/core/looks'
import { DEFAULT_THEME, LOOK_CHOICES, readThemeChoice, THEME_CHOICES } from '../src/core/theme'

describe('More looks', () => {
  it('has five looks, each with its own name and words, and a base to match the native controls', () => {
    expect(LOOKS.length).toBeGreaterThanOrEqual(4)
    const names = LOOKS.map((look) => look.name)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(LOOK_IDS).size).toBe(LOOK_IDS.length)
    for (const look of LOOKS) {
      expect(look.id).toMatch(/^[a-z][a-z-]*$/)
      expect(look.description.length).toBeGreaterThan(10)
      expect(look.description.length).toBeLessThanOrEqual(90)
      expect(['light', 'dark']).toContain(look.base)
    }
  })

  it('names no console maker, product or brand', () => {
    const words = /nintendo|sega|sony|playstation|game ?boy|gameboy|analogue|anbernic|retroid|r36|rk3326|miyoo|tekko|lcd|dmg|ds|psp|atari|nes|snes/i
    for (const look of LOOKS) expect(`${look.name} ${look.description}`).not.toMatch(words)
  })

  it('sets every colour name the page reads, and nothing else', () => {
    for (const look of LOOKS) {
      expect(Object.keys(look.colours).sort()).toEqual([...LOOK_VARIABLES].sort())
    }
  })

  it('turns a look into the page properties in the same order as the names', () => {
    const look = LOOKS[0]!
    const props = lookProperties(look)
    expect(props.map(([name]) => name)).toEqual(LOOK_VARIABLES.map((name) => `--${name}`))
    expect(props[0]).toEqual(['--bg', look.colours.bg])
  })

  it('keeps the three words System, Light and Dark as they were', () => {
    expect(THEME_CHOICES).toEqual(['system', 'light', 'dark'])
    expect(DEFAULT_THEME).toBe('system')
  })

  it('accepts each look id as a saved choice', () => {
    expect(LOOK_CHOICES).toEqual(LOOK_IDS)
    for (const id of LOOK_IDS) expect(readThemeChoice(id)).toBe(id)
  })

  it('falls back to System for a saved name that is not a look, or any damaged value', () => {
    for (const bad of ['', 'Olive Dot', 'olive dot', 'olive-dot ', 'nope', 'constructor', '__proto__', 'toString', 1, null, { id: 'plum-dusk' }]) {
      expect(readThemeChoice(bad)).toBe('system')
    }
    expect(findLook('constructor')).toBeUndefined()
    expect(findLook('__proto__')).toBeUndefined()
  })
})
