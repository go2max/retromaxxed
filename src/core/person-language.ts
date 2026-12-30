/*
 * The person's language, for choosing which copy to keep (issue #382). Starts from the computer's setting (the
 * locale the app reports, such as "en-GB" or "fr"), and the person can change it. Pure: no Electron here. The name
 * matches the English names that game-release.ts gives languages from file names.
 */

const BY_CODE: Record<string, string> = {
  en: 'English',
  ja: 'Japanese',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  it: 'Italian',
  nl: 'Dutch',
  pt: 'Portuguese',
  sv: 'Swedish',
  no: 'Norwegian',
  nb: 'Norwegian',
  da: 'Danish',
  fi: 'Finnish',
  zh: 'Chinese',
  ko: 'Korean',
  ru: 'Russian',
  pl: 'Polish',
  hu: 'Hungarian',
  cs: 'Czech',
  el: 'Greek',
  ca: 'Catalan'
}

/** The language a computer locale names, or null when it names none this app knows (never a guess). */
export function languageFromLocale(locale: unknown): string | null {
  if (typeof locale !== 'string') return null
  const code = locale.trim().toLowerCase().split(/[-_]/)[0] ?? ''
  return BY_CODE[code] ?? null
}

/** A language the person chose or the computer gave: must be one of the names above. Anything else is refused. */
export function validLanguage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.trim()
  return Object.values(BY_CODE).includes(name) ? name : null
}
