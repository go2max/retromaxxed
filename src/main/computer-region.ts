import { app, ipcMain } from 'electron'
import { countryFromLocale, regionForCountry } from '../core/computer-region'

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

export function registerComputerRegion(): void {
  ipcMain.handle('region:computer', (): ComputerRegion => computerRegion())
}
