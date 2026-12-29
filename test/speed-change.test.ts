import { describe, expect, it } from 'vitest'
import { countWords, dayWords, speedChangeSentence, type SpeedPoint } from '../src/core/job-time'

const p = (date: string, writeMBps: number, reader: string | null = 'USB reader', error = false): SpeedPoint => ({ date, writeMBps, reader, error })

describe('plain words', () => {
  it('writes a day as words', () => {
    expect(dayWords('2026-12-17')).toBe('17 December')
    expect(dayWords('not a date')).toBe('not a date')
  })
  it('picks the noun from the count', () => {
    expect(countWords(1, 'save')).toBe('1 save')
    expect(countWords(3, 'save')).toBe('3 saves')
    expect(countWords(1, 'file')).toBe('1 file')
    expect(countWords(0, 'file')).toBe('0 files')
  })
})

describe('a sentence about a change in writing speed', () => {
  it('says nothing with fewer than three earlier measurements', () => {
    expect(speedChangeSentence([p('2026-12-01', 30), p('2026-12-10', 30), p('2026-12-17', 5)])).toBeNull()
  })
  it('says less than half as fast, naming the day of the usual speed', () => {
    const s = speedChangeSentence([p('2026-12-01', 30), p('2026-12-10', 28), p('2026-12-17', 31), p('2026-12-20', 12)])
    expect(s).toBe('Writing is less than half as fast as on 1 December. An old or worn card can do that. Keep a backup.')
  })
  it('says more than twice as fast when it is', () => {
    expect(speedChangeSentence([p('2026-12-01', 10), p('2026-12-02', 11), p('2026-12-03', 10), p('2026-12-04', 25)])).toMatch(/^Writing is more than twice as fast as on 3 December\./)
  })
  it('says nothing for a normal change', () => {
    expect(speedChangeSentence([p('2026-12-01', 30), p('2026-12-02', 28), p('2026-12-03', 31), p('2026-12-04', 22)])).toBeNull()
  })
  it('names a different reader as a possible reason', () => {
    const s = speedChangeSentence([p('2026-12-01', 30, 'Reader A'), p('2026-12-02', 30, 'Reader A'), p('2026-12-03', 30, 'Reader A'), p('2026-12-04', 10, 'Reader B')])
    expect(s).toContain('The reader is different from before, so the reader may be the reason.')
  })
  it('ignores failed tests', () => {
    expect(speedChangeSentence([p('2026-12-01', 30), p('2026-12-02', 30), p('2026-12-03', 30, 'USB reader', true), p('2026-12-04', 5)])).toBeNull()
  })
})
