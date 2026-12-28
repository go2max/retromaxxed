/**
 * The app's own update check, run in the main process. The rules are in src/core/app-update.ts.
 *
 * What it does: asks GitHub for the newest published release, once per start, a little after the window opens. If a
 * newer file exists for this system, it downloads it, checks its size and SHA-256 against the release's list, and
 * saves it in the Downloads folder under a new name. It never runs the file, never replaces this app and never
 * removes the quarantine mark. The window only sees a short state and the file's name.
 *
 * Busy: nothing is downloaded or saved while a card job holds the busy flag or a change plan is open. The check waits
 * and tries again later, quietly.
 */
import { app, ipcMain, net, shell } from 'electron'
import { readFileSync } from 'node:fs'
import { lstat, link, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import {
  checkDownload,
  DownloadRefused,
  DEFAULT_UPDATE_SETTINGS,
  downloadBytes,
  fileNameFor,
  isNewer,
  LATEST_API,
  MAX_FILE_BYTES,
  MAX_JSON_BYTES,
  nameAt,
  parseRelease,
  parseSums,
  readUpdateSettings,
  RELEASES_PAGE,
  SUMS_NAME,
  versionText,
  parseVersion,
  type AppUpdateSettings,
  type FetchLike,
  type Release
} from '../core/app-update'

export const SETTINGS_FILE = 'app-update.json'
const FIRST_CHECK_MS = 20_000
const RETRY_BUSY_MS = 10 * 60_000
const JSON_LIMITS = { maxBytes: MAX_JSON_BYTES, stallMs: 15_000, overallMs: 20_000 }
const FILE_LIMITS = { maxBytes: MAX_FILE_BYTES, stallMs: 60_000, overallMs: 15 * 60_000 }
/** Tests only: a shorter stall limit, so a stalled download can be checked in seconds. */
let testStallMs: number | null = null

/** What the window may show. No paths: only a file name and a version. */
export type UpdateState =
  | { kind: 'off' }
  | { kind: 'idle'; enabled: true; skipped: string | null }
  | { kind: 'checking' }
  | { kind: 'waiting' }
  | { kind: 'current' }
  | { kind: 'skipped'; version: string }
  | { kind: 'ready'; version: string; fileName: string }
  | { kind: 'no-file'; version: string; page: string }
  | { kind: 'failed'; reason: string }

let settings: AppUpdateSettings = { ...DEFAULT_UPDATE_SETTINGS }
let state: UpdateState = { kind: 'idle', enabled: true, skipped: null }
let running: Promise<void> | null = null
/** The saved file, kept only here. The window gets its name. */
let savedPath: string | null = null
let retryTimer: NodeJS.Timeout | null = null
/** Set by the caller: true when no card job holds the busy flag and no change plan is open. */
let isFree: () => boolean = () => false
/** The version this app runs. Read at start. */
const current = parseVersion(app.getVersion()) ?? [0, 0, 0]

const netFetch: FetchLike = (url, init) =>
  net.fetch(url, { redirect: 'manual', credentials: 'omit', signal: init.signal, headers: { accept: 'application/vnd.github+json', 'user-agent': 'RK3326-Studio' } })
/** The way the check talks to GitHub. Only the tests replace it. */
let fetchFn: FetchLike = netFetch
let downloadsFolder: (() => string) | null = null

function settingsPath(): string {
  return join(app.getPath('userData'), SETTINGS_FILE)
}

function loadSettings(): void {
  try {
    settings = readUpdateSettings(JSON.parse(readFileSync(settingsPath(), 'utf8')))
  } catch {
    settings = { ...DEFAULT_UPDATE_SETTINGS }
  }
  state = settings.enabled ? { kind: 'idle', enabled: true, skipped: settings.skipped } : { kind: 'off' }
}

async function saveSettings(next: AppUpdateSettings): Promise<void> {
  const path = settingsPath()
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(next, null, 2), 'utf8')
  await rename(temp, path)
  settings = next
}

/** Starts the check on start: a little after the window opens, so the start itself is not slowed. */
export function startUpdateChecks(freeNow: () => boolean): void {
  isFree = freeNow
  loadSettings()
  if (!settings.enabled) return
  const timer = setTimeout(() => void runCheck(false), FIRST_CHECK_MS)
  timer.unref()
}

/** Runs one check at a time. A manual check says what happened; an automatic one stays quiet. */
function runCheck(manual: boolean): Promise<void> {
  if (running) return running
  running = doCheck(manual).finally(() => {
    running = null
  })
  return running
}

function scheduleRetry(): void {
  if (retryTimer) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    void runCheck(false)
  }, RETRY_BUSY_MS)
  retryTimer.unref()
}

async function doCheck(manual: boolean): Promise<void> {
  if (!settings.enabled) {
    state = { kind: 'off' }
    return
  }
  if (!isFree()) {
    if (manual) state = { kind: 'waiting' }
    else scheduleRetry()
    return
  }
  state = { kind: 'checking' }
  try {
    const release = await fetchRelease()
    if (!release || !isNewer(release.version, current)) {
      state = { kind: 'current' }
      return
    }
    const version = versionText(release.version)
    if (settings.skipped === version) {
      state = { kind: 'skipped', version }
      return
    }
    await downloadFor(release, version)
  } catch (error) {
    if (error instanceof DownloadRefused) {
      state = { kind: 'failed', reason: refusalText(error.problem) }
    } else {
      state = { kind: 'failed', reason: "Couldn't check. Try again later." }
    }
    // Automatic checks stay quiet about failures. Only the window's own check shows the line.
    if (!manual) state = { kind: 'idle', enabled: true, skipped: settings.skipped }
  }
}

/** The newest published release, or null when the newest one is a draft or pre-release (never offered). */
async function fetchRelease(): Promise<Release | null> {
  const bytes = await downloadBytes(fetchFn, LATEST_API, JSON_LIMITS)
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new DownloadRefused('http')
  }
  const parsed = parseRelease(json)
  if (!parsed.ok) {
    if (parsed.reason === 'not-a-release') return null
    throw new DownloadRefused('http')
  }
  return parsed.release
}

async function downloadFor(release: Release, version: string): Promise<void> {
  const system = { platform: process.platform, arch: process.arch, installer: isInstalledWindows(), portable: Boolean(process.env['PORTABLE_EXECUTABLE_FILE']) }
  const name = fileNameFor(release.version, system)
  const asset = name ? release.assets.find((a) => a.name === name) : undefined
  if (!name || !asset) {
    state = { kind: 'no-file', version, page: RELEASES_PAGE }
    return
  }
  const sums = release.assets.find((a) => a.name === SUMS_NAME)
  if (!sums) throw new DownloadRefused('no-sum')
  const sumText = new TextDecoder().decode(await downloadBytes(fetchFn, sums.url, JSON_LIMITS))
  const expected = parseSums(sumText)?.get(asset.name)
  if (!expected) throw new DownloadRefused('no-sum')
  if (asset.size > MAX_FILE_BYTES) throw new DownloadRefused('too-large')
  const bytes = await downloadBytes(fetchFn, asset.url, testStallMs ? { ...FILE_LIMITS, stallMs: testStallMs } : FILE_LIMITS)
  // Size and hash are checked before anything is written. A bad file is dropped here.
  checkDownload(bytes, asset.size, expected)
  // A card job may have started during the download. Nothing is written then.
  if (!isFree()) {
    scheduleRetry()
    state = { kind: 'waiting' }
    return
  }
  const path = await saveNew(downloadsFolder ? downloadsFolder() : app.getPath('downloads'), name, bytes)
  savedPath = path
  state = { kind: 'ready', version, fileName: basename(path) }
}

/** Saves bytes under a new name and never over an existing file: a temp file is linked in, which fails if the name is taken. */
async function saveNew(folder: string, name: string, bytes: Uint8Array): Promise<string> {
  await mkdir(folder, { recursive: true })
  const temp = join(folder, `.rk3326-update-${process.pid}-${Date.now()}.part`)
  await writeFile(temp, bytes, { flag: 'wx' })
  try {
    for (let n = 1; n < 1000; n++) {
      const path = join(folder, nameAt(name, n))
      try {
        await link(temp, path)
        return path
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    throw new Error('no free name')
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}

function isInstalledWindows(): boolean {
  if (process.platform !== 'win32') return false
  return /[\\/]Programs[\\/]/i.test(app.getPath('exe')) && !process.env['PORTABLE_EXECUTABLE_FILE']
}

function refusalText(problem: string): string {
  switch (problem) {
    case 'hash':
    case 'size':
      return "The new file didn't match its checksum, so it was not kept. This copy keeps working."
    case 'no-sum':
      return "The release has no checksum list for the new file, so it was not kept."
    case 'too-large':
      return 'The new file is too large, so it was not kept.'
    default:
      return "Couldn't check. Try again later."
  }
}

export function currentState(): UpdateState {
  return state
}

export async function setUpdateEnabled(on: boolean): Promise<UpdateState> {
  await saveSettings({ ...settings, enabled: on })
  if (!on) {
    state = { kind: 'off' }
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
  } else {
    state = { kind: 'idle', enabled: true, skipped: settings.skipped }
  }
  return state
}

export async function skipUpdate(value: unknown): Promise<UpdateState> {
  const parsed = parseVersion(value)
  if (!parsed) throw new Error('Unknown version')
  const version = versionText(parsed)
  await saveSettings({ ...settings, skipped: version })
  state = { kind: 'skipped', version }
  return state
}

export async function checkNow(): Promise<UpdateState> {
  if (!settings.enabled) return { kind: 'off' }
  await runCheck(true)
  return state
}

/** Shows the saved file in its folder. Only a file this check saved is shown. */
export async function showSavedUpdate(): Promise<boolean> {
  if (!savedPath) return false
  const folder = resolve(app.getPath('downloads'))
  const path = resolve(savedPath)
  if (!path.startsWith(folder + sep)) return false
  try {
    const info = await lstat(path)
    if (!info.isFile()) return false
  } catch {
    return false
  }
  shell.showItemInFolder(path)
  return true
}

/** Test hooks only: lets the tests set the busy check and the saved state without a window. */
export const testHooks = {
  runCheck,
  setFree: (fn: () => boolean): void => {
    isFree = fn
  },
  setSettings: (next: AppUpdateSettings): void => {
    settings = next
  },
  setFetch: (fn: FetchLike): void => {
    fetchFn = fn
  },
  setDownloads: (fn: (() => string) | null): void => {
    downloadsFolder = fn
  },
  setStallMs: (ms: number | null): void => {
    testStallMs = ms
  },
  getState: (): UpdateState => state
}

/** The window's side: state, Check now, the switch, Skip this version and Show in folder. Every answer is plain data. */
export function registerUpdateHandlers(): void {
  ipcMain.handle('update:get', (): UpdateState => state)
  ipcMain.handle('update:check', (): Promise<UpdateState> => checkNow())
  ipcMain.handle('update:set-enabled', (_event, value: unknown): Promise<UpdateState> => {
    if (typeof value !== 'boolean') throw new Error('Unknown setting')
    return setUpdateEnabled(value)
  })
  ipcMain.handle('update:skip', (_event, version: unknown): Promise<UpdateState> => skipUpdate(version))
  ipcMain.handle('update:show', (): Promise<boolean> => showSavedUpdate())
}
