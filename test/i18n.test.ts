import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LANGUAGE,
  formatDate,
  formatNumber,
  formatSize,
  parseBundle,
  readLanguageChoice,
  suggestLanguage,
  translateWith,
  type Bundle
} from '../src/core/i18n'
import { loadLocales, SHIPPED_LOCALES, t, setActiveLanguage, activeLanguage } from '../src/core/locales'

const en: Bundle = {
  'files.count.one': '{count} file',
  'files.count.other': '{count} files',
  'hello': 'Hello, {name}.',
  'only.english': 'Only in English'
}
const de: Bundle = {
  'files.count.one': '{count} Datei',
  'files.count.other': '{count} Dateien',
  'hello': 'Hallo, {name}.'
}
const bundles = { en, de, es: {}, pt: {}, fr: {} }

describe('the words helper', () => {
  it('fills named values in', () => {
    expect(translateWith('en', bundles, 'hello', { name: 'Ana' })).toBe('Hello, Ana.')
    expect(translateWith('de', bundles, 'hello', { name: 'Ana' })).toBe('Hallo, Ana.')
  })

  it('picks the plural form with Intl.PluralRules, in the language in use', () => {
    expect(translateWith('en', bundles, 'files.count', { count: 1 })).toBe('1 file')
    expect(translateWith('en', bundles, 'files.count', { count: 5 })).toBe('5 files')
    expect(translateWith('de', bundles, 'files.count', { count: 1 })).toBe('1 Datei')
    expect(translateWith('de', bundles, 'files.count', { count: 0 })).toBe('0 Dateien')
  })

  it('shows English when a language lacks the key', () => {
    expect(translateWith('fr', bundles, 'only.english')).toBe('Only in English')
    expect(translateWith('fr', bundles, 'files.count', { count: 2 })).toBe('2 files')
  })

  it('shows the key itself only when English lacks it too', () => {
    expect(translateWith('de', bundles, 'nowhere.at.all')).toBe('nowhere.at.all')
  })

  it('leaves a value that was not given as it is, so a check can see it', () => {
    expect(translateWith('en', bundles, 'hello', {})).toBe('Hello, {name}.')
  })

  it('formats numbers, sizes and dates for the language, with Intl', () => {
    expect(formatNumber(1234.5, 'de')).toBe('1.234,5')
    expect(formatNumber(1234.5, 'en')).toBe('1,234.5')
    expect(formatSize(3_500_000, 'de')).toMatch(/^3,5/)
    expect(formatSize(3_500_000, 'en')).toMatch(/^3\.5/)
    expect(formatSize(12, 'en')).toMatch(/^12\b/)
    expect(formatSize(-1, 'en')).toBe('')
    expect(formatDate(new Date(2026, 11, 31), 'en')).toMatch(/2026/)
  })

  it('reads a locale file without throwing', () => {
    expect(parseBundle('{"a":"x","b":3,"_note":"skip"}')).toEqual({ bundle: { a: 'x' }, problems: ['b: not text'] })
    expect(parseBundle('not json').problems).toEqual(['not valid JSON'])
    expect(parseBundle('[1,2]').problems).toEqual(['not an object'])
    expect(parseBundle(null).problems).toEqual(['no text'])
  })

  it('suggests a language from the computer, and never English', () => {
    expect(suggestLanguage('de-DE')).toBe('de')
    expect(suggestLanguage('pt_BR')).toBe('pt')
    expect(suggestLanguage('en-US')).toBeNull()
    expect(suggestLanguage('ja-JP')).toBeNull()
    expect(suggestLanguage(undefined)).toBeNull()
  })

  it('reads only one of the five language words from the saved choice', () => {
    expect(readLanguageChoice('fr')).toBe('fr')
    expect(readLanguageChoice('xx')).toBeNull()
    expect(readLanguageChoice(3)).toBeNull()
    expect(DEFAULT_LANGUAGE).toBe('en')
  })
})

describe('the words in use', () => {
  it('starts in English and never throws for a broken or missing file', () => {
    const broken = loadLocales({
      '/x/en.json': '{"nav.start":"Start"}',
      '/x/es.json': '{broken',
      '/x/pt.json': '[]'
    })
    expect(broken.problems.some((p) => p.startsWith('es.json'))).toBe(true)
    expect(broken.problems).toContain('fr.json: missing')
    setActiveLanguage('es', broken.bundles)
    // Spanish is broken and empty: the English words show.
    expect(translateWith('es', broken.bundles, 'nav.start')).toBe('Start')
    setActiveLanguage(DEFAULT_LANGUAGE)
  })

  it('the shipped English file is the one used when nothing was chosen', () => {
    expect(activeLanguage()).toBe('en')
    expect(t('nav.start')).toBe('Start')
    expect(SHIPPED_LOCALES.problems).toEqual([])
  })

  it('a choice that is not a language is English; a real one is used at once', () => {
    setActiveLanguage('zz' as never)
    expect(activeLanguage()).toBe('en')
    expect(t('nav.cards')).toBe('Cards')
    setActiveLanguage('de')
    expect(activeLanguage()).toBe('de')
    expect(t('nav.cards')).toBe('Karten')
    setActiveLanguage(DEFAULT_LANGUAGE)
  })
})
