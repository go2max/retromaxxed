import { describe, expect, it } from 'vitest'
import { cleanSavedName, parseSaved, serialiseSaved, type SavedFilter } from '../src/core/saved-filters'

const good: SavedFilter = { id: '0123456789abcdef', name: 'Puzzle 90s', spec: { genres: ['Puzzle'], yearFrom: 1990, yearTo: 1999 } }

describe('saved filters file', () => {
  it('round-trips a list', () => {
    const parsed = parseSaved(serialiseSaved([good]))
    expect(parsed).toEqual({ ok: true, list: [good] })
  })

  it('an empty file with the right format is an empty list', () => {
    expect(parseSaved('{"format":1,"filters":[]}')).toEqual({ ok: true, list: [] })
  })

  it('damaged files are refused as a whole', () => {
    expect(parseSaved('{ not json')).toEqual({ ok: false })
    expect(parseSaved('[]')).toEqual({ ok: false })
    expect(parseSaved('{"format":2,"filters":[]}')).toEqual({ ok: false })
    expect(parseSaved('{"format":1}')).toEqual({ ok: false })
    expect(parseSaved('{"format":1,"filters":[{"id":"nope","name":"x","spec":{}}]}')).toEqual({ ok: false })
  })

  it('one bad entry makes the whole file refused, so nothing half-read is used', () => {
    const text = JSON.stringify({ format: 1, filters: [good, { id: 'fedcba9876543210', name: 'Bad', spec: { yearFrom: 2000, yearTo: 1990 } }] })
    expect(parseSaved(text)).toEqual({ ok: false })
  })

  it('duplicate ids are refused', () => {
    const text = JSON.stringify({ format: 1, filters: [good, good] })
    expect(parseSaved(text)).toEqual({ ok: false })
  })

  it('a filter with an unknown key from a newer version is refused', () => {
    const text = JSON.stringify({ format: 1, filters: [{ ...good, spec: { mystery: true } }] })
    expect(parseSaved(text)).toEqual({ ok: false })
  })
})

describe('saved filter names', () => {
  it('trims, and refuses empty, long and control-character names', () => {
    expect(cleanSavedName('  Kids  ')).toEqual({ ok: true, name: 'Kids' })
    expect(cleanSavedName('   ').ok).toBe(false)
    expect(cleanSavedName('x'.repeat(41)).ok).toBe(false)
    expect(cleanSavedName('a\u0007b').ok).toBe(false)
    expect(cleanSavedName(12).ok).toBe(false)
  })
})
