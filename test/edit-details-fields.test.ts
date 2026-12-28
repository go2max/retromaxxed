import { describe, expect, it } from 'vitest'
import { hasFields, isStars, validateFields, type Fields } from '../src/renderer/src/tools/edit-details/fields'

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
