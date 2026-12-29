import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  cleanLabel,
  compareAll,
  compareSpeeds,
  parseSpeedResults,
  serializeSpeedResults,
  speedResultStore,
  SPEED_RESULTS_FILE,
  timesWords,
  type SpeedResult
} from '../src/core/speed-results'

const dir = mkdtempSync(join(tmpdir(), 'speed-results-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const result = (over: Partial<SpeedResult> = {}): SpeedResult => ({
  id: 'a1b2c3d4e5f60718',
  label: 'Stock card',
  cardBytes: 16 * 1024 ** 3,
  date: '2026-12-28T10:00:00.000Z',
  bigWriteMBps: 9.6,
  bigReadMBps: 20,
  smallPerSecond: 150,
  ...over
})

describe('comparing two results in plain words', () => {
  it('a card that writes five times as fast says so', () => {
    const old = result({ bigWriteMBps: 9.6 })
    const neu = result({ bigWriteMBps: 48 })
    expect(compareSpeeds(neu, old, 'bigWrite').sentence).toBe('The new card writes big files 5 times as fast as the old card.')
  })

  it('a difference of 1.5 times keeps one decimal', () => {
    expect(timesWords(1.5)).toBe('1.5 times')
    expect(timesWords(4.8)).toBe('5 times')
  })

  it('a difference under 20% either way is not mentioned as a difference', () => {
    const old = result({ bigWriteMBps: 10 })
    expect(compareSpeeds(result({ bigWriteMBps: 11.5 }), old, 'bigWrite').sentence).toBe('The new card writes big files about as fast as the old card.')
    expect(compareSpeeds(result({ bigWriteMBps: 8.5 }), old, 'bigWrite').sentence).toBe('The new card writes big files about as fast as the old card.')
  })

  it('a slower card is said in percent of the old speed', () => {
    const old = result({ bigWriteMBps: 40 })
    expect(compareSpeeds(result({ bigWriteMBps: 10 }), old, 'bigWrite').sentence).toBe('The new card writes big files at 25% of the speed of the old card.')
  })

  it('a missing measure gives no sentence, never a guess', () => {
    const old = result({ bigReadMBps: null })
    const c = compareSpeeds(result(), old, 'bigRead')
    expect(c.sentence).toBeNull()
    expect(compareAll(result(), old).map((x) => x.metric)).toEqual(['bigWrite', 'small'])
  })

  it('the names can be the labels the person chose', () => {
    const c = compareSpeeds(result({ bigWriteMBps: 50 }), result({ bigWriteMBps: 10 }), 'bigWrite', { current: 'Card B', reference: 'Card A' })
    expect(c.sentence).toBe('Card B writes big files 5 times as fast as Card A.')
  })
})

describe('the stored list', () => {
  it('round-trips through the store', async () => {
    const store = speedResultStore(join(dir, 'round'))
    expect(await store.load()).toEqual({ ok: true, results: [] })
    await store.add(result({ id: 'aaaaaaaaaaaaaaaa', label: 'One' }))
    const saved = await store.add(result({ id: 'bbbbbbbbbbbbbbbb', label: 'Two 🎮' }))
    expect(saved.map((r) => r.label)).toEqual(['One', 'Two 🎮'])
    expect(await store.load()).toEqual({ ok: true, results: saved })
  })

  it('a damaged file is said to be damaged, and add() refuses to overwrite it', async () => {
    const d = join(dir, 'damaged')
    rmSync(d, { recursive: true, force: true })
    const store = speedResultStore(d)
    await store.add(result())
    writeFileSync(join(d, SPEED_RESULTS_FILE), '{"version":1,"results":[{"label":')
    expect(await store.load()).toEqual({ ok: false, reason: 'damaged' })
    await expect(store.add(result({ id: 'cccccccccccccccc' }))).rejects.toThrow(/damaged/)
    expect(readFileSync(join(d, SPEED_RESULTS_FILE), 'utf8')).toContain('"label":')
  })

  it('a single bad field makes the whole file "damaged", not a partial list', () => {
    const good = serializeSpeedResults([result()])
    expect(parseSpeedResults(good).ok).toBe(true)
    const bad = JSON.parse(good)
    bad.results[0].bigWriteMBps = -1
    expect(parseSpeedResults(JSON.stringify(bad))).toEqual({ ok: false, reason: 'damaged' })
    const extra = JSON.parse(good)
    extra.results[0].unexpected = true
    expect(parseSpeedResults(JSON.stringify(extra))).toEqual({ ok: false, reason: 'damaged' })
  })

  it('labels with control characters or too long are refused', () => {
    expect(cleanLabel('  New 125 GB  ')).toBe('New 125 GB')
    expect(cleanLabel('bad\u0007label')).toBeNull()
    expect(cleanLabel('')).toBeNull()
    expect(cleanLabel('x'.repeat(61))).toBeNull()
  })
})
