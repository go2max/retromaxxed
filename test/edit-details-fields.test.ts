import { describe, expect, it } from 'vitest'
import { hasFields, isStars, LEAVE_TEXT, validateFields, type Fields } from '../src/renderer/src/tools/edit-details/fields'
import { parseRequest } from '../src/core/edit-details'

const NONE: Fields = {
  genre: { choice: 'leave', value: '' },
  players: { choice: 'leave', value: '' },
  year: { choice: 'leave', value: '' },
  rating: { choice: 'leave', value: '' },
  favourite: 'leave',
  hidden: 'leave',
  tidy: false
}

describe('edit details: checks on the typed choices (screen side)', () => {
  it('refuses a rating outside 0 to 5 with a plain message, and accepts stars in range', () => {
    const rating = (value: string) => validateFields({ ...NONE, rating: { choice: 'set', value } })
    expect(rating('6')).toBe('Rating must be from 0 to 5 stars, such as 3.5. Values outside that are not saved.')
    expect(rating('5.5')).toContain('Rating must be from 0 to 5 stars')
    expect(rating('abc')).toContain('Rating must be from 0 to 5 stars')
    expect(rating('')).toContain('Rating must be from 0 to 5 stars')
    expect(rating('0')).toBeNull()
    expect(rating('3.5')).toBeNull()
    expect(rating('5')).toBeNull()
  })

  it('treats a rating left alone as no problem and no choice', () => {
    expect(validateFields(NONE)).toBeNull()
    expect(hasFields(NONE)).toBe(false)
  })

  it('isStars allows at most two decimals and at most 5', () => {
    expect(isStars('4.25')).toBe(true)
    expect(isStars('4.255')).toBe(false)
    expect(isStars('5.01')).toBe(false)
  })

  it('counts any chosen field as work to keep, so leaving the screen asks first', () => {
    expect(hasFields({ ...NONE, favourite: 'set' })).toBe(true)
    expect(hasFields({ ...NONE, tidy: true })).toBe(true)
    expect(hasFields({ ...NONE, genre: { choice: 'clear', value: '' } })).toBe(true)
  })
})

describe('edit details: rating range, edges and bad text', () => {
  const rating = (value: string) => validateFields({ ...NONE, rating: { choice: 'set', value } })
  const REFUSED = 'Rating must be from 0 to 5 stars, such as 3.5. Values outside that are not saved.'

  it('refuses below 0, above the top, not a number, and a comma decimal', () => {
    for (const value of ['-1', '-0.5', '5.01', '5.5', '6', '10', 'abc', '3,5', '1e1', '3.5.1', '.5']) {
      expect(rating(value), value).toBe(REFUSED)
    }
  })

  it('accepts the exact ends and a decimal inside the range', () => {
    for (const value of ['0', '0.0', '0.5', '4.99', '5', '5.00', ' 3.5 ']) {
      expect(rating(value), value).toBeNull()
    }
  })

  it('the core refuses the same values before any card write, with the same message', () => {
    const request = (value: string) =>
      parseRequest({
        folder: 'gba',
        ids: ['0123456789abcdef'],
        version: 'a'.repeat(64),
        changes: { rating: { mode: 'set', value } }
      })
    for (const value of ['-1', '5.01', '5.5', '6', 'abc', '3,5']) {
      const result = request(value)
      expect(result.ok, value).toBe(false)
      if (!result.ok) expect(result.reason, value).toBe(REFUSED)
    }
    expect(request('0').ok).toBe(true)
    expect(request('5').ok).toBe(true)
  })
})

describe('edit details: when leaving asks (never when nothing changed)', () => {
  it('does not count a screen with nothing chosen', () => {
    expect(hasFields(NONE)).toBe(false)
  })

  it('does not count text that was typed and then deleted', () => {
    expect(hasFields({ ...NONE, genre: { choice: 'set', value: '' } })).toBe(false)
    expect(hasFields({ ...NONE, rating: { choice: 'set', value: '   ' } })).toBe(false)
  })

  it('does not count a tick that was turned off again', () => {
    expect(hasFields({ ...NONE, tidy: false })).toBe(false)
    expect(hasFields({ ...NONE, favourite: 'leave' })).toBe(false)
  })

  it('asks for a real choice, a clear, a flag or a tidy tick', () => {
    expect(hasFields({ ...NONE, rating: { choice: 'set', value: '3' } })).toBe(true)
    expect(hasFields({ ...NONE, rating: { choice: 'clear', value: '' } })).toBe(true)
    expect(hasFields({ ...NONE, hidden: 'clear' })).toBe(true)
    expect(hasFields({ ...NONE, tidy: true })).toBe(true)
  })

  it('uses one plain sentence for the question', () => {
    expect(LEAVE_TEXT).toBe('Leave without applying? Your choices and preview will be dropped.')
  })
})
