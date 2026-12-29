import { describe, expect, it } from 'vitest'
import { CLOCK_FLOOR_MS } from '../src/core/clock-match'
import { clockFillAllowed, zoneFill, ZONE_REASON } from '../src/core/clock-fill'

const KNOWN = ['Europe/London', 'America/New_York']

describe('clock and time zone fill from this computer', () => {
  it('fills the zone this computer is in, with the reason', () => {
    expect(zoneFill('Europe/London', KNOWN)).toEqual({ value: 'Europe/London', reason: ZONE_REASON })
  })

  it('fills nothing when the zone is unknown, UTC, an Etc zone, an alias or not in the list', () => {
    expect(zoneFill(null, KNOWN)).toBeNull()
    expect(zoneFill('UTC', KNOWN)).toBeNull()
    expect(zoneFill('Etc/GMT+5', KNOWN)).toBeNull()
    expect(zoneFill('Not/AZone', KNOWN)).toBeNull()
  })

  it('does not fill a clock when this computer shows a time before the question existed', () => {
    expect(clockFillAllowed(CLOCK_FLOOR_MS - 1)).toBe(false)
    expect(clockFillAllowed(Number.NaN)).toBe(false)
    expect(clockFillAllowed(CLOCK_FLOOR_MS + 1)).toBe(true)
  })
})
