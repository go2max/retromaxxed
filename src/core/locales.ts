/**
 * The locale files (data/locales/*.json) read once, and the language in use. The window and the main process both
 * call t() from here. The files are read as text and parsed at run time, so a broken file only loses its own words.
 */
import { DEFAULT_LANGUAGE, LANGUAGE_IDS, parseBundle, translateWith, type Bundle, type LanguageId, type Translator } from './i18n'

const files = import.meta.glob<string>('../../data/locales/*.json', { eager: true, query: '?raw', import: 'default' })

export type LoadedLocales = { bundles: Record<string, Bundle>; problems: string[] }

/** Reads every locale file given as {path: text}. A missing or broken file is a problem to report, never a throw. */
export function loadLocales(texts: Readonly<Record<string, string>>): LoadedLocales {
  const bundles: Record<string, Bundle> = {}
  const problems: string[] = []
  for (const id of LANGUAGE_IDS) {
    const path = Object.keys(texts).find((p) => p.replace(/\\/g, '/').endsWith(`/${id}.json`))
    if (path === undefined) {
      problems.push(`${id}.json: missing`)
      bundles[id] = {}
      continue
    }
    const parsed = parseBundle(texts[path])
    for (const problem of parsed.problems) problems.push(`${id}.json: ${problem}`)
    bundles[id] = parsed.bundle
  }
  return { bundles, problems }
}

/** The bundles shipped with the app. Read at start. */
export const SHIPPED_LOCALES: LoadedLocales = loadLocales(files)

let active: { lang: LanguageId; translate: Translator } = {
  lang: DEFAULT_LANGUAGE,
  translate: (key, values) => translateWith(DEFAULT_LANGUAGE, SHIPPED_LOCALES.bundles, key, values)
}

/** Sets the language in use. Unknown languages are English. */
export function setActiveLanguage(lang: LanguageId, bundles: Readonly<Record<string, Bundle>> = SHIPPED_LOCALES.bundles): void {
  const safe: LanguageId = (LANGUAGE_IDS as readonly string[]).includes(lang) ? lang : DEFAULT_LANGUAGE
  active = { lang: safe, translate: (key, values) => translateWith(safe, bundles, key, values) }
}

export function activeLanguage(): LanguageId {
  return active.lang
}

/** The words for a key in the language in use. */
export function t(key: string, values?: Readonly<Record<string, string | number>>): string {
  return active.translate(key, values)
}
