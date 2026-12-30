/**
 * Downloads a system's image files inside the app, then hands them to the existing unpack-and-check step.
 *
 * - Only https addresses listed in data/systems.json (the system's `downloads`) are fetched.
 * - Redirects are followed by hand. Each target must be https and on a fixed short list of hosts (GitHub's file hosts)
 *   or the same host as the listed address. Any other target is refused before it is requested.
 * - A plan is shown first (size, folder, room). Nothing is downloaded without a press that repeats that size and folder.
 * - Each file goes to `<name>.part`, with `<name>.state.json` beside it (address, size, ETag or Last-Modified, bytes).
 *   Resume asks for the rest with Range and If-Range. A 200 answer, or a changed size or mark, means the file changed:
 *   the partial file is removed and the person is told to press again.
 * - Room is checked for the bytes still to come, plus the unpacked image, plus SPACE_MARGIN.
 * - When the last byte is in, the parts are checked for numbering and size, an optional typed hash is compared with
 *   the existing hash code, and the file goes to checkImage (the unpack and check step). Nothing is written to a card here.
 * - Nothing here reads the card, writes it, or sends anything except GET requests for the listed files.
 *
 * Paths are built with "/" (never path.join), so the same code runs on Windows.
 */
import { request as httpsRequest } from 'node:https'
import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ImageCheck } from './move-types'
import { checkImage, compareTyped, hashFile, type CheckProgress, type HashOutcome, type HashSource, type ComputedFile, type PublishedKind } from './os-image'
import { SPACE_MARGIN } from './space-words'
import type { SystemDownload, SystemEntry } from './systems'

/** Largest single file, and largest total, this app will fetch. */
export const MAX_FILE_BYTES = 16 * 1024 ** 3
export const MAX_TOTAL_BYTES = 24 * 1024 ** 3
/** Hosts a redirect may reach. The fixed list GitHub release files use. */
export const REDIRECT_HOSTS: ReadonlySet<string> = new Set(['objects.githubusercontent.com', 'release-assets.githubusercontent.com'])
const MAX_REDIRECTS = 3
const SAVE_EVERY = 16 * 1024 * 1024
const PART_NUMBER = /^(.+)\.(\d{3})$/

/** Why a step stopped. Each has one plain sentence in STOP_TEXT. */
export type DownloadStop =
  | 'not-listed'
  | 'not-https'
  | 'redirect-refused'
  | 'http'
  | 'not-found'
  | 'no-size'
  | 'too-large'
  | 'no-room'
  | 'paused'
  | 'lost'
  | 'no-space'
  | 'changed'
  | 'incomplete'
  | 'missing-part'
  | 'press-mismatch'
  | 'wrong-hash'
  | 'unpack-failed'

export const STOP_TEXT: Record<DownloadStop, string> = {
  'not-listed': 'This system has no direct file address in the app, so the download is not offered. Use the browser button.',
  'not-https': 'The address is not secure (https), so it was not used.',
  'redirect-refused': 'The server sent the download to a place the app does not trust, so the download was stopped.',
  http: 'The server answered with an error, so the download stopped. Try again later.',
  'not-found': 'The server could not find this file. The address may be out of date.',
  'no-size': 'The server did not say how big the file is, so the download was not started.',
  'too-large': 'The file is larger than this app will download.',
  'no-room': 'There is not enough free space in this folder for the download and the unpacked image.',
  paused: 'Paused. What is downloaded so far is kept.',
  lost: 'The connection was lost. What is downloaded so far is kept. Press Download to continue.',
  'no-space': 'The disk is full. What is downloaded so far is kept.',
  changed: 'The file changed on the server, so the part already downloaded was removed. Press Download again to see the new size.',
  incomplete: 'The download ended before the whole file arrived. Press Download to continue.',
  'missing-part': 'A numbered part is missing or was not downloaded in full, so the image cannot be made. No image was made.',
  'press-mismatch': 'The size or folder changed since it was shown. Nothing was downloaded. Check again.',
  'wrong-hash': 'A part does not match its SHA-256 from GitHub. That part was removed; the parts before it were kept. Press Download again to fetch it.',
  'unpack-failed': 'The downloaded file could not be unpacked into an image.'
}

/** Response shape the transport gives back. Only what this module reads. */
export interface Reply {
  status: number
  header(name: string): string | null
  body: AsyncIterable<Uint8Array>
  /** Ends the response without reading it. */
  discard(): void
}

/** One GET. Redirects are NOT followed by the transport; the caller decides. */
export type Transport = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Reply>

/** The default transport: Node's https module. It never follows redirects by itself. */
export function httpsTransport(): Transport {
  return (url, init) =>
    new Promise<Reply>((resolve, reject) => {
      const req = httpsRequest(url, { method: 'GET', headers: init.headers, signal: init.signal }, (res) => {
        resolve({
          status: res.statusCode ?? 0,
          header: (name) => {
            const v = res.headers[name.toLowerCase()]
            return Array.isArray(v) ? (v[0] ?? null) : (v ?? null)
          },
          body: res,
          discard: () => res.destroy()
        })
      })
      req.on('error', reject)
      req.end()
    })
}

export interface ProbedFile extends SystemDownload {
  sizeBytes: number
  /** Strong ETag, or Last-Modified when there is no strong ETag. Null when the server gives neither. */
  validator: string | null
}

export interface DownloadPlan {
  systemId: string
  /** The folder the files go to, as the person chose it. */
  folder: string
  files: ProbedFile[]
  totalBytes: number
  /** Bytes still to come, plus the unpacked image estimate, plus SPACE_MARGIN. */
  neededBytes: number
  freeBytes: number
  room: boolean
  /** The unpacked size used for the room check: the smallest card the system needs (most likely the image's size). */
  unpackedEstimateBytes: number
}

/** What the person saw and pressed. The download runs only when this matches the plan. */
export interface Press {
  folder: string
  totalBytes: number
}

export interface StateFile {
  version: 1
  name: string
  url: string
  size: number
  validator: string | null
  bytes: number
}

export interface Options {
  signal: AbortSignal
  /** Test hook: free bytes to assume, instead of asking the disk. */
  freeBytes?: number
  /** Test hook: a write that fails after this many bytes in total, as a full disk would. */
  failWriteAfterBytes?: number
  onProgress?: (p: { name: string; done: number; size: number }) => void
  /** Optional typed hash (what the person pasted). Compared with the existing hash code; never invented. */
  typedHash?: string
  /** Where typedHash came from, named in the note. Default: the person typed it. */
  typedSource?: HashSource
  /** Test hook for the unpack step. */
  checkOptions?: { sevenZipPath?: string; maxUnpackedBytes?: number }
  /** No bytes for this long counts as a lost connection (a sleeping computer lands here). Default STALL_MS. */
  stallMs?: number
}

export const STALL_MS = 60_000

export type Failure = { ok: false; stop: DownloadStop; name?: string; detail?: string }

/** Is this an https address with no login details and no odd port? */
export function isHttpsAddress(text: string): boolean {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return false
  }
  return url.protocol === 'https:' && url.username === '' && url.password === '' && (url.port === '' || url.port === '443')
}

/** The address must be exactly one of the listed addresses. */
export function isListed(url: string, system: SystemEntry): boolean {
  return system.downloads.some((d) => d.url === url) && isHttpsAddress(url)
}

/** Checks the listed names: safe characters, and numbered parts .001, .002 ... with no gap, in one group. */
export function checkPartNames(names: readonly string[]): { ok: true } | { ok: false; name: string } {
  const groups = new Map<string, number[]>()
  for (const name of names) {
    const m = PART_NUMBER.exec(name)
    if (!m) continue
    const list = groups.get(m[1]!) ?? []
    list.push(Number(m[2]))
    groups.set(m[1]!, list)
  }
  for (const [base, numbers] of groups) {
    numbers.sort((a, b) => a - b)
    for (let i = 0; i < numbers.length; i++) {
      if (numbers[i] !== i + 1) return { ok: false, name: `${base}.${String(i + 1).padStart(3, '0')}` }
    }
  }
  return { ok: true }
}

/** Opens a GET, following at most MAX_REDIRECTS redirects. Each target is checked before it is requested. */
export async function openFollowing(
  transport: Transport,
  start: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ ok: true; reply: Reply } | Failure> {
  const first = new URL(start)
  let url = start
  for (let hop = 0; ; hop++) {
    const reply = await transport(url, { headers, signal })
    if (reply.status < 300 || reply.status >= 400) return { ok: true, reply }
    reply.discard()
    if (hop >= MAX_REDIRECTS) return { ok: false, stop: 'redirect-refused' }
    const location = reply.header('location')
    if (!location) return { ok: false, stop: 'http' }
    let next: URL
    try {
      next = new URL(location, url)
    } catch {
      return { ok: false, stop: 'redirect-refused' }
    }
    const allowedHost = REDIRECT_HOSTS.has(next.hostname) || next.hostname === first.hostname
    if (!isHttpsAddress(next.href) || !allowedHost) return { ok: false, stop: 'redirect-refused' }
    url = next.href
  }
}

/** Asks the server for one file's size and mark, with one small Range request. */
export async function probeFile(transport: Transport, file: SystemDownload, signal: AbortSignal): Promise<ProbedFile | Failure> {
  if (!isHttpsAddress(file.url)) return { ok: false, stop: 'not-https', name: file.name }
  const opened = await openFollowing(transport, file.url, { Range: 'bytes=0-0' }, signal)
  if (!opened.ok) return { ...opened, name: file.name }
  const { reply } = opened
  reply.discard()
  if (reply.status === 404) return { ok: false, stop: 'not-found', name: file.name }
  let size: number | null = null
  if (reply.status === 206) {
    const m = /\/(\d+)\s*$/.exec(reply.header('content-range') ?? '')
    size = m ? Number(m[1]) : null
  } else if (reply.status === 200) {
    const n = Number(reply.header('content-length') ?? NaN)
    size = Number.isFinite(n) ? n : null
  } else {
    return { ok: false, stop: 'http', name: file.name }
  }
  if (size === null || !Number.isSafeInteger(size) || size <= 0) return { ok: false, stop: 'no-size', name: file.name }
  if (size > MAX_FILE_BYTES) return { ok: false, stop: 'too-large', name: file.name }
  return { ...file, sizeBytes: size, validator: validatorOf(reply) }
}

function validatorOf(reply: Reply): string | null {
  const etag = reply.header('etag')
  if (etag && !etag.startsWith('W/')) return etag
  return reply.header('last-modified')
}

/** Bytes free in a folder, or null when the disk can't say. */
export async function freeBytesIn(folder: string): Promise<number | null> {
  // A folder not made yet is measured by the nearest folder that exists: that is the disk it will be on.
  let here = folder
  for (let i = 0; i < 64; i++) {
    try {
      const s = await statfs(here)
      return Number(s.bavail) * Number(s.bsize)
    } catch {
      const up = dirname(here)
      if (up === here) return null
      here = up
    }
  }
  return null
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch {
    return null
  }
}

async function readState(path: string): Promise<StateFile | null> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as Partial<StateFile>
    if (raw.version !== 1 || typeof raw.url !== 'string' || typeof raw.name !== 'string') return null
    if (typeof raw.size !== 'number' || typeof raw.bytes !== 'number') return null
    return { version: 1, name: raw.name, url: raw.url, size: raw.size, validator: typeof raw.validator === 'string' ? raw.validator : null, bytes: raw.bytes }
  } catch {
    return null
  }
}

async function writeState(path: string, state: StateFile): Promise<void> {
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(state, null, 2), 'utf8')
  await rename(tmp, path)
}

/** Removes a partial file and its state. Only ever called with names this module made in the download folder. */
async function discardPart(folder: string, name: string): Promise<void> {
  await rm(`${folder}/${name}.part`, { force: true })
  await rm(`${folder}/${name}.state.json`, { force: true })
}

/** Bytes already downloaded for each file: finished files count in full. */
export async function bytesAlreadyHave(folder: string, files: readonly SystemDownload[]): Promise<number> {
  let have = 0
  for (const f of files) {
    have += (await sizeOf(`${folder}/${f.name}`)) ?? (await sizeOf(`${folder}/${f.name}.part`)) ?? 0
  }
  return have
}

/**
 * Shows what a download would take: the size of each file, the room needed and whether it is there. Asks the server
 * only for one small range per file. Nothing is written.
 */
export async function planDownload(system: SystemEntry, folder: string, transport: Transport, options: Pick<Options, 'signal' | 'freeBytes'>): Promise<{ ok: true; plan: DownloadPlan } | Failure> {
  if (system.downloads.length === 0) return { ok: false, stop: 'not-listed' }
  const names = checkPartNames(system.downloads.map((d) => d.name))
  if (!names.ok) return { ok: false, stop: 'missing-part', name: names.name }
  const files: ProbedFile[] = []
  for (const d of system.downloads) {
    if (!isListed(d.url, system)) return { ok: false, stop: 'not-listed', name: d.name }
    const probed = await probeFile(transport, d, options.signal)
    if (!('sizeBytes' in probed)) return probed
    files.push(probed)
  }
  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0)
  if (totalBytes > MAX_TOTAL_BYTES) return { ok: false, stop: 'too-large' }
  const have = await bytesAlreadyHave(folder, files)
  const unpackedEstimateBytes = system.minCardBytes
  const neededBytes = Math.max(0, totalBytes - have) + unpackedEstimateBytes + SPACE_MARGIN
  const freeBytes = options.freeBytes ?? (await freeBytesIn(folder)) ?? 0
  return {
    ok: true,
    plan: { systemId: system.id, folder, files, totalBytes, neededBytes, freeBytes, room: freeBytes >= neededBytes, unpackedEstimateBytes }
  }
}

/** One file's check. 'matched' only against a digest; 'no-digest' means nothing was checked for it. */
export interface PartCheck {
  name: string
  status: 'matched' | 'no-digest'
}

export interface DownloadResult {
  /** The file the unpack step read: the first part, or the single file. */
  archive: string
  /** Every part, in order, with what was checked for it. */
  partChecks: PartCheck[]
  /** True only when every part had a digest and matched it. */
  checked: boolean
  /** The checked image, from the existing unpack step. */
  check: Extract<ImageCheck, { ok: true }>
  /** The hash outcome. Nothing is compared unless a typed hash was given. */
  hash: HashOutcome
  /** One plain sentence on what was compared, or why nothing was. */
  hashNote: string
}

/**
 * Downloads every file of the plan, in order, then checks the parts and hands the archive to checkImage. Stops at the
 * first problem. A stop leaves the kept part files in place (they are this module's own); no image is made unless every
 * step passes.
 */
export async function runDownload(
  system: SystemEntry,
  plan: DownloadPlan,
  press: Press,
  transport: Transport,
  options: Options
): Promise<DownloadResult | Failure> {
  if (press.folder !== plan.folder || press.totalBytes !== plan.totalBytes || plan.systemId !== system.id) return { ok: false, stop: 'press-mismatch' }
  for (const f of plan.files) if (!isListed(f.url, system)) return { ok: false, stop: 'not-listed', name: f.name }
  const free = options.freeBytes ?? (await freeBytesIn(plan.folder)) ?? 0
  const have = await bytesAlreadyHave(plan.folder, plan.files)
  if (free < Math.max(0, plan.totalBytes - have) + plan.unpackedEstimateBytes + SPACE_MARGIN) return { ok: false, stop: 'no-room' }
  await mkdir(plan.folder, { recursive: true })

  // The person's pause or stop goes to `user`. A stall (no bytes for a while) aborts the request too, as a lost connection.
  const user = options.signal
  const link = new AbortController()
  const forward = () => link.abort()
  user.addEventListener('abort', forward, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(() => link.abort(), options.stallMs ?? STALL_MS)
  }
  const inner: Options = { ...options, signal: link.signal, onProgress: (p) => (arm(), options.onProgress?.(p)) }
  const partChecks: PartCheck[] = []
  try {
    arm()
    for (const file of plan.files) {
      const result = await downloadOne(transport, plan.folder, file, inner, user).catch((error: unknown) => {
        if (user.aborted) return { ok: false as const, stop: 'paused' as const, name: file.name }
        void error
        return { ok: false as const, stop: 'lost' as const, name: file.name }
      })
      if (result !== null) return result
      // Each part is checked against its own digest as soon as it is complete. A wrong part is removed and named.
      if (file.sha256) {
        const h = await hashFile(`${plan.folder}/${file.name}`, user)
        if (h === 'cancelled') return { ok: false, stop: 'paused', name: file.name }
        if (h.sha256 !== file.sha256.toLowerCase()) {
          await rm(`${plan.folder}/${file.name}`, { force: true })
          await rm(`${plan.folder}/${file.name}.state.json`, { force: true })
          return { ok: false, stop: 'wrong-hash', name: file.name, detail: 'digest' }
        }
        partChecks.push({ name: file.name, status: 'matched' })
      } else {
        partChecks.push({ name: file.name, status: 'no-digest' })
      }
    }
  } finally {
    clearTimeout(timer)
    user.removeEventListener('abort', forward)
  }

  const names = checkPartNames(plan.files.map((f) => f.name))
  if (!names.ok) return { ok: false, stop: 'missing-part', name: names.name }
  for (const f of plan.files) {
    if ((await sizeOf(`${plan.folder}/${f.name}`)) !== f.sizeBytes) return { ok: false, stop: 'missing-part', name: f.name }
  }

  const archive = `${plan.folder}/${plan.files[0]!.name}`
  const published: PublishedKind | null = system.publishedHash?.kind ?? null
  const of = system.publishedHash?.of ?? null
  const typed = options.typedHash?.trim() ? options.typedHash.trim() : null

  let archiveHashes: ComputedFile[] = []
  // A typed hash (or a checksum file's) belongs to a single file. Parts are checked against their own digests above.
  if (typed !== null && of !== 'image' && plan.files.length === 1) {
    const h = await hashFile(archive, user)
    if (h === 'cancelled') return { ok: false, stop: 'paused' }
    archiveHashes = [{ role: 'download', name: plan.files[0]!.name, hashes: h }]
    const outcome = compareTyped(typed, published, of, archiveHashes, options.typedSource)
    if (outcome.status === 'does-not-match') {
      // Removed, as a bad part is: otherwise the next press finds the file complete and fails the same way for ever.
      await rm(archive, { force: true })
      return { ok: false, stop: 'wrong-hash', detail: outcome.note }
    }
  }

  const check = await checkImage(archive, plan.folder, {
    signal: user,
    freeBytes: options.freeBytes,
    sevenZipPath: options.checkOptions?.sevenZipPath,
    maxUnpackedBytes: options.checkOptions?.maxUnpackedBytes,
    onProgress: (p: CheckProgress) => options.onProgress?.({ name: 'unpack', done: p.done, size: p.total })
  })
  if (!check.ok) return { ok: false, stop: check.reason === 'missing-part' ? 'missing-part' : 'unpack-failed', detail: check.reason }

  let hash: HashOutcome
  let hashNote: string
  if (typed === null) {
    hash = compareTyped('', published, of, [])
    hashNote = digestNote(partChecks)
    if (published !== null) hashNote += ` The project publishes a ${published.toUpperCase()} hash of ${of === 'image' ? 'the image' : 'the download'}. Paste it to compare; nothing was compared with it yet.`
  } else if (of === 'image') {
    const image = await hashFile(check.path, user)
    if (image === 'cancelled') return { ok: false, stop: 'paused' }
    hash = compareTyped(typed, published, of, [{ role: 'image', name: 'image', hashes: image }], options.typedSource)
    if (hash.status === 'does-not-match') return { ok: false, stop: 'wrong-hash', detail: hash.note }
    hashNote = hash.note
  } else {
    hash = compareTyped(typed, published, of, archiveHashes, options.typedSource)
    hashNote = hash.note
  }
  const checked = partChecks.length > 0 && partChecks.every((c) => c.status === 'matched')
  return { archive, partChecks, checked, check, hash, hashNote }
}

/** What GitHub's digests showed, in plain words. Never says "checked" unless every part matched. */
export function digestNote(checks: readonly PartCheck[]): string {
  const proof = 'A SHA-256 from GitHub shows the download is complete and the same as on GitHub. It is not a hash the project published.'
  if (checks.length === 0) return 'Nothing was checked against a digest.'
  const missing = checks.filter((c) => c.status !== 'matched').map((c) => c.name)
  if (missing.length === 0) return `Checked: every part matches its SHA-256 from GitHub. ${proof}`
  const ok = checks.length - missing.length
  return `Checked: ${ok} of ${checks.length} parts match their SHA-256 from GitHub. Not checked, no digest from GitHub: ${missing.join(', ')}. ${ok > 0 ? proof : ''}`.trim()
}

/**
 * Reads a body until it ends or the signal fires. A body does not always end or fail when its request is
 * aborted (seen with fetch on macOS), so waiting for its next piece could last forever: the wait ends when
 * the signal fires, and the body is closed.
 */
export async function* untilAborted(body: AsyncIterable<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const it = body[Symbol.asyncIterator]()
  let onAbort = () => {}
  const aborted = new Promise<'aborted'>((resolve) => {
    onAbort = () => resolve('aborted')
    if (signal.aborted) resolve('aborted')
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    for (;;) {
      const next = await Promise.race([it.next(), aborted])
      if (next === 'aborted' || next.done) return
      yield next.value
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    void Promise.resolve(it.return?.()).catch(() => undefined)
  }
}

/** Downloads one file. Returns null when it is complete, or the stop. */
async function downloadOne(transport: Transport, folder: string, file: ProbedFile, options: Options, user: AbortSignal): Promise<Failure | null> {
  const finalPath = `${folder}/${file.name}`
  const partPath = `${finalPath}.part`
  const statePath = `${finalPath}.state.json`
  if ((await sizeOf(finalPath)) === file.sizeBytes) return null

  let have = (await sizeOf(partPath)) ?? 0
  const saved = await readState(statePath)
  if (have > 0 && saved && saved.url !== file.url) {
    await discardPart(folder, file.name)
    have = 0
  } else if (have > 0 && (!saved || saved.size !== file.sizeBytes || saved.validator !== file.validator || have > file.sizeBytes)) {
    await discardPart(folder, file.name)
    return { ok: false, stop: 'changed', name: file.name }
  }
  // Without a mark from the server, a partial file cannot be checked against the server: start again.
  if (have > 0 && file.validator === null) {
    await discardPart(folder, file.name)
    have = 0
  }

  const headers: Record<string, string> = {}
  if (have > 0) {
    headers.Range = `bytes=${have}-`
    headers['If-Range'] = file.validator as string
  }
  const opened = await openFollowing(transport, file.url, headers, options.signal)
  if (!opened.ok) return { ...opened, name: file.name }
  const { reply } = opened

  if (reply.status === 404) {
    reply.discard()
    return { ok: false, stop: 'not-found', name: file.name }
  }
  if (have > 0) {
    if (reply.status === 416 || reply.status === 200) {
      reply.discard()
      await discardPart(folder, file.name)
      return { ok: false, stop: 'changed', name: file.name }
    }
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(reply.header('content-range') ?? '')
    if (reply.status !== 206 || !m || Number(m[1]) !== have || Number(m[3]) !== file.sizeBytes) {
      reply.discard()
      await discardPart(folder, file.name)
      return { ok: false, stop: 'changed', name: file.name }
    }
  } else {
    if (reply.status !== 200) {
      reply.discard()
      return { ok: false, stop: 'http', name: file.name }
    }
    const declared = Number(reply.header('content-length') ?? NaN)
    if (declared !== file.sizeBytes) {
      reply.discard()
      await discardPart(folder, file.name)
      return { ok: false, stop: 'changed', name: file.name }
    }
  }

  const state: StateFile = { version: 1, name: file.name, url: file.url, size: file.sizeBytes, validator: file.validator, bytes: have }
  await writeState(statePath, state)
  const handle = await open(partPath, have > 0 ? 'a' : 'w')
  let stop: Failure | null = null
  let sinceSave = 0
  try {
    for await (const chunk of untilAborted(reply.body, options.signal)) {
      if (options.signal.aborted) {
        stop = { ok: false, stop: user.aborted ? 'paused' : 'lost', name: file.name }
        break
      }
      if (have + chunk.length > file.sizeBytes) {
        stop = { ok: false, stop: 'too-large', name: file.name }
        break
      }
      if (options.failWriteAfterBytes !== undefined && have + chunk.length > options.failWriteAfterBytes) {
        // A full disk takes what it can, then fails: write the part that fits, then stop.
        const fits = Math.max(0, options.failWriteAfterBytes - have)
        await handle.write(chunk.subarray(0, fits))
        have += fits
        throw Object.assign(new Error('disk full (test)'), { code: 'ENOSPC' })
      }
      await handle.write(chunk)
      have += chunk.length
      sinceSave += chunk.length
      options.onProgress?.({ name: file.name, done: have, size: file.sizeBytes })
      // A pause pressed during this piece stops here, without waiting for the next piece of the file.
      if (options.signal.aborted) {
        stop = { ok: false, stop: user.aborted ? 'paused' : 'lost', name: file.name }
        break
      }
      if (sinceSave >= SAVE_EVERY) {
        sinceSave = 0
        await writeState(statePath, { ...state, bytes: have })
      }
    }
    // The read ended because of a pause or a stall, not because the file was complete.
    if (!stop && options.signal.aborted) stop = { ok: false, stop: user.aborted ? 'paused' : 'lost', name: file.name }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    stop = { ok: false, stop: user.aborted ? 'paused' : code === 'ENOSPC' ? 'no-space' : 'lost', name: file.name }
  } finally {
    await handle.close()
    await writeState(statePath, { ...state, bytes: have }).catch(() => undefined)
  }
  if (stop) {
    reply.discard()
    return stop
  }
  if (have !== file.sizeBytes) return { ok: false, stop: 'incomplete', name: file.name }
  await rename(partPath, finalPath)
  await rm(statePath, { force: true })
  return null
}

/**
 * After a Stop: finished parts stay (so the next Download goes on from them); the part in progress and its state are
 * removed. Returns the names of the finished parts kept. Only the given names are touched.
 */
export async function keepFinishedParts(folder: string, parts: readonly { name: string; size: number }[]): Promise<string[]> {
  const kept: string[] = []
  for (const part of parts) {
    if ((await sizeOf(`${folder}/${part.name}`)) === part.size) kept.push(part.name)
    else {
      await rm(`${folder}/${part.name}.part`, { force: true })
      await rm(`${folder}/${part.name}.state.json`, { force: true })
    }
  }
  return kept
}

/** Removes parts a Stop kept. Only names that are in the system's own list are removed. Returns how many. */
export async function removeKeptParts(folder: string, listed: readonly string[], kept: readonly string[]): Promise<number> {
  const allowed = new Set(listed)
  let removed = 0
  for (const name of kept) {
    if (!allowed.has(name)) continue
    await rm(`${folder}/${name}`, { force: true })
    removed++
  }
  return removed
}

/** Partial downloads kept in a folder, so the window can offer to continue them after a restart. */
export async function unfinishedDownloads(folder: string, system: SystemEntry): Promise<{ name: string; bytes: number; size: number }[]> {
  const out: { name: string; bytes: number; size: number }[] = []
  for (const d of system.downloads) {
    const saved = await readState(`${folder}/${d.name}.state.json`)
    if (saved && saved.url === d.url) out.push({ name: d.name, bytes: (await sizeOf(`${folder}/${d.name}.part`)) ?? 0, size: saved.size })
  }
  return out
}

/** Digits of a release tag, such as v1.2.3 -> [1, 2, 3]. Null when there are none. */
function tagNumbers(tag: string): number[] | null {
  const nums = tag.match(/\d+/g)
  return nums && nums.length > 0 ? nums.map(Number) : null
}

function isNewerTag(tag: string, known: string): boolean {
  const a = tagNumbers(tag)
  const b = tagNumbers(known)
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x > y
  }
  return false
}

/**
 * "A newer version is out". Asked only while the download page is open, with one request to GitHub's release API for
 * the project's releases page. Any failure gives null, silently. Never installs anything.
 */
export async function checkNewerRelease(
  transport: Transport,
  releasesPage: string,
  knownTag: string | null,
  pageOpen: boolean,
  signal: AbortSignal
): Promise<string | null> {
  if (!pageOpen || knownTag === null) return null
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/releases\/?$/.exec(releasesPage)
  if (!m) return null
  try {
    const reply = await transport(`https://api.github.com/repos/${m[1]}/${m[2]}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'RK3326-Studio' },
      signal
    })
    if (reply.status !== 200) {
      reply.discard()
      return null
    }
    let text = ''
    for await (const chunk of reply.body) {
      text += Buffer.from(chunk).toString('utf8')
      if (text.length > 64 * 1024) return null
    }
    const tag = (JSON.parse(text) as { tag_name?: unknown }).tag_name
    if (typeof tag !== 'string' || tag.length > 64) return null
    return isNewerTag(tag, knownTag) ? tag : null
  } catch {
    return null
  }
}
