import { describe, expect, it } from 'vitest'
import { gamesCardNameFor, nameAfterSuggestion, SECOND_CARD_NAME_SUGGESTED, USUAL_SECOND_CARD_REASON } from '../src/core/games-card-plan'
import { normalizeLabel } from '../src/core/flash/format-plan'
import { SYSTEMS } from '../src/core/systems'

const TWO_CARDS = ['Remove the second SD card before the first start-up.']

describe('gamesCardNameFor: the name comes from the chosen system', () => {
  it('a known two-card system gives ROMS2 with the system\'s own reason', () => {
    const name = gamesCardNameFor(TWO_CARDS)
    expect(name.from).toBe('system')
    expect(name.name).toBe(SECOND_CARD_NAME_SUGGESTED)
    expect(name.reason).toMatch(/two cards/)
  })

  it('a known system that does not say gives ROMS2 with the general reason, marked as the usual name', () => {
    expect(gamesCardNameFor(['Flash with Rufus.'])).toEqual({ name: 'ROMS2', reason: USUAL_SECOND_CARD_REASON, from: 'usual' })
  })

  it('without a system, ROMS2 is still suggested, with the general reason', () => {
    expect(gamesCardNameFor(null)).toEqual({ name: 'ROMS2', reason: USUAL_SECOND_CARD_REASON, from: 'usual' })
  })

  it('the real dArkOSRE data gives the system\'s name', () => {
    const darkosre = SYSTEMS.find((s) => s.id === 'darkosre')!
    expect(gamesCardNameFor(darkosre.warnings).from).toBe('system')
  })
})

describe('the name the main process accepts', () => {
  it('accepts the suggested name', () => {
    expect(normalizeLabel(SECOND_CARD_NAME_SUGGESTED)).toBe('ROMS2')
  })

  it('refuses a name with a space, a slash, a dot-dot path, too long, empty, or EASYROMS', () => {
    for (const bad of ['ROMS 2', '../etc', 'ROMS..2', 'A_VERY_LONG_NAME_1', '', 'EASYROMS', 'easyroms']) {
      expect(normalizeLabel(bad)).toBeNull()
    }
  })
})

describe('a typed name is kept', () => {
  it('a suggestion fills an untouched field, and never replaces a name the person typed', () => {
    expect(nameAfterSuggestion('ROMS2', 'ROMS2', false)).toBe('ROMS2')
    expect(nameAfterSuggestion('', 'ROMS2', false)).toBe('ROMS2')
    expect(nameAfterSuggestion('GAMES_B', 'ROMS2', true)).toBe('GAMES_B')
    expect(nameAfterSuggestion('', 'ROMS2', true)).toBe('')
  })
})
