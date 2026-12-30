/**
 * Checks a downloaded system image and unpacks it when it is an archive.
 *
 * - Accepts .img, .img.xz, .img.gz, .zip, .7z, .7z.001 (all parts needed), and archives inside archives.
 * - Archives are unpacked with the 7za program from the 7zip-bin package, through execFile (never a shell).
 * - The contents are listed first. Links, paths outside the work folder, more than one .img, and more than 32 GB
 *   unpacked are all refused before anything is written.
 * - Work happens in a new folder inside the work folder. A cancel, or any failure, removes only that folder.
 *   A raw .img is used where it is and is never removed.
 * - The finished image must have a valid MBR. Its SHA-256 and SHA-1 are computed in one streaming pass.
 *
 * Packaging: the app is built with asar off (electron-builder.yml), so 7za is an ordinary file in resources/app and can
 * be run. If asar is ever turned on, a program inside app.asar can't be run: node_modules/7zip-bin/** must then be in
 * asarUnpack, and the path below is rewritten to app.asar.unpacked. Some npm installs don't keep the executable bit
 * (the checkout this was written in didn't); scripts/after-pack.cjs sets it when the app is packaged.
 * A missing or non-executable 7za is reported as ToolUnavailableError, which is thrown, not returned.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, chmod, constants as fsConstants, copyFile, lstat, mkdir, mkdtemp, open, readdir, rm, stat, statfs } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { path7za } from '7zip-bin'
import type { ImageCheck, PartitionInImage } from './move-types'

export type CheckFailure = Extract<ImageCheck, { ok: false }>['reason']

export const MAX_UNPACKED_BYTES = 32 * 1024 ** 3
/** Space kept free beyond the unpacked size. */
import { SPACE_MARGIN } from './space-words'
export { SPACE_MARGIN }
/** Deepest archive-inside-archive we follow, such as .img.xz.7z.001 (two levels). */
const MAX_NESTING = 2
const SECTOR = 512
const FAT_TYPES = new Set([0x0b, 0x0c, 0x0e, 0x06])
const LINUX_TYPE = 0x83
const ARCHIVE_NAME = /(\.img\.xz|\.img\.gz|\.zip|\.7z|\.7z\.001)$/i
const PART_NAME = /\.7z\.(\d{3})$/i
const WATCH_MS = 400
const HASH_CHUNK = 1024 * 1024

export type CheckStage = 'unpacking' | 'checking' | 'hashing'
export interface CheckProgress {
  stage: CheckStage
  done: number
  total: number
}

export interface CheckOptions {
  onProgress?: (progress: CheckProgress) => void
  signal?: AbortSignal
  /** The 7za program to run. Defaults to the one from 7zip-bin. */
  sevenZipPath?: string
  /** Test hook: free space to assume in the work folder, instead of asking the disk. */
  freeBytes?: number
  /** Test hook: unpacked size limit to use instead of 32 GB. */
  maxUnpackedBytes?: number
}

/** Thrown when 7za is missing or can't be run. Not an ImageCheck, because nothing about the image was decided. */
export class ToolUnavailableError extends Error {
  constructor(readonly toolPath: string, reason: string) {
    super(`The 7-Zip helper (${toolPath}) ${reason}. Archives can't be opened until it is fixed. Raw .img files still work.`)
    this.name = 'ToolUnavailableError'
  }
}

/** Where 7za lives when the app is packaged. The binary can't run from inside app.asar. */
export function unpackedPath(path: string): string {
  return path.replace(/\.asar([\\/])/, '.asar.unpacked$1')
}

export function defaultSevenZipPath(): string {
  return unpackedPath(path7za)
}

/* ---------- Public: check an image ---------- */

/**
 * Checks the image at `path`, unpacking it into a new folder inside `workFolder` when it is an archive.
 * Returns ok with the path of the .img to use (inside that folder for archives), or the reason it was refused.
 * Throws ToolUnavailableError when an archive needs 7za and 7za can't be run.
 */
export async function checkImage(path: string, workFolder: string, options: CheckOptions = {}): Promise<ImageCheck> {
  let job: string | null = null
  const tool: { handle: ToolHandle | null } = { handle: null }
  const getTool = async (): Promise<string> => {
    if (tool.handle === null) tool.handle = await prepareTool(options, workFolder)
    return tool.handle.path
  }
  try {
    const result = await checkInner(path, workFolder, options, getTool, (dir) => {
      job = dir
    })
    if (!result.ok && job) await removeJob(job)
    return result
  } catch (error) {
    if (job) await removeJob(job)
    if (error instanceof ToolUnavailableError) throw error
    return fail('other')
  } finally {
    await tool.handle?.dispose()
  }
}

async function checkInner(
  path: string,
  workFolder: string,
  options: CheckOptions,
  getTool: () => Promise<string>,
  setJob: (dir: string) => void
): Promise<ImageCheck> {
  if (options.signal?.aborted) return fail('cancelled')
  const name = basename(path)
  if (!ARCHIVE_NAME.test(name) && !/\.img$/i.test(name)) return fail('not-an-image')
  if (/\.7z\.(\d{3})$/i.test(name) && name.match(PART_NAME)![1] !== '001') return fail('not-an-image')

  let stats
  try {
    stats = await stat(path)
  } catch {
    return fail('not-an-image')
  }
  if (!stats.isFile()) return fail('not-an-image')

  if (/\.img$/i.test(name)) return checkRawImage(path, options)

  // An archive. Check the parts first, then list, then unpack.
  let current = path
  let depth = 0
  let job: string | null = null
  for (;;) {
    if (options.signal?.aborted) return fail('cancelled')
    const tool = await getTool()
    const partsProblem = await checkParts(current)
    if (partsProblem) return fail(partsProblem)

    const listed = await listArchive(tool, current, options.signal)
    if (listed.kind === 'cancelled') return fail('cancelled')
    if (listed.kind === 'failed') return fail(listed.reason)

    const problem = listingProblem(listed.entries, options)
    if (problem) return fail(problem)

    const total = listed.entries.reduce((sum, e) => sum + (e.isDir ? 0 : e.size ?? (options.maxUnpackedBytes ?? MAX_UNPACKED_BYTES)), 0)
    const free = await freeSpace(workFolder, options)
    if (free === null) return fail('other')
    if (free < total + SPACE_MARGIN) return fail('too-little-space')

    if (job === null) {
      try {
        job = await mkdtemp(join(workFolder, 'os-image-'))
      } catch {
        return fail('other')
      }
      setJob(job)
    }
    const outDir = join(job, `level-${depth}`)
    await mkdir(outDir)

    const extracted = await extractArchive(tool, current, outDir, {
      expected: total,
      limit: Math.min(options.maxUnpackedBytes ?? MAX_UNPACKED_BYTES, free - SPACE_MARGIN),
      signal: options.signal,
      onProgress: options.onProgress
    })
    if (extracted.kind === 'cancelled') return fail('cancelled')
    if (extracted.kind === 'failed') return fail(extracted.reason)

    const tree = await scanTree(outDir)
    if (tree.linked) return fail('other')
    const images = tree.files.filter((f) => /\.img$/i.test(basename(f)))
    const archives = tree.files.filter((f) => ARCHIVE_NAME.test(basename(f)))
    if (images.length === 1 && archives.length === 0) {
      return checkRawImage(images[0]!, options)
    }
    if (images.length === 0 && archives.length === 1) {
      if (depth >= MAX_NESTING) return fail('not-an-image')
      current = archives[0]!
      depth++
      continue
    }
    if (images.length === 0 && archives.length === 0) return fail('not-an-image')
    return fail('other')
  }
}

/* ---------- Raw image: validate and hash ---------- */

async function checkRawImage(path: string, options: CheckOptions): Promise<ImageCheck> {
  let size: number
  let head: Buffer
  try {
    size = (await stat(path)).size
    if (size < SECTOR) return fail('not-an-image')
    const handle = await open(path, 'r')
    try {
      head = Buffer.alloc(SECTOR)
      await handle.read(head, 0, SECTOR, 0)
    } finally {
      await handle.close()
    }
  } catch {
    return fail('other')
  }
  if (head[510] !== 0x55 || head[511] !== 0xaa) return fail('not-an-image')
  if (size % SECTOR !== 0) return fail('damaged')

  const partitions = readMbrPartitions(head, size)
  if (partitions === null) return fail('damaged')

  const hashes = await hashFile(path, options.signal, (done, total) => options.onProgress?.({ stage: 'hashing', done, total }))
  if (hashes === 'cancelled') return fail('cancelled')
  return { ok: true, path, size: hashes.size, sha256: hashes.sha256, sha1: hashes.sha1, partitions }
}

/**
 * Reads the four MBR entries of a 512-byte sector. Returns null when the layout isn't one this app takes:
 * 2 to 4 used partitions, the first FAT, a Linux one, all inside the file and none overlapping.
 */
export function readMbrPartitions(sector: Uint8Array, fileSize: number): PartitionInImage[] | null {
  if (sector.length < SECTOR || sector[510] !== 0x55 || sector[511] !== 0xaa) return null
  const view = new DataView(sector.buffer, sector.byteOffset, sector.byteLength)
  const used: PartitionInImage[] = []
  for (let i = 0; i < 4; i++) {
    const at = 446 + i * 16
    const type = view.getUint8(at + 4)
    const start = view.getUint32(at + 8, true)
    const sectors = view.getUint32(at + 12, true)
    if (type === 0 || sectors === 0) continue
    used.push({ type, start: start * SECTOR, size: sectors * SECTOR })
  }
  if (used.length < 2 || used.length > 4) return null
  if (!FAT_TYPES.has(used[0]!.type)) return null
  if (!used.some((p) => p.type === LINUX_TYPE)) return null
  for (const p of used) {
    if (p.start < SECTOR) return null
    if (p.start + p.size > fileSize) return null
  }
  const byStart = [...used].sort((a, b) => a.start - b.start)
  for (let i = 1; i < byStart.length; i++) {
    if (byStart[i]!.start < byStart[i - 1]!.start + byStart[i - 1]!.size) return null
  }
  return used
}

export interface FileHashes {
  path: string
  size: number
  /** SHA-1, lower-case hex. */
  sha1: string
  /** SHA-256, lower-case hex. */
  sha256: string
  /** MD5, lower-case hex. Used only when a project publishes nothing else. */
  md5: string
}

/**
 * Hashes a file with SHA-256, SHA-1 and MD5 in one streaming pass.
 * onProgress receives bytes done and the file size. Returns 'cancelled' when the signal aborts.
 * Throws when the file can't be read.
 */
export async function hashFile(
  path: string,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void
): Promise<FileHashes | 'cancelled'> {
  const size = (await stat(path)).size
  const sha256 = createHash('sha256')
  const sha1 = createHash('sha1')
  const md5 = createHash('md5')
  const stream = createReadStream(path, { highWaterMark: HASH_CHUNK })
  const onAbort = () => stream.destroy()
  signal?.addEventListener('abort', onAbort, { once: true })
  let done = 0
  try {
    for await (const chunk of stream) {
      if (signal?.aborted) return 'cancelled'
      const buf = chunk as Buffer
      sha256.update(buf)
      sha1.update(buf)
      md5.update(buf)
      done += buf.length
      onProgress?.(done, size)
    }
  } catch (error) {
    if (signal?.aborted) return 'cancelled'
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
  if (signal?.aborted) return 'cancelled'
  return { path, size, sha256: sha256.digest('hex'), sha1: sha1.digest('hex'), md5: md5.digest('hex') }
}

/* ---------- Hash comparison ---------- */

export type HashAlgorithm = 'SHA-256' | 'SHA-1' | 'MD5'
/** What the registry says the project publishes. Null when it publishes none. */
export type PublishedKind = 'sha1' | 'sha256' | 'md5'
/** The file a hash belongs to: the download as the person got it, or the unpacked .img. */
export type HashRole = 'download' | 'image'

export type TypedHashParse = { ok: true; hash: string; algorithm: HashAlgorithm } | { ok: false; reason: string }

const HEX_BY_LENGTH: Record<number, HashAlgorithm> = { 64: 'SHA-256', 40: 'SHA-1', 32: 'MD5' }
const KEY_BY_ALGORITHM = { 'SHA-256': 'sha256', 'SHA-1': 'sha1', MD5: 'md5' } as const
const PUBLISHED_NAME: Record<PublishedKind, string> = { sha256: 'SHA-256', sha1: 'SHA-1', md5: 'MD5' }

/**
 * Reads a hash the person typed or pasted. Upper or lower case, colons or spaces between pairs, a label such as
 * "sha256:", and a "hash  file name" line are all fine. The type follows from the length: 64 is SHA-256, 40 is SHA-1,
 * 32 is MD5. Any other length is refused, with the length said.
 */
export function parseTypedHash(typed: string): TypedHashParse {
  const text = typed.trim().replace(/^(sha-?(1|256)|md5|hash|checksum)\s*[:=]\s*/i, '')
  if (text === '') return { ok: false, reason: 'Type or paste the hash first.' }
  const compact = text.replace(/[\s:]+/g, '')
  let candidate: string | null = null
  if (/^[0-9a-f]+$/i.test(compact)) {
    candidate = compact
  } else {
    // The first word that is all hex digits and long enough to be a hash, so a stray "a" in a sentence is not one. A file name after it is ignored.
    candidate = text.split(/\s+/).map((t) => t.replace(/:/g, '')).find((t) => /^[0-9a-f]{16,}$/i.test(t)) ?? null
  }
  if (candidate === null) return { ok: false, reason: 'No hash was found in the text. A hash is a line of the digits 0 to 9 and the letters a to f.' }
  const algorithm = HEX_BY_LENGTH[candidate.length]
  if (!algorithm) {
    return { ok: false, reason: `That hash has ${candidate.length} characters. A SHA-256 has 64, a SHA-1 has 40 and an MD5 has 32. Copy the whole value again.` }
  }
  return { ok: true, hash: candidate.toLowerCase(), algorithm }
}

/** The files a typed hash can apply to. A hash of the download is checked against the download only, and one of the image against the .img only. */
export function rolesToHash(of: 'image' | 'download' | null, sameFile: boolean): HashRole[] {
  if (sameFile) return ['image']
  if (of === 'download') return ['download']
  if (of === 'image') return ['image']
  return ['download', 'image']
}

export interface ComputedFile {
  role: HashRole
  name: string
  hashes: FileHashes
}

export interface HashOutcome {
  status: 'matches' | 'does-not-match' | 'nothing-to-compare'
  /** The algorithm compared, or null when nothing was compared. */
  algorithm: HashAlgorithm | null
  /** The file whose hash matched, or null. */
  matched: HashRole | null
  /** Plain sentences: what was compared, and what the result means. */
  note: string
  /** Set for MD5 only: what MD5 can and can't show. */
  warning: string | null
  /** The hashes of each file that was computed, so the person can compare them by hand. */
  computed: ComputedFile[]
}

export const MD5_WARNING = 'MD5 catches a bad download, not a tampered one.'

function roleLabel(role: HashRole): string {
  return role === 'image' ? 'the .img file' : 'the file you downloaded'
}

function nothingToCompare(note: string): HashOutcome {
  return { status: 'nothing-to-compare', algorithm: null, matched: null, note, warning: null, computed: [] }
}

/**
 * The reason a typed value can't be compared at all, before any file is read: it isn't a hash, or it is an MD5 when the
 * project publishes something else. Null when the value may be compared. Checked first, so a bad value costs no hashing.
 */
export function refuseTyped(typed: string, published: PublishedKind | null): HashOutcome | null {
  const parsed = parseTypedHash(typed)
  if (!parsed.ok) return nothingToCompare(parsed.reason)
  if (parsed.algorithm === 'MD5' && published !== null && published !== 'md5') {
    return nothingToCompare(`This project publishes a ${PUBLISHED_NAME[published]} hash. Paste that one. An MD5 is compared only when a project publishes nothing else.`)
  }
  return null
}

/**
 * Compares the typed hash with the files that were hashed. `published` is the registry's kind, or null. An MD5 is
 * compared only when the project publishes nothing else. Files that were not hashed are not judged here.
 */
/** Where the hash to compare came from. Said in the note, so a hash from GitHub is never called "typed". */
export type HashSource = 'typed' | 'github' | 'checksum-file'
const SOURCE_PHRASE: Record<HashSource, string> = {
  typed: 'you typed',
  github: "from GitHub's checksum",
  'checksum-file': "from the project's checksum file"
}

export function compareTyped(
  typed: string,
  published: PublishedKind | null,
  of: 'image' | 'download' | null,
  files: ComputedFile[],
  source: HashSource = 'typed'
): HashOutcome {
  const early = refuseTyped(typed, published)
  if (early) return early
  const parsed = parseTypedHash(typed)
  if (!parsed.ok) return nothingToCompare(parsed.reason)
  if (files.length === 0) return nothingToCompare('There is no file to compare with yet. Choose the file first.')
  const key = KEY_BY_ALGORITHM[parsed.algorithm]
  const hit = files.find((f) => f.hashes[key] === parsed.hash)
  const wanted = files.map((f) => roleLabel(f.role)).join(' or ')
  const warning = parsed.algorithm === 'MD5' ? MD5_WARNING : null
  const computed = files.map((f) => ({ role: f.role, name: f.name, hashes: f.hashes }))
  const aim = of === 'download' ? ' The project publishes it for the download.' : of === 'image' ? ' The project publishes it for the .img.' : ''
  if (hit) {
    return {
      status: 'matches',
      algorithm: parsed.algorithm,
      matched: hit.role,
      note: `The ${parsed.algorithm} ${SOURCE_PHRASE[source]} matches ${roleLabel(hit.role)}, ${hit.name}.${aim}`,
      warning,
      computed
    }
  }
  return {
    status: 'does-not-match',
    algorithm: parsed.algorithm,
    matched: null,
    note: `The ${parsed.algorithm} ${SOURCE_PHRASE[source]} does not match ${wanted}.${aim} Check that you copied the whole value, or download the file again.`,
    warning,
    computed
  }
}

/* ---------- Listing ---------- */

export interface ListedEntry {
  /** Null for a single-stream archive (.xz, .gz), which doesn't store a name in the listing. */
  path: string | null
  size: number | null
  isDir: boolean
  isLink: boolean
}

/** Reads `7za l -slt` output. Entries follow the last line of ten dashes; blocks are separated by blank lines. */
export function parseListing(text: string): ListedEntry[] {
  const lines = text.split(/\r?\n/)
  let start = -1
  for (let i = 0; i < lines.length; i++) if (lines[i] === '----------') start = i
  if (start < 0) return []
  const entries: ListedEntry[] = []
  let block: Record<string, string> = {}
  let open = false
  const flush = () => {
    if (open) entries.push(toListedEntry(block))
    block = {}
    open = false
  }
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') {
      flush()
      continue
    }
    const eq = line.indexOf(' = ')
    if (eq < 0) continue
    block[line.slice(0, eq)] = line.slice(eq + 3)
    open = true
  }
  flush()
  return entries
}

function toListedEntry(block: Record<string, string>): ListedEntry {
  const attributes = block.Attributes ?? ''
  const size = block.Size === undefined ? null : Number(block.Size)
  return {
    path: block.Path ?? null,
    size: size === null || !Number.isFinite(size) ? null : size,
    isDir: block.Folder === '+' || /(^|\s)d[rwx-]{9}/.test(attributes) || /^D/.test(attributes),
    isLink: /(^|\s)l[rwxsStT-]{9}/.test(attributes) || (block['Symbolic Link'] ?? '') !== ''
  }
}

/** A name is safe when it is relative and has no ".." part, no drive letter and no NUL. */
export function isSafeEntryName(name: string): boolean {
  const n = name.replace(/\\/g, '/')
  if (n === '' || n.includes('\0')) return false
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return false
  return !n.split('/').some((part) => part === '..')
}

function listingProblem(entries: ListedEntry[], options: CheckOptions): CheckFailure | null {
  if (entries.length === 0) return 'not-an-image'
  for (const e of entries) {
    if (e.isLink) return 'other'
    if (e.path !== null && !isSafeEntryName(e.path)) return 'other'
  }
  const cap = options.maxUnpackedBytes ?? MAX_UNPACKED_BYTES
  const total = entries.reduce((sum, e) => sum + (e.isDir ? 0 : e.size ?? cap), 0)
  if (total > cap) return 'other'
  return null
}

/**
 * A 7za that can be run, for other features (such as unpacking archives). When npm dropped the execute bit it is
 * copied into a private folder inside `workFolder`, as checkImage does. Call dispose() when finished.
 * Throws ToolUnavailableError when there is none that can be run.
 */
export async function openSevenZip(workFolder: string): Promise<{ path: string; dispose: () => Promise<void> }> {
  return prepareTool({}, workFolder)
}

/* ---------- Running 7za ---------- */

interface RunResult {
  code: number
  stdout: string
  stderr: string
  killedBy: 'cancel' | 'limit' | null
  spawnFailed: boolean
}

interface ToolHandle {
  path: string
  dispose: () => Promise<void>
}

/**
 * Returns a runnable 7za. When the one given isn't executable (npm can drop the mode), it is copied into a private
 * folder inside the work folder, checked against the original by SHA-256, set to 0700, and run from there.
 * The copy is removed by dispose(). The original is never changed.
 */
async function prepareTool(options: CheckOptions, workFolder: string): Promise<ToolHandle> {
  const tool = options.sevenZipPath ?? defaultSevenZipPath()
  try {
    await access(tool, fsConstants.X_OK)
    return { path: tool, dispose: async () => {} }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ToolUnavailableError(tool, 'is missing')
  }

  let privateDir: string
  try {
    privateDir = await mkdtemp(join(workFolder, 'os-tool-'))
  } catch {
    throw new ToolUnavailableError(tool, 'is not marked as runnable, and no private copy could be made')
  }
  const dispose = async () => {
    await rm(privateDir, { recursive: true, force: true }).catch(() => {})
  }
  const copy = join(privateDir, basename(tool))
  try {
    await copyFile(tool, copy)
    await chmod(copy, 0o700)
    const [original, duplicate] = await Promise.all([sha256Of(tool), sha256Of(copy)])
    if (original !== duplicate) throw new ToolUnavailableError(tool, 'did not copy correctly')
    await access(copy, fsConstants.X_OK)
  } catch (error) {
    await dispose()
    if (error instanceof ToolUnavailableError) throw error
    throw new ToolUnavailableError(tool, 'is not marked as runnable, and its private copy could not be run')
  }
  return { path: copy, dispose }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: HASH_CHUNK })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Runs 7za with execFile. stdin is closed at once, so an encrypted archive can't wait for a password. */
function runTool(
  tool: string,
  args: string[],
  signal: AbortSignal | undefined,
  watch: (kill: (why: 'limit') => void) => () => void
): Promise<RunResult> {
  return new Promise((resolve) => {
    let killedBy: RunResult['killedBy'] = null
    let stopWatch = () => {}
    const kill = (why: 'cancel' | 'limit') => {
      if (killedBy === null) killedBy = why
      child.kill()
      // execFile reports only once the output pipes close. Close ours too, so a stopped run can't wait on anything else holding them.
      child.stdout?.destroy()
      child.stderr?.destroy()
    }
    const onAbort = () => kill('cancel')
    const child = execFile(
      tool,
      args,
      { windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        stopWatch()
        signal?.removeEventListener('abort', onAbort)
        const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
        const spawnFailed = error !== null && code === null && !killedBy
        resolve({
          code: code ?? 1,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          killedBy,
          spawnFailed
        })
      }
    )
    child.stdin?.end()
    if (signal?.aborted) kill('cancel')
    else signal?.addEventListener('abort', onAbort, { once: true })
    stopWatch = watch((why) => kill(why))
  })
}

type ListOutcome = { kind: 'ok'; entries: ListedEntry[] } | { kind: 'failed'; reason: CheckFailure } | { kind: 'cancelled' }

async function listArchive(tool: string, archive: string, signal: AbortSignal | undefined): Promise<ListOutcome> {
  const result = await runTool(tool, ['l', '-slt', '-bd', '--', archive], signal, () => () => {})
  if (signal?.aborted || result.killedBy === 'cancel') return { kind: 'cancelled' }
  if (result.spawnFailed) throw new ToolUnavailableError(tool, 'could not be started')
  if (result.code !== 0) return { kind: 'failed', reason: failureFor(result.stdout, result.stderr, archive) }
  return { kind: 'ok', entries: parseListing(result.stdout) }
}

async function extractArchive(
  tool: string,
  archive: string,
  outDir: string,
  limits: { expected: number; limit: number; signal?: AbortSignal; onProgress?: CheckOptions['onProgress'] }
): Promise<{ kind: 'ok' } | { kind: 'failed'; reason: CheckFailure } | { kind: 'cancelled' }> {
  const args = ['x', '-y', '-bd', `-o${outDir}`, '--', archive]
  let busy = false
  const result = await runTool(tool, args, limits.signal, (kill) => {
    const timer = setInterval(() => {
      if (busy) return
      busy = true
      void dirBytes(outDir).then((bytes) => {
        busy = false
        limits.onProgress?.({ stage: 'unpacking', done: bytes, total: limits.expected })
        // The listing said how big this would be. Stop if the files grow past that, or past the limit.
        if (bytes > limits.limit || bytes > limits.expected + SPACE_MARGIN) kill('limit')
      })
    }, WATCH_MS)
    return () => clearInterval(timer)
  })
  if (limits.signal?.aborted || result.killedBy === 'cancel') return { kind: 'cancelled' }
  if (result.spawnFailed) throw new ToolUnavailableError(tool, 'could not be started')
  if (result.killedBy === 'limit' || result.code !== 0) {
    if (result.killedBy === 'limit') return { kind: 'failed', reason: 'too-little-space' }
    return { kind: 'failed', reason: failureFor(result.stdout, result.stderr, archive) }
  }
  return { kind: 'ok' }
}

/**
 * Maps 7za's error text to a plain reason. 7za writes its errors to stdout as well as stderr, so both are read.
 * Missing parts show up as "Unexpected end of archive" or "No more files".
 */
function failureFor(stdout: string, stderr: string, archive: string): CheckFailure {
  const multipart = PART_NAME.test(archive)
  const text = `${stdout}\n${stderr}`
  if (multipart && /No more files|Unexpected end|Can not open|cannot find|can't find/i.test(text)) return 'missing-part'
  return 'damaged'
}

/** A multi-part archive needs every part, numbered from .001 with no gaps. Earlier parts must all be the same size. */
async function checkParts(archive: string): Promise<CheckFailure | null> {
  const name = basename(archive)
  if (!/\.7z\.001$/i.test(name)) return null
  const folder = dirname(archive)
  const stem = name.replace(/\.001$/i, '')
  let names: string[]
  try {
    names = await readdir(folder)
  } catch {
    return 'other'
  }
  const numbers: number[] = []
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`^${escaped}\\.(\\d{3})$`, 'i')
  for (const n of names) {
    const m = n.match(pattern)
    if (m) numbers.push(Number(m[1]))
  }
  numbers.sort((a, b) => a - b)
  if (numbers.length === 0 || numbers[0] !== 1) return 'missing-part'
  for (let i = 0; i < numbers.length; i++) if (numbers[i] !== i + 1) return 'missing-part'
  const volumeSize = (await stat(archive)).size
  for (let i = 1; i < numbers.length - 1; i++) {
    const part = join(folder, `${stem}.${String(numbers[i]).padStart(3, '0')}`)
    const size = (await stat(part)).size
    if (size !== volumeSize) return 'damaged'
  }
  return null
}

/* ---------- Files on disk ---------- */

async function scanTree(dir: string): Promise<{ files: string[]; linked: boolean }> {
  const files: string[] = []
  let linked = false
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      const info = await lstat(full)
      if (info.isSymbolicLink()) {
        linked = true
      } else if (info.isDirectory()) {
        await walk(full)
      } else if (info.isFile()) {
        files.push(full)
      }
    }
  }
  await walk(dir)
  return { files, linked }
}

async function dirBytes(dir: string): Promise<number> {
  let total = 0
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) total += await dirBytes(full)
      else if (entry.isFile()) total += (await lstat(full)).size
    }
  } catch {
    // A file can vanish while we look. The next look will see the rest.
  }
  return total
}

async function freeSpace(folder: string, options: CheckOptions): Promise<number | null> {
  if (options.freeBytes !== undefined) return options.freeBytes
  try {
    const s = await statfs(folder)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/** Removes the job folder this check created. Only ever called with a folder that checkImage made. */
async function removeJob(job: string): Promise<void> {
  await rm(job, { recursive: true, force: true }).catch(() => {})
}

function fail(reason: CheckFailure): ImageCheck {
  return { ok: false, reason }
}
