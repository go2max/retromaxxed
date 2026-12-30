/**
 * Where the app keeps its settings, history and small records. Electron-free, so the tests can load it.
 *
 * The portable Windows copy keeps its folder next to the app, so it still works after the folder is moved to another
 * computer or drive letter. If that folder can't be written, the per-user folder is used and the person is told. If
 * neither can be written, the app keeps working and says that changes will not be kept.
 */
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Folder names. The app was called RK3326 Studio before 1.0.0, and its data is in the folders with that name. An existing
 * old folder is kept in use, never moved or copied: changing the name would look as if the settings were gone.
 */
export const APP_FOLDER = 'RetroMaxxed'
export const OLD_APP_FOLDER = 'RK3326 Studio'
export const PORTABLE_DATA_FOLDER = 'RetroMaxxed data'
export const OLD_PORTABLE_DATA_FOLDER = 'RK3326 Studio data'

/** The folder name to use: the old one when it exists (even if the new one exists too), else the new one. */
export function pickFolderName(oldName: string, newName: string, exists: (path: string) => boolean, parent: string): string {
  return exists(join(parent, oldName)) ? oldName : newName
}

export type SettingsPlaceKind = 'next-to-app' | 'per-user' | 'not-saved'

export interface SettingsPlace {
  /** The folder to use as the app's user data folder. */
  folder: string
  kind: SettingsPlaceKind
  /** One calm sentence for the window, or null when nothing needs saying. */
  note: string | null
}

export const NOTE_PER_USER =
  "This copy can't keep settings next to the app, so your settings are kept in your user folder instead."
export const NOTE_NOT_SAVED = "Settings can't be saved on this computer. Changes will last only until you close the app."

/** True when a file can be created and removed in the folder. Checks by writing, because read-only flags don't mean much on Windows. */
export function canWriteFolder(folder: string): boolean {
  const probe = join(folder, `.write-check-${process.pid}`)
  try {
    mkdirSync(folder, { recursive: true })
    writeFileSync(probe, 'ok')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

/**
 * Chooses the settings folder. `portableDir` is the folder that holds the portable app, or null when it is not portable.
 * `canWrite` is injected so the tests can use temp folders.
 */
export function chooseSettingsPlace(input: {
  portableDir: string | null
  perUserDir: string
  canWrite: (folder: string) => boolean
  /** Whether a folder exists. Only used to keep an old portable folder in use; defaults to a real check. */
  exists?: (path: string) => boolean
}): SettingsPlace {
  if (input.portableDir !== null) {
    const exists = input.exists ?? ((path: string) => existsSync(path))
    const beside = join(input.portableDir, pickFolderName(OLD_PORTABLE_DATA_FOLDER, PORTABLE_DATA_FOLDER, exists, input.portableDir))
    if (input.canWrite(beside)) return { folder: beside, kind: 'next-to-app', note: null }
    if (input.canWrite(input.perUserDir)) return { folder: input.perUserDir, kind: 'per-user', note: NOTE_PER_USER }
    return { folder: input.perUserDir, kind: 'not-saved', note: NOTE_NOT_SAVED }
  }
  if (input.canWrite(input.perUserDir)) return { folder: input.perUserDir, kind: 'per-user', note: null }
  return { folder: input.perUserDir, kind: 'not-saved', note: NOTE_NOT_SAVED }
}
