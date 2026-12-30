/*
 * Copy the handheld's saves to this computer over Wi-Fi (issue #127, steps 1 and 2): find the paired handheld, then
 * keep a copy of its saves in this computer's vault, the same way a copy from a card is kept.
 *
 * Only reading happens on the handheld. Every command sent to it is fixed here: find, cat and sha256sum, with each
 * path quoted. Names that come back are untrusted text: a name becomes a path only after it passes listingRefusal, and
 * nothing on this computer is ever named from one. Copies are named by their SHA-256, so a name from the handheld can't
 * reach a computer path.
 *
 * Vault layout (a folder of its own, next to the card's folders, so a card's index is never touched):
 *   <vault>/handheld-wifi/objects/<sha256>          the bytes of one version
 *   <vault>/handheld-wifi/versions/<id>.json        one record per version
 *   <vault>/handheld-wifi/index.json                the saves and their versions
 *
 * A file is copied only when it is complete: read to the end, the size matches the listing, the SHA-256 matches the
 * handheld's own sha256sum, and the copy is written under a temporary name, read back and renamed. A dropped connection
 * or a Stop leaves the older copies as they were. Nothing here deletes a file.
 *
 * "Same save rules" as the card copies: an empty (or all-zero) save is never a copy, and a save less than half the size
 * of its last copy never replaces it. Both are skipped and said so.
 */
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstat, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import saveTypes from '../../data/save-types.json'
import { defaultRun, fingerprintOf, parseKeyscan, quotePosix, shortCodeOf, type RunResult } from './ssh-switch'

export const STORE_FOLDER = 'handheld-wifi'
/** The handheld's two games folders. Each is a partition: roms (card 1) and roms2 (card 2). */
export const HANDHELD_ROOTS = ['/roms', '/roms2'] as const
export const LIMITS = {
  /** Most bytes of the remote listing the computer reads for one folder. */
  listBytes: 8 * 1024 * 1024,
  /** Most save files a listing may hold before the copy is refused. */
  listedFiles: 5000,
  /** Most files copied in one run. The rest are copied on a later run. */
  copyFiles: 500,
  /** One save file, at most. Same as the handheld's own limit for a copy. */
  fileBytes: 4 * 1024 * 1024,
  /** Most bytes copied in one run. */
  runBytes: 256 * 1024 * 1024,
  /** Longest path, in characters, that is accepted from the handheld. */
  nameChars: 300
} as const
const SHA256 = /^[0-9a-f]{64}$/
const VERSION_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const TEMP_NAME = /^\.[^/]+\.[0-9a-f]{8}\.tmp$/
const CMD_TIMEOUT_MS = 60_000
const LIST_TIMEOUT_MS = 120_000
const MAX_HASH_BYTES = 4096

/* ---- Which files are saves ---- */

const SAVE_EXTENSIONS: readonly string[] = saveTypes.extensions
const SAVE_PATTERNS: RegExp[] = saveTypes.patterns.map((p) => new RegExp(p, 'i'))
const SAVE_FOLDERS: readonly string[] = saveTypes.psp_save_folders

/** The find arguments that pick save files, as lower-case globs (find's -iname is case-blind). */
export function findNameArgs(): string[] {
  const args: string[] = []
  for (const ext of SAVE_EXTENSIONS) args.push('-iname', quotePosix(`*${ext}`), '-o')
  args.push('-iname', quotePosix('*.state[0-9]*'), '-o', '-iname', quotePosix('*.state*.png'), '-o')
  for (const folder of SAVE_FOLDERS) args.push('-ipath', quotePosix(`*/${folder}/*`), '-o')
  args.pop()
  return args
}

/** True when a path under a games folder is a save, by the same list the handheld and the card copies use. */
export function isSavePath(rel: string): boolean {
  const parts = rel.split('/')
  const name = (parts[parts.length - 1] ?? '').toLowerCase()
  if (SAVE_EXTENSIONS.some((ext) => name.endsWith(ext))) return true
  if (SAVE_PATTERNS.some((re) => re.test(name))) return true
  return parts.slice(0, -1).some((p) => SAVE_FOLDERS.includes(p.toLowerCase()))
}

/* ---- Names from the handheld ---- */

/**
 * Why a path from the handheld can't be used, or null when it can. Checked for every name before it is read. The path
 * is relative to its games folder, "/" separated; no link, no "..", no control character, no backslash or colon.
 */
export function listingRefusal(rel: string): string | null {
  if (rel.length === 0 || rel.length > LIMITS.nameChars) return 'too long'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\:]/.test(rel)) return 'has a character this app does not copy'
  if (rel.startsWith('/')) return 'is not inside the games folder'
  if (rel.split('/').some((p) => p === '' || p === '.' || p === '..')) return 'has an empty or dotted part'
  if (!isSavePath(rel)) return 'not a save'
  return null
}

export interface RemoteFile {
  root: string
  /** Path inside the games folder, "/" separated. Untrusted until listingRefusal passes. */
  rel: string
  bytes: number
  mtimeSec: number
}

export interface ListingParse {
  files: RemoteFile[]
  /** Entries that were left out, and why, counted by reason. */
  refused: Record<string, number>
}

/**
 * Reads one folder's listing: records of "size TAB mtime TAB path", each ended by a NUL, as find -printf writes them.
 * A record that is not in that shape is refused and counted, never guessed at.
 */
export function parseListing(text: Buffer, root: string): ListingParse {
  const files: RemoteFile[] = []
  const refused: Record<string, number> = {}
  const refuse = (why: string) => {
    refused[why] = (refused[why] ?? 0) + 1
  }
  const prefix = `${root}/`
  for (const record of text.toString('utf8').split('\u0000')) {
    if (record === '') continue
    const first = record.indexOf('\t')
    const second = first < 0 ? -1 : record.indexOf('\t', first + 1)
    if (first < 0 || second < 0) {
      refuse('bad record')
      continue
    }
    const sizeText = record.slice(0, first)
    const mtimeText = record.slice(first + 1, second)
    const full = record.slice(second + 1)
    if (!/^\d+$/.test(sizeText) || !/^\d+(\.\d*)?$/.test(mtimeText)) {
      refuse('bad record')
      continue
    }
    if (!full.startsWith(prefix)) {
      refuse('not inside the games folder')
      continue
    }
    const rel = full.slice(prefix.length)
    const why = listingRefusal(rel)
    if (why !== null) {
      refuse(why)
      continue
    }
    const bytes = Number(sizeText)
    if (!Number.isSafeInteger(bytes)) {
      refuse('bad record')
      continue
    }
    files.push({ root, rel, bytes, mtimeSec: Math.floor(Number(mtimeText)) })
  }
  return { files, refused }
}

/* ---- The link to the handheld ---- */

export type ListResult =
  | { ok: true; data: Buffer; partial: boolean }
  | { ok: false; reason: 'missing' | 'link' | 'stopped' | 'too-big' }
export type ReadResult =
  | { ok: true; data: Buffer }
  | { ok: false; reason: 'gone' | 'too-big' | 'link' | 'stopped' }
export type HashResult = { ok: true; sha256: string } | { ok: false; reason: 'gone' | 'link' | 'stopped' | 'bad' }

/** What the copy needs from the handheld. The real one runs ssh; the tests pass a fake. Each call has its own limit. */
export interface Link {
  keyscan(address: string, port: number): Promise<RunResult>
  list(root: string, signal: AbortSignal): Promise<ListResult>
  read(rel: string, root: string, maxBytes: number, signal: AbortSignal): Promise<ReadResult>
  sha256(rel: string, root: string, signal: AbortSignal): Promise<HashResult>
}

export type StreamOutcome =
  | { kind: 'exit'; code: number | null; data: Buffer }
  | { kind: 'too-big' }
  | { kind: 'stopped' }
  | { kind: 'timeout' }
  | { kind: 'missing' }

/** Runs ssh with fixed arguments, collects its output up to a limit, and stops it when the signal fires. No shell. */
export function sshStream(args: string[], maxBytes: number, signal: AbortSignal, timeoutMs: number): Promise<StreamOutcome> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ kind: 'stopped' })
    const child = spawn('ssh', args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const finish = (outcome: StreamOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve(outcome)
    }
    const kill = () => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
    }
    const onAbort = () => {
      kill()
      finish({ kind: 'stopped' })
    }
    const timer = setTimeout(() => {
      kill()
      finish({ kind: 'timeout' })
    }, timeoutMs)
    signal.addEventListener('abort', onAbort)
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        kill()
        finish({ kind: 'too-big' })
      } else chunks.push(chunk)
    })
    child.on('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'exit', code: 255, data: Buffer.alloc(0) }))
    child.on('close', (code) => finish({ kind: 'exit', code, data: Buffer.concat(chunks) }))
  })
}

/** The remote path of one file, quoted for the handheld's shell. Refuses a path that didn't pass listingRefusal. */
function remotePath(root: string, rel: string): string | null {
  if (listingRefusal(rel) !== null) return null
  return quotePosix(`${root}/${rel}`)
}

/** The real link: ssh with the app's own config file (see ssh-switch.ts), so the host key check is ssh's own. */
export function sshLink(configPath: string): Link {
  const base = (command: string) => ['-F', configPath, '-o', 'BatchMode=yes', 'handheld', command]
  return {
    keyscan: (address, port) => defaultRun('ssh-keyscan', ['-t', 'ed25519', '-T', '5', '-p', String(port), address], 10_000),
    async list(root, signal) {
      const command = `find -P ${quotePosix(root)} -type f \\( ${findNameArgs().join(' ')} \\) -printf '%s\\t%T@\\t%p\\0'`
      const out = await sshStream(base(command), LIMITS.listBytes, signal, LIST_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind === 'too-big') return { ok: false, reason: 'too-big' }
      if (out.kind === 'missing' || out.kind === 'timeout') return { ok: false, reason: 'link' }
      if (out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0 && out.data.length === 0) return { ok: false, reason: 'missing' }
      return { ok: true, data: out.data, partial: out.code !== 0 }
    },
    async read(rel, root, maxBytes, signal) {
      const path = remotePath(root, rel)
      if (path === null) return { ok: false, reason: 'gone' }
      const command = `test -f ${path} && test ! -L ${path} && cat -- ${path}`
      const out = await sshStream(base(command), maxBytes, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind === 'too-big') return { ok: false, reason: 'too-big' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0) return { ok: false, reason: 'gone' }
      return { ok: true, data: out.data }
    },
    async sha256(rel, root, signal) {
      const path = remotePath(root, rel)
      if (path === null) return { ok: false, reason: 'gone' }
      const command = `test -f ${path} && test ! -L ${path} && sha256sum -- ${path}`
      const out = await sshStream(base(command), MAX_HASH_BYTES, signal, CMD_TIMEOUT_MS)
      if (out.kind === 'stopped') return { ok: false, reason: 'stopped' }
      if (out.kind !== 'exit' || out.code === 255 || out.code === null) return { ok: false, reason: 'link' }
      if (out.code !== 0) return { ok: false, reason: 'gone' }
      const hex = out.data.toString('utf8').slice(0, 64)
      if (!SHA256.test(hex) || out.data.toString('utf8').charAt(64) !== ' ') return { ok: false, reason: 'bad' }
      return { ok: true, sha256: hex }
    }
  }
}

/* ---- Finding the paired handheld ---- */

/** The host key this computer was paired with, from its own known hosts file. Null when there is none. */
export function pairedKey(knownHostsText: string | null): { keyBase64: string; host: string } | null {
  if (knownHostsText === null) return null
  for (const line of knownHostsText.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length === 3 && fields[1] === 'ssh-ed25519' && /^[A-Za-z0-9+/=]+$/.test(fields[2] ?? '')) {
      return { keyBase64: fields[2] ?? '', host: fields[0] ?? '' }
    }
  }
  return null
}

export type FindResult =
  | { ok: true; address: string; port: number; keyBase64: string; fingerprint: string; shortCode: string }
  | { ok: false; message: string }

export const NOT_PAIRED = 'This computer is not connected to the handheld yet. Use Let this computer connect first, then try again.'
export const DIFFERENT_KEY =
  'The handheld at this address has a different host key from the one this computer is paired with. Nothing was copied. If the handheld was reset or its system was changed, pair it again in Let this computer connect.'

/**
 * Checks that the handheld at `address` is the paired one: its host key must be the key this computer saved when it
 * was paired. This is checked before anything else is read from the handheld. A different key stops with one sentence.
 */
export async function findPaired(input: { link: Link; knownHostsText: string | null; address: string; port: number }): Promise<FindResult> {
  const paired = pairedKey(input.knownHostsText)
  if (paired === null) return { ok: false, message: NOT_PAIRED }
  const scan = await input.link.keyscan(input.address, input.port)
  if (scan.code === 'missing') return { ok: false, message: 'ssh-keyscan is not on this computer, so the host key cannot be checked. Install OpenSSH, then try again.' }
  if (scan.code !== 'ok') return { ok: false, message: `The handheld did not answer at ${input.address}. Check it is on and on the same Wi-Fi, then try again.` }
  const parsed = parseKeyscan(scan.stdout)
  if (!parsed.ok) return { ok: false, message: parsed.reason }
  if (parsed.keyBase64 !== paired.keyBase64) return { ok: false, message: DIFFERENT_KEY }
  const fingerprint = fingerprintOf(parsed.keyBase64)
  return { ok: true, address: input.address, port: input.port, keyBase64: parsed.keyBase64, fingerprint, shortCode: shortCodeOf(fingerprint) }
}

/* ---- The vault folder ---- */

export interface StoredVersion {
  id: string
  /** ISO 8601 of the copy. */
  seen: string
  bytes: number
  sha256: string
  /** Much smaller than the copy before it (under half, and that one was at least 4 KB). Kept and marked. Copies are never removed here, so the bigger one stays. */
  smaller?: boolean
}

export interface StoredSave {
  /** "roms/gba/Zelda.srm": the games folder's name, then the path. Never used as a computer path. */
  key: string
  /** The games folder on the handheld, as the copy was made: "/roms" or "/roms2" (a test may use another folder). */
  root: string
  rel: string
  /** The listing as it was at the last look: a save that looks the same is not read again. */
  listed: { bytes: number; mtimeSec: number } | null
  versions: StoredVersion[]
  /** The checksum both sides had at the last successful copy or put. Compare saves uses it; never a clock. */
  common?: string
  /** The computer's own save for this game: the checksum the computer holds now. Missing: its last version. */
  current?: string
}

export interface StoredIndex {
  format: 1
  saves: Record<string, StoredSave>
}

export function keyFor(root: string, rel: string): string {
  return `${root.replace(/^\//, '')}/${rel}`
}

export function emptyIndex(): StoredIndex {
  return { format: 1, saves: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads the index, strictly. Null when it is damaged: nothing is copied over a damaged index. */
export function parseStoredIndex(data: unknown, roots: readonly string[] = HANDHELD_ROOTS): StoredIndex | null {
  if (!isRecord(data) || data.format !== 1 || !isRecord(data.saves)) return null
  const saves: Record<string, StoredSave> = {}
  for (const [key, raw] of Object.entries(data.saves)) {
    if (!isRecord(raw) || !Array.isArray(raw.versions)) return null
    const root = raw.root
    const rel = raw.rel
    if (typeof root !== 'string' || !roots.includes(root) || typeof rel !== 'string' || key !== keyFor(root, rel)) return null
    const versions: StoredVersion[] = []
    for (const v of raw.versions) {
      if (!isRecord(v) || typeof v.id !== 'string' || !VERSION_ID.test(v.id)) return null
      if (typeof v.seen !== 'string' || Number.isNaN(Date.parse(v.seen))) return null
      if (typeof v.bytes !== 'number' || !Number.isSafeInteger(v.bytes) || v.bytes < 0) return null
      if (typeof v.sha256 !== 'string' || !SHA256.test(v.sha256)) return null
      const version: StoredVersion = { id: v.id, seen: v.seen, bytes: v.bytes, sha256: v.sha256 }
      if (v.smaller === true) version.smaller = true
      versions.push(version)
    }
    let listed: StoredSave['listed'] = null
    if (isRecord(raw.listed) && typeof raw.listed.bytes === 'number' && typeof raw.listed.mtimeSec === 'number') {
      listed = { bytes: raw.listed.bytes, mtimeSec: raw.listed.mtimeSec }
    }
    const save: StoredSave = { key, root, rel, listed, versions }
    if (raw.common !== undefined) {
      if (typeof raw.common !== 'string' || !SHA256.test(raw.common)) return null
      save.common = raw.common
    }
    if (raw.current !== undefined) {
      if (typeof raw.current !== 'string' || !SHA256.test(raw.current)) return null
      save.current = raw.current
    }
    saves[key] = save
  }
  return { format: 1, saves }
}

/** The folder for one handheld's copies, made if missing. Refuses a link or a file where a folder should be. */
export async function storeDirs(vault: string): Promise<{ root: string; objects: string; versions: string } | null> {
  const root = join(vault, STORE_FOLDER)
  const dirs = { root, objects: join(root, 'objects'), versions: join(root, 'versions') }
  try {
    for (const dir of [vault, root, dirs.objects, dirs.versions]) {
      await mkdir(dir, { recursive: true })
      const info = await lstat(dir)
      if (info.isSymbolicLink() || !info.isDirectory()) return null
    }
  } catch {
    return null
  }
  return dirs
}

/** Removes only leftover temporary files from an earlier stopped run. Names that don't look like ours are left alone. */
async function clearTemps(dir: string, names: string[]): Promise<void> {
  for (const name of names) {
    if (!TEMP_NAME.test(name)) continue
    const path = join(dir, name)
    const info = await lstat(path).catch(() => null)
    if (info?.isFile()) await unlink(path).catch(() => {})
  }
}

/** Writes bytes under a temporary name, syncs them, reads them back and checks them. Returns the temporary name. */
async function writeTemp(dir: string, name: string, data: Buffer): Promise<string> {
  const temp = `.${name}.${randomBytes(4).toString('hex')}.tmp`
  const handle = await open(join(dir, temp), 'wx')
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
  const back = await readFile(join(dir, temp))
  if (!back.equals(data)) {
    await unlink(join(dir, temp)).catch(() => {})
    throw new Error('read-back mismatch')
  }
  return temp
}

/** Writes one file whole, or not at all: temporary name, sync, read back, then rename into place. */
export async function writeWhole(dir: string, name: string, data: Buffer): Promise<void> {
  const temp = await writeTemp(dir, name, data)
  try {
    await rename(join(dir, temp), join(dir, name))
  } catch (error) {
    await unlink(join(dir, temp)).catch(() => {})
    throw error
  }
}

async function readObjectOk(dir: string, sha: string): Promise<boolean> {
  const path = join(dir, sha)
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) return false
  const data = await readFile(path).catch(() => null)
  return data !== null && createHash('sha256').update(data).digest('hex') === sha
}

export function versionId(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}

/* ---- The plan (looking, and nothing written) ---- */

export type PlanAction = 'copy' | 'unchanged' | 'later' | 'too-big'

export interface PlanItem {
  key: string
  root: string
  rel: string
  bytes: number
  mtimeSec: number
  action: PlanAction
}

export interface CopyPlan {
  items: PlanItem[]
  counts: Record<PlanAction, number>
  bytesToCopy: number
  /** Entries left out of the listing, by reason (from listingRefusal and parseListing). */
  skipped: Record<string, number>
  /** Folders that could not be read at all, or only in part. Plain words. */
  notes: string[]
}

/** Builds the plan from the listings. Writes nothing. A save that looks the same as at the last look is not read again. */
export function buildPlan(listings: ListingParse[], index: StoredIndex, notes: string[] = []): CopyPlan | { refused: string } {
  const seen = new Map<string, RemoteFile>()
  const refused: Record<string, number> = {}
  for (const listing of listings) {
    for (const [why, n] of Object.entries(listing.refused)) refused[why] = (refused[why] ?? 0) + n
    for (const file of listing.files) {
      const key = keyFor(file.root, file.rel)
      if (!seen.has(key)) seen.set(key, file)
    }
  }
  if (seen.size > LIMITS.listedFiles) return { refused: `There are more than ${LIMITS.listedFiles} save files on the handheld. Nothing was copied.` }
  const items: PlanItem[] = []
  const counts: Record<PlanAction, number> = { copy: 0, unchanged: 0, later: 0, 'too-big': 0 }
  let copying = 0
  let bytesToCopy = 0
  for (const [key, file] of [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const stored = index.saves[key]
    const last = stored?.versions[stored.versions.length - 1]
    let action: PlanAction
    if (file.bytes > LIMITS.fileBytes) action = 'too-big'
    else if (last && stored?.listed && stored.listed.bytes === file.bytes && stored.listed.mtimeSec === file.mtimeSec) action = 'unchanged'
    else if (copying < LIMITS.copyFiles && bytesToCopy + file.bytes <= LIMITS.runBytes) {
      action = 'copy'
      copying += 1
      bytesToCopy += file.bytes
    } else action = 'later'
    counts[action] += 1
    items.push({ key, root: file.root, rel: file.rel, bytes: file.bytes, mtimeSec: file.mtimeSec, action })
  }
  return { items, counts, bytesToCopy, skipped: refused, notes }
}

/* ---- The copy ---- */

export interface CopyOutcome {
  status: 'done' | 'stopped' | 'link-lost' | 'disk'
  copied: number
  unchanged: number
  /** Copies not made because the file could not be checked (read, size, or checksum did not match). */
  failed: number
  /** Saves that changed while they were being copied. Not copied; try again. */
  changed: number
  /** Empty or all-zero saves: never a copy. */
  empty: number
  /** Saves much smaller than their last copy: kept as a new copy marked smaller. */
  smaller: number
  tooBig: number
  later: number
  /** Versions added to the vault in this run. */
  added: number
  /** One calm sentence for the window. */
  message: string
}

/**
 * Copies the planned files into the vault. Each copy is complete or not made. A dropped link or a Stop ends the run
 * and leaves every finished copy whole and every older copy as it was.
 */
export async function runCopy(input: {
  vault: string
  plan: CopyPlan
  link: Link
  signal: AbortSignal
  progress(done: number, total: number): void
  now?: () => Date
  /** The games folders the index may name. Only a test uses another folder. */
  roots?: readonly string[]
}): Promise<CopyOutcome | { refused: string }> {
  const dirs = await storeDirs(input.vault)
  if (dirs === null) return { refused: 'The copy folder on this computer could not be made. Nothing was copied.' }
  return locked(dirs.root, async () => {
    await clearTemps(dirs.root, await readdirSafe(dirs.root))
    await clearTemps(dirs.objects, await readdirSafe(dirs.objects))
    await clearTemps(dirs.versions, await readdirSafe(dirs.versions))
    const index = await loadIndex(dirs.root, input.roots ?? HANDHELD_ROOTS)
    if (index === null) return { refused: 'The list of copies on this computer can’t be read, so nothing was copied. Nothing was changed.' }
    const now = input.now ?? (() => new Date())
    const out: CopyOutcome = { status: 'done', copied: 0, unchanged: input.plan.counts.unchanged, failed: 0, changed: 0, empty: 0, smaller: 0, tooBig: input.plan.counts['too-big'], later: input.plan.counts.later, added: 0, message: '' }
    const todo = input.plan.items.filter((item) => item.action === 'copy')
    let done = 0
    input.progress(0, todo.length)
    for (const item of todo) {
      if (input.signal.aborted) {
        out.status = 'stopped'
        break
      }
      let result: OneResult
      try {
        result = await copyOne(item, index, dirs, input, now)
      } catch {
        result = 'disk'
      }
      if (result === 'stopped') {
        out.status = 'stopped'
        break
      }
      if (result === 'link-lost') {
        out.status = 'link-lost'
        break
      }
      if (result === 'disk') {
        out.status = 'disk'
        break
      }
      if (result === 'copied' || result === 'smaller-kept') {
        out.copied += 1
        out.added += 1
        if (result === 'smaller-kept') out.smaller += 1
      } else if (result === 'same') out.unchanged += 1
      else if (result === 'changed') out.changed += 1
      else if (result === 'empty') out.empty += 1
      else out.failed += 1
      done += 1
      input.progress(done, todo.length)
    }
    out.message = outcomeMessage(out)
    return out
  })
}

type OneResult = 'copied' | 'smaller-kept' | 'same' | 'changed' | 'empty' | 'failed' | 'stopped' | 'link-lost' | 'disk'

async function copyOne(
  item: PlanItem,
  index: StoredIndex,
  dirs: { root: string; objects: string; versions: string },
  input: { link: Link; signal: AbortSignal },
  now: () => Date
): Promise<OneResult> {
  const read = await input.link.read(item.rel, item.root, LIMITS.fileBytes, input.signal)
  if (!read.ok) {
    if (read.reason === 'stopped') return 'stopped'
    if (read.reason === 'link') return 'link-lost'
    return 'failed'
  }
  const data = read.data
  // Size: the bytes read must be the size the listing gave. Otherwise the save changed while it was read.
  if (data.length !== item.bytes) return 'changed'
  const sha = createHash('sha256').update(data).digest('hex')
  const check = await input.link.sha256(item.rel, item.root, input.signal)
  if (!check.ok) {
    if (check.reason === 'stopped') return 'stopped'
    if (check.reason === 'link') return 'link-lost'
    return 'failed'
  }
  // The handheld's own checksum disagrees with the bytes read: the copy is not made (the older copies stay).
  if (check.sha256 !== sha) return 'failed'

  const stored = index.saves[item.key]
  const last = stored?.versions[stored.versions.length - 1]
  if (last && last.sha256 === sha) {
    await recordListed(dirs.root, index, item, stored)
    if (stored && (stored.common !== sha || stored.current !== sha)) {
      stored.common = sha
      stored.current = sha
      await saveIndex(dirs.root, index)
    }
    return 'same'
  }
  if (data.length === 0 || data.every((b) => b === 0)) return 'empty'
  const smaller = last !== undefined && last.bytes >= 4096 && data.length * 2 < last.bytes

  const objectOk = await readObjectOk(dirs.objects, sha)
  if (!objectOk) {
    if (await lstat(join(dirs.objects, sha)).catch(() => null)) return 'failed'
    await writeWhole(dirs.objects, sha, data)
  }
  const id = versionId(now())
  const version: StoredVersion = { id, seen: now().toISOString(), bytes: data.length, sha256: sha }
  if (smaller) version.smaller = true
  const save: StoredSave = stored ?? { key: item.key, root: item.root, rel: item.rel, listed: null, versions: [] }
  await writeWhole(dirs.versions, `${id}.json`, Buffer.from(`${JSON.stringify({ key: item.key, ...version })}\n`))
  save.versions.push(version)
  save.listed = { bytes: item.bytes, mtimeSec: item.mtimeSec }
  save.common = sha
  save.current = sha
  index.saves[item.key] = save
  await saveIndex(dirs.root, index)
  return smaller ? 'smaller-kept' : 'copied'
}

async function recordListed(root: string, index: StoredIndex, item: PlanItem, stored: StoredSave | undefined): Promise<void> {
  const save: StoredSave = stored ?? { key: item.key, root: item.root, rel: item.rel, listed: null, versions: [] }
  save.listed = { bytes: item.bytes, mtimeSec: item.mtimeSec }
  index.saves[item.key] = save
  await saveIndex(root, index)
}

export async function loadIndex(root: string, roots: readonly string[]): Promise<StoredIndex | null> {
  const path = join(root, 'index.json')
  const info = await lstat(path).catch(() => null)
  if (info === null) return emptyIndex()
  if (!info.isFile() || info.size > 64 * 1024 * 1024) return null
  try {
    return parseStoredIndex(JSON.parse(await readFile(path, 'utf8')), roots)
  } catch {
    return null
  }
}

export async function saveIndex(root: string, index: StoredIndex): Promise<void> {
  await writeWhole(root, 'index.json', Buffer.from(`${JSON.stringify(index, null, 2)}\n`))
}

async function readdirSafe(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => [] as string[])
}

/** One calm sentence for the window. Counts only what is true. */
export function outcomeMessage(out: CopyOutcome): string {
  const parts: string[] = []
  if (out.copied > 0) parts.push(`Copied ${out.copied} ${out.copied === 1 ? 'save' : 'saves'}.`)
  if (out.unchanged > 0) parts.push(`${out.unchanged} ${out.unchanged === 1 ? 'was' : 'were'} already up to date.`)
  if (out.changed > 0) parts.push(`${out.changed} changed while being copied. Look again to copy them.`)
  if (out.failed > 0) parts.push(`${out.failed} could not be checked, so no copy was made of them. The older copies are kept.`)
  if (out.empty > 0) parts.push(`${out.empty} empty ${out.empty === 1 ? 'save was' : 'saves were'} not copied. The older copies are kept.`)
  if (out.smaller > 0) parts.push(`${out.smaller} ${out.smaller === 1 ? 'save is' : 'saves are'} much smaller than the last copy. ${out.smaller === 1 ? 'It is' : 'They are'} kept too, marked as much smaller. The bigger copies are not removed.`)
  if (out.tooBig > 0) parts.push(`${out.tooBig} too big to copy this way.`)
  if (out.later > 0) parts.push(`${out.later} left for another run.`)
  if (out.status === 'stopped') parts.unshift('Stopped. Every copy already made is whole.')
  if (out.status === 'disk') parts.unshift('The copy could not be written to this computer, so the run stopped. Every copy already made is whole, and the older copies are kept.')
  if (out.status === 'link-lost') parts.unshift('The connection to the handheld dropped. Every copy already made is whole, and the older copies are kept. Look again when the handheld is back on the network.')
  if (parts.length === 0) parts.push('Nothing needed copying.')
  return parts.join(' ')
}

/* ---- Locks: one run per folder ---- */

const queues = new Map<string, Promise<unknown>>()
export function locked<T>(dir: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(dir) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  queues.set(dir, tail)
  void tail.then(() => {
    if (queues.get(dir) === tail) queues.delete(dir)
  })
  return run
}

