/**
 * The key store for Safe Files, built on Electron's safeStorage. On Linux, a backend that stores keys in plain text
 * (or one we can't name) counts as "can't protect", so the app refuses to save the key rather than write it weakly.
 */
import type { KeyStore } from './safe-files-service'

/** The part of Electron's safeStorage we use. Passed in so tests can fake it. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(s: string): Buffer
  decryptString(b: Buffer): string
  getSelectedStorageBackend?(): string
}

const WEAK_LINUX_BACKENDS = new Set(['basic_text', 'unknown'])

/** True when the system can protect a key: safeStorage is up, and on Linux the backend is not plain text. */
export function canProtect(ss: SafeStorageLike, platform: NodeJS.Platform): boolean {
  if (!ss.isEncryptionAvailable()) return false
  if (platform === 'linux') {
    const backend = ss.getSelectedStorageBackend?.() ?? 'unknown'
    if (WEAK_LINUX_BACKENDS.has(backend)) return false
  }
  return true
}

/** A KeyStore over safeStorage. Refuses to encrypt when the system can't protect a key. */
export function keyStoreFrom(ss: SafeStorageLike, platform: NodeJS.Platform): KeyStore {
  return {
    isEncryptionAvailable: () => canProtect(ss, platform),
    encryptString: (s) => {
      if (!canProtect(ss, platform)) throw new Error('no-protection')
      return ss.encryptString(s)
    },
    decryptString: (b) => ss.decryptString(b),
  }
}
