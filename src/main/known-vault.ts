/**
 * The app's side of the kept Wi-Fi list: Electron's safeStorage (the system's own key store) and the app's data folder.
 * Kept apart from the tool so the tool's rules can be tested without Electron.
 */
import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { KEPT_FILE, KeptStore, type KeyVault } from '../core/known-networks'

const NO_KEY_STORE = 'This computer has no secure key store for this app, so passwords can\'t be kept here.'
const BASIC_STORE = "This Linux desktop keeps passwords in a basic store that isn't encrypted, so passwords can't be kept here."

export const electronVault: KeyVault = {
  problem(): string | null {
    if (!safeStorage.isEncryptionAvailable()) return NO_KEY_STORE
    if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
      if (safeStorage.getSelectedStorageBackend() === 'basic_text') return BASIC_STORE
    }
    return null
  },
  seal(text: string): Buffer {
    return safeStorage.encryptString(text)
  },
  open(sealed: Buffer): string {
    return safeStorage.decryptString(sealed)
  },
  // A Mac ties the key to the app's name. The name changed in 1.0.0, so a list kept under the old name can't be opened.
  setAsideWhenUnopened: process.platform === 'darwin'
}

/** The kept list for this computer. Built when used, so importing this file costs nothing. */
export function keptStore(): KeptStore {
  return new KeptStore(join(app.getPath('userData'), KEPT_FILE), electronVault)
}
