import { REGIONS } from '../../core/duplicates'
import { LANGUAGE_CHOICES } from '../../core/game-release'
import type { ChosenDuplicates } from '../../core/duplicate-choices'

/*
 * The region and language the person picked for the duplicate rules. Kept in this window's storage, as the region
 * always was. null means not picked yet (this computer's settings apply); '' means "No preference".
 */

const REGION_KEY = 'rk3326-studio.preferredRegion'
const LANGUAGE_KEY = 'rk3326-studio.preferredLanguage'

/** The person's own saved region, or null when they have not chosen one. */
export function readSavedRegion(): string | null {
  try {
    const saved = window.localStorage.getItem(REGION_KEY)
    if (saved && REGIONS.includes(saved)) return saved
  } catch {
    // Storage can be blocked. The computer's settings still work.
  }
  return null
}

export function saveRegion(region: string): void {
  try {
    window.localStorage.setItem(REGION_KEY, region)
  } catch {
    // Not saved, but the choice still applies for this session.
  }
}

/** The person's own saved language: a name from the list, '' for "No preference", or null when not chosen. */
export function readSavedLanguage(): string | null {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_KEY)
    if (saved === '') return ''
    if (saved && LANGUAGE_CHOICES.includes(saved)) return saved
  } catch {
    // Storage can be blocked. The computer's settings still work.
  }
  return null
}

export function saveLanguage(language: string): void {
  try {
    window.localStorage.setItem(LANGUAGE_KEY, language)
  } catch {
    // Not saved, but the choice still applies for this session.
  }
}

/** What the person picked, for the handheld save and the Space Saver. Anything not picked is null. */
export function chosenDuplicates(): ChosenDuplicates {
  return { region: readSavedRegion(), language: readSavedLanguage() }
}
