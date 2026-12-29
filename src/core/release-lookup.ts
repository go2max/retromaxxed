/**
 * Looks up a project's newest GitHub release and lists its image files. Only one request is made per look:
 * GitHub's release API for the repository named in data/systems.json (the `releases` address). Nothing is listed by hand.
 *
 * The answer is untrusted. Each asset must: have a safe file name, a download address that starts exactly with
 * https://github.com/<owner>/<repo>/releases/download/, and a whole-number size. A digest is used only when it is
 * "sha256:" plus 64 hex characters; anything else is ignored.
 */
import type { Reply, Transport } from './system-download'
import { MAX_FILE_BYTES } from './system-download'

export const API_HOST = 'api.github.com'
export const LOOKUP_TIMEOUT_MS = 15_000
export const MAX_RELEASE_JSON_BYTES = 512 * 1024
export const MAX_CHECKSUM_BYTES = 64 * 1024
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
const PART = /^(.+)\.(\d{3})$/
const IMAGE = /\.(img|img\.xz|img\.gz|xz|gz|7z|zip)$/i

export interface RepoRef {
  owner: string
  repo: string
}

/** owner and repo from a releases address, or null. Only github.com releases pages of one fixed shape. */
export function repoOf(releasesUrl: string): RepoRef | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/releases\/?$/.exec(releasesUrl)
  if (!m || m[2]!.startsWith('.')) return null
  return { owner: m[1]!, repo: m[2]! }
}

export interface ReleaseFile {
  name: string
  url: string
  size: number
  date: string | null
  /** "sha256" hex from the release's digest, or null. */
  sha256: string | null
}

/** One item in the list: a single file, or numbered parts (.001, .002 ...) shown as one. */
export interface ReleaseItem {
  id: string
  /** The name without the part number. */
  label: string
  parts: ReleaseFile[]
  size: number
  date: string | null
  /** Set when the numbers have a gap: the item is listed but can't be downloaded. */
  broken: boolean
  /**
   * Checksum for a single-file item: its release digest, or null. Numbered parts have a digest each (on `parts`), so
   * this is null for them.
   */
  sha256: string | null
  /** A checksum file in the same release that may name a single-file item, read when it is planned. Null for parts. */
  checksumUrl: string | null
}

export type LookupFailure = 'rate-limit' | 'no-release' | 'offline' | 'broken' | 'not-a-repo'

export const LOOKUP_TEXT: Record<LookupFailure, string> = {
  'rate-limit': "GitHub is limiting requests for now. Try again later, or use the browser button.",
  'no-release': 'No release was found for this project. Use the browser button.',
  offline: "Couldn't reach GitHub. Check the connection, or use the browser button.",
  broken: "The project's release list couldn't be read. Use the browser button.",
  'not-a-repo': 'This project has no GitHub releases address, so the list cannot be read. Use the browser button.'
}

export type LookupResult =
  | { ok: true; tag: string; items: ReleaseItem[]; noFiles: boolean }
  | { ok: false; reason: LookupFailure }

type Asset = { name: unknown; browser_download_url: unknown; size: unknown; updated_at?: unknown; digest?: unknown }

function dateOf(text: unknown): string | null {
  return typeof text === 'string' && /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null
}

function sha256Of(digest: unknown): string | null {
  return typeof digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(digest) ? digest.slice(7) : null
}

/** Accepts only assets that pass every check. Others are dropped, never shown. */
export function validAssets(list: unknown, repo: RepoRef, fallbackDate: string | null): ReleaseFile[] {
  if (!Array.isArray(list)) return []
  const prefix = `https://github.com/${repo.owner}/${repo.repo}/releases/download/`
  const out: ReleaseFile[] = []
  for (const raw of list as Asset[]) {
    if (typeof raw !== 'object' || raw === null) continue
    const { name, browser_download_url: url, size } = raw
    if (typeof name !== 'string' || !SAFE_NAME.test(name)) continue
    if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > 2048) continue
    if (!/^https:\/\/[^\s]+$/.test(url) || url.includes('..')) continue
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) continue
    out.push({ name, url, size, date: dateOf(raw.updated_at) ?? fallbackDate, sha256: sha256Of(raw.digest) })
  }
  return out
}

/** The list of images: single files and numbered parts, as one item each. Checksum files are not images. */
export function groupImages(files: ReleaseFile[], checksums: ReleaseFile[]): ReleaseItem[] {
  const groups = new Map<string, { parts: { n: number; file: ReleaseFile }[]; single: ReleaseFile | null }>()
  for (const f of files) {
    const part = PART.exec(f.name)
    const base = part ? part[1]! : f.name
    if (!IMAGE.test(base)) continue
    const g = groups.get(base) ?? { parts: [], single: null }
    if (part) g.parts.push({ n: Number(part[2]), file: f })
    else g.single = f
    groups.set(base, g)
  }
  const items: ReleaseItem[] = []
  for (const [label, g] of groups) {
    const parts: ReleaseFile[] = g.single ? [g.single] : g.parts.sort((a, b) => a.n - b.n).map((p) => p.file)
    const broken = !g.single && g.parts.some((p, i) => p.n !== i + 1)
    const single = g.single
    const checksum = checksums.find((c) => c.name.toLowerCase() === `${label.toLowerCase()}.sha256` || c.name.toLowerCase() === `${label.toLowerCase()}.sha256sum`) ?? checksums.find((c) => /sha256/i.test(c.name)) ?? null
    items.push({
      id: '',
      label,
      parts,
      size: parts.reduce((s, p) => s + p.size, 0),
      date: parts.map((p) => p.date).filter((d): d is string => d !== null).sort().pop() ?? null,
      broken,
      sha256: single ? single.sha256 : null,
      checksumUrl: single && !single.sha256 ? checksum?.url ?? null : null
    })
  }
  items.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
  items.forEach((item, i) => (item.id = `f${i}`))
  return items
}

/** Reads a release object from the API. Pure: the caller gives the parsed JSON. */
export function parseRelease(json: unknown, repo: RepoRef): { ok: true; tag: string; items: ReleaseItem[]; noFiles: boolean } | { ok: false } {
  if (typeof json !== 'object' || json === null) return { ok: false }
  const r = json as { tag_name?: unknown; published_at?: unknown; assets?: unknown }
  if (typeof r.tag_name !== 'string' || r.tag_name.length === 0 || r.tag_name.length > 64) return { ok: false }
  const fallback = dateOf(r.published_at)
  const files = validAssets(r.assets, repo, fallback)
  const checksums = files.filter((f) => /\.sha256(sum)?$/i.test(f.name) || /sha256sums?/i.test(f.name)).filter((f) => f.size <= MAX_CHECKSUM_BYTES)
  const images = files.filter((f) => !checksums.includes(f))
  // An empty asset list is not an error: the project keeps its files somewhere else.
  const noFiles = Array.isArray(r.assets) && r.assets.length === 0
  return { ok: true, tag: r.tag_name, items: groupImages(images, checksums), noFiles }
}

/** Reads a body with a byte limit. Null when it is too big or unreadable. */
export async function readLimited(reply: Reply, limit: number): Promise<string | null> {
  // Bytes first, then one decode: a letter split across two chunks must not be broken.
  const parts: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of reply.body) {
    bytes += chunk.length
    if (bytes > limit) {
      reply.discard()
      return null
    }
    parts.push(chunk)
  }
  return Buffer.concat(parts).toString('utf8')
}

/** One request to GitHub's release API for the repository of the releases address. */
export async function lookupLatest(transport: Transport, releasesUrl: string, signal: AbortSignal): Promise<LookupResult> {
  const repo = repoOf(releasesUrl)
  if (!repo) return { ok: false, reason: 'not-a-repo' }
  const limit = new AbortController()
  const onAbort = () => limit.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  const timeout = setTimeout(() => limit.abort(), LOOKUP_TIMEOUT_MS)
  try {
    const url = `https://${API_HOST}/repos/${repo.owner}/${repo.repo}/releases/latest`
    const reply = await transport(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'rk3326-studio' }, signal: limit.signal })
    if (reply.status === 403 || reply.status === 429) {
      reply.discard()
      return { ok: false, reason: 'rate-limit' }
    }
    if (reply.status === 404) {
      reply.discard()
      return { ok: false, reason: 'no-release' }
    }
    if (reply.status !== 200) {
      reply.discard()
      return { ok: false, reason: 'broken' }
    }
    const text = await readLimited(reply, MAX_RELEASE_JSON_BYTES)
    if (text === null) return { ok: false, reason: 'broken' }
    const parsed = parseRelease(JSON.parse(text), repo)
    return parsed.ok ? { ok: true, tag: parsed.tag, items: parsed.items, noFiles: parsed.noFiles } : { ok: false, reason: 'broken' }
  } catch {
    return { ok: false, reason: 'offline' }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
  }
}

/** The sha256 a checksum file gives for one file name. Null when the file doesn't name it. */
export function checksumFor(text: string, fileName: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s[\s*]?(.+)$/.exec(line.trim())
    if (m && m[2]!.trim() === fileName) return m[1]!.toLowerCase()
  }
  return null
}
