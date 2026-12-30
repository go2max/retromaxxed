import { describe, expect, it } from 'vitest'
import { parseTicks, serialiseTicks, TICKS_FORMAT, validTickState } from '../src/core/first-start-ticks'

describe('first-start ticks file', () => {
  const state = { system: 'general', ticks: ['general/backup', 'general/first-boot'] }

  it('round-trips a saved state keyed by the card key only', () => {
    const text = serialiseTicks({ 'abc123def4567890': state })
    expect(JSON.parse(text).format).toBe(TICKS_FORMAT)
    expect(parseTicks(text).ok).toBe(true)
    expect(parseTicks(text).cards['abc123def4567890']).toEqual(state)
  })

  it('holds no card data beyond the key, the system and the tick names', () => {
    const text = serialiseTicks({ abc123def4567890: state })
    expect(Object.keys(JSON.parse(text).cards['abc123def4567890']).sort()).toEqual(['system', 'ticks'])
  })

  it('says a damaged file is damaged, and gives no cards', () => {
    for (const bad of ['{not json', '[]', '{"format":9,"cards":{}}', '{"format":1,"cards":[]}']) {
      const parsed = parseTicks(bad)
      expect(parsed.ok).toBe(false)
      expect(parsed.cards).toEqual({})
    }
  })

  it('treats a missing file as empty and fine', () => {
    expect(parseTicks(null)).toEqual({ ok: true, cards: {} })
  })

  it('refuses a state with a system name that is not a checklist, or odd tick names', () => {
    expect(validTickState({ system: '../etc', ticks: [] })).toBe(false)
    expect(validTickState({ system: 'general', ticks: ['../x'] })).toBe(false)
    expect(validTickState({ system: 'general', ticks: 'general/x' })).toBe(false)
    expect(validTickState({ system: 'general', ticks: ['general/backup'] })).toBe(true)
  })
})
