import { describe, expect, it } from 'vitest'
import {
  copyDecision,
  dayKeyOf,
  emptyRate,
  gate,
  isSha256,
  readAnswer,
  record,
  verdictWords,
  type Verdict,
} from '../src/core/safe-files'

const SHA = 'a'.repeat(64)
const body = (malicious: number, suspicious: number, harmless: number, undetected: number) =>
  JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious, suspicious, harmless, undetected } } } })

describe('verdict words', () => {
  it('never says safe or clean', () => {
    const all: Verdict[] = [
      { kind: 'no-report' },
      { kind: 'not-known' },
      { kind: 'warned', warnings: 3, scanners: 70 },
      { kind: 'couldnt-ask', reason: 'no-internet' },
      { kind: 'not-checked' },
      { kind: 'known-good-official' },
    ]
    // "not known" deliberately says it is NOT the same as safe; no other state may claim safe or clean.
    for (const v of all.filter((x) => x.kind !== 'not-known')) {
      expect(verdictWords(v).toLowerCase()).not.toMatch(/\bsafe\b|\bclean\b/)
    }
    expect(verdictWords({ kind: 'not-known' }).toLowerCase()).not.toMatch(/^(this file is )?safe|\bclean\b/)
  })
  it('says "not known" is not the same as safe', () => {
    expect(verdictWords({ kind: 'not-known' })).toContain('not the same as safe')
  })
  it('shows the count of warnings', () => {
    expect(verdictWords({ kind: 'warned', warnings: 3, scanners: 70 })).toBe("3 of 70 scanners warn: don't use it")
  })
})

describe('copy decisions', () => {
  it('a warned file is never copied, for any kind', () => {
    const w: Verdict = { kind: 'warned', warnings: 1, scanners: 60 }
    expect(copyDecision('program', w)).toBe('stop')
    expect(copyDecision('game', w)).toBe('stop')
    expect(copyDecision('archive', w)).toBe('stop')
  })
  it('known good by official checksum needs no question', () => {
    expect(copyDecision('program', { kind: 'known-good-official' })).toBe('copy')
  })
  it('programs wait when they could not be asked; games go on and are marked later', () => {
    const c: Verdict = { kind: 'couldnt-ask', reason: 'limit' }
    expect(copyDecision('program', c)).toBe('wait')
    expect(copyDecision('game', c)).toBe('copy-and-mark-later')
    expect(copyDecision('program', { kind: 'not-checked' })).toBe('wait')
  })
  it('a made-up bad checksum stops the copy', () => {
    const answer = readAnswer(200, body(5, 0, 60, 5))
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(copyDecision('program', answer.verdict)).toBe('stop')
    expect(copyDecision('game', answer.verdict)).toBe('stop')
  })
})

describe('answers', () => {
  it('404 is not known, not fine', () => {
    expect(readAnswer(404, '')).toEqual({ ok: true, verdict: { kind: 'not-known' } })
  })
  it('401 and 403 are a refused key, 429 is the limit, 5xx is the server', () => {
    expect(readAnswer(401, '')).toEqual({ ok: true, verdict: { kind: 'couldnt-ask', reason: 'bad-key' } })
    expect(readAnswer(403, '')).toEqual({ ok: true, verdict: { kind: 'couldnt-ask', reason: 'bad-key' } })
    expect(readAnswer(429, '')).toEqual({ ok: true, verdict: { kind: 'couldnt-ask', reason: 'limit' } })
    expect(readAnswer(500, '')).toEqual({ ok: true, verdict: { kind: 'couldnt-ask', reason: 'server' } })
    expect(readAnswer(503, '')).toEqual({ ok: true, verdict: { kind: 'couldnt-ask', reason: 'server' } })
  })
  it('reads a clean report as nobody reported a problem', () => {
    expect(readAnswer(200, body(0, 0, 60, 10))).toEqual({ ok: true, verdict: { kind: 'no-report' } })
  })
  it('counts warnings out of scanners that answered', () => {
    expect(readAnswer(200, body(2, 1, 60, 7))).toEqual({
      ok: true,
      verdict: { kind: 'warned', warnings: 3, scanners: 70 },
    })
  })
  it('treats odd, empty, or huge answers as odd, never as fine', () => {
    const odd = [
      'not json',
      '{}',
      JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious: 'x', suspicious: 0, harmless: 1, undetected: 0 } } } }),
      JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious: -1, suspicious: 0, harmless: 1, undetected: 0 } } } }),
      JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious: 0, suspicious: 0, harmless: 0, undetected: 0 } } } }),
      JSON.stringify({ data: { attributes: { last_analysis_stats: [] } } }),
      'x'.repeat(300 * 1024),
    ]
    for (const b of odd) expect(readAnswer(200, b)).toEqual({ ok: false, reason: 'odd-answer' })
  })
  it('other status codes are odd', () => {
    expect(readAnswer(302, '')).toEqual({ ok: false, reason: 'odd-answer' })
  })
  it('a checksum must be 64 lowercase hex characters', () => {
    expect(isSha256(SHA)).toBe(true)
    expect(isSha256('A'.repeat(64))).toBe(false)
    expect(isSha256('a'.repeat(63))).toBe(false)
    expect(isSha256(`${SHA}/../x`)).toBe(false)
    expect(isSha256(12)).toBe(false)
  })
})

describe('limits', () => {
  const t0 = new Date(2026, 5, 10, 12, 0, 0).getTime()

  it('allows 4 a minute and pauses at the fifth with the time it goes on', () => {
    let s = emptyRate(t0)
    for (let i = 0; i < 4; i++) {
      expect(gate(s, t0 + i).ok).toBe(true)
      s = record(s, t0 + i)
    }
    const g = gate(s, t0 + 4)
    expect(g.ok).toBe(false)
    if (!g.ok) {
      expect(g.why).toBe('minute')
      expect(g.resumeAt).toBe(t0 + 60_000)
    }
  })

  it('stops at 500 a day and goes on at the next local day', () => {
    let s = emptyRate(t0)
    for (let i = 0; i < 500; i++) s = record(s, t0 + i * 61_000) // spaced out, so only the day limit applies
    const g = gate(s, t0 + 500 * 61_000)
    expect(g.ok).toBe(false)
    if (!g.ok) {
      expect(g.why).toBe('day')
      expect(dayKeyOf(g.resumeAt)).not.toBe(dayKeyOf(t0))
    }
  })

  it('the day changes: the count starts again', () => {
    let s = emptyRate(t0)
    for (let i = 0; i < 500; i++) s = record(s, t0 + i * 61_000)
    const nextDay = t0 + 24 * 3600_000
    expect(gate(s, nextDay).ok).toBe(true)
    s = record(s, nextDay)
    expect(s.dayCount).toBe(1)
  })
})
