import { describe, expect, it } from 'vitest'
import { countryFromLocale, regionForCountry } from '../src/core/computer-region'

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

describe('the country in a locale', () => {
  it('reads the country after the language', () => {
    expect(countryFromLocale('en-US')).toBe('US')
    expect(countryFromLocale('ja_JP.UTF-8')).toBe('JP')
    expect(countryFromLocale('de-DE')).toBe('DE')
  })

  it('gives none for a locale with no country', () => {
    expect(countryFromLocale('en')).toBeNull()
    expect(countryFromLocale('')).toBeNull()
    expect(countryFromLocale(undefined)).toBeNull()
  })
})
