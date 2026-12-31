import { describe, expect, it } from 'vitest'
import { checkedWords, currentWords, failureFromAnswer, limitWaitWords, REPO_ID_API } from '../src/core/app-update'

const NOW = Date.UTC(2026, 11, 31, 12, 0, 0)

describe('plain words for a finished or failed check', () => {
  it('says the newest version with the running number and when it was checked', () => {
    expect(currentWords('1.0.0', NOW, NOW)).toBe('You have the newest version, 1.0.0. Checked just now.')
    expect(checkedWords(NOW - 5 * 60_000, NOW)).toBe('Checked 5 minutes ago.')
    expect(checkedWords(NOW - 60_000, NOW)).toBe('Checked 1 minute ago.')
    expect(checkedWords(NOW - 3 * 3600_000, NOW)).toBe('Checked 3 hours ago.')
  })

  it('tells a limited connection when it can try again, from the reset time', () => {
    const reset = NOW / 1000 + 25 * 60
    expect(limitWaitWords(reset, NOW)).toBe('Try again in 25 minutes.')
    expect(limitWaitWords(null, NOW)).toBe('Try again later.')
  })

  it('picks the reason from the answer: limit with 0 left, 429, and 5xx', () => {
    expect(failureFromAnswer(403, '0')).toBe('limited')
    expect(failureFromAnswer(403, '40')).toBe('unreadable')
    expect(failureFromAnswer(429, null)).toBe('limited')
    expect(failureFromAnswer(503, null)).toBe('github')
  })

  it('asks the fixed repository number once', () => {
    expect(REPO_ID_API).toBe('https://api.github.com/repositories/1513992429/releases/latest')
  })
})
