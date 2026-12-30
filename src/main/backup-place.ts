import { existsSync } from 'node:fs'
import { APP_FOLDER, OLD_APP_FOLDER, pickFolderName } from '../core/settings-place'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  checkPlace,
  copyVerified,
  forbiddenMounts,
  listCopyFiles,
  parseMounts,
  readyVault,
  removeCopied,
  writePlaceMark,
  type CopyEntry,
  type PlaceCheck,
  type PlaceRules,
  type PlaceState
} from '../core/backup-place'
import { listDrives } from '../core/drives'
import { TEMP_SUFFIX } from '../core/backup'
import { realpathOfNearest } from '../core/real-path'

/**
 * The backup and save-copy folder the owner chose. Its path lives only here, in the app's data folder.
 * The window gets a short name and the free space. A place that is missing or not usable makes the vault
 * unavailable (null), so nothing is written there or somewhere else by mistake.
 */

const SETTINGS_FILE = 'backup-place.json'

interface Settings {
  computer: string
  /** The chosen folder, or null for the default folder under Documents. */
  path: string | null
  /** The folder before the last change, for "use the old place for now". */
  previous: string | null
  /** The privacy warning was accepted for the chosen folder. */
  privacyAccepted: boolean
}


/** Short words the window shows. Each problem has one plain sentence. */
export const PLACE_WORDS: Record<string, string> = {
  missing: 'The folder is not there. A synced folder may be offline, or a disk may not be plugged in.',
  unreadable: "The folder couldn't be read, so it can't be checked. Nothing was changed.",
  'not-folder': 'That is not a folder.',
  link: 'That folder is a link to another place. Pick the real folder instead.',
  'on-card': 'That folder is on a card or a removable drive. Backups must be kept on this computer.',
  'inside-app': 'That folder is inside the app. Pick a folder outside it.',
  network: 'That is a network place. It is not supported; pick a folder on this computer.',
  'not-writable': "The app can't write to that folder.",
  'other-computer': 'That folder was written by another computer. Two computers writing to one synced folder is not supported.',
  'mark-unreadable': "The folder's mark file couldn't be read, so it can't be used safely.",
  overlap: 'That folder is inside the current backup folder, or the current one is inside it. Pick a separate folder.'
}

let settings: Settings | null = null
let settingsError = false
let state: PlaceState = { kind: 'unusable', folder: '', reason: 'not checked yet' }
let pending: { folder: string; freeBytes: number | null; marked: boolean; copies: number; unreadable: number } | null = null
let pendingStop: AbortController | null = null
let lastMoved: { from: string; to: string; copied: CopyEntry[] } | null = null

let claimBusy: () => boolean = () => false
let releaseBusy: () => void = () => {}

/** Documents, then the app's folder, then Backups. An older folder named RK3326 Studio stays in use when it is there. */
export function defaultBackupFolder(): string {
  const documents = app.getPath('documents')
  return join(documents, pickFolderName(OLD_APP_FOLDER, APP_FOLDER, existsSync, documents), 'Backups')
}

function settingsPath(): string {
  return join(app.getPath('userData'), SETTINGS_FILE)
}

async function loadSettings(): Promise<Settings> {
  if (settings) return settings
  try {
    const data = JSON.parse(await readFile(settingsPath(), 'utf8')) as Partial<Settings>
    settings = {
      computer: typeof data.computer === 'string' && data.computer ? data.computer : randomUUID(),
      path: typeof data.path === 'string' && data.path ? data.path : null,
      previous: typeof data.previous === 'string' && data.previous ? data.previous : null,
      privacyAccepted: data.privacyAccepted === true
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      settings = { computer: randomUUID(), path: null, previous: null, privacyAccepted: false }
    } else {
      settingsError = true
      settings = { computer: randomUUID(), path: null, previous: null, privacyAccepted: false }
    }
  }
  return settings
}

async function saveSettings(): Promise<void> {
  if (!settings) return
  await mkdir(app.getPath('userData'), { recursive: true })
  const target = settingsPath()
  const temp = `${target}${TEMP_SUFFIX}`
  await writeFile(temp, JSON.stringify(settings, null, 2) + '\n')
  await rename(temp, target)
}

async function chosenFolder(): Promise<string> {
  const s = await loadSettings()
  return s.path ?? defaultBackupFolder()
}

/** Everything a card or a removable drive is mounted at, from the app's own drive list. */
async function placeRules(): Promise<PlaceRules> {
  const s = await loadSettings()
  const forbidden = forbiddenMounts(await listDrives())
  const appFolders = [app.getPath('userData'), app.getAppPath(), dirname(process.execPath), process.resourcesPath, process.env.PORTABLE_EXECUTABLE_DIR]
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
  let mounts
  if (process.platform === 'linux') {
    mounts = parseMounts(await readFile('/proc/mounts', 'utf8').catch(() => ''))
  }
  return { forbidden, appFolders, computer: s.computer, mounts, home: homedir(), current: await chosenFolder() }
}

/**
 * Looks at the chosen folder again. The default folder is created when it is missing, as before. A chosen
 * folder that is missing is never created: the state says so and the vault stays closed.
 */
export async function refreshPlace(): Promise<PlaceState> {
  if (settingsError) {
    state = { kind: 'settings-unreadable' }
    return state
  }
  const folder = await chosenFolder()
  const isDefault = (await loadSettings()).path === null
  if (isDefault) await mkdir(folder, { recursive: true }).catch(() => {})
  let check: PlaceCheck
  try {
    check = await checkPlace(folder, await placeRules())
  } catch {
    state = { kind: 'unusable', folder, reason: 'unreadable' }
    return state
  }
  if (check.ok) state = { kind: 'ok', folder: check.folder, freeBytes: check.freeBytes }
  else if (check.reason === 'missing') state = { kind: 'missing', folder }
  else state = { kind: 'unusable', folder, reason: check.reason }
  return state
}

/**
 * The folder backups and save copies go to, or null while the chosen place isn't there. Called right before each
 * use: a folder that went away since the last look is not created again, and the state says it is missing.
 */
export function currentVault(): string | null {
  const next = readyVault(state)
  state = next.state
  return next.vault
}

/** Why the place isn't ready, in the words the backup result uses. */
export function placeFailureReason(): 'place-missing' | 'place-unusable' {
  return state.kind === 'missing' ? 'place-missing' : 'place-unusable'
}

function displayName(folder: string): string {
  return basename(folder) || folder
}

async function statusOf(): Promise<Record<string, unknown>> {
  const s = await loadSettings()
  const current = state
  return {
    kind: current.kind,
    name: current.kind === 'settings-unreadable' ? null : displayName(current.folder),
    reason: current.kind === 'unusable' ? current.reason : null,
    freeBytes: current.kind === 'ok' ? current.freeBytes : null,
    isDefault: s.path === null,
    privacyAccepted: s.privacyAccepted,
    canUsePrevious: current.kind !== 'ok' && current.kind !== 'settings-unreadable' && (s.previous ?? defaultBackupFolder()) !== (s.path ?? defaultBackupFolder()),
    previousName: s.previous ? displayName(s.previous) : 'the default folder',
    pending: pending ? { name: displayName(pending.folder), freeBytes: pending.freeBytes, marked: pending.marked, copies: pending.copies, unreadable: pending.unreadable } : null,
    canRemoveOld: lastMoved !== null
  }
}

function ownerWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

/**
 * Wires the IPC for the backup folder. The busy flag of the rest of the app is shared, so a copy never runs
 * with a backup or an apply.
 */
export function registerBackupPlace(busy: { claim: () => boolean; release: () => void }): void {
  claimBusy = busy.claim
  releaseBusy = busy.release

  ipcMain.handle('backup-place:status', async () => {
    await refreshPlace()
    return statusOf()
  })

  ipcMain.handle('backup-place:choose', async (event) => {
    if (pending) pending = null
    const owner = ownerWindow(event)
    const options = { title: 'Choose where backups are kept', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const folder = picked.filePaths[0]
    if (picked.canceled || !folder) return { outcome: 'cancelled' }
    let check: PlaceCheck
    try {
      check = await checkPlace(folder, await placeRules())
    } catch {
      return { outcome: 'refused', reason: 'unreadable', name: displayName(folder) }
    }
    if (!check.ok) return { outcome: 'refused', reason: check.reason, name: displayName(folder) }
    // The name is the real folder's, even when the choice was a link to it.
    const current = await chosenFolder()
    const sameAsNow = (await realpathOfNearest(resolve(current))) === check.folder
    const listed = sameAsNow ? null : await listCopyFiles(current).catch(() => null)
    const count = listed ? listed.files.length : 0
    const unreadable = listed ? listed.problems.length : 0
    pending = { folder: check.folder, freeBytes: check.freeBytes, marked: check.marked, copies: count, unreadable }
    return {
      outcome: 'picked',
      name: displayName(check.folder),
      freeBytes: check.freeBytes,
      marked: check.marked,
      copies: count,
      unreadable,
      sameAsNow,
      viaLink: check.viaLink
    }
  })

  ipcMain.handle('backup-place:cancel-choice', async () => {
    pending = null
    return statusOf()
  })

  /**
   * Moves to the picked folder. The privacy warning must be accepted first. Existing copies are copied and
   * checked; the setting changes only when every file checks out. A stopped or failed copy keeps the old place.
   */
  ipcMain.handle('backup-place:confirm', async (event, accept: unknown) => {
    if (accept !== true) return { outcome: 'refused', reason: 'privacy' }
    if (!pending) return { outcome: 'refused', reason: 'nothing-picked' }
    if (!claimBusy()) return { outcome: 'busy' }
    const target = pending
    const from = await chosenFolder()
    const sender = event.sender
    const stop = new AbortController()
    pendingStop = stop
    try {
      const s = await loadSettings()
      let copied: CopyEntry[] = []
      let kept = 0
      let problems: { rel: string; why: string }[] = []
      let stopped: 'disk-full' | 'cancelled' | null = null
      if (from !== target.folder) {
        await mkdir(target.folder, { recursive: true }).catch(() => {})
        const report = await copyVerified(from, target.folder, {
          signal: stop.signal,
          freeBytes: target.freeBytes,
          onProgress: (done, total) => {
            if (!sender.isDestroyed()) sender.send('backup-place:progress', { done, total })
          }
        })
        copied = report.copied
        kept = report.kept.length
        problems = report.problems
        stopped = report.stopped
      }
      if (problems.length > 0 || stopped) {
        return { outcome: 'stopped', reason: stopped ?? 'checks', copied: copied.length, kept, problems: problems.slice(0, 20), problemCount: problems.length }
      }
      await writePlaceMark(target.folder, s.computer)
      s.previous = s.path
      s.path = target.folder === defaultBackupFolder() ? null : target.folder
      s.privacyAccepted = true
      await saveSettings()
      lastMoved = copied.length > 0 ? { from, to: target.folder, copied } : null
      pending = null
      await refreshPlace()
      return { outcome: 'switched', copied: copied.length, kept, checked: copied.length + kept, status: await statusOf() }
    } catch {
      return { outcome: 'stopped', reason: 'other', copied: 0, kept: 0, problems: [], problemCount: 0 }
    } finally {
      pendingStop = null
      releaseBusy()
    }
  })

  ipcMain.handle('backup-place:stop', () => {
    pendingStop?.abort()
  })

  /** Removes only the old copies that were copied and checked this session. Asked for by the owner, after the move. */
  ipcMain.handle('backup-place:remove-old', async () => {
    if (!lastMoved) return { outcome: 'nothing' }
    if (!claimBusy()) return { outcome: 'busy' }
    try {
      const { from, to, copied } = lastMoved
      const result = await removeCopied(from, to, copied)
      lastMoved = null
      return { outcome: 'done', removed: result.removed, failed: result.failed.slice(0, 20), failedCount: result.failed.length }
    } finally {
      releaseBusy()
    }
  })

  ipcMain.handle('backup-place:use-previous', async () => {
    const s = await loadSettings()
    const previous = s.previous
    if ((previous ?? defaultBackupFolder()) === (s.path ?? defaultBackupFolder())) return statusOf()
    s.previous = s.path
    s.path = previous
    await saveSettings()
    await refreshPlace()
    return statusOf()
  })

  ipcMain.handle('backup-place:look-again', async () => {
    await refreshPlace()
    return statusOf()
  })
}
