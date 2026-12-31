import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkLocales, LANGUAGE_CODES } from '../scripts/locale-rules.mjs'
import { MOVED_FILES, readSources, runCheck, ROOT } from '../scripts/check-locales.mjs'

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const files = Object.fromEntries(LANGUAGE_CODES.map((code) => [code, read(`data/locales/${code}.json`)])) as Record<string, string>
const englishOnly = read('data/locales/english-only.json')
const source = readSources(join(ROOT, 'src'))

function problemsWith(change: Partial<Record<string, string>>, extra: Record<string, string> = {}) {
  return checkLocales({ texts: { ...files, ...change }, englishOnlyText: englishOnly, sourceText: source, movedFiles: extra }).problems
}

describe('the shipped locale files', () => {
  it('have no problems: none missing, unused, broken, short of a placeholder, or too long', () => {
    expect(runCheck().problems).toEqual([])
  })

  it('translate every key except the English-only list, and a screen is all or nothing', () => {
    const en = JSON.parse(files['en']!) as Record<string, string>
    for (const code of LANGUAGE_CODES.slice(1)) {
      const other = JSON.parse(files[code]!) as Record<string, string>
      for (const key of Object.keys(en)) {
        if (key.startsWith('_')) continue
        expect(key in other, `${code} ${key}`).toBe(!JSON.parse(englishOnly).includes(key))
      }
    }
  })

  it('mark the "Not checked" words, which the Settings page shows for every language but English', () => {
    expect(read('src/renderer/src/Settings.tsx')).toContain("t('language.unchecked')")
    expect(JSON.parse(files['en']!)['language.unchecked']).toBe('Not checked by a native speaker yet')
  })
})

describe('the checks catch what they should', () => {
  const en = JSON.parse(files['en']!) as Record<string, string>

  it('a key missing in a language', () => {
    const de = JSON.parse(files['de']!) as Record<string, string>
    delete de['nav.start']
    expect(problemsWith({ de: JSON.stringify(de) }).join('\n')).toContain('de.json: nav.start is missing')
  })

  it('a key nobody uses', () => {
    expect(problemsWith({ en: JSON.stringify({ ...en, 'nav.nobodyUses': 'x' }) }).join('\n')).toContain('nav.nobodyUses is not used')
  })

  it('a broken file', () => {
    expect(problemsWith({ fr: '{ not json' })).toContain('fr.json: not valid JSON')
  })

  it('a placeholder that is dropped (the file name, a count)', () => {
    const de = JSON.parse(files['de']!) as Record<string, string>
    de['update.running'] = 'Version läuft.'
    expect(problemsWith({ de: JSON.stringify(de) }).join('\n')).toContain('de.json: update.running lost {version}')
  })

  it('a placeholder that English does not have', () => {
    const es = JSON.parse(files['es']!) as Record<string, string>
    es['nav.start'] = 'Inicio {count}'
    expect(problemsWith({ es: JSON.stringify(es) }).join('\n')).toContain('has {count}, which English does not have')
  })

  it('a text much longer than English', () => {
    const es = JSON.parse(files['es']!) as Record<string, string>
    es['page.games'] = 'Juegos y todas las partidas guardadas y los archivos de cada juego de esta tarjeta'
    expect(problemsWith({ es: JSON.stringify(es) }).join('\n')).toContain('page.games is much longer than English')
  })

  it('a screen translated only in part', () => {
    const pt = JSON.parse(files['pt']!) as Record<string, string>
    delete pt['page.logs']
    expect(problemsWith({ pt: JSON.stringify(pt) }).join('\n')).toContain('the page screen is only partly translated')
  })

  it('a plural with no .other form', () => {
    const fr = JSON.parse(files['fr']!) as Record<string, string>
    delete fr['update.checkedHours.other']
    expect(problemsWith({ fr: JSON.stringify(fr) }).join('\n')).toContain('needs both .one and .other')
  })

  it('a card text that is translated when it must stay English', () => {
    const de = JSON.parse(files['de']!) as Record<string, string>
    de['language.unchecked'] = 'Noch nicht geprüft'
    expect(problemsWith({ de: JSON.stringify(de) }).join('\n')).toContain('must stay English until a native speaker checks it')
  })

  it('loose text in a moved screen', () => {
    expect(problemsWith({}, { 'Fake.tsx': '<p>Your card has problems here</p>' }).join('\n')).toContain('loose text')
  })

  it('English words written into a moved screen', () => {
    expect(problemsWith({}, { 'Fake.tsx': '<button aria-label="Settings">x</button>' }).join('\n')).toContain('written into the source')
  })

  it('a mismatched brace is broken', () => {
    const en2 = { ...en, 'nav.start': 'Start {count' }
    expect(problemsWith({ en: JSON.stringify(en2) }).join('\n')).toContain('unmatched brace')
  })
})

describe('the moved screens', () => {
  it('are listed, and each one exists', () => {
    expect(MOVED_FILES.length).toBeGreaterThanOrEqual(5)
    for (const entry of MOVED_FILES) expect(read(entry.split('#')[0]!).length).toBeGreaterThan(0)
  })

  it('keep the English-only texts out of the translation files', () => {
    const only: string[] = JSON.parse(englishOnly)
    expect(only).toEqual(expect.arrayContaining(['language.unchecked', 'about.safe', 'settings.partHowMuch']))
  })
})
