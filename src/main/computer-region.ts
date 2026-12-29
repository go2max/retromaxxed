import { app, ipcMain } from 'electron'
import { regionForCountry } from '../core/computer-region'

/** What this computer's settings say: the country code and the region it most likely means. Read only. */
export interface ComputerRegion {
  country: string | null
  region: string | null
}

export function computerRegion(): ComputerRegion {
  let country: string | null = null
  try {
    country = app.getLocaleCountryCode() || null
  } catch {
    country = null
  }
  return { country, region: regionForCountry(country) }
}

export function registerComputerRegion(): void {
  ipcMain.handle('region:computer', (): ComputerRegion => computerRegion())
}
