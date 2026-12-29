import { describe, expect, it } from 'vitest'
import { regionForCountry } from '../src/core/computer-region'

describe('the region from this computer\'s country', () => {
  it('maps the countries whose games are sold for one region', () => {
    expect(regionForCountry('US')).toBe('USA')
    expect(regionForCountry('jp')).toBe('Japan')
    expect(regionForCountry('DE')).toBe('Europe')
    expect(regionForCountry(' GB ')).toBe('Europe')
  })

  it('asks for any other or unknown country, never guesses', () => {
    expect(regionForCountry('BR')).toBeNull()
    expect(regionForCountry('')).toBeNull()
    expect(regionForCountry(null)).toBeNull()
    expect(regionForCountry(undefined)).toBeNull()
  })
})
