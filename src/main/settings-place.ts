import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import { APP_FOLDER, OLD_APP_FOLDER, chooseSettingsPlace, canWriteFolder, pickFolderName, type SettingsPlace } from '../core/settings-place'

let chosen: SettingsPlace | null = null

/**
 * Picks the settings folder and sets it as the user data folder. Must run before the single-instance lock and
 * app.whenReady, because Electron reads the user data folder early.
 */
export function applySettingsPlace(): void {
  // Electron names the user data folder after productName (RetroMaxxed). Pin it to the folder from before 1.0.0 when
  // that one exists, so an upgrade finds the same settings. Set first: nothing reads userData before this.
  app.setPath('userData', join(app.getPath('appData'), pickFolderName(OLD_APP_FOLDER, APP_FOLDER, existsSync, app.getPath('appData'))))
  const portableDir = process.env['PORTABLE_EXECUTABLE_DIR'] || null
  chosen = chooseSettingsPlace({ portableDir, perUserDir: app.getPath('userData'), canWrite: canWriteFolder })
  if (chosen.kind === 'next-to-app') app.setPath('userData', chosen.folder)
}

/** The one calm sentence for the window, or null. Fixed words only: never a folder. */
export function settingsPlaceNote(): string | null {
  return chosen?.note ?? null
}

export function registerSettingsPlaceHandlers(): void {
  ipcMain.handle('settings-place:note', (): string | null => settingsPlaceNote())
}
