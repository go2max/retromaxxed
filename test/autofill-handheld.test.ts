import { describe, expect, it } from 'vitest'
import { parseSettings } from '../src/core/handheld'
import { CLOCK_REASON, clockFillAllowed, zoneFill, ZONE_REASON } from '../src/core/clock-fill'
import { CLOCK_FLOOR_MS } from '../src/core/clock-match'

// Obviously fake zone and words. Never a real password or key.
const KNOWN = ['Europe/London', 'America/New_York']

describe('zone fill from this computer: right, unknown, wrong', () => {
  it('right: fills the computer zone with its reason', () => {
    expect(zoneFill('Europe/London', KNOWN)).toEqual({ value: 'Europe/London', reason: ZONE_REASON })
  })
  it('unknown: fills nothing', () => {
    expect(zoneFill(null, KNOWN)).toBeNull()
  })
  it('wrong: a zone not in the list is never filled in', () => {
    expect(zoneFill('Not/AZone', KNOWN)).toBeNull()
  })
  it('the card is read with a badly shaped zone refused: the zone stays unset', () => {
    // The reader checks the shape of a zone name, not that the zone exists. A well-formed unknown name is kept (see the notes).
    expect(parseSettings('timezone=bad zone\n').settings.timeZone).toBeNull()
    expect(parseSettings('timezone=Europe/London\n').settings.timeZone).toBe('Europe/London')
  })
})

describe('clock fill: right, unknown, wrong, card-off', () => {
  it('right: a plausible clock is allowed to be filled, and the reason is plain', () => {
    expect(clockFillAllowed(CLOCK_FLOOR_MS + 1000)).toBe(true)
    expect(CLOCK_REASON).toContain('no clock of its own')
  })
  it('unknown and wrong: a missing or implausible clock is not filled', () => {
    expect(clockFillAllowed(Number.NaN)).toBe(false)
    expect(clockFillAllowed(CLOCK_FLOOR_MS - 1)).toBe(false)
  })
  it('a wrong card value never turns the clock on', () => {
    expect(parseSettings('clock=yes please\n').settings.setClock).toBe(false)
  })
})
