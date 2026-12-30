/*
 * The region a new person most likely wants, from the country this computer is set to. Only countries whose games
 * are sold for one region are listed; any other country returns null, and the app asks.
 */

const EUROPE = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'GB', 'CH', 'NO'
])

/** The region name the duplicate rules use, or null when the country is not known or not listed. */
export function regionForCountry(code: string | null | undefined): string | null {
  if (typeof code !== 'string') return null
  const upper = code.trim().toUpperCase()
  if (upper === 'US') return 'USA'
  if (upper === 'JP') return 'Japan'
  if (EUROPE.has(upper)) return 'Europe'
  return null
}

/** The country part of a locale such as "en-US" or "pt-BR" (the two-letter part after the language). Null when there is none. */
export function countryFromLocale(locale: string | null | undefined): string | null {
  if (typeof locale !== 'string') return null
  const match = /^[a-z]{2,3}[-_]([A-Za-z]{2})(?=[-_.@]|$)/.exec(locale.trim())
  return match ? match[1]!.toUpperCase() : null
}
