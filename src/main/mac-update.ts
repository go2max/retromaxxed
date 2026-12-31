/**
 * The Mac copy's in-place update, in the main process. It implements the same Updater interface as electron-updater
 * (src/main/app-update.ts), so the window's words and buttons stay as they are. The rules are in src/core/mac-update.ts.
 *
 * - Check: latest-mac.yml of the newest published release (the same file the release check reads), strictly parsed.
 * - Download: only after the person's press (app-update asks for it). https, GitHub's hosts only, the final address
 *   checked too, a size limit, free space checked first. The file goes to a new hidden folder next to the app.
 * - Check: SHA-512 and size as latest-mac.yml says, else the file is deleted. Then /usr/bin/ditto unpacks it, and the
 *   one .app is checked: bundle id, the version, no links out, codesign --verify --deep --strict.
 * - Install: only when the app is free and is quitting (or on Restart now). The running .app moves to its hidden
 *   neighbour, the new one takes its place; any error moves the old one back.
 * - The hidden old copy is removed at the next start of the new version.
 * - Only the Intel copy on an Apple chip may take the Apple chip copy of the same version (a button, one press).
 */
import { app, dialog, ipcMain } from 'electron'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { access, constants, mkdir, open, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { REPO, parseVersion, type Version } from '../core/app-update'
import {
  bundleOf,
  checkBundle,
  findSingleApp,
  hardwareArch,
  intelOnAppleChip,
  MAC_BUNDLE_ID,
  macZipName,
  parseLatestMac,
  pickMacZip,
  placeProblem,
  planMacUpdate,
  previousName,
  removePreviousAfterStart,
  stagingName,
  swapBundles,
  type MacArch,
  type ManifestFile,
  type MacPlan
} from '../core/mac-update'
import { httpsTransport, isHttpsAddress, openFollowing, freeBytesIn, STALL_MS, type Transport } from '../core/system-download'
import { SPACE_MARGIN } from '../core/space-words'
import type { Updater } from './app-update'

const execFileAsync = promisify(execFile)
const PLUTIL = '/usr/bin/plutil'
const CODESIGN = '/usr/bin/codesign'
const DITTO = '/usr/bin/ditto'
const OPEN = '/usr/bin/open'
const MANIFEST_URL = `https://github.com/${REPO}/releases/latest/download/latest-mac.yml`
const MANIFEST_MAX_BYTES = 64 * 1024
const UNPACK_TIMEOUT_MS = 10 * 60_000
const SETTINGS_FILE = 'mac-update.json'

/** The chip copy's state, for the line under the Mac copy. Words only, no paths. */
export type MacChipState = 'offer' | 'working' | 'ready' | 'failed' | null

export interface MacView {
  /** Set when the copy is not in an Applications folder. The line offers Move to Applications. */
  place: 'translocated' | 'outside' | null
  /** The person pressed Not now. The line stays on Settings; the start page stops showing it. */
  placeDeclined: boolean
  /** The Intel copy on an Apple chip: the line about the faster copy. Null when it does not apply. */
  chip: MacChipState
  chipMessage: string | null
  /** The Apple chip zip's name, for the releases-page line. Null when the chip line does not apply. */
  chipFile: string | null
  /** The last thing that did not work (a move, an install), in plain words. Null when all is well. */
  problem: string | null
  /** Whether Updates can be installed in place from here (the copy is in Applications and the folder can be written). */
  inPlace: boolean
}

/** The one thing the main updater keeps between check, download and install. */
interface Staged {
  version: string
  bundle: string
  staging: string
  app: string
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
    const staged = await stageUpdate(bundle, this.plan.version, this.file)
    this.staged = staged
    this.emit('update-downloaded', { version: staged.version })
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

/** The parent folder of a bundle path, cut at the last "/" (the paths here are Mac paths). */
function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

function baseOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** The hidden old copy's path, next to the running one. Only this path is ever moved or removed. */
function previousPath(bundle: string): string {
  return `${parentOf(bundle)}/${previousName(baseOf(bundle))}`
}

const plistValue = (bundle: string, key: string): string | null => {
  try {
    return execFileSync(PLUTIL, ['-extract', key, 'raw', '-o', '-', `${bundle}/Contents/Info.plist`], { encoding: 'utf8', timeout: 20_000 }).trim()
  } catch {
    return null
  }
}

const codesignOk = (bundle: string): boolean => {
  try {
    execFileSync(CODESIGN, ['--verify', '--deep', '--strict', bundle], { timeout: 5 * 60_000, stdio: 'ignore' })
    return true
  } catch {
    return false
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

/** Reads a small https file from GitHub's hosts, following its redirects the project's way. */
async function fetchSmall(url: string, maxBytes: number, transport: Transport = httpsTransport()): Promise<Uint8Array> {
  if (!isHttpsAddress(url)) throw new Error('not https')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), STALL_MS)
  try {
    const opened = await openFollowing(transport, url, { accept: 'application/octet-stream', 'user-agent': 'RetroMaxxed' }, controller.signal)
    if (!opened.ok) throw new Error(opened.stop)
    const { reply } = opened
    if (reply.status !== 200) {
      reply.discard()
      throw new Error(`http ${reply.status}`)
    }
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of reply.body) {
      total += chunk.byteLength
      if (total > maxBytes) {
        reply.discard()
        throw new Error('too large')
      }
      chunks.push(chunk)
      clearTimeout(timer)
    }
    const out = new Uint8Array(total)
    let at = 0
    for (const c of chunks) {
      out.set(c, at)
      at += c.byteLength
    }
    return out
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchManifest(transport?: Transport) {
  const bytes = await fetchSmall(MANIFEST_URL, MANIFEST_MAX_BYTES, transport)
  const manifest = parseLatestMac(new TextDecoder().decode(bytes))
  if (!manifest) throw new Error('latest-mac.yml is damaged')
  return manifest
}

/**
 * Downloads one zip into the folder, hashing as it goes. Stops at the listed size. A wrong size or SHA-512 deletes the
 * file and reports it. Returns null on success.
 */
export async function downloadZip(url: string, file: string, expect: ManifestFile, transport: Transport = httpsTransport()): Promise<string | null> {
  if (!isHttpsAddress(url)) return 'not https'
  const controller = new AbortController()
  let timer = setTimeout(() => controller.abort(), STALL_MS)
  const handle = await open(file, 'wx')
  const hash = createHash('sha512')
  let total = 0
  try {
    const opened = await openFollowing(transport, url, { accept: 'application/octet-stream' }, controller.signal)
    if (!opened.ok) return opened.stop
    const { reply } = opened
    if (reply.status !== 200) {
      reply.discard()
      return `http ${reply.status}`
    }
    const declared = Number(reply.header('content-length') ?? NaN)
    if (Number.isFinite(declared) && declared !== expect.size) return 'size differs from latest-mac.yml'
    for await (const chunk of reply.body) {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), STALL_MS)
      total += chunk.byteLength
      if (total > expect.size) {
        reply.discard()
        return 'more bytes than latest-mac.yml says'
      }
      hash.update(chunk)
      await handle.write(chunk)
    }
  } catch {
    return 'the download stopped'
  } finally {
    clearTimeout(timer)
    await handle.close()
  }
  if (total !== expect.size) {
    await rm(file, { force: true })
    return 'size differs from latest-mac.yml'
  }
  if (hash.digest('base64') !== expect.sha512) {
    await rm(file, { force: true })
    return 'SHA-512 differs from latest-mac.yml'
  }
  return null
}

/** Downloads, checks and unpacks the zip into a new hidden folder next to the app. Nothing replaces the app here. */
async function stageUpdate(bundle: string, version: Version, file: ManifestFile): Promise<Staged> {
  const parent = parentOf(bundle)
  const need = file.size * 3 + SPACE_MARGIN
  const free = await freeBytesIn(parent)
  if (free === null || free < need) throw new Error('not enough room')
  const name = stagingName(version, randomBytes(4).toString('hex'))
  const staging = `${parent}/${name}`
  await mkdir(staging)
  try {
    const zip = `${staging}/update.zip`
    const url = `https://github.com/${REPO}/releases/download/v${version.join('.')}/${file.name}`
    const problem = await downloadZip(url, zip, file)
    if (problem) throw new Error(problem)
    const unpacked = `${staging}/unpacked`
    await mkdir(unpacked)
    await execFileAsync(DITTO, ['-x', '-k', zip, unpacked], { timeout: UNPACK_TIMEOUT_MS })
    const found = findSingleApp(unpacked)
    if (!found.ok) throw new Error(found.problem)
    const versionText = version.join('.')
    const ok = checkBundle(found.app, { version: versionText }, { plistValue, codesignOk })
    if (!ok.ok) throw new Error(ok.problem)
    return { version: versionText, bundle, staging, app: found.app }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

/** Puts the staged copy in place. Returns false (with a reason in lastProblem) when it can't. */
let lastProblem: string | null = null

function installStaged(updater: MacUpdater, relaunch: boolean): boolean {
  const staged = updater.takeStaged()
  const bundle = currentBundle()
  if (!staged || !bundle || bundle !== staged.bundle) {
    lastProblem = 'Nothing is ready to install.'
    return false
  }
  if (existsSync(previousPath(bundle))) {
    lastProblem = 'An older copy is still kept from the last update. It goes when the new version has started.'
    return false
  }
  const result = swapBundles(bundle, staged.app, previousPath(bundle))
  if (!result.ok) {
    lastProblem = result.rolledBack ? "macOS didn't let the update replace the app. Everything is as it was." : "Couldn't put the old copy back. Its hidden name is in the work log."
    if (result.rolledBack) lastProblem += ' If App Management is off for RetroMaxxed in System Settings > Privacy & Security, turn it on and try again.'
    return false
  }
  updater.clearStaged()
  void rm(staged.staging, { recursive: true, force: true })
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
  if (plistValue(bundle, 'CFBundleIdentifier') !== MAC_BUNDLE_ID) return
  try {
    removePreviousAfterStart(previousPath(bundle), baseOf(bundle), running, { plistValue })
  } catch {
    // The old copy stays where it is; the next start tries again.
  }
}

// ---- Settings: only "Not now" is remembered.

interface MacSettings {
  placeDeclined: boolean
}

function settingsPath(): string {
  return `${app.getPath('userData')}/${SETTINGS_FILE}`
}

function loadMacSettings(): MacSettings {
  try {
    const data = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Record<string, unknown>
    return { placeDeclined: data['placeDeclined'] === true }
  } catch {
    return { placeDeclined: false }
  }
}

async function saveMacSettings(next: MacSettings): Promise<void> {
  await writeFile(settingsPath(), JSON.stringify(next, null, 2), 'utf8')
}

// ---- The Apple chip copy of the same version (one press).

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
    const plan = planMacUpdate({ current: running, latest: running, appArch: process.arch, hardware: 'arm64' })
    if (plan.kind !== 'chip') throw new Error('not the same version')
    const file = pickMacZip(manifest, running, 'arm64')
    if (!file) throw new Error('no Apple chip zip in latest-mac.yml')
    const staged = await stageUpdate(bundle, running, file)
    chip = { state: 'ready', message: null, staged }
  } catch {
    chip = { state: 'failed', message: "Couldn't get the Apple chip version. The copy you have keeps working.", staged: null }
  }
}

/** Restart now for the Apple chip copy: swaps it in, then starts it. Only when the app is free (checked by the caller). */
export function chipRestart(isFree: () => boolean): void {
  const bundle = currentBundle()
  if (chip.state !== 'ready' || !chip.staged || !bundle || !isFree()) return
  const staged = chip.staged
  const previous = previousPath(bundle)
  if (existsSync(previous)) {
    chip = { state: 'failed', message: 'An older copy is still kept from the last update. It goes when the new version has started.', staged: null }
    return
  }
  const result = swapBundles(bundle, staged.app, previous)
  if (!result.ok) {
    chip = { state: 'failed', message: "macOS didn't let the change happen. Everything is as it was.", staged: null }
    return
  }
  void rm(staged.staging, { recursive: true, force: true })
  chip = { state: null, message: null, staged: null }
  relaunchWhenClosed(bundle)
  app.quit()
}

// ---- Moving the copy into Applications (only after a press).

/**
 * Moves the running copy into the Applications folder. The conflict handler asks before anything is replaced. Returns
 * a line for the window when the move did not happen.
 */
export function moveToApplications(): string | null {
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
    return moved ? null : "Couldn't move it. Drag RetroMaxxed into the Applications folder by hand, then open it from there."
  } catch {
    return "Couldn't move it. Drag RetroMaxxed into the Applications folder by hand, then open it from there."
  }
}

/** The window's view of the Mac-only lines. Reads settings and the facts only. */
let moveProblem: string | null = null

export function macView(): MacView {
  const bundle = currentBundle()
  const place = bundle ? placeProblem(bundle) : null
  const offered = chipOffered()
  return {
    place,
    placeDeclined: loadMacSettings().placeDeclined,
    // The chip line only after the copy is in Applications: the move comes first.
    chip: offered ? (chip.state ?? 'offer') : null,
    chipMessage: offered ? chip.message : null,
    problem: moveProblem ?? lastProblem,
    chipFile: offered ? macZipName(app.getVersion(), 'arm64') : null,
    inPlace: bundle !== null && place === null
  }
}

/** The window's Mac actions. Names and choices only. */
export function registerMacUpdateHandlers(isFree: () => boolean, after: () => Promise<unknown>): void {
  ipcMain.handle('update:mac-move', async () => {
    moveProblem = moveToApplications()
    return after()
  })
  ipcMain.handle('update:mac-not-now', async () => {
    await saveMacSettings({ placeDeclined: true })
    return after()
  })
  ipcMain.handle('update:mac-chip', async () => {
    await chipPress()
    return after()
  })
  ipcMain.handle('update:mac-chip-restart', () => {
    chipRestart(isFree)
  })
}

/** The last problem from an install, for the window's line. Words only. */
export function macInstallProblem(): string | null {
  return lastProblem
}
