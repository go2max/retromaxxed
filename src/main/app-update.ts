/**
 * The app's own update check, in the main process. The rules are in src/core/app-update.ts.
 *
 * Two ways, chosen by what this copy can do:
 * - In place (installed Windows copy, or an AppImage whose file and folder can be written): electron-updater checks the
 *   release's latest.yml, downloads the file and checks its SHA-512. It installs when the person presses Restart now,
 *   or when the app closes, but only while the app is free (see isFree below). Nothing is downloaded until the person
 *   presses "Install when I close the app" for that version.
 * - Page only (Mac, Windows portable and zip, unwritable AppImage): the line says a version is out, with an
 *   "Open on GitHub" button. Nothing is downloaded.
 *
 * The check on start is quiet and can be switched off. "Check for updates" always works. With the switch off, nothing
 * is sent by the app on its own. Only the window's own button sends a request.
 */
import { app, ipcMain, net, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { access, constants, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
// The whole package, not a named import: it is a CommonJS module, and a named import stops the app from starting.
import electronUpdater from 'electron-updater'
import { macStartup, macUpdatesInPlace, macUpdater, macView, registerMacUpdateHandlers, type MacView } from './mac-update'
import {
  DEFAULT_UPDATE_SETTINGS,
  DownloadRefused,
  LATEST_API,
  MAX_JSON_BYTES,
  parseRelease,
  parseVersion,
  readChecked,
  readUpdateSettings,
  RELEASES_PAGE,
  isNewer,
  versionText,
  type AppUpdateSettings,
  type FetchLike
} from '../core/app-update'

export const SETTINGS_FILE = 'app-update.json'
const FIRST_CHECK_MS = 20_000
const RETRY_BUSY_MS = 10 * 60_000
const JSON_LIMITS = { maxBytes: MAX_JSON_BYTES, stallMs: 15_000, overallMs: 20_000 }
/**
 * The installed Windows copy has this uninstaller in its folder. The NSIS installer always writes it there. A copy
 * installed as RK3326 Studio (0.1.0) has the old name, so both count.
 */
const WINDOWS_UNINSTALLERS = ['Uninstall RetroMaxxed.exe', 'Uninstall RK3326 Studio.exe']

/** What the window may show. Versions and words only: no paths. */
export type UpdateState =
  | { kind: 'off' }
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'waiting' }
  | { kind: 'current' }
  | { kind: 'none-published' }
  | { kind: 'skipped'; version: string }
  | { kind: 'available'; version: string; inPlace: boolean }
  | { kind: 'downloading'; version: string }
  | { kind: 'ready'; version: string; busy: boolean }
  | { kind: 'failed'; reason: string }

/** The part of electron-updater this module uses. Tests give a fake one. */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowDowngrade: boolean
  allowPrerelease: boolean
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  install(isSilent?: boolean, isForceRunAfter?: boolean): boolean
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'update-available' | 'update-not-available' | 'update-downloaded' | 'error', listener: (...args: unknown[]) => void): unknown
}

let settings: AppUpdateSettings = { ...DEFAULT_UPDATE_SETTINGS }
let state: UpdateState = { kind: 'idle' }
let running: Promise<void> | null = null
let retryTimer: NodeJS.Timeout | null = null
/** Set by the caller: true when no card job, plan, check, compare, tool or flash is running. */
let isFree: () => boolean = () => false
/** Set once an install has started, so the quit hook and Restart now never start it twice. */
let installing = false
/** Version electron-updater has downloaded and is waiting to install. */
let pendingVersion: string | null = null
let updater: Updater | null = null
let inPlace = false
let fetchFn: FetchLike = (url, init) =>
  net.fetch(url, { redirect: init.redirect, credentials: 'omit', signal: init.signal, headers: { accept: 'application/vnd.github+json', 'user-agent': 'RetroMaxxed' } })
let testStallMs: number | null = null
const current = parseVersion(app.getVersion()) ?? [0, 0, 0]

function settingsPath(): string {
  return join(app.getPath('userData'), SETTINGS_FILE)
}

function loadSettings(): void {
  try {
    settings = readUpdateSettings(JSON.parse(readFileSync(settingsPath(), 'utf8')))
  } catch {
    settings = { ...DEFAULT_UPDATE_SETTINGS }
  }
}

async function saveSettings(next: AppUpdateSettings): Promise<void> {
  const path = settingsPath()
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(next, null, 2), 'utf8')
  await rename(temp, path)
  settings = next
}

/** The installed Windows copy: not the portable launcher, and the installer's own uninstaller sits beside the app. */
function isInstalledWindows(): boolean {
  if (process.platform !== 'win32') return false
  if (process.env['PORTABLE_EXECUTABLE_FILE']) return false
  return WINDOWS_UNINSTALLERS.some((name) => existsSync(join(dirname(app.getPath('exe')), name)))
}

/** The AppImage that started this app, when its file and its folder can be written. Otherwise the page-only path. */
async function isWritableAppImage(): Promise<boolean> {
  const file = process.env['APPIMAGE']
  if (process.platform !== 'linux' || !file) return false
  try {
    await access(file, constants.W_OK)
    await access(dirname(file), constants.W_OK)
    return true
  } catch {
    return false
  }
}

function realUpdaterFor(): Updater {
  // Read only here: reading it creates the updater, which a page-only copy never needs.
  const u = electronUpdater.autoUpdater as unknown as Updater
  u.autoDownload = false
  // electron-updater starts a pending install from its own quit listener, without asking anything. That listener is
  // turned off here: the install is started by onAppQuit below, which waits until the app is free.
  u.autoInstallOnAppQuit = false
  u.allowDowngrade = false
  u.allowPrerelease = false
  return u
}

/** Starts the check on start: a little after the window opens, so the start itself is not slowed. */
export async function startUpdateChecks(freeNow: () => boolean): Promise<void> {
  isFree = freeNow
  loadSettings()
  if (process.platform === 'darwin') macStartup()
  inPlace = isInstalledWindows() || (await isWritableAppImage()) || (process.platform === 'darwin' && (await macUpdatesInPlace()))
  if (inPlace && !updater) attachUpdater(process.platform === 'darwin' ? macUpdater : realUpdaterFor())
  if (!settings.enabled) {
    state = { kind: 'off' }
    return
  }
  const timer = setTimeout(() => void runCheck(false), FIRST_CHECK_MS)
  timer.unref()
}

function attachUpdater(u: Updater): void {
  updater = u
  u.on('update-available', () => {
    // Downloads only after the person pressed for this version. Otherwise the line stays "out".
    if (!wantInstall) return
    if (!isFree()) {
      state = { kind: 'waiting' }
      return
    }
    state = { kind: 'downloading', version: pendingVersion ?? '' }
    void u.downloadUpdate().catch(() => {
      state = { kind: 'failed', reason: "Couldn't download the update. The copy you have keeps working." }
    })
  })
  u.on('update-not-available', () => {
    state = { kind: 'current' }
  })
  u.on('update-downloaded', () => {
    if (!pendingVersion) return
    state = { kind: 'ready', version: pendingVersion, busy: !isFree() }
  })
  u.on('error', () => {
    if (state.kind === 'downloading' || state.kind === 'checking') {
      wantInstall = false
      state = { kind: 'failed', reason: "Couldn't update just now. The copy you have keeps working." }
    }
  })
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

function quietState(): UpdateState {
  return settings.enabled ? { kind: 'idle' } : { kind: 'off' }
}

async function doCheck(manual: boolean): Promise<void> {
  // Off means no request by itself. The window's own button is the only way to check then.
  if (!manual && !settings.enabled) return
  // A downloaded update waits for its install. Checking again would only replace the line.
  if (installing || wantInstall || state.kind === 'ready') return
  if (!isFree()) {
    if (manual) state = { kind: 'waiting' }
    else scheduleRetry()
    return
  }
  state = { kind: 'checking' }
  try {
    const bytes = await readChecked(fetchFn, LATEST_API, { ...JSON_LIMITS, ...(testStallMs ? { stallMs: testStallMs } : {}) })
    let json: unknown
    try {
      json = JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      throw new DownloadRefused('http')
    }
    const parsed = parseRelease(json)
    if (!parsed.ok) {
      // A draft or pre-release is never the newest published one, so this is only a damaged answer.
      if (parsed.reason === 'broken') throw new DownloadRefused('http')
      state = { kind: 'current' }
      return
    }
    const version = versionText(parsed.release.version)
    if (!isNewer(parsed.release.version, current)) {
      state = { kind: 'current' }
      return
    }
    if (settings.skipped === version) {
      state = { kind: 'skipped', version }
      return
    }
    pendingVersion = version
    if (!inPlace || !updater) {
      state = { kind: 'available', version, inPlace: false }
      return
    }
    // Only shown here. electron-updater checks and downloads after the person's press (startInstallOnClose).
    state = { kind: 'available', version, inPlace: true }
  } catch (error) {
    if (error instanceof DownloadRefused && error.problem === 'not-found') {
      state = { kind: 'none-published' }
      return
    }
    // Automatic checks stay quiet about failures. Only the window's own button shows the line.
    state = manual ? { kind: 'failed', reason: "Couldn't check. Try again later." } : quietState()
  }
}

export function currentState(): UpdateState {
  return state
}

/** Check for updates: always allowed, even with the start check switched off. */
export async function checkNow(): Promise<UpdateState> {
  await runCheck(true)
  return state
}

export async function setUpdateEnabled(on: boolean): Promise<UpdateState> {
  await saveSettings({ ...settings, enabled: on })
  if (!on && retryTimer) clearTimeout(retryTimer)
  if (!on) retryTimer = null
  if (!installing && state.kind !== 'ready') state = on ? { kind: 'idle' } : { kind: 'off' }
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

/** Set by the person's press for the offered version. Only then does electron-updater check and download. */
let wantInstall = false

/** "Install when I close the app": the one press that lets this version be downloaded and installed on quit. */
export async function startInstallOnClose(): Promise<UpdateState> {
  if (state.kind !== 'available' || !state.inPlace || !updater || installing) return state
  wantInstall = true
  state = { kind: 'downloading', version: state.version }
  try {
    await updater.checkForUpdates()
  } catch {
    wantInstall = false
    state = { kind: 'failed', reason: "Couldn't update just now. The copy you have keeps working." }
  }
  return state
}

/** Restart now: installs the downloaded update only while the app is free. Otherwise it says so and waits. */
export function restartNow(): UpdateState {
  if (state.kind !== 'ready' || !updater) return state
  if (!isFree()) {
    state = { ...state, busy: true }
    return state
  }
  installing = true
  updater.quitAndInstall(false, true)
  return state
}

/**
 * Runs on the app's quit event (after the cleanup in index.ts). Starts a downloaded install only when the app is free.
 * While a card job, plan or check is running, nothing is installed and the app closes as it does today.
 */
export function onAppQuit(exitCode: number): void {
  if (exitCode !== 0 || installing || state.kind !== 'ready' || !updater) return
  if (!isFree()) return
  installing = true
  updater.install(true, false)
}

/** Opens the fixed releases page in the browser. The address is not taken from the window. */
export function openReleasesPage(): Promise<void> {
  return shell.openExternal(RELEASES_PAGE)
}

/** What the window gets: the state, and whether the check on start is on. Two things: a check by hand works with it off. */
export type UpdateView = UpdateState & { onStart: boolean; mac: MacView }

const view = (now: UpdateState): UpdateView => ({ ...now, onStart: settings.enabled, mac: macView() })

/** The window's side: state, Check for updates, the switch, Skip, Restart now and Open on GitHub. */
export function registerUpdateHandlers(): void {
  registerMacUpdateHandlers(() => isFree(), async () => view(state))
  ipcMain.handle('update:get', (): UpdateView => view(state))
  ipcMain.handle('update:check', async (): Promise<UpdateView> => view(await checkNow()))
  ipcMain.handle('update:set-enabled', async (_event, value: unknown): Promise<UpdateView> => {
    if (typeof value !== 'boolean') throw new Error('Unknown setting')
    return view(await setUpdateEnabled(value))
  })
  ipcMain.handle('update:skip', async (_event, version: unknown): Promise<UpdateView> => view(await skipUpdate(version)))
  ipcMain.handle('update:restart', (): UpdateView => view(restartNow()))
  ipcMain.handle('update:install-on-close', async (): Promise<UpdateView> => view(await startInstallOnClose()))
  ipcMain.handle('update:open-page', (): Promise<void> => openReleasesPage())
  app.on('quit', (_event, exitCode: number) => onAppQuit(exitCode))
}

/** Test hooks only: a fake updater, a fake GitHub and the busy check, without Electron. */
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
  setUpdater: (u: Updater | null, places: boolean): void => {
    updater = null
    inPlace = places
    if (u) attachUpdater(u)
  },
  setStallMs: (ms: number | null): void => {
    testStallMs = ms
  },
  setInstalling: (on: boolean): void => {
    installing = on
  },
  reset: (): void => {
    state = { kind: 'idle' }
    installing = false
    wantInstall = false
    pendingVersion = null
  },
  getState: (): UpdateState => state
}
