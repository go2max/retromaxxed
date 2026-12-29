import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { NOT_ON_HANDHELD, HEADLINE_WORDS, quickTest } from '../src/core/test-run/quick'
import { UNAVAILABLE_TEXT } from '../src/core/test-run/locate'

const HARNESS = process.env.RK_TEST_RUN_HARNESS ?? ''
const rom = (sys: 'gb' | 'gba', name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/test-run/${sys}/${name}.${sys}`, import.meta.url))))

describe('quickTest without a harness', () => {
  it('says test runs are not available and never runs anything', async () => {
    const r = await quickTest({
      harness: { ok: false, reason: 'missing', text: UNAVAILABLE_TEXT },
      game: rom('gb', 'title'),
      system: 'gb',
    })
    expect(r).toEqual({ ok: false, text: UNAVAILABLE_TEXT })
  })
})

describe('plain words', () => {
  it('never calls a "can\'t tell" result broken, and every result carries the limit', () => {
    expect(HEADLINE_WORDS["can't-tell"]).toBe("Can't tell")
    for (const w of Object.values(HEADLINE_WORDS)) expect(w.toLowerCase()).not.toContain('broken')
    expect(NOT_ON_HANDHELD).toBe('Tested in mGBA on this computer, not on your handheld')
  })
})

// Runs the real emulator. Needs RK_TEST_RUN_HARNESS (CI sets it on every platform).
describe.skipIf(!HARNESS)('quickTest with the real harness (needs RK_TEST_RUN_HARNESS)', () => {
  it('title: gets past the title, with the limit', async () => {
    const r = await quickTest({ harness: { ok: true, path: HARNESS, sha256: '', folder: 'linux-x64', source: 'developer' }, game: rom('gb', 'title'), system: 'gb' })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.headline).toBe('Gets past the title')
      expect(r.limit).toBe(NOT_ON_HANDHELD)
    }
  }, 120_000)

  it('hang: stops here with the time of the freeze', async () => {
    const r = await quickTest({ harness: { ok: true, path: HARNESS, sha256: '', folder: 'linux-x64', source: 'developer' }, game: rom('gb', 'hang'), system: 'gb' })
    expect(r.ok && r.headline).toBe('Stops here')
    if (r.ok) expect(r.stopsAtSeconds).not.toBeNull()
  }, 120_000)
})
