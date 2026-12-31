/**
 * Update rules for the app itself, with no Electron and no disk access, so they can be tested.
 * The main process (src/main/app-update.ts) asks GitHub, and electron-updater installs for the two copies that can
 * replace themselves (installed Windows and a writable AppImage). Everything else gets a line and an "Open on GitHub"
 * button. Nothing is downloaded by this code.
 *
 * Plain rules:
 * - Only a published, non-draft, non-pre-release tag like v1.2.3 counts.
 * - A version is offered only when it is newer than this app. Never an older one.
 * - Requests go only over https, only to GitHub's own hosts, and with a size limit.
 */
export const REPO = 'go2max/retromaxxed'
export const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`
/** The fixed page the "Open on GitHub" button opens. Never built from a release. */
export const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`
export const MAX_JSON_BYTES = 1024 * 1024
/** Hosts a request may use. All of them are GitHub's own. */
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

export interface Release {
  version: Version
}

export type ReleaseParse = { ok: true; release: Release } | { ok: false; reason: 'broken' | 'not-a-release' }

/** Checks the JSON from the "latest release" address. Drafts, pre-releases, odd tags and broken JSON are refused. */
export function parseRelease(json: unknown): ReleaseParse {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, reason: 'broken' }
  const data = json as Record<string, unknown>
  if (data['draft'] !== false || data['prerelease'] !== false) return { ok: false, reason: 'not-a-release' }
  const version = parseVersion(data['tag_name'])
  if (!version) return { ok: false, reason: 'broken' }
  return { ok: true, release: { version } }
}

/** True when the address is https, on one of GitHub's own hosts, with no login details or odd port. */
export function isAllowedUrl(text: string, hosts: ReadonlySet<string> = ALLOWED_HOSTS): boolean {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return false
  }
  return url.protocol === 'https:' && hosts.has(url.hostname) && url.username === '' && url.password === '' && (url.port === '' || url.port === '443')
}

export interface AppUpdateSettings {
  /** Check when the app starts. On by default. "Check for updates" works either way. */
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
  return { enabled: data['enabled'] !== false, skipped: version ? versionText(version) : null }
}

/** Why a request was refused. The person sees a plain line for each. */
export type DownloadProblem = 'not-https' | 'host' | 'redirects' | 'too-large' | 'http' | 'not-found' | 'stalled' | 'limited' | 'github' | 'offline'

export class DownloadRefused extends Error {
  /** For 'limited': the GitHub reset time in seconds since 1970, or null when the answer had none. */
  reset: number | null = null
  constructor(readonly problem: DownloadProblem) {
    super(problem)
  }
}

/** Minimal fetch shape, so tests can pass a fake GitHub. */
export type FetchLike = (url: string, init: { redirect: 'error'; credentials: 'omit'; signal: AbortSignal }) => Promise<Response>

/**
 * Reads one address into memory. Redirects are refused, the same as the app's other network calls (`redirect: 'error'`).
 * Electron's net.fetch rejects 'manual' (checked in the real app), so following a redirect by hand is not possible
 * there. GitHub's releases API answers without redirects, so nothing is lost. Stops at the size limit and when the body
 * goes quiet for too long.
 */
export async function readChecked(
  fetchFn: FetchLike,
  url: string,
  limits: { maxBytes: number; stallMs: number; overallMs: number },
  hosts: ReadonlySet<string> = ALLOWED_HOSTS
): Promise<Uint8Array> {
  if (!isAllowedUrl(url, hosts)) throw new DownloadRefused(/^https:\/\//i.test(url) ? 'host' : 'not-https')
  const controller = new AbortController()
  const overall = setTimeout(() => controller.abort(), limits.overallMs)
  try {
    const response = await fetchFn(url, { redirect: 'error', credentials: 'omit', signal: controller.signal })
    if (response.status >= 300 && response.status < 400) throw new DownloadRefused('redirects')
    if (response.status === 404) throw new DownloadRefused('not-found')
    if (response.status === 403 || response.status === 429) {
      if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') {
        const limited = new DownloadRefused('limited')
        const reset = Number(response.headers.get('x-ratelimit-reset') ?? NaN)
        limited.reset = Number.isFinite(reset) ? reset : null
        throw limited
      }
    }
    if (response.status >= 500) throw new DownloadRefused('github')
    if (response.status !== 200 || !response.body) throw new DownloadRefused('http')
    const declared = Number(response.headers.get('content-length') ?? NaN)
    if (Number.isFinite(declared) && declared > limits.maxBytes) throw new DownloadRefused('too-large')
    return await readLimited(response.body, limits, controller)
  } catch (error) {
    if (error instanceof DownloadRefused) throw error
    if (controller.signal.aborted) throw new DownloadRefused('stalled')
    // Electron rejects a refused redirect with a message that names it.
    if (error instanceof Error && /redirect/i.test(error.message)) throw new DownloadRefused('redirects')
    // Any other failure to reach the server: no connection, DNS, or a dropped line.
    throw new DownloadRefused('offline')
  } finally {
    clearTimeout(overall)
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

/** The second address, by the repository's fixed number. Used once when the name answer is a redirect or a 404. */
export const REPO_ID_API = 'https://api.github.com/repositories/1513992429/releases/latest'
/** The check on the app's own running time: once a day while the app is open and the switch is on. */
export const RECHECK_MS = 24 * 60 * 60 * 1000

/** Why a check failed, in plain words for the person. Each has a fixed line and a fixed "what to do". */
export type CheckFailure = 'offline' | 'limited' | 'github' | 'timeout' | 'moved' | 'unreadable'

export const FAILURE_WORDS: Record<CheckFailure, string> = {
  offline: "Couldn't reach GitHub. This computer seems to be offline.",
  limited: 'GitHub is limiting requests from this connection for now.',
  github: 'GitHub has a problem right now.',
  timeout: 'GitHub took too long to answer.',
  moved: "The app's page on GitHub has moved, so the check can't find it.",
  unreadable: "GitHub's answer could not be read."
}

/** Turns a GitHub reset time (seconds since 1970, from x-ratelimit-reset) into a plain wait. */
export function limitWaitWords(resetSeconds: number | null, nowMs: number): string {
  if (resetSeconds === null || !Number.isFinite(resetSeconds)) return 'Try again later.'
  const minutes = Math.ceil((resetSeconds * 1000 - nowMs) / 60_000)
  if (minutes <= 1) return 'Try again in a minute.'
  if (minutes < 60) return `Try again in ${minutes} minutes.`
  const hours = Math.ceil(minutes / 60)
  return hours === 1 ? 'Try again in about an hour.' : `Try again in about ${hours} hours.`
}

/** "Checked just now", "Checked 1 minute ago", "Checked 5 minutes ago", "Checked 2 hours ago". */
export function checkedWords(at: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - at) / 60_000)
  if (minutes < 1) return 'Checked just now.'
  if (minutes === 1) return 'Checked 1 minute ago.'
  if (minutes < 60) return `Checked ${minutes} minutes ago.`
  const hours = Math.floor(minutes / 60)
  return hours === 1 ? 'Checked 1 hour ago.' : `Checked ${hours} hours ago.`
}

/** The HTTP answer's usable parts, for choosing a failure. */

/** The line's sentence for a finished check. The running version is always named. */
export function currentWords(version: string, checkedAt: number, nowMs: number): string {
  return `You have the newest version, ${version}. ${checkedWords(checkedAt, nowMs)}`
}
