import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLOCK_FLOOR_MS, askSentence, clockAsk, timeText, zoneCanBeMatched, zoneCity } from '../src/core/clock-match'
import { readAsks, setAsk } from '../src/core/clock-asks'

// The clock question: when it is asked, what it says, and the "don't ask" memory kept on this computer.
const NOW = Date.UTC(2026, 11, 28, 23, 24) // 6:24 PM in New York in winter
const KNOWN = ['America/New_York', 'Europe/London', 'Asia/Tokyo', 'UTC', 'Etc/GMT+5']
const FP = 'abcdef012345'

function ask(over: Partial<Parameters<typeof clockAsk>[0]> = {}) {
  return clockAsk({ now: NOW, computer: 'America/New_York', known: KNOWN, setClock: false, cardZone: null, helperOnCard: true, ...over })
}

describe('when the question is asked', () => {
  it('asks when the clock setting is off and the zone is unset', () => {
    expect(ask()).toEqual({ ask: true, zoneMatch: true, cardZone: null, needsApp: false })
  })

  it('asks when the zone differs from this computer, even with the clock on', () => {
    const state = ask({ setClock: true, cardZone: 'Europe/London' })
    expect(state).toMatchObject({ ask: true, zoneMatch: true, cardZone: 'Europe/London' })
  })

  it('does not ask when the clock is on and the zone matches', () => {
    expect(ask({ setClock: true, cardZone: 'America/New_York' })).toEqual({ ask: false })
  })

  it('asks for the clock only when this computer zone is an alias, UTC or Etc/...', () => {
    for (const computer of ['US/Eastern', 'UTC', 'Etc/GMT+5']) {
      expect(ask({ computer, cardZone: null })).toMatchObject({ ask: true, zoneMatch: false })
      expect(ask({ computer, setClock: true, cardZone: null })).toEqual({ ask: false })
    }
  })

  it('does not ask when the computer gives no zone at all and the clock is on', () => {
    expect(ask({ computer: null, setClock: true })).toEqual({ ask: false })
  })

  it('does not ask for a computer clock clearly wrong (before the app date)', () => {
    expect(ask({ now: CLOCK_FLOOR_MS - 1000 })).toEqual({ ask: false })
  })

  it('says the app is needed when the handheld app is not on the card', () => {
    expect(ask({ helperOnCard: false })).toMatchObject({ ask: true, needsApp: true })
  })

  it('asks with another zone chosen on purpose, and names the zone it has now', () => {
    const state = ask({ cardZone: 'Asia/Tokyo' })
    if (!state.ask) throw new Error('expected a question')
    expect(askSentence(state, 'America/New_York', NOW)).toContain('The handheld is set to Tokyo time now.')
  })
})

describe('zones', () => {
  it('only offers a name the zone list knows', () => {
    expect(zoneCanBeMatched('America/New_York', KNOWN)).toBe(true)
    expect(zoneCanBeMatched('America/Nowhere', KNOWN)).toBe(false)
    expect(zoneCanBeMatched(null, KNOWN)).toBe(false)
    expect(zoneCanBeMatched('UTC', KNOWN)).toBe(false)
    expect(zoneCanBeMatched('Etc/GMT+5', KNOWN)).toBe(false)
  })

  it('a zone alias is not offered even when the list has it', () => {
    expect(zoneCanBeMatched('US/Eastern', ['US/Eastern', 'America/New_York'])).toBe(false)
  })

  it('shows a city, not the raw name', () => {
    expect(zoneCity('America/New_York')).toBe('New York')
    expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires')
  })
})

describe('the time text', () => {
  it('is in the zone asked for, in summer and in winter', () => {
    const july = Date.UTC(2026, 6, 1, 16, 24)
    expect(timeText(july, 'America/New_York')).toMatch(/12:24/)
    expect(timeText(NOW, 'America/New_York')).toMatch(/6:24/)
  })
})

describe('"don\'t ask" is kept per card, on this computer', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'clock-asks-'))
    file = join(dir, 'clock-asks.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('is kept after a restart, one card at a time', async () => {
    await setAsk(file, FP, true)
    expect((await readAsks(file)).has(FP)).toBe(true)
    expect((await readAsks(file)).has('ffffffffffff')).toBe(false)
  })

  it('can be turned back on', async () => {
    await setAsk(file, FP, true)
    await setAsk(file, FP, false)
    expect((await readAsks(file)).has(FP)).toBe(false)
  })

  it('a damaged file is moved aside, not deleted, and counts as none', async () => {
    writeFileSync(file, '{not json', 'utf8')
    expect((await readAsks(file)).size).toBe(0)
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(dir).some((n) => n.startsWith('clock-asks.json.damaged-'))).toBe(true)
  })

  it('never writes a name that is not a fingerprint', async () => {
    await expect(setAsk(file, '../../etc/passwd', true)).rejects.toThrow()
    expect(existsSync(file)).toBe(false)
  })

  it('the file holds only fingerprints', async () => {
    await setAsk(file, FP, true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ format: 1, off: [FP] })
  })
})
