import { describe, expect, it } from 'vitest'
import { duplicateLinesToKeep, formatSettings, parseFull, DEFAULT_SETTINGS } from '../src/core/handheld'
import { languageForLocale, LANGUAGE_CHOICES } from '../src/core/game-release'
import { regionForCountry } from '../src/core/computer-region'
import { REGIONS } from '../src/core/duplicates'

// The region and language for the duplicate rules, as the desktop writes them into settings.conf and the handheld
// reads them. Both sides use the same lists (REGIONS, LANGUAGE_CHOICES), so a value one side writes the other accepts.

describe('region and language in settings.conf', () => {
  it('writes a region and a language the computer gave, and reads them back', () => {
    const text = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, null, false, { region: 'Japan', language: 'French' })
    expect(text).toContain('\nregion=Japan\n')
    expect(text).toContain('\nlanguage=French\n')
    const back = parseFull(text).duplicates
    expect(back).toEqual({ region: 'Japan', language: 'French' })
  })

  it('writes nothing for a value the computer does not know (null), so the handheld asks', () => {
    const text = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, null, false, { region: null, language: null })
    expect(text).not.toMatch(/^region=/m)
    expect(text).not.toMatch(/^language=/m)
    expect(parseFull(text).duplicates).toBeNull()
  })

  it('reads an empty value as "no preference", which is an answer, not a missing line', () => {
    expect(parseFull('format=1\nregion=\nlanguage=\n').duplicates).toEqual({ region: '', language: '' })
  })

  it('drops a region or a language that is not in the lists, and reads the rest', () => {
    const parsed = parseFull('format=1\nregion=Narnia\nlanguage=French\n')
    expect(parsed.duplicates).toEqual({ region: null, language: 'French' })
    expect(parsed.kept).toEqual([])
    expect(parseFull('format=1\nlanguage=Klingon\n').duplicates).toBeNull()
  })

  it('every region and language the desktop can write is one the card accepts', () => {
    for (const region of REGIONS) expect(parseFull(`format=1\nregion=${region}\n`).duplicates?.region).toBe(region)
    for (const language of LANGUAGE_CHOICES) expect(parseFull(`format=1\nlanguage=${language}\n`).duplicates?.language).toBe(language)
  })

  it('keeps the card\'s own answer on a save, and fills in only what the card lacks from this computer', () => {
    expect(duplicateLinesToKeep({ region: '', language: null }, { region: 'USA', language: 'English' })).toEqual({ region: '', language: 'English' })
    expect(duplicateLinesToKeep(null, { region: 'Europe', language: null })).toEqual({ region: 'Europe', language: null })
    expect(duplicateLinesToKeep(null, { region: null, language: null })).toBeNull()
    expect(duplicateLinesToKeep(null, null)).toBeNull()
  })

  it('a rewrite of the file keeps the region and language lines', () => {
    const first = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1, null, null, false, { region: 'USA', language: 'English' })
    const parsed = parseFull(first)
    const again = formatSettings(parsed.settings, parsed.removeRequested, parsed.choices, parsed.kept, parsed.menu, 1, parsed.theme, parsed.helpLevel, false, parsed.duplicates)
    expect(parseFull(again).duplicates).toEqual({ region: 'USA', language: 'English' })
  })
})

describe('the computer side', () => {
  it('a locale gives its language as the rules name it, or nothing it does not know', () => {
    expect(languageForLocale('fr-FR')).toBe('French')
    expect(languageForLocale('en')).toBe('English')
    expect(languageForLocale('ja_JP')).toBe('Japanese')
    expect(languageForLocale('zh-CN')).toBe('Chinese')
    expect(languageForLocale('xx-YY')).toBeNull()
    expect(languageForLocale('')).toBeNull()
    expect(languageForLocale(null)).toBeNull()
  })

  it('the country gives its region, as before', () => {
    expect(regionForCountry('US')).toBe('USA')
    expect(regionForCountry('JP')).toBe('Japan')
    expect(regionForCountry('FR')).toBe('Europe')
    expect(regionForCountry('BR')).toBeNull()
  })
})
