/**
 * Words in the person's language (#86). Electron-free, so the tests, the main process and the window all use it.
 *
 * Rules:
 * - One key per whole sentence. Never join pieces of sentences: word order differs between languages.
 * - Values go in as {name}. Plurals use key.one / key.other (and the other Intl categories) with a `count` value.
 * - A key missing in the chosen language shows the English text. A key missing in English shows the key itself
 *   (the check script and the tests stop that from shipping).
 * - Numbers, sizes and dates use Intl for the chosen language.
 * - The computer's language is only a suggestion. English stays until the person chooses one (Settings, "Language").
 */

export const LANGUAGES = [
  { id: 'en', name: 'English', intl: 'en' },
  { id: 'es', name: 'Español', intl: 'es' },
  { id: 'pt', name: 'Português', intl: 'pt-BR' },
  { id: 'fr', name: 'Français', intl: 'fr' },
  { id: 'de', name: 'Deutsch', intl: 'de' }
] as const

export type LanguageId = (typeof LANGUAGES)[number]['id']
export const DEFAULT_LANGUAGE: LanguageId = 'en'
export const LANGUAGE_IDS: readonly string[] = LANGUAGES.map((l) => l.id)

/** The languages other than English. Each is marked "Not checked by a native speaker yet" until someone checks it. */
export const UNCHECKED_LANGUAGES: readonly LanguageId[] = ['es', 'pt', 'fr', 'de']

/** The saved choice, kept in the app's own data folder. */
export const LANGUAGE_FILE = 'language.json'

/** A flat list of key → text. */
export type Bundle = Readonly<Record<string, string>>

export function isLanguageId(value: unknown): value is LanguageId {
  return typeof value === 'string' && LANGUAGE_IDS.includes(value)
}

/** Reads the saved choice. Anything unknown (or a damaged file) is null: the person has not chosen. */
export function readLanguageChoice(value: unknown): LanguageId | null {
  return isLanguageId(value) ? value : null
}

/**
 * The suggestion from the computer's language ("de-DE", "pt_BR", "fr"). Only a suggestion: it is shown in Settings,
 * never applied by itself. Null when the language is English or not one of ours.
 */
export function suggestLanguage(systemLocale: unknown): LanguageId | null {
  if (typeof systemLocale !== 'string') return null
  const first = systemLocale.trim().toLowerCase().split(/[-_]/)[0]
  if (!isLanguageId(first) || first === DEFAULT_LANGUAGE) return null
  return first
}

/** The Intl locale for a language. */
export function intlLocale(lang: LanguageId): string {
  return LANGUAGES.find((l) => l.id === lang)?.intl ?? 'en'
}

/**
 * Reads one locale file's text. Never throws: a file that is not JSON, not an object, or has values that are not text
 * gives its good parts and a list of problems. A broken file must never stop the app.
 */
export function parseBundle(text: string | null | undefined): { bundle: Record<string, string>; problems: string[] } {
  const bundle: Record<string, string> = {}
  const problems: string[] = []
  if (typeof text !== 'string') return { bundle, problems: ['no text'] }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { bundle, problems: ['not valid JSON'] }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { bundle, problems: ['not an object'] }
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (key.startsWith('_')) continue // notes for translators, e.g. "_about"
    if (typeof value !== 'string') problems.push(`${key}: not text`)
    else bundle[key] = value
  }
  return { bundle, problems }
}

export type Translator = (key: string, values?: Readonly<Record<string, string | number>>) => string

/** The text for one key in one language, with the values filled in. */
export function translateWith(
  lang: LanguageId,
  bundles: Readonly<Record<string, Bundle>>,
  key: string,
  values?: Readonly<Record<string, string | number>>
): string {
  const own = bundles[lang] ?? {}
  const english = bundles[DEFAULT_LANGUAGE] ?? {}
  let template: string | undefined
  if (values && typeof values['count'] === 'number') {
    const category = new Intl.PluralRules(intlLocale(lang)).select(values['count'])
    template = pick(own, english, `${key}.${category}`) ?? pick(own, english, `${key}.other`)
  }
  template ??= pick(own, english, key) ?? key
  return fill(template, values, lang)
}

function pick(own: Bundle, english: Bundle, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(own, key) ? own[key] : Object.prototype.hasOwnProperty.call(english, key) ? english[key] : undefined
}

/** Puts {name} values in. A name with no value is left as it is, so the check script and the tests can see it. */
function fill(template: string, values: Readonly<Record<string, string | number>> | undefined, lang: LanguageId): string {
  if (!values) return template
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) return whole
    const value = values[name]
    return typeof value === 'number' ? formatNumber(value, lang) : String(value)
  })
}

export function formatNumber(value: number, lang: LanguageId): string {
  return new Intl.NumberFormat(intlLocale(lang)).format(value)
}

/** A size in bytes in words: "3.5 MB", "3,5 Mo", "3,5 MB". Units come from Intl, so the decimal mark is right. */
export function formatSize(bytes: number, lang: LanguageId): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const
  let value = bytes
  let index = 0
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000
    index++
  }
  const digits = index === 0 ? 0 : 1
  return new Intl.NumberFormat(intlLocale(lang), {
    style: 'unit',
    unit: units[index],
    unitDisplay: 'short',
    maximumFractionDigits: digits
  }).format(value)
}

export function formatDate(date: Date, lang: LanguageId): string {
  return new Intl.DateTimeFormat(intlLocale(lang), { dateStyle: 'medium' }).format(date)
}

/** A date and time in words, for the language ("1 Jan 2026, 10:00"). */
export function formatDateTime(date: Date, lang: LanguageId): string {
  return new Intl.DateTimeFormat(intlLocale(lang), { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}
