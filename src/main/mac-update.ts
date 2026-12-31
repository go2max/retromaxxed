/**
 * The Mac copy's in-place update, in the main process. It implements the same Updater interface as electron-updater
 * (src/main/app-update.ts), so the window's words and buttons stay as they are. The rules and the download, check and
 * swap steps are in src/core/mac-update.ts; this file only wires in Electron, the real tools and the real network.
 *
 * - Check: latest-mac.yml of the newest published release (the file the release check reads), strictly parsed.
 * - Download: only after the person's press (app-update asks for it). https, GitHub's hosts only, the final address too,
 *   a size limit, free space first. The file goes to a new hidden folder next to the app.
 * - Check: SHA-512 and size as latest-mac.yml says, else the file is deleted. /usr/bin/ditto unpacks it; one .app, no
 *   links out, bundle id, version and codesign --verify --deep --strict.
 * - Install: only when the app is free and is quitting (or on Restart now). The running .app moves to its hidden
 *   neighbour, the new one takes its place; any error moves the old one back.
 * - The hidden old copy is removed at the next start of the new version.
 * - Only the Intel copy on an Apple chip may take the Apple chip copy of the same version (one press, Restart now).
 */
import { app, dialog, ipcMain } from 'electron'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { access, constants } from 'node:fs/promises'
import { promisify } from 'node:util'
import { REPO, parseVersion } from '../core/app-update'
import {
  baseOf,
  bundleOf,
  fetchManifestFrom,
  hardwareArch,
  intelOnAppleChip,
  leftoverStagings,
  macZipName,
  parentOf,
  pickMacZip,
  placeProblem,
  planMacUpdate,
  previousPathOf,
  removePreviousAfterStart,
  stageUpdateZip,
  swapBundles,
  type MacArch,
  type MacManifest,
  type MacPlan,
  type MacTools,
  type ManifestFile
} from '../core/mac-update'
import { freeBytesIn, httpsTransport, STALL_MS } from '../core/system-download'
import type { Updater } from './app-update'

const execFileAsync = promisify(execFile)
const PLUTIL = '/usr/bin/plutil'
const CODESIGN = '/usr/bin/codesign'
const DITTO = '/usr/bin/ditto'
const OPEN = '/usr/bin/open'
const MANIFEST_URL = `https://github.com/${REPO}/releases/latest/download/latest-mac.yml`
const UNPACK_TIMEOUT_MS = 10 * 60_000
const SETTINGS_FILE = 'mac-update.json'

/** The Apple chip line's state. Words only, no paths. */
export type MacChipState = 'offer' | 'working' | 'ready' | 'failed' | null

export interface MacView {
  /** Set when the copy is not in an Applications folder. The line offers Move to Applications. */
  place: 'translocated' | 'outside' | null
  /** The person pressed Not now. Settings keeps showing the line either way. */
  placeDeclined: boolean
  /** The Intel copy on an Apple chip: the line about the faster copy. Null when it does not apply. */
  chip: MacChipState
  chipMessage: string | null
  /** The Apple chip zip's name, for the releases-page line. Null when the chip line does not apply. */
  chipFile: string | null
  /** The last thing that did not work (a move, an install), in plain words. Null when all is well. */
  problem: string | null
  /** Whether Updates can be installed in place from here (in an Applications folder, and that folder can be written). */
  inPlace: boolean
}

/** A staged update: unpacked and checked, waiting for the install. */
interface Staged {
  version: string
  bundle: string
  staging: string
  app: string
}

/** The real tools: ditto, plutil and codesign are the Mac's own programs, with fixed paths. */
const realTools: MacTools = {
  unzip: async (zip, dest) => {
    await execFileAsync(DITTO, ['-x', '-k', zip, dest], { timeout: UNPACK_TIMEOUT_MS })
  },
  plistValue: (bundle, key) => {
    try {
      return execFileSync(PLUTIL, ['-extract', key, 'raw', '-o', '-', `${bundle}/Contents/Info.plist`], { encoding: 'utf8', timeout: 20_000 }).trim()
    } catch {
      return null
    }
  },
  codesignOk: (bundle) => {
    try {
      execFileSync(CODESIGN, ['--verify', '--deep', '--strict', bundle], { timeout: 5 * 60_000, stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  },
  freeBytes: (folder) => freeBytesIn(folder)
}

class MacUpdater extends EventEmitter implements Updater {
  autoDownload = false
  autoInstallOnAppQuit = false
  allowDowngrade = false
  allowPrerelease = false
  private plan: MacPlan | null = null
  private file: ManifestFile | null = null
  private staged: Staged | null = null

  async checkForUpdates(): Promise<void> {
    const bundle = currentBundle()
    const exe = parseVersion(app.getVersion())
    if (!bundle || !exe) {
      this.emit('error', new Error('not a bundle'))
      return
    }
    try {
      const manifest = await fetchManifest()
      const latest = parseVersion(manifest.version)
      if (!latest) throw new Error('version in latest-mac.yml is not plain')
      const plan = planMacUpdate({ current: exe, latest, appArch: process.arch, hardware: hardwareNow() })
      if (plan.kind !== 'update') {
        this.plan = null
        this.file = null
        this.emit('update-not-available')
        return
      }
      const file = pickMacZip(manifest, plan.version, plan.arch)
      if (!file) throw new Error('no zip for this Mac')
      this.plan = plan
      this.file = file
      this.emit('update-available', { version: manifest.version })
    } catch (error) {
      this.emit('error', error)
    }
  }

  async downloadUpdate(): Promise<void> {
    if (!this.plan || this.plan.kind !== 'update' || !this.file) throw new Error('nothing to download')
    const bundle = currentBundle()
    if (!bundle) throw new Error('not a bundle')
    const url = `https://github.com/${REPO}/releases/download/v${this.plan.version.join('.')}/${this.file.name}`
    const result = await stageUpdateZip({
      bundle,
      version: this.plan.version,
      file: this.file,
      url,
      transport: httpsTransport(),
      tools: realTools,
      stamp: randomStamp()
    })
    if (!result.ok) throw new Error(result.reason)
    this.staged = { version: result.version, bundle, staging: result.staging, app: result.app }
    this.emit('update-downloaded', { version: result.version })
  }

  install(): boolean {
    return installStaged(this, false)
  }

  quitAndInstall(): void {
    if (installStaged(this, true)) app.quit()
  }

  takeStaged(): Staged | null {
    return this.staged
  }

  clearStaged(): void {
    this.staged = null
  }
}

export const macUpdater = new MacUpdater()

function currentBundle(): string | null {
  return bundleOf(app.getPath('exe'))
}

function hardwareNow(): MacArch {
  return hardwareArch(process.arch, app.runningUnderARM64Translation === true)
}

function randomStamp(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
}

/** Reads latest-mac.yml. A stalled read is stopped; a damaged file is refused in the core. */
async function fetchManifest(): Promise<MacManifest> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STALL_MS)
  try {
    return await fetchManifestFrom(MANIFEST_URL, httpsTransport(), controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/** Whether an in-place update can be made from here: in an Applications folder, and that folder can be written. */
export async function macUpdatesInPlace(): Promise<boolean> {
  const bundle = currentBundle()
  if (!bundle || placeProblem(bundle) !== null) return false
  try {
    await access(parentOf(bundle), constants.W_OK)
    return true
  } catch {
    return false
  }
}

let lastProblem: string | null = null
let moveProblem: string | null = null

/** Puts the staged copy in place. Returns false (with a reason in lastProblem) when it can't. */
function installStaged(updater: MacUpdater, relaunch: boolean): boolean {
  const staged = updater.takeStaged()
  const bundle = currentBundle()
  if (!staged || !bundle || bundle !== staged.bundle) {
    lastProblem = 'Nothing is ready to install.'
    return false
  }
  return swapIn(staged, bundle, relaunch, () => updater.clearStaged())
}

/** The swap itself, shared by the update and the Apple chip copy. The old copy stays hidden until the new one starts. */
function swapIn(staged: Staged, bundle: string, relaunch: boolean, done: () => void): boolean {
  const previous = previousPathOf(bundle)
  if (existsSync(previous)) {
    lastProblem = 'An older copy is still kept from the last update. It goes when the new version has started.'
    return false
  }
  const result = swapBundles(bundle, staged.app, previous)
  if (!result.ok) {
    lastProblem = result.rolledBack
      ? "macOS didn't let the update replace the app, so everything is as it was. If App Management is off for RetroMaxxed in System Settings > Privacy & Security, turn it on and try again."
      : `Couldn't put the old copy back. It is kept as ${baseOf(previous)} next to the app.`
    return false
  }
  done()
  lastProblem = null
  rmSync(staged.staging, { recursive: true, force: true })
  if (relaunch) relaunchWhenClosed(bundle)
  return true
}

/** Starts the bundle after this process has closed. The helper waits for this process by its id, not by name. */
function relaunchWhenClosed(bundle: string): void {
  const child = spawn('/bin/sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; exec "$2" "$3"', 'sh', String(process.pid), OPEN, bundle], {
    detached: true,
    stdio: 'ignore'
  })
  child.unref()
}

/** Called once at start (from startUpdateChecks): removes the hidden old copy when this is a newer version. */
export function macStartup(): void {
  const bundle = currentBundle()
  const running = parseVersion(app.getVersion())
  if (!bundle || !running || placeProblem(bundle) !== null) return
  // A download that was never installed (the app was closed or stopped) leaves its folder: only our own names, beside the app.
  try {
    for (const name of leftoverStagings(readdirSync(parentOf(bundle)))) rmSync(`${parentOf(bundle)}/${name}`, { recursive: true, force: true })
  } catch {
    // Not readable or not writable: the next start tries again.
  }
  try {
    removePreviousAfterStart(previousPathOf(bundle), baseOf(bundle), running, { plistValue: realTools.plistValue })
  } catch {
    // The old copy stays where it is; the next start tries again.
  }
}

// ---- Settings: only "Not now" is remembered.

function settingsPath(): string {
  return `${app.getPath('userData')}/${SETTINGS_FILE}`
}

function placeDeclined(): boolean {
  try {
    return (JSON.parse(readFileSync(settingsPath(), 'utf8')) as Record<string, unknown>)['placeDeclined'] === true
  } catch {
    return false
  }
}

// ---- The Apple chip copy of the same version (one press, then Restart now).

let chip: { state: MacChipState; message: string | null; staged: Staged | null } = { state: null, message: null, staged: null }

function chipOffered(): boolean {
  const bundle = currentBundle()
  return !!bundle && placeProblem(bundle) === null && intelOnAppleChip(process.arch, hardwareNow())
}

/** Fetches the Apple chip zip of the running version, checks it, and keeps it ready. Its install waits for Restart now. */
export async function chipPress(): Promise<void> {
  if (chip.state === 'working') return
  const bundle = currentBundle()
  const running = parseVersion(app.getVersion())
  if (!bundle || !running || !chipOffered()) return
  chip = { state: 'working', message: null, staged: null }
  try {
    const manifest = await fetchManifest()
    if (manifest.version !== running.join('.')) throw new Error('not the same version')
    const plan = planMacUpdate({ current: running, latest: running, appArch: process.arch, hardware: 'arm64' })
    if (plan.kind !== 'chip') throw new Error('not the same version')
    const file = pickMacZip(manifest, running, 'arm64')
    if (!file) throw new Error('no Apple chip zip in latest-mac.yml')
    const url = `https://github.com/${REPO}/releases/download/v${running.join('.')}/${file.name}`
    const result = await stageUpdateZip({ bundle, version: running, file, url, transport: httpsTransport(), tools: realTools, stamp: randomStamp() })
    if (!result.ok) throw new Error(result.reason)
    chip = { state: 'ready', message: null, staged: { version: result.version, bundle, staging: result.staging, app: result.app } }
  } catch {
    chip = { state: 'failed', message: "Couldn't get the Apple chip version. The copy you have keeps working.", staged: null }
  }
}

/** Restart now for the Apple chip copy: swaps it in, then starts it. Only when the app is free (checked by the caller). */
export function chipRestart(isFree: () => boolean): void {
  const bundle = currentBundle()
  if (chip.state !== 'ready' || !chip.staged || !bundle || !isFree()) return
  if (!swapIn(chip.staged, bundle, true, () => undefined)) {
    chip = { state: 'failed', message: lastProblem, staged: null }
    return
  }
  chip = { state: null, message: null, staged: null }
  app.quit()
}

// ---- Moving the copy into Applications (only after a press).

/**
 * Moves the running copy into the Applications folder. The conflict handler asks before anything is replaced. Returns a
 * line for the window when the move did not happen.
 */
export function moveToApplications(): string | null {
  const cantMove = "Couldn't move it. Drag RetroMaxxed into the Applications folder by hand, then open it from there."
  try {
    const moved = app.moveToApplicationsFolder({
      conflictHandler: (type) => {
        const answer = dialog.showMessageBoxSync({
          type: 'question',
          message: type === 'existsAndRunning' ? 'A RetroMaxxed is already in Applications and is open.' : 'A RetroMaxxed is already in Applications.',
          detail: 'Replace it with this copy? The one in Applications is moved to the Trash.',
          buttons: ['Replace it', 'Cancel'],
          defaultId: 1,
          cancelId: 1
        })
        return answer === 0 && type === 'exists'
      }
    })
    return moved ? null : cantMove
  } catch {
    return cantMove
  }
}

/** The window's view of the Mac-only lines. Reads the facts and settings only. */
export function macView(): MacView {
  const bundle = currentBundle()
  const place = bundle ? placeProblem(bundle) : null
  const offered = chipOffered()
  return {
    place,
    placeDeclined: placeDeclined(),
    // The chip line only after the copy is in Applications: the move comes first.
    chip: offered ? (chip.state ?? 'offer') : null,
    chipMessage: offered ? chip.message : null,
    chipFile: offered ? macZipName(app.getVersion(), 'arm64') : null,
    problem: moveProblem ?? lastProblem,
    inPlace: bundle !== null && place === null
  }
}

/** The window's Mac actions. Names and choices only. */
export function registerMacUpdateHandlers(isFree: () => boolean, after: () => Promise<unknown>, changed: () => void = () => undefined): void {
  ipcMain.handle('update:mac-move', () => {
    moveProblem = moveToApplications()
    return after()
  })
  ipcMain.handle('update:mac-not-now', async () => {
    writeFileSync(settingsPath(), JSON.stringify({ placeDeclined: true }, null, 2), 'utf8')
    return after()
  })
  ipcMain.handle('update:mac-chip', async () => {
    const pressed = chipPress()
    // The window shows that it is working while the file comes in.
    changed()
    await pressed
    return after()
  })
  ipcMain.handle('update:mac-chip-restart', () => {
    chipRestart(isFree)
  })
}
