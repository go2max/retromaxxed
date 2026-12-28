/**
 * Archives a console can't read yet: a zipped PSP game is the clear case. Finds them on the card, lists what is
 * inside, and offers to unpack the ones whose files the console accepts. Looking only reads. Unpacking goes
 * through changes.ts (applyStreamedFiles), so History can undo it. The original archive is never touched.
 *
 * Archives are untrusted. Names, sizes and CRCs are checked here, and every byte is counted and CRC-checked
 * again while it comes out. A problem is reported as a plain sentence and nothing is left behind.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, readdir, statfs } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { extname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { openPromise, type Entry, type ZipFile } from 'yauzl'
import type { StreamedFile } from './changes'
import { fileRefusal, MAX_UNPACK_FILES } from './changes'
import { consoleInfo, type ConsoleInfo } from './consoles'
import { ToolUnavailableError } from './os-image'
import { MAX_WALK_DEPTH } from './listing'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { Drive, Partition } from './types'

/** A FAT32 file can't be 4 GB or more. */
export const FAT_MAX_FILE = 4_294_967_295
/** Names are kept well inside the limits of FAT and Windows. */
const MAX_PATH_BYTES = 240
const MAX_PART_BYTES = 255
/** Archives are read up to this much listing text, so a damaged one can't fill the memory. */
const MAX_LISTING_BYTES = 8 * 1024 * 1024
const ARCHIVE = /\.(zip|7z)$/i
const SPLIT_PART = /\.(z\d{2}|\d{3})$/i
const WINDOWS_BAD_CHARS = /[<>:"|?*]/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)$/i
/** Consoles that never get archives unpacked, whatever their types: arcade sets and programs that aren't game files. */
const NEVER_UNPACKED = new Set(['scummvm', 'dos', 'ports'])
const ARCADE_FAMILY = /^(arcade|mame|cps|neogeo|atomiswave|naomi|daphne|alg)/

/** An archive that can't be unpacked, with the reason in plain words. Never shows a card path. */
export class ArchiveProblem extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ArchiveProblem'
  }
}

/** One entry as the archive lists it. `crc32` is null only when the listing has none (an empty file has 0). */
export interface RawEntry {
  name: string
  isDir: boolean
  isLink: boolean
  bytes: number
  crc32: number | null
  encrypted: boolean
}

export interface ArchiveFile {
  /** Path inside the archive, with "/" between parts. */
  path: string
  bytes: number
  crc32: number
}

export interface UnpackFile {
  /** Path on the card, from the games partition, with "/" between parts. */
  rel: string
  /** Path inside the archive, as the archive stores it. */
  entry: string
  name: string
  bytes: number
  crc32: number
}

export interface UnpackOffer {
  /** Its place in the plan. The window refers to offers by this number only. */
  id: number
  consoleFolder: string
  consoleName: string
  archiveName: string
  /** Card paths and computer paths. Stay in the main process. */
  archiveRel: string
  archiveAbs: string
  kind: 'zip' | '7z'
  signature: { size: number; mtimeMs: number }
  files: UnpackFile[]
  bytes: number
}

export interface UnpackSkip {
  consoleName: string
  archiveName: string
  reason: string
}

export interface UnpackPlan {
  id: string
  /** Free bytes on the games partition when the plan was made. */
  freeBytes: number
  /** True when the games partition is FAT, so no file may be 4 GB or more. */
  fat: boolean
  offers: UnpackOffer[]
  skipped: UnpackSkip[]
  notes: string[]
}

/* ---------- Which consoles and archives are looked at ---------- */

/** Arcade sets, DOS, ScummVM and ports folders are never unpacked. */
export function unpackableConsole(info: ConsoleInfo): boolean {
  if (info.arcade || NEVER_UNPACKED.has(info.folder) || ARCADE_FAMILY.test(info.folder)) return false
  return true
}

/** Whether the file system name is FAT (FAT12, FAT16, FAT32 or msdos). exFAT is not FAT for this rule. */
export function isFat(filesystem: string | null): boolean {
  if (filesystem === null) return false
  const name = filesystem.toLowerCase()
  return !name.startsWith('ex') && /fat|msdos/.test(name)
}

/* ---------- Names ---------- */

/** Why a name from an archive can't be written here, as a short phrase, or null when it is fine. */
export function nameProblem(name: string): string | null {
  if (name.length === 0) return 'has an empty name'
  if (name.includes('\\')) return 'uses a backslash, which Windows reads as a folder divider'
  if (name.startsWith('/')) return 'is an absolute path'
  if (/^[A-Za-z]:/.test(name)) return 'starts with a drive letter'
  if (CONTROL_CHARS.test(name)) return 'has a control character in its name'
  if (WINDOWS_BAD_CHARS.test(name)) return "has a character that Windows and FAT can't hold"
  if (Buffer.byteLength(name, 'utf8') > MAX_PATH_BYTES) return 'is too long'
  for (const part of name.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'uses an empty name, "." or ".."'
    if (/[. ]$/.test(part)) return "ends in a dot or space, which Windows can't hold"
    if (Buffer.byteLength(part, 'utf8') > MAX_PART_BYTES) return 'has a name part that is too long'
    const stem = part.split('.')[0]!
    if (RESERVED_NAME.test(stem)) return `uses the name ${stem}, which Windows reserves`
  }
  return null
}

/* ---------- Checking a listing ---------- */

export type EntryCheck = { ok: true; files: ArchiveFile[] } | { ok: false; reason: string }

/**
 * Decides whether an archive can be unpacked into `info`. Every file must be a type the console accepts, and
 * there must be no link, no unsafe name and no two names that differ only in letter case. Refuses the whole
 * archive on any problem, so nothing is half unpacked.
 */
export function checkEntries(raw: RawEntry[], info: ConsoleInfo): EntryCheck {
  if (raw.length === 0) return { ok: false, reason: 'has no files in it' }
  if (raw.length > MAX_UNPACK_FILES) return { ok: false, reason: `has more than ${MAX_UNPACK_FILES} entries` }
  if (raw.some((e) => e.encrypted)) return { ok: false, reason: 'is password-protected' }

  // Every path (file or folder) seen so far, by lower-case name, so a clash in any letter case is found.
  const seen = new Map<string, { name: string; dir: boolean }>()
  const CASE = { ok: false as const, reason: 'has two names that differ only in letter case' }
  const CLASH = { ok: false as const, reason: 'has a file and a folder with the same name' }
  /** Adds a folder (explicit or implied by a file's path). Returns a refusal, or null. */
  const addFolder = (folder: string): EntryCheck | null => {
    const key = folder.toLowerCase()
    const before = seen.get(key)
    if (before) {
      if (!before.dir) return CLASH
      if (before.name !== folder) return CASE
      return null
    }
    seen.set(key, { name: folder, dir: true })
    return null
  }

  const files: ArchiveFile[] = []
  for (const entry of raw) {
    if (entry.isLink) return { ok: false, reason: 'contains a link, which is not unpacked' }
    const name = entry.isDir ? entry.name.replace(/\/$/, '') : entry.name
    const problem = nameProblem(name)
    if (problem !== null) return { ok: false, reason: `has a name that ${problem}` }
    const parts = name.split('/')
    for (let i = 1; i < parts.length; i++) {
      const refusal = addFolder(parts.slice(0, i).join('/'))
      if (refusal) return refusal
    }
    if (entry.isDir) {
      const refusal = addFolder(name)
      if (refusal) return refusal
      continue
    }
    const key = name.toLowerCase()
    const before = seen.get(key)
    if (before) {
      if (before.name !== name) return CASE
      return before.dir ? CLASH : { ok: false, reason: 'has the same name twice' }
    }
    seen.set(key, { name, dir: false })
    const ext = extname(name.slice(name.lastIndexOf('/') + 1)).toLowerCase()
    if (!info.extensions.includes(ext)) {
      const shown = ext === '' ? 'a file with no type' : `a ${ext} file`
      return { ok: false, reason: `contains ${shown}, which ${info.name} can't read` }
    }
    if (entry.crc32 === null) return { ok: false, reason: "has no checksum for a file, so it can't be checked" }
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0) return { ok: false, reason: 'lists a file size that makes no sense' }
    files.push({ path: name, bytes: entry.bytes, crc32: entry.crc32 })
  }
  if (files.length === 0) return { ok: false, reason: 'has no files in it' }
  return { ok: true, files }
}

/* ---------- Listing ---------- */

/** Lists an archive's entries without unpacking anything. Throws ArchiveProblem or ToolUnavailableError. */
export async function listArchive(abs: string, kind: 'zip' | '7z', seven: string | null, signal?: AbortSignal): Promise<RawEntry[]> {
  if (kind === 'zip') {
    const { zip, entries } = await readZipEntries(abs)
    zip.close()
    // Zips made on a Mac carry hidden "._" twins of every file. They are not games, so they are never taken.
    return entries.map(zipRaw).filter((e) => !isMacExtra(e.name))
  }
  if (seven === null) throw new ArchiveProblem("can't be opened, because the 7-Zip helper couldn't be run")
  const text = await runSeven(seven, ['l', '-slt', '-bd', '--', abs], signal, true)
  return parse7zListing(text)
}

/** A file or folder that macOS adds to a zip for itself. */
export function isMacExtra(name: string): boolean {
  const parts = name.split('/')
  return parts[0] === '__MACOSX' || parts.at(-1)!.startsWith('._') || parts.at(-1) === '.DS_Store'
}

async function readZipEntries(abs: string): Promise<{ zip: ZipFile; entries: Entry[] }> {
  let zip: ZipFile
  try {
    zip = await openPromise(abs, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, autoClose: false })
  } catch {
    throw new ArchiveProblem("couldn't be read, so it may be damaged or split")
  }
  const entries: Entry[] = []
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: Entry) => {
        entries.push(entry)
        if (entries.length > MAX_UNPACK_FILES) return reject(new ArchiveProblem(`has more than ${MAX_UNPACK_FILES} entries`))
        zip.readEntry()
      })
      zip.on('end', () => resolve())
      zip.on('error', () => reject(new ArchiveProblem("couldn't be read, so it may be damaged or split")))
      zip.readEntry()
    })
  } catch (error) {
    zip.close()
    throw error
  }
  return { zip, entries }
}

function zipRaw(entry: Entry): RawEntry {
  const isDir = entry.fileName.endsWith('/')
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000
  return {
    name: isDir ? entry.fileName.slice(0, -1) : entry.fileName,
    isDir,
    isLink: entry.versionMadeBy >> 8 === 3 && unixMode === 0o120000,
    bytes: entry.uncompressedSize,
    crc32: isDir ? null : entry.crc32,
    encrypted: entry.isEncrypted()
  }
}

/** Reads `7za l -slt` output. Entries follow the last line of ten dashes, and blocks are separated by blank lines. */
export function parse7zListing(text: string): RawEntry[] {
  const lines = text.split(/\r?\n/)
  let start = -1
  for (let i = 0; i < lines.length; i++) if (lines[i] === '----------') start = i
  if (start < 0) throw new ArchiveProblem("couldn't be read, so it may be damaged or split")
  const blocks: Record<string, string>[] = []
  let block: Record<string, string> = {}
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') {
      if (Object.keys(block).length > 0) blocks.push(block)
      block = {}
      continue
    }
    const eq = line.indexOf(' = ')
    if (eq >= 0) block[line.slice(0, eq)] = line.slice(eq + 3)
  }
  if (Object.keys(block).length > 0) blocks.push(block)

  return blocks.map((b): RawEntry => {
    const attributes = b.Attributes ?? ''
    const isDir = b.Folder === '+' || /(^|\s)d[rwx-]{9}/.test(attributes) || /^D/.test(attributes)
    const isLink = /(^|\s)l[rwxsStT-]{9}/.test(attributes) || (b['Symbolic Link'] ?? '') !== ''
    const bytes = b.Size === undefined ? 0 : Number(b.Size)
    if (b.Path === undefined) throw new ArchiveProblem('has an entry with no name')
    if (!Number.isFinite(bytes)) throw new ArchiveProblem('lists a file size that makes no sense')
    const crc = b.CRC !== undefined && /^[0-9A-Fa-f]{1,8}$/.test(b.CRC) ? parseInt(b.CRC, 16) : bytes === 0 ? 0 : null
    return { name: b.Path, isDir, isLink, bytes, crc32: isDir ? null : crc, encrypted: b.Encrypted === '+' }
  })
}

/* ---------- Running 7-Zip ---------- */

/** Starts 7-Zip with no shell and no password prompt (stdin is closed). Its stdout is for streaming. */
function spawnSeven(tool: string, args: string[]): ChildProcess {
  const child = spawn(tool, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  child.once('error', () => {})
  return child
}

/** Runs 7-Zip to the end and returns its stdout (a listing). Rejects with ArchiveProblem when it fails. */
function runSeven(tool: string, args: string[], signal: AbortSignal | undefined, collect: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawnSeven(tool, args)
    // Joined at the end, so a letter split over two pieces stays whole.
    const pieces: Buffer[] = []
    let size = 0
    let stderr = ''
    const stop = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', stop, { once: true })
    child.once('error', () => reject(new ToolUnavailableError(tool, 'could not be run')))
    child.stdout!.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_LISTING_BYTES) {
        stop()
        return reject(new ArchiveProblem('has a listing too large to read'))
      }
      if (collect) pieces.push(chunk)
    })
    child.stderr!.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8')
    })
    child.once('close', (code) => {
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) return reject(new Error('cancelled'))
      if (code === 0) return resolve(Buffer.concat(pieces).toString('utf8'))
      if (/password|encrypted/i.test(stderr)) return reject(new ArchiveProblem('is password-protected'))
      reject(new ArchiveProblem("couldn't be read, so it may be damaged or split"))
    })
  })
}

/* ---------- Finding archives on the card ---------- */

interface Candidate {
  rel: string
  abs: string
  folderRel: string
  name: string
  siblings: Set<string>
}

/** Walks one console folder for archives whose type the console doesn't accept. Never follows a link. */
async function findCandidates(root: string, consoleRel: string, info: ConsoleInfo): Promise<Candidate[]> {
  const found: Candidate[] = []
  const walk = async (rel: string, depth: number): Promise<void> => {
    const abs = join(root, ...rel.split('/'))
    const entries = await readdir(abs, { withFileTypes: true }).catch(() => [])
    const siblings = new Set(entries.map((e) => e.name.toLowerCase()))
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const childRel = `${rel}/${entry.name}`
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (depth < MAX_WALK_DEPTH && fileRefusal(childRel) === null) await walk(childRel, depth + 1)
        continue
      }
      if (!entry.isFile() || !ARCHIVE.test(entry.name)) continue
      const ext = extname(entry.name).toLowerCase()
      if (info.extensions.includes(ext)) continue
      found.push({ rel: childRel, abs: join(root, ...childRel.split('/')), folderRel: rel, name: entry.name, siblings })
    }
  }
  await walk(consoleRel, 0)
  return found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
}

/* ---------- The plan ---------- */

/**
 * Looks at the games partition of a card and works out what can be unpacked. Only reads. Every archive is
 * either offered, with its files, or skipped with a reason. Throws only if the card is unsafe or cancelled.
 */
export async function planUnpack(drive: Drive, options: { signal?: AbortSignal; seven: string | null }): Promise<UnpackPlan> {
  const id = randomBytes(6).toString('hex')
  const notes: string[] = []
  const empty = (extra: string[] = []): UnpackPlan => ({ id, freeBytes: 0, fat: false, offers: [], skipped: [], notes: [...notes, ...extra] })

  const safety = checkDrive(drive)
  if (!safety.ok) return empty([safety.reason])
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return empty(["The games partition couldn't be found."])
  const partition: Partition = partitions[0]!
  const root = partition.mountPath!
  const free = await freeBytesOf(root)
  if (free === null) return empty(["The free space on the card couldn't be measured."])
  const fat = isFat(partition.filesystem)

  const plan: UnpackPlan = { id, freeBytes: free, fat, offers: [], skipped: [], notes }
  const claimed = new Set<string>()
  const folders = await readdir(root, { withFileTypes: true }).catch(() => null)
  if (folders === null) return empty(["The games partition couldn't be read."])

  for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
    if (options.signal?.aborted) throw new Error('cancelled')
    if (!folder.isDirectory() || folder.name.startsWith('.')) continue
    const info = consoleInfo(folder.name)
    if (!info || !unpackableConsole(info)) continue
    for (const candidate of await findCandidates(root, folder.name, info)) {
      if (options.signal?.aborted) throw new Error('cancelled')
      const skip = (reason: string) => plan.skipped.push({ consoleName: info.name, archiveName: candidate.name, reason })
      const kind: 'zip' | '7z' = /\.zip$/i.test(candidate.name) ? 'zip' : '7z'
      const stem = candidate.name.slice(0, candidate.name.lastIndexOf('.')).toLowerCase()
      if ([...candidate.siblings].some((s) => s.startsWith(`${stem}.`) && SPLIT_PART.test(s))) {
        skip('is split into parts, which this app does not unpack')
        continue
      }
      const stat0 = await lstat(candidate.abs).catch(() => null)
      if (stat0 === null || !stat0.isFile()) {
        skip("couldn't be checked")
        continue
      }
      let offer: { files: ArchiveFile[] } | null = null
      try {
        const check = checkEntries(await listArchive(candidate.abs, kind, options.seven, options.signal), info)
        if (!check.ok) {
          skip(check.reason)
          continue
        }
        offer = check
      } catch (error) {
        if (options.signal?.aborted) throw new Error('cancelled')
        skip(error instanceof ArchiveProblem ? error.message : "couldn't be read, so it may be damaged or split")
        continue
      }
      const files: UnpackFile[] = []
      let refusal: string | null = null
      for (const file of offer.files) {
        const rel = candidate.folderRel === '' ? file.path : `${candidate.folderRel}/${file.path}`
        const reason = await targetProblem(root, rel, claimed, fat, file.bytes)
        if (reason !== null) {
          refusal = reason
          break
        }
        const name = file.path.slice(file.path.lastIndexOf('/') + 1)
        files.push({ rel, entry: file.path, name, bytes: file.bytes, crc32: file.crc32 })
      }
      if (refusal !== null) {
        skip(refusal)
        continue
      }
      for (const f of files) claimed.add(f.rel.toLowerCase())
      plan.offers.push({
        id: plan.offers.length,
        consoleFolder: folder.name,
        consoleName: info.name,
        archiveName: candidate.name,
        archiveRel: candidate.rel,
        archiveAbs: candidate.abs,
        kind,
        signature: { size: stat0.size, mtimeMs: stat0.mtimeMs },
        files,
        bytes: files.reduce((sum, f) => sum + f.bytes, 0)
      })
    }
  }
  return plan
}

/** Why a file can't be written at this place on the card, or null when it can. */
async function targetProblem(root: string, rel: string, claimed: Set<string>, fat: boolean, bytes: number): Promise<string | null> {
  const name = rel.slice(rel.lastIndexOf('/') + 1)
  if (fileRefusal(rel) !== null) return `one of its files, ${name}, would go into a folder this app never writes to`
  if (claimed.has(rel.toLowerCase())) return `its file ${name} is already offered by another archive`
  if (bytes > FAT_MAX_FILE && fat) return `its file ${name} is 4 GB or more, and FAT32 can't hold a file that big`
  const parts = rel.split('/')
  let current = ''
  for (let i = 0; i < parts.length; i++) {
    current = current ? `${current}/${parts[i]}` : parts[i]!
    const info = await lstat(join(root, ...current.split('/'))).catch(() => null)
    if (info === null) return null // this part and everything after it is missing, so nothing is in the way
    if (i === parts.length - 1) return `its file ${name} is already on the card, so nothing was overwritten`
    if (info.isSymbolicLink() || !info.isDirectory()) return `${current} is in the way of its file ${name}`
  }
  return null
}

/** Free bytes on the card's games partition, or null when they can't be measured. */
export async function freeBytesOf(root: string): Promise<number | null> {
  try {
    const s = await statfs(root)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/* ---------- Reading an archive for unpacking ---------- */

/**
 * The files of the offers, in order, for applyStreamedFiles. Each archive is opened only when its first file is
 * needed, and closed by `close()`. `fault()` names the first archive that turned out wrong while it was read.
 */
export function openOffers(
  offers: UnpackOffer[],
  options: { freeBytes: number; seven: string | null; signal?: AbortSignal }
): { files: StreamedFile[]; close: () => Promise<void>; fault: () => string | null } {
  const sources: ArchiveSource[] = []
  const files: StreamedFile[] = []
  // Every byte that comes out, across all the archives in this unpack, must fit in the room the card has.
  const room = { bytes: 0, free: options.freeBytes }
  for (const offer of offers) {
    const source = new ArchiveSource(offer, { seven: options.seven, room }, options.signal)
    sources.push(source)
    offer.files.forEach((file, index) => {
      const last = index === offer.files.length - 1
      files.push({ path: file.rel, bytes: file.bytes, crc32: file.crc32, open: () => source.open(index, last) })
    })
  }
  return {
    files,
    close: async () => {
      for (const source of sources) await source.close()
    },
    fault: () => {
      for (const source of sources) if (source.fault !== null) return `${source.archiveName} ${source.fault}`
      return null
    }
  }
}

class ArchiveSource {
  /** Set when the archive is wrong or has changed. A plain sentence that follows the archive's name. */
  fault: string | null = null
  private zip: ZipFile | null = null
  private zipEntries = new Map<string, Entry>()
  private seven: SevenStream | null = null

  constructor(
    private readonly offer: UnpackOffer,
    private readonly options: { seven: string | null; room: { bytes: number; free: number } },
    private readonly signal?: AbortSignal
  ) {}

  /** Counts bytes that come out and stops when the card has no room left for them. */
  private countRoom(bytes: number): void {
    this.options.room.bytes += bytes
    if (this.options.room.bytes > this.options.room.free) {
      throw this.fail('would need more room than the card has, so nothing was unpacked')
    }
  }

  get archiveName(): string {
    return this.offer.archiveName
  }

  /** Opens the file at `index`. Files of one archive are taken in order, one at a time. */
  async open(index: number, last: boolean): Promise<AsyncIterable<Uint8Array>> {
    const file = this.offer.files[index]!
    await this.check()
    if (this.offer.kind === 'zip') return this.zipFile(file)
    if (this.seven === null) this.seven = this.startSeven()
    return this.sevenFile(file, last)
  }

  private fail(message: string): ArchiveProblem {
    if (!this.signal?.aborted && this.fault === null) this.fault = message
    return new ArchiveProblem(message)
  }

  /** Before the first file: the archive must still be the one that was checked. Zip entries are read once here. */
  private async check(): Promise<void> {
    if (this.signal?.aborted) throw new Error('cancelled')
    const now = await lstat(this.offer.archiveAbs).catch(() => null)
    if (now === null || now.size !== this.offer.signature.size || now.mtimeMs !== this.offer.signature.mtimeMs) {
      throw this.fail('has changed since it was checked, so it was not unpacked')
    }
    if (this.offer.kind !== 'zip' || this.zip !== null) return
    let read: { zip: ZipFile; entries: Entry[] }
    try {
      read = await readZipEntries(this.offer.archiveAbs)
    } catch (error) {
      throw this.fail(error instanceof ArchiveProblem ? `${error.message}, so it was not unpacked` : "couldn't be read, so it was not unpacked")
    }
    const byName = new Map(read.entries.filter((e) => !e.fileName.endsWith('/')).map((e) => [e.fileName, e]))
    for (const file of this.offer.files) {
      const entry = byName.get(file.entry)
      if (!entry || entry.uncompressedSize !== file.bytes || entry.crc32 !== file.crc32) {
        read.zip.close()
        throw this.fail('has changed since it was checked, so it was not unpacked')
      }
      this.zipEntries.set(file.entry, entry)
    }
    this.zip = read.zip
  }

  private async *zipFile(file: UnpackFile): AsyncGenerator<Uint8Array> {
    const entry = this.zipEntries.get(file.entry)
    if (!entry || !this.zip) throw this.fail('is damaged (a file is missing), so it was not unpacked')
    if (file.bytes === 0) return
    let stream: Readable | null = null
    let total = 0
    let crc = 0
    try {
      stream = await this.zip.openReadStreamPromise(entry)
      for await (const chunk of stream) {
        total += chunk.length
        // Stop as soon as more comes out than the listing says.
        if (total > file.bytes) throw this.fail('is damaged (more data than listed), so it was not unpacked')
        this.countRoom(chunk.length)
        crc = crc32(chunk, crc)
        yield chunk
      }
      if (total !== file.bytes) throw this.fail('is damaged (shorter than listed), so it was not unpacked')
      if (crc !== file.crc32) throw this.fail('is damaged (checksum does not match), so it was not unpacked')
    } catch (error) {
      if (error instanceof ArchiveProblem || this.signal?.aborted) throw error
      throw this.fail('is damaged (the data could not be read), so it was not unpacked')
    } finally {
      stream?.destroy()
    }
  }

  private startSeven(): SevenStream {
    if (this.options.seven === null) throw this.fail("can't be opened, because the 7-Zip helper couldn't be run")
    const child = spawnSeven(this.options.seven, ['x', '-so', '-y', '-bd', '--', this.offer.archiveAbs])
    child.stderr?.resume()
    const declared = this.offer.files.reduce((sum, f) => sum + f.bytes, 0)
    return new SevenStream(child, declared, (why) => this.fail(`is damaged (${why}), so it was not unpacked`), this.signal)
  }

  private async *sevenFile(file: UnpackFile, last: boolean): AsyncGenerator<Uint8Array> {
    const stream = this.seven!
    let crc = 0
    try {
      for await (const chunk of stream.take(file.bytes)) {
        this.countRoom(chunk.length)
        crc = crc32(chunk, crc)
        yield chunk
      }
      if (crc !== file.crc32) throw this.fail('is damaged (checksum does not match), so it was not unpacked')
      if (last) await stream.finish(() => this.fail('is damaged (more data than listed), so it was not unpacked'))
    } catch (error) {
      if (error instanceof ArchiveProblem || this.signal?.aborted) throw error
      throw this.fail('is damaged (the data could not be read), so it was not unpacked')
    }
  }

  async close(): Promise<void> {
    this.zip?.close()
    this.zip = null
    const child = this.seven?.child
    this.seven = null
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

/** The data of a 7-Zip archive as one stream, read in the order the listing gives. Counts every byte. */
class SevenStream {
  private iterator: AsyncIterator<Buffer>
  /** The first read, started at once. Node throws a program's output away if it exits before anyone is reading. */
  private first: Promise<IteratorResult<Buffer>> | null
  private pending: Buffer = Buffer.alloc(0)
  private total = 0

  constructor(
    readonly child: ChildProcess,
    private readonly cap: number,
    private readonly fail: (why: string) => ArchiveProblem,
    private readonly signal?: AbortSignal
  ) {
    this.iterator = (child.stdout as Readable)[Symbol.asyncIterator]() as AsyncIterator<Buffer>
    this.first = this.iterator.next()
    // A failure is reported by the read that uses it, so it must not count as unhandled before then.
    this.first.catch(() => {})
  }

  private next(): Promise<IteratorResult<Buffer>> {
    const first = this.first
    this.first = null
    return first ?? this.iterator.next()
  }

  async *take(bytes: number): AsyncGenerator<Uint8Array> {
    let need = bytes
    while (need > 0) {
      if (this.pending.length === 0) await this.fill()
      const piece = this.pending.subarray(0, Math.min(need, this.pending.length))
      this.pending = this.pending.subarray(piece.length)
      need -= piece.length
      yield piece
    }
  }

  /** Once the last file is taken: nothing more may come out of the archive. */
  async finish(make: () => ArchiveProblem): Promise<void> {
    if (this.pending.length > 0) throw make()
    const next = await this.next()
    if (!next.done) throw make()
  }

  private async fill(): Promise<void> {
    if (this.signal?.aborted) throw new Error('cancelled')
    const next = await this.next()
    if (next.done) throw this.fail('shorter than listed')
    this.total += next.value.length
    // Stop the moment more comes out than was listed (or than the card has room for).
    if (this.total > this.cap) {
      this.child.kill('SIGKILL')
      throw this.fail('more data than listed')
    }
    this.pending = next.value
  }
}

/** The title of an unpack in History and the ledger. */
export function unpackTitle(count: number): string {
  return `Unpack ${count} ${count === 1 ? 'archive' : 'archives'}`
}
