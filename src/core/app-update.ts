/**
 * Update checks for the app itself: the rules, with no Electron and no disk access in here, so they can be tested.
 * The main process (src/main/app-update.ts) does the reading and writing. Nothing here installs or runs anything.
 *
 * Plain rules:
 * - Only a published, non-draft, non-pre-release tag like v1.2.3 counts. Anything else is ignored.
 * - A version is offered only when it is newer than this app. Never an older one.
 * - A file is taken by its exact name for this system. Its SHA-256 must be in the release's SHA256SUMS.txt.
 * - Downloads come only over https, only from GitHub's own download hosts, and only up to a size limit.
 */
import { createHash } from 'node:crypto'

export const REPO = 'go2max/rk3326-studio'
export const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`
export const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`
export const SUMS_NAME = 'SHA256SUMS.txt'
export const MAX_JSON_BYTES = 1024 * 1024
/** Largest download accepted. The biggest build today is well under this. */
export const MAX_FILE_BYTES = 600 * 1024 * 1024
export const MAX_REDIRECTS = 5
/** Hosts a download may come from. All of them are GitHub's own. Anything else is refused. */
const ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])

export type Version = readonly [number, number, number]

/** Reads "v1.2.3" or "1.2.3". Anything else (pre-release tags, extra words) gives null. */
export function parseVersion(text: unknown): Version | null {
  if (typeof text !== 'string') return null
  const match = /^v?(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/.exec(text)
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** True only when a is a higher version than b. */
export function isNewer(a: Version, b: Version): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i]! > b[i]!
  }
  return false
}

export function versionText(v: Version): string {
  return v.join('.')
}

export interface ReleaseAsset {
  name: string
  size: number
  url: string
}

export interface Release {
  version: Version
  assets: ReleaseAsset[]
}

export type ReleaseParse = { ok: true; release: Release } | { ok: false; reason: 'broken' | 'not-a-release' }

/**
 * Checks the JSON from the "latest release" address. A draft, a pre-release, a tag that is not a plain version, or
 * broken JSON all give a reason and no release. Assets with odd names or addresses are left out.
 */
export function parseRelease(json: unknown): ReleaseParse {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, reason: 'broken' }
  const data = json as Record<string, unknown>
  if (data['draft'] !== false || data['prerelease'] !== false) return { ok: false, reason: 'not-a-release' }
  const version = parseVersion(data['tag_name'])
  if (!version || !Array.isArray(data['assets'])) return { ok: false, reason: 'broken' }
  const assets: ReleaseAsset[] = []
  for (const raw of data['assets']) {
    if (typeof raw !== 'object' || raw === null) continue
    const a = raw as Record<string, unknown>
    if (typeof a['name'] !== 'string' || typeof a['size'] !== 'number' || typeof a['browser_download_url'] !== 'string') continue
    if (!Number.isSafeInteger(a['size']) || a['size'] <= 0) continue
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(a['name'])) continue
    assets.push({ name: a['name'], size: a['size'], url: a['browser_download_url'] })
  }
  return { ok: true, release: { version, assets } }
}

/**
 * The file this system needs, by exact name, as the package workflow names it:
 * RK3326-Studio-<version>-<os>-<arch>.<ext>, or the setup program with "Setup" after the name.
 * Returns null when the release has no such file. Never guesses a file.
 */
export function fileNameFor(version: Version, system: { platform: string; arch: string; installer?: boolean; portable?: boolean; appImage?: boolean }): string | null {
  const v = versionText(version)
  if (system.platform === 'darwin') {
    if (system.arch !== 'arm64' && system.arch !== 'x64') return null
    return `RK3326-Studio-${v}-mac-${system.arch}.zip`
  }
  if (system.platform === 'win32') {
    if (system.arch !== 'x64') return null
    if (system.installer) return `RK3326-Studio-Setup-${v}-win-x64.exe`
    if (system.portable) return `RK3326-Studio-${v}-win-x64.exe`
    return `RK3326-Studio-${v}-win-x64.zip`
  }
  if (system.platform === 'linux') {
    if (system.arch !== 'x64') return null
    return `RK3326-Studio-${v}-linux-x64.AppImage`
  }
  return null
}

/** Parses SHA256SUMS.txt ("<64 hex>  <name>" per line). Lines that do not fit are not used. Returns null if none fit. */
export function parseSums(text: string): Map<string, string> | null {
  const sums = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-fA-F0-9]{64}) [ *]?([A-Za-z0-9._-]{1,200})$/.exec(line.trim())
    if (match) sums.set(match[2]!, match[1]!.toLowerCase())
  }
  return sums.size > 0 ? sums : null
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** True when the address is https, on one of GitHub's own hosts, with no login details or odd port. */
export function isAllowedUrl(text: string): boolean {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return false
  }
  return url.protocol === 'https:' && ALLOWED_HOSTS.has(url.hostname) && url.username === '' && url.password === '' && (url.port === '' || url.port === '443')
}

/** The n-th name for a file: n = 1 gives the name itself, n = 2 gives "name (2).ext", and so on. */
export function nameAt(name: string, n: number): string {
  if (n <= 1) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  return `${stem} (${n})${ext}`
}

/** The first name in a folder that is free, by the rule above. `taken` says whether a name is already used. */
export function uniqueName(name: string, taken: (candidate: string) => boolean): string {
  let n = 1
  while (taken(nameAt(name, n)) && n < 1000) n++
  return nameAt(name, n)
}

export interface AppUpdateSettings {
  /** Check when the app starts. On by default. */
  enabled: boolean
  /** A version the person chose to skip. It is not offered again. */
  skipped: string | null
}

export const DEFAULT_UPDATE_SETTINGS: AppUpdateSettings = { enabled: true, skipped: null }

/** Reads saved settings. Anything damaged or missing gives the defaults. */
export function readUpdateSettings(raw: unknown): AppUpdateSettings {
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_UPDATE_SETTINGS }
  const data = raw as Record<string, unknown>
  const version = parseVersion(data['skipped'])
  const skipped = version ? versionText(version) : null
  return { enabled: data['enabled'] !== false, skipped }
}

/** Errors that the download can give. Each one means the new file is not kept. */
export type DownloadProblem = 'not-https' | 'host' | 'redirects' | 'too-large' | 'size' | 'http' | 'stalled' | 'hash' | 'no-sum'

export class DownloadRefused extends Error {
  constructor(readonly problem: DownloadProblem) {
    super(problem)
  }
}

/** Minimal fetch shape, so tests can pass a fake GitHub. */
export type FetchLike = (url: string, init: { redirect: 'manual'; signal: AbortSignal }) => Promise<Response>

/**
 * Downloads one address to memory, following redirects by hand so that every hop is checked. Stops at the size limit
 * and when the body goes quiet for too long. Returns the bytes only; the caller checks the hash.
 */
export async function downloadBytes(
  fetchFn: FetchLike,
  start: string,
  limits: { maxBytes: number; stallMs: number; overallMs: number }
): Promise<Uint8Array> {
  let url = start
  for (let hop = 0; ; hop++) {
    if (!isAllowedUrl(url)) throw new DownloadRefused(/^https:\/\//i.test(url) ? 'host' : 'not-https')
    const controller = new AbortController()
    const overall = setTimeout(() => controller.abort(), limits.overallMs)
    try {
      const response = await fetchFn(url, { redirect: 'manual', signal: controller.signal })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location || hop >= MAX_REDIRECTS) throw new DownloadRefused('redirects')
        url = new URL(location, url).toString()
        continue
      }
      if (response.status !== 200 || !response.body) throw new DownloadRefused('http')
      const declared = Number(response.headers.get('content-length') ?? NaN)
      if (Number.isFinite(declared) && declared > limits.maxBytes) throw new DownloadRefused('too-large')
      return await readLimited(response.body, limits, controller)
    } catch (error) {
      if (error instanceof DownloadRefused) throw error
      if (controller.signal.aborted) throw new DownloadRefused('stalled')
      throw new DownloadRefused('http')
    } finally {
      clearTimeout(overall)
    }
  }
}

async function readLimited(body: ReadableStream<Uint8Array>, limits: { maxBytes: number; stallMs: number }, controller: AbortController): Promise<Uint8Array> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const stall = setTimeout(() => controller.abort(), limits.stallMs)
    let step: ReadableStreamReadResult<Uint8Array>
    try {
      step = await reader.read()
    } finally {
      clearTimeout(stall)
    }
    if (step.done) break
    total += step.value.byteLength
    if (total > limits.maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new DownloadRefused('too-large')
    }
    chunks.push(step.value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/** Checks the size and SHA-256 of downloaded bytes against the release. A mismatch means the file is not kept. */
export function checkDownload(bytes: Uint8Array, expectedSize: number, expectedSha: string | undefined): void {
  if (expectedSha === undefined) throw new DownloadRefused('no-sum')
  if (bytes.byteLength !== expectedSize) throw new DownloadRefused('size')
  if (sha256Hex(bytes) !== expectedSha) throw new DownloadRefused('hash')
}
