/**
 * Window side of Safe Files. The window sends ids, yes/no and the key text; it never receives a path.
 * The key is typed once, saved encrypted, and never sent back: the window only learns whether one is saved.
 */
import { app, ipcMain, safeStorage, shell } from 'electron'
import { join } from 'node:path'
import { keyStoreFrom } from './safe-files-keys'
import { SafeFilesService } from './safe-files-service'

export const KEY_PAGE = 'https://www.virustotal.com/gui/my-apikey'
export const QUEUE_FILE = 'safe-files.json'

export interface SafeFilesStatus {
  canProtect: boolean
  hasKey: boolean
  consent: boolean
  /** The line for a damaged queue file that was moved aside, or null. */
  note: string | null
  /** True when the queue file exists but cannot be read: nothing is saved until it can. */
  unreadable: boolean
}

let service: SafeFilesService | null = null

/**
 * A test-only address for the check: a local server on 127.0.0.1, set by RK3326_SAFE_FILES_TEST_BASE, and only in a
 * development run (never in a packaged app). Anything else is ignored, so the real service is always used by default.
 */
export function testBaseFrom(env: NodeJS.ProcessEnv, isPackaged: boolean): string | undefined {
  if (isPackaged) return undefined
  const value = env['RK3326_SAFE_FILES_TEST_BASE']
  return value && /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(value) ? value : undefined
}

/** One service for the app, made when first used. Its queue file lives in the app's own data folder. */
export function safeFilesService(): SafeFilesService {
  if (!service) {
    service = new SafeFilesService({
      file: join(app.getPath('userData'), QUEUE_FILE),
      keyStore: keyStoreFrom(safeStorage, process.platform),
      base: testBaseFrom(process.env, app.isPackaged),
    })
  }
  return service
}

export async function safeFilesStatus(): Promise<SafeFilesStatus> {
  const s = safeFilesService()
  const q = await s.load()
  return { canProtect: s.canProtectKey(), hasKey: await s.hasKey(), consent: q.consent, note: await s.setAsideNote(), unreadable: await s.isUnreadable() }
}

export function registerSafeFilesHandlers(): void {
  ipcMain.handle('safe-files:status', (): Promise<SafeFilesStatus> => safeFilesStatus())

  ipcMain.handle('safe-files:consent', async (_event, yes: unknown): Promise<SafeFilesStatus> => {
    if (yes !== true) throw new Error('Say yes to continue.')
    await safeFilesService().giveConsent()
    return safeFilesStatus()
  })

  ipcMain.handle('safe-files:save-key', async (_event, key: unknown): Promise<{ ok: boolean; reason?: string; status: SafeFilesStatus }> => {
    if (typeof key !== 'string' || key.length > 200) return { ok: false, reason: 'empty', status: await safeFilesStatus() }
    const result = await safeFilesService().saveKey(key)
    return { ok: result.ok, reason: result.ok ? undefined : result.reason, status: await safeFilesStatus() }
  })

  ipcMain.handle('safe-files:remove-key', async (): Promise<SafeFilesStatus> => {
    await safeFilesService().removeKey()
    return safeFilesStatus()
  })

  // Fixed address: the page where the person makes a free key. Opened in the browser, never in the app.
  ipcMain.handle('safe-files:open-key-page', (): Promise<void> => shell.openExternal(KEY_PAGE))
}
