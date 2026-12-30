import { describe, expect, it } from 'vitest'
import { languageFromLocale, validLanguage } from '../src/core/person-language'

describe('the person\u2019s language', () => {
  it('reads the computer locale, with or without a region', () => {
    expect(languageFromLocale('en-GB')).toBe('English')
    expect(languageFromLocale('fr')).toBe('French')
    expect(languageFromLocale('pt_BR')).toBe('Portuguese')
    expect(languageFromLocale('nb-NO')).toBe('Norwegian')
  })

  it('gives nothing for a locale it does not know, or a value that is not text', () => {
    expect(languageFromLocale('xx-YY')).toBeNull()
    expect(languageFromLocale('')).toBeNull()
    expect(languageFromLocale(42)).toBeNull()
    expect(languageFromLocale(undefined)).toBeNull()
  })

  it('accepts only a language name the app knows when the person changes it', () => {
    expect(validLanguage('French')).toBe('French')
    expect(validLanguage(' English ')).toBe('English')
    expect(validLanguage('Klingon')).toBeNull()
    expect(validLanguage('<script>')).toBeNull()
    expect(validLanguage(null)).toBeNull()
  })
})
