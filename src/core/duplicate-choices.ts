/*
 * The region and language the person picked for the duplicate rules on the Games page (issue: "Your language").
 * A value is a name from the rules' own lists (REGIONS, LANGUAGE_CHOICES). '' means "No preference" (or "Ask me"
 * for the region). null means the person has not picked, so this computer's settings are used instead.
 * Values from the window are untrusted: anything not on the lists is refused, never passed on.
 */

import { REGIONS } from './duplicates'
import { LANGUAGE_CHOICES } from './game-release'

export interface ChosenDuplicates {
  region: string | null
  language: string | null
}

const NOT_PICKED: ChosenDuplicates = { region: null, language: null }

/** Checks a value from the window. Returns the choices, or null when the value is not the right shape or has a name not on a list. */
export function validChosenDuplicates(value: unknown): ChosenDuplicates | null {
  if (value === undefined || value === null) return NOT_PICKED
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const { region, language } = value as Record<string, unknown>
  const regionOk = region === undefined || region === null || region === '' || (typeof region === 'string' && REGIONS.includes(region))
  const languageOk = language === undefined || language === null || language === '' || (typeof language === 'string' && LANGUAGE_CHOICES.includes(language))
  if (!regionOk || !languageOk) return null
  return { region: typeof region === 'string' ? region : null, language: typeof language === 'string' ? language : null }
}
