import { app, ipcMain } from 'electron'
import { countryFromLocale, regionForCountry } from '../core/computer-region'
import { languageForLocale } from '../core/game-release'
import type { DuplicateChoices } from '../core/handheld'
import type { ChosenDuplicates } from '../core/duplicate-choices'

/** What this computer's settings say: the country code and the region it most likely means. Read only. */
export interface ComputerRegion {
  country: string | null
  region: string | null
}

export function computerRegion(): ComputerRegion {
  let country: string | null = null
  try {
    // The system's country first. Some systems give none: then the country in the locale, such as "en-US", is used.
    country = app.getLocaleCountryCode() || countryFromLocale(app.getLocale()) || null
  } catch {
    country = null
  }
  return { country, region: regionForCountry(country) }
}

/** The language this computer is set to, as the duplicate rules name it (LANGUAGE_CHOICES), or null when it is not one of them. */
export function computerLanguage(): string | null {
  try {
    return languageForLocale(app.getLocale())
  } catch {
    return null
  }
}

/** The picks the person made on the Games page, with this computer's settings for any they have not made. */
export function duplicateChoicesFor(chosen: ChosenDuplicates): DuplicateChoices {
  return { region: chosen.region ?? computerRegion().region, language: chosen.language ?? computerLanguage() }
}

export function registerComputerRegion(): void {
  ipcMain.handle('region:computer', (): ComputerRegion => computerRegion())
}
