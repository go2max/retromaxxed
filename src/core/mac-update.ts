/**
 * Rules for updating the Mac copy, with no Electron. The main process (src/main/mac-update.ts) asks GitHub, downloads
 * the zip and runs the swap. Everything here is plain: names, versions, the manifest, the chip, the two bundles.
 *
 * Plain rules:
 * - A newer version only. The one exception: an Intel copy running on an Apple chip may take the Apple chip copy of
 *   the SAME version. The other way (Apple chip copy to Intel) is never offered.
 * - The zip is the one for this Mac's real chip, named in latest-mac.yml. Its SHA-512 and size must match it.
 * - Only the two bundles are touched: the running .app and one hidden neighbour, named here.
 * - Paths are built with "/" (never path.join), so the same code runs on Windows in the tests.
 */
import { lstatSync, readdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { isNewer, parseVersion, versionText, type Version } from './app-update'

export const MAC_BUNDLE_ID = 'io.github.go2max.rk3326-studio'
export type MacArch = 'arm64' | 'x64'

/** The .app folder that holds this executable, or null when the app is not running from a bundle (a dev run). */
export function bundleOf(exePath: string): string | null {
  const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(exePath)
  return m ? m[1]! : null
}

/** macOS runs a downloaded app from a random read-only copy under /AppTranslocation/. Updates can't work from there. */
export function isTranslocated(bundle: string): boolean {
  return bundle.includes('/AppTranslocation/')
}

/** A bundle directly in /Applications or in the person's own Applications folder. */
export function isInApplications(bundle: string): boolean {
  return /^\/Applications\/[^/]+\.app$/.test(bundle) || /^\/Users\/[^/]+\/Applications\/[^/]+\.app$/.test(bundle)
}

/** Where the copy is, when it is not in an Applications folder (or cannot be updated from there). Null when it is fine. */
export function placeProblem(bundle: string | null): 'translocated' | 'outside' | null {
  if (!bundle) return null
  if (isTranslocated(bundle)) return 'translocated'
  return isInApplications(bundle) ? null : 'outside'
}

/**
 * The chip this Mac really has. A copy running under Rosetta reports x64, but the machine is an Apple chip when
 * runningUnderARM64Translation is set.
 */
export function hardwareArch(processArch: string, translated: boolean): MacArch {
  return translated || processArch === 'arm64' ? 'arm64' : 'x64'
}

/** Set when this copy is the Intel build on an Apple chip. The line offers the faster copy. */
export function intelOnAppleChip(appArch: string, hardware: MacArch): boolean {
  return appArch === 'x64' && hardware === 'arm64'
}

export type MacPlan = { kind: 'none' } | { kind: 'update'; version: Version; arch: MacArch } | { kind: 'chip'; version: Version; arch: 'arm64' }

/** What the Mac copy may take. Same version only for Intel-on-Apple-chip to the Apple chip copy. */
export function planMacUpdate(input: { current: Version; latest: Version; appArch: string; hardware: MacArch }): MacPlan {
  if (isNewer(input.latest, input.current)) return { kind: 'update', version: input.latest, arch: input.hardware }
  const same = input.latest.every((n, i) => n === input.current[i])
  if (same && intelOnAppleChip(input.appArch, input.hardware)) return { kind: 'chip', version: input.latest, arch: 'arm64' }
  return { kind: 'none' }
}

/** The zip name electron-builder gives: RetroMaxxed-<version>-mac-<arch>.zip (see electron-builder.yml). */
export function macZipName(version: string, arch: MacArch): string {
  return `RetroMaxxed-${version}-mac-${arch}.zip`
}

export interface ManifestFile {
  name: string
  sha512: string
  size: number
}

export interface MacManifest {
  version: string
  files: ManifestFile[]
  /** The top-level path (the same file as the first entry). */
  path: string
}

export const MAX_ZIP_BYTES = 2 * 1024 ** 3

/**
 * Reads latest-mac.yml, strictly: a version, one or more files, each with a name, a SHA-512 (88 characters, base64) and
 * a size. A damaged file gives null. The release check script (scripts/check-update-files.mjs) reads the same fields.
 */
export function parseLatestMac(text: string): MacManifest | null {
  let version: string | null = null
  let path: string | null = null
  type Partial = { name: string | null; sha512: string | null; size: number | null }
  const parts: Partial[] = []
  let current: Partial | null = null
  const unquote = (s: string) => s.trim().replace(/^['"]|['"]$/g, '')
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    let m = /^version:\s*(.+)$/.exec(line)
    if (m) {
      version = unquote(m[1]!)
      current = null
      continue
    }
    m = /^path:\s*(.+)$/.exec(line)
    if (m) {
      path = unquote(m[1]!)
      current = null
      continue
    }
    m = /^\s*-\s*url:\s*(.+)$/.exec(line)
    if (m) {
      current = { name: unquote(m[1]!), sha512: null, size: null }
      parts.push(current)
      continue
    }
    // A line with no indent (sha512, releaseDate, ...) after the list is the top-level copy: it is not a file's own.
    if (/^\S/.test(line)) {
      current = null
      continue
    }
    if (!current) continue
    m = /^\s+sha512:\s*(.+)$/.exec(line)
    if (m) current.sha512 = unquote(m[1]!)
    m = /^\s+size:\s*(\d+)\s*$/.exec(line)
    if (m) current.size = Number(m[1])
  }
  if (!version || !path || parts.length === 0) return null
  const checked: ManifestFile[] = []
  for (const f of parts) {
    if (!f.name || !f.sha512 || f.size === null) return null
    if (!/^[A-Za-z0-9+/]{86}==$/.test(f.sha512)) return null
    if (!Number.isSafeInteger(f.size) || f.size <= 0) return null
    checked.push({ name: f.name, sha512: f.sha512, size: f.size })
  }
  return { version, path, files: checked }
}

/** The one zip for this version and chip, or null. Exactly one match is needed: anything else is refused. */
export function pickMacZip(manifest: MacManifest, version: Version, arch: MacArch): ManifestFile | null {
  const want = macZipName(versionText(version), arch)
  const matches = manifest.files.filter((f) => f.name === want)
  if (matches.length !== 1) return null
  if (manifest.version !== versionText(version)) return null
  if (matches[0]!.size > MAX_ZIP_BYTES) return null
  return matches[0]!
}

/** The hidden neighbour the old copy is moved to. Only this name is ever touched. */
export function previousName(bundleName: string): string {
  return `.${bundleName}.previous`
}

/** A new empty folder name for a download, next to the app, on the same disk. */
export function stagingName(version: Version, stamp: string): string {
  return `.RetroMaxxed-update-${versionText(version)}-${stamp}`
}

export type BundleProblem = 'outside-link' | 'bundle-id' | 'version' | 'unreadable'

/** The one .app in an unpacked folder. Anything else (none, or two) is refused. */
export function findSingleApp(folder: string): { ok: true; app: string } | { ok: false; problem: 'no-app' | 'many-apps' } {
  const apps = readdirSync(folder).filter((n) => /\.app$/.test(n))
  if (apps.length === 0) return { ok: false, problem: 'no-app' }
  if (apps.length > 1) return { ok: false, problem: 'many-apps' }
  return { ok: true, app: `${folder}/${apps[0]}` }
}

/** No symlink may point outside the bundle: a link is followed only if its real place is inside. */
export function linksStayInside(bundle: string): boolean {
  const root = realpathSync(bundle)
  const walk = (dir: string): boolean => {
    for (const name of readdirSync(dir)) {
      const full = `${dir}/${name}`
      const info = lstatSync(full)
      if (info.isSymbolicLink()) {
        let real: string
        try {
          real = realpathSync(full)
        } catch {
          return false
        }
        if (real !== root && !real.startsWith(`${root}/`)) return false
      } else if (info.isDirectory()) {
        if (!walk(full)) return false
      }
    }
    return true
  }
  return walk(bundle)
}

/**
 * Checks an unpacked bundle: one .app, no links out of it, the bundle id, the version the manifest named. The plist and
 * the code signature come from the caller (plutil and codesign on a Mac; tests pass their own).
 */
export function checkBundle(
  bundle: string,
  expect: { version: string },
  read: { plistValue(bundle: string, key: string): string | null; codesignOk(bundle: string): boolean }
): { ok: true } | { ok: false; problem: BundleProblem } {
  try {
    if (!linksStayInside(bundle)) return { ok: false, problem: 'outside-link' }
    const id = read.plistValue(bundle, 'CFBundleIdentifier')
    if (id === null) return { ok: false, problem: 'unreadable' }
    if (id !== MAC_BUNDLE_ID) return { ok: false, problem: 'bundle-id' }
    const v = read.plistValue(bundle, 'CFBundleShortVersionString')
    if (v === null) return { ok: false, problem: 'unreadable' }
    if (v !== expect.version) return { ok: false, problem: 'version' }
    if (!read.codesignOk(bundle)) return { ok: false, problem: 'unreadable' }
    return { ok: true }
  } catch {
    return { ok: false, problem: 'unreadable' }
  }
}

/**
 * Puts the new bundle in place of the running one. The old one goes to its hidden neighbour first. Any error rolls the
 * old one back. Returns what happened; never leaves the path empty when it can help it.
 */
export function swapBundles(
  current: string,
  staged: string,
  previous: string,
  hooks: { afterStep?: (step: 'moved-old' | 'moved-new') => void } = {}
): { ok: true } | { ok: false; step: 'move-old' | 'move-new'; rolledBack: boolean } {
  try {
    renameSync(current, previous)
  } catch {
    return { ok: false, step: 'move-old', rolledBack: true }
  }
  hooks.afterStep?.('moved-old')
  try {
    renameSync(staged, current)
  } catch {
    try {
      renameSync(previous, current)
      return { ok: false, step: 'move-new', rolledBack: true }
    } catch {
      return { ok: false, step: 'move-new', rolledBack: false }
    }
  }
  hooks.afterStep?.('moved-new')
  return { ok: true }
}

/** Reads the version of the hidden old copy: same bundle id, a folder, not a link. Null when any of that fails. */
export function readPreviousVersion(
  previous: string,
  expectedBundleName: string,
  read: { plistValue(bundle: string, key: string): string | null }
): Version | null {
  if (!previous.endsWith(`/${previousName(expectedBundleName)}`)) return null
  try {
    if (lstatSync(previous).isSymbolicLink() || !statSync(previous).isDirectory()) return null
    if (read.plistValue(previous, 'CFBundleIdentifier') !== MAC_BUNDLE_ID) return null
    return parseVersion(read.plistValue(previous, 'CFBundleShortVersionString')) ?? null
  } catch {
    return null
  }
}

/**
 * Removes the old copy after a successful start of the new one, only if it is exactly the hidden neighbour, is a folder
 * (not a link), is the same app and is older than the running version. Returns true when it was removed.
 */
export function removePreviousAfterStart(
  previous: string,
  expectedBundleName: string,
  running: Version,
  read: { plistValue(bundle: string, key: string): string | null }
): boolean {
  const old = readPreviousVersion(previous, expectedBundleName, read)
  if (!old || !isNewer(running, old)) return false
  rmSync(previous, { recursive: true, force: false })
  return true
}
