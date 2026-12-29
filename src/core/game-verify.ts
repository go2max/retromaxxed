import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { Readable } from 'node:stream'
import { crc32, createInflateRaw } from 'node:zlib'
import { allConsoles, consoleInfo } from './consoles'
import { isSafeEntryName } from './os-image'
import type { ChecksumList, ListEntry } from './checksum-lists'

/*
 * Compares a console's game files with a checksum list the person supplied.
 * Reads only: nothing on the card is written, moved, renamed or deleted.
 * Files are read in pieces. Zip files can be checked from their own record ("quick") or by unpacking each
 * file in memory, in pieces ("full"). 7z files need the bundled 7-Zip helper.
 */

const READ_BYTES = 1024 * 1024
/** Enough bytes to see every copier header this file knows about. */
const HEAD_BYTES = 16
const MAX_WALK_DEPTH = 6
/** More files than this in one console are not checked. The result says so. */
export const MAX_FILES = 20_000
const MAX_ZIP_ENTRIES = 20_000
const MAX_CENTRAL_DIR_BYTES = 8 * 1024 * 1024
const MAX_7Z_LISTING_BYTES = 64 * 1024 * 1024
/** Folders that hold artwork, videos, manuals and emulator state, never games. Compared in lower case. */
const SKIP_FOLDERS = new Set(['images', 'videos', 'media', 'manuals', 'downloaded_images', 'savestates', 'savedata', 'ppsspp_state'])
const SHEET_EXTENSIONS = new Set(['.cue', '.gdi', '.m3u', '.ccd'])
const COMPRESSED_DISC_EXTENSIONS = new Set(['.chd'])
const NES_FOLDERS = new Set(['nes', 'famicom', 'fds'])
const FDS_FOLDERS = new Set(['fds'])
const SNES_FOLDERS = new Set(['snes', 'sfc', 'snes-hacks', 'snesmsu1', 'satellaview', 'sufami'])

export type Status = 'matches' | 'other-name' | 'not-on-list' | 'unreadable' | 'not-checked'
export type CheckMode = 'quick' | 'full'

export interface InnerResult {
  /** The name inside the archive, or the file's name on the card. Shown as text only. */
  name: string
  status: Status
  /** For "other-name": the file name the list gives. */
  listName?: string
  /** For a match: how it matched, in plain words. */
  how?: string
  /** For unreadable or not-checked: why, in plain words. */
  reason?: string
}

export interface FileResult extends InnerResult {
  id: number
  /** For a zip or 7z file: each file inside it. */
  inner?: InnerResult[]
}

export interface ConsoleCheck {
  folder: string
  consoleName: string
  /** True when the person pressed Cancel. The results are the files checked so far. */
  stopped: boolean
  /** True when quick was asked for but the list has no CRC values, so every file was hashed in full. */
  fellBackToFull: boolean
  /** True when the folder had more files than MAX_FILES, or a sub-folder couldn't be opened. */
  incomplete: boolean
  files: FileResult[]
  counts: Record<Status, number>
  /** File id to its path inside the folder, for the rename preview. Kept in the app, never sent to the window. */
  paths: Record<number, string>
}

/** Errors the reading code throws. The caller turns each into a result line. */
/** The card could not be read. This may be a card fault, not a bad game. */
export class CardReadError extends Error {
  constructor(cause?: unknown) {
    super('This file could not be read. If many files fail, the card may have a fault.')
    this.name = 'CardReadError'
    this.cause = cause
  }
}
/** Something inside a file is damaged, such as a zip whose own check fails. */
export class DamagedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DamagedError'
  }
}
/** A file this app does not check, with the reason. */
export class NotCheckedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NotCheckedError'
  }
}

interface Hashes {
  size: number
  crc: string
  md5: string
  sha1: string
}

/** Hashes computed as data arrives. Bytes are never kept. */
class Digest {
  private readonly md5 = createHash('md5')
  private readonly sha1 = createHash('sha1')
  private crc = 0
  private size = 0

  feed(bytes: Buffer): void {
    this.md5.update(bytes)
    this.sha1.update(bytes)
    this.crc = crc32(bytes, this.crc)
    this.size += bytes.length
  }

  done(): Hashes {
    return { size: this.size, crc: hex8(this.crc), md5: this.md5.digest('hex'), sha1: this.sha1.digest('hex') }
  }
}

function hex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, '0')
}

export interface HeaderRule {
  label: string
  skip: number
}

/**
 * The copier or container header a file may carry before its game data. Lists hash the data without it.
 * Returns null when no clear rule applies. Only a rule that skips fewer bytes than the file has is used.
 */
export function headerRule(folder: string, head: Buffer, size: number): HeaderRule | null {
  const f = folder.toLowerCase()
  const magic = (at: number, text: string) => head.length >= at + text.length && head.subarray(at, at + text.length).toString('latin1') === text
  const rules: HeaderRule[] = []
  if (NES_FOLDERS.has(f) && magic(0, 'NES\x1a')) rules.push({ label: 'iNES', skip: 16 })
  if (FDS_FOLDERS.has(f) && magic(0, 'FDS\x1a')) rules.push({ label: 'FDS', skip: 16 })
  if (SNES_FOLDERS.has(f) && size % 1024 === 512) rules.push({ label: 'copier', skip: 512 })
  if (f === 'atari7800' && head[0] === 1 && magic(1, 'ATARI7800')) rules.push({ label: 'Atari 7800', skip: 128 })
  if (f === 'atarilynx' && magic(0, 'LYNX\0')) rules.push({ label: 'Lynx', skip: 64 })
  return rules.find((rule) => rule.skip < size) ?? null
}

/** Two copies of the same hash pass: the whole file, and the file after the header. */
interface Hashed {
  full: Hashes
  skipped: Hashes | null
  rule: HeaderRule | null
}

/**
 * Hashes a stream of chunks in one pass. The header rule is decided from the first bytes, so the chunks that
 * came before the decision are replayed through both digests. Nothing is kept beyond the first chunks.
 */
async function hashChunks(chunks: AsyncIterable<Buffer>, size: number, folder: string, signal?: AbortSignal): Promise<Hashed> {
  const full = new Digest()
  let skipped: Digest | null = null
  let rule: HeaderRule | null = null
  let decided = false
  let buffered: Buffer[] = []
  let headLength = 0
  let position = 0
  const feed = (chunk: Buffer) => {
    full.feed(chunk)
    if (rule && skipped) {
      const start = Math.max(0, rule.skip - position)
      if (start < chunk.length) skipped.feed(chunk.subarray(start))
    }
    position += chunk.length
  }
  const decide = () => {
    decided = true
    rule = headerRule(folder, Buffer.concat(buffered).subarray(0, HEAD_BYTES), size)
    if (rule) skipped = new Digest()
    const replay = buffered
    buffered = []
    for (const chunk of replay) feed(chunk)
  }
  for await (const chunk of chunks) {
    signal?.throwIfAborted()
    if (decided) {
      feed(chunk)
      continue
    }
    buffered.push(chunk)
    headLength += chunk.length
    if (headLength >= HEAD_BYTES) decide()
  }
  if (!decided) decide()
  return { full: full.done(), skipped: skipped ? (skipped as Digest).done() : null, rule }
}

/** The first bytes of a stream, then stops reading. */
async function firstBytes(chunks: AsyncIterable<Buffer>, count: number): Promise<Buffer> {
  const parts: Buffer[] = []
  let length = 0
  for await (const chunk of chunks) {
    parts.push(chunk)
    length += chunk.length
    if (length >= count) break
  }
  return Buffer.concat(parts).subarray(0, count)
}

/** Finds the list entry whose hashes all agree with the file's. Prefers one whose name matches. */
export function findEntry(
  list: ChecksumList,
  hashes: { size: number; crc: string; md5?: string; sha1?: string },
  name: string
): ListEntry | null {
  const candidates = new Set<ListEntry>()
  if (hashes.sha1) for (const e of list.bySha1.get(hashes.sha1) ?? []) candidates.add(e)
  if (hashes.md5) for (const e of list.byMd5.get(hashes.md5) ?? []) candidates.add(e)
  for (const e of list.byCrcSize.get(`${hashes.crc}:${hashes.size}`) ?? []) candidates.add(e)
  for (const e of list.byCrcSize.get(`${hashes.crc}:*`) ?? []) candidates.add(e)
  let best: ListEntry | null = null
  for (const e of candidates) {
    if (!agrees(e, hashes)) continue
    if (sameName(e.rom, name)) return e
    best ??= e
  }
  return best
}

function agrees(e: ListEntry, h: { size: number; crc: string; md5?: string; sha1?: string }): boolean {
  return (
    (e.size === null || e.size === h.size) &&
    (e.crc === null || e.crc === h.crc) &&
    (e.md5 === null || h.md5 === undefined || e.md5 === h.md5) &&
    (e.sha1 === null || h.sha1 === undefined || e.sha1 === h.sha1)
  )
}

/** Compares only the last part of a name, ignoring case, as a card's file system does. */
function sameName(listName: string, name: string): boolean {
  return posix.basename(listName.replace(/\\/g, '/')).toLowerCase() === posix.basename(name.replace(/\\/g, '/')).toLowerCase()
}

const NOT_ON_LIST = 'Not on this list.'

function judge(list: ChecksumList, name: string, hashed: Hashed): InnerResult {
  let entry = findEntry(list, hashed.full, name)
  let how = 'Matches as is.'
  if (!entry && hashed.skipped && hashed.rule) {
    entry = findEntry(list, hashed.skipped, name)
    how = `Matches after skipping the ${hashed.rule.skip}-byte ${hashed.rule.label} header.`
  }
  if (!entry) return { name, status: 'not-on-list', reason: NOT_ON_LIST }
  return { name, status: sameName(entry.rom, name) ? 'matches' : 'other-name', listName: entry.rom, how }
}

/** Presents the file's own record. Only for quick checks of zip and 7z files, where no header rule applies. */
function judgeRecord(list: ChecksumList, name: string, size: number, crc: string): InnerResult {
  const entry = findEntry(list, { size, crc }, name)
  const how = "Matches the archive's own CRC and size. A quick check; a full check unpacks it to confirm."
  if (!entry) return { name, status: 'not-on-list', reason: NOT_ON_LIST }
  return { name, status: sameName(entry.rom, name) ? 'matches' : 'other-name', listName: entry.rom, how }
}

/* ---------- Reading files ---------- */

/** Reads a file on the card in pieces. Each piece is a new buffer, so a caller may keep it. */
async function* fileChunks(path: string, signal?: AbortSignal): AsyncGenerator<Buffer> {
  let handle: FileHandle
  try {
    handle = await open(path, 'r')
  } catch (error) {
    throw new CardReadError(error)
  }
  try {
    for (let position = 0; ; ) {
      signal?.throwIfAborted()
      const buffer = Buffer.alloc(READ_BYTES)
      let bytesRead: number
      try {
        ;({ bytesRead } = await handle.read(buffer, 0, READ_BYTES, position))
      } catch (error) {
        throw new CardReadError(error)
      }
      if (bytesRead === 0) return
      position += bytesRead
      yield buffer.subarray(0, bytesRead)
    }
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Reads exactly `length` bytes at `position`. A read error is a card problem; a short file is damage. */
async function readAt(handle: FileHandle, length: number, position: number, signal?: AbortSignal): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    signal?.throwIfAborted()
    let bytesRead: number
    try {
      ;({ bytesRead } = await handle.read(buffer, got, length - got, position + got))
    } catch (error) {
      throw new CardReadError(error)
    }
    if (bytesRead === 0) throw new DamagedError('The archive ends early, so it is damaged.')
    got += bytesRead
  }
  return buffer
}

/* ---------- Zip ---------- */

interface ZipEntry {
  name: string
  flags: number
  method: number
  crc: number
  csize: number
  usize: number
  localOffset: number
  link: boolean
}

/** Reads the zip's central directory: the list of files and their records. Only reads. */
async function readZipDirectory(handle: FileHandle, size: number, signal?: AbortSignal): Promise<ZipEntry[]> {
  const tailLength = Math.min(size, 22 + 65535)
  const tail = await readAt(handle, tailLength, size - tailLength, signal)
  let eocd = -1
  for (let i = tailLength - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new DamagedError('This zip has no directory at its end, so it is damaged.')
  const count = tail.readUInt16LE(eocd + 10)
  const cdSize = tail.readUInt32LE(eocd + 12)
  const cdOffset = tail.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new NotCheckedError('This is a large zip (zip64), which this app does not read yet.')
  }
  if (count > MAX_ZIP_ENTRIES) throw new NotCheckedError(`This zip holds more than ${MAX_ZIP_ENTRIES.toLocaleString()} files.`)
  if (cdSize > MAX_CENTRAL_DIR_BYTES || cdOffset + cdSize > size) throw new DamagedError('The zip directory is damaged.')
  const cd = await readAt(handle, cdSize, cdOffset, signal)
  const entries: ZipEntry[] = []
  let pos = 0
  for (let n = 0; n < count; n++) {
    if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== 0x02014b50) throw new DamagedError('The zip directory is damaged.')
    const nameLength = cd.readUInt16LE(pos + 28)
    const extraLength = cd.readUInt16LE(pos + 30)
    const commentLength = cd.readUInt16LE(pos + 32)
    const attributes = cd.readUInt32LE(pos + 38)
    entries.push({
      name: cd.toString('utf8', pos + 46, pos + 46 + nameLength),
      flags: cd.readUInt16LE(pos + 8),
      method: cd.readUInt16LE(pos + 10),
      crc: cd.readUInt32LE(pos + 16),
      csize: cd.readUInt32LE(pos + 20),
      usize: cd.readUInt32LE(pos + 24),
      localOffset: cd.readUInt32LE(pos + 42),
      link: ((attributes >>> 16) & 0xf000) === 0xa000
    })
    pos += 46 + nameLength + extraLength + commentLength
  }
  return entries.filter((e) => !e.name.endsWith('/'))
}

/** The unpacked bytes of one zip file, in pieces. Stored or deflated only. Checks the length against the record. */
async function* zipEntryChunks(handle: FileHandle, e: ZipEntry, size: number, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const local = await readAt(handle, 30, e.localOffset, signal)
  if (local.readUInt32LE(0) !== 0x04034b50) throw new DamagedError('A file inside the zip has a bad header, so the zip is damaged.')
  const start = e.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
  if (start + e.csize > size) throw new DamagedError('A file inside the zip runs past the end of the zip.')
  const raw = async function* (): AsyncGenerator<Buffer> {
    let left = e.csize
    let at = start
    while (left > 0) {
      signal?.throwIfAborted()
      const n = Math.min(READ_BYTES, left)
      yield await readAt(handle, n, at, signal)
      at += n
      left -= n
    }
  }
  if (e.method === 0) {
    let produced = 0
    for await (const chunk of raw()) {
      produced += chunk.length
      yield chunk
    }
    if (produced !== e.usize) throw new DamagedError('A file inside the zip is not the length its record says, so the zip is damaged.')
    return
  }
  const inflater = createInflateRaw()
  const source = Readable.from(raw())
  source.on('error', (error) => inflater.destroy(error))
  source.pipe(inflater)
  let produced = 0
  try {
    for await (const chunk of inflater) {
      produced += (chunk as Buffer).length
      if (produced > e.usize) throw new DamagedError('A file inside the zip unpacks bigger than its record says, so the zip is damaged.')
      yield chunk as Buffer
    }
  } catch (error) {
    if (error instanceof CardReadError || error instanceof DamagedError || (error instanceof Error && error.name === 'AbortError')) throw error
    throw new DamagedError('A file inside the zip will not unpack, so the zip is damaged.')
  } finally {
    source.destroy()
    inflater.destroy()
  }
  if (produced !== e.usize) throw new DamagedError('A file inside the zip is not the length its record says, so the zip is damaged.')
}

/* ---------- 7z (through the bundled 7-Zip helper; nothing is written to the card) ---------- */

interface SevenEntry {
  name: string
  size: number
  crc: string | null
  encrypted: boolean
}

/** Reads the names, sizes and CRCs from `7za l -slt`. Blocks follow the last ten-dash line. */
export function parse7zListing(text: string): SevenEntry[] {
  const lines = text.split(/\r?\n/)
  let start = -1
  for (let i = 0; i < lines.length; i++) if (lines[i] === '----------') start = i
  if (start < 0) return []
  const entries: SevenEntry[] = []
  let block: Record<string, string> = {}
  let open = false
  const flush = () => {
    if (open && block.Path !== undefined) {
      const attributes = block.Attributes ?? ''
      const isDir = block.Folder === '+' || /^D/.test(attributes)
      const isLink = /^l/.test(attributes) || block['Symbolic Link'] !== undefined
      if (!isDir && !isLink) {
        const size = Number(block.Size ?? '')
        entries.push({
          name: block.Path,
          size: Number.isFinite(size) ? size : 0,
          crc: /^[0-9a-fA-F]{8}$/.test(block.CRC ?? '') ? (block.CRC ?? '').toLowerCase() : null,
          encrypted: block.Encrypted === '+'
        })
      }
    }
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

function list7z(exe: string, archive: string, signal?: AbortSignal): Promise<SevenEntry[]> {
  return new Promise((resolve, reject) => {
    execFile(
      exe,
      ['l', '-slt', '-bd', '--', archive],
      { windowsHide: true, maxBuffer: MAX_7Z_LISTING_BYTES, encoding: 'utf8', signal },
      (error, stdout) => {
        if (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(new NotCheckedError("The 7-Zip helper isn't available, so .7z files can't be checked."))
          } else if (error.name === 'AbortError' || signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'))
          } else {
            reject(new DamagedError('This 7z file could not be listed. It may be damaged or password-protected.'))
          }
          return
        }
        resolve(parse7zListing(String(stdout)))
      }
    )
  })
}

/** The unpacked bytes of one file in a 7z archive, from the helper's standard output. */
async function* sevenZipChunks(exe: string, archive: string, name: string | null, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const args = ['x', '-so', '-bd', '-y', '--', archive]
  if (name !== null) args.push(name)
  const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.resume()
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  closed.catch(() => {})
  const onAbort = () => child.kill()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    for await (const chunk of child.stdout) yield chunk as Buffer
    const code = await closed
    signal?.throwIfAborted()
    if (code !== 0) throw new DamagedError('This 7z file could not be unpacked. It may be damaged.')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new NotCheckedError("The 7-Zip helper isn't available, so .7z files can't be checked.")
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', onAbort)
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}

/* ---------- Checking one console folder ---------- */

interface Context {
  list: ChecksumList
  folder: string
  quick: boolean
  sevenZipPath: string
  signal?: AbortSignal
}

interface WalkedFile {
  rel: string
  path: string
  name: string
  ext: string
  link: boolean
}

/**
 * How one archive is summed up from the files in it. Damage comes first. After that a match wins, because zips often
 * hold a small text file beside the game, and that doesn't make the game any less of a match.
 */
const RANK: Record<Status, number> = { 'not-checked': 0, 'not-on-list': 1, 'other-name': 2, matches: 3, unreadable: 4 }

export function sumUp(results: InnerResult[]): Status {
  let status: Status = 'not-checked'
  for (const r of results) if (RANK[r.status] > RANK[status]) status = r.status
  return status
}

function failure(name: string, error: unknown): InnerResult {
  if (error instanceof NotCheckedError) return { name, status: 'not-checked', reason: error.message }
  if (error instanceof DamagedError) return { name, status: 'unreadable', reason: error.message }
  if (error instanceof CardReadError) return { name, status: 'unreadable', reason: error.message }
  return { name, status: 'unreadable', reason: new CardReadError().message }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

async function checkZip(id: number, rel: string, path: string, ctx: Context): Promise<FileResult> {
  let handle: FileHandle
  try {
    handle = await open(path, 'r')
  } catch (error) {
    throw new CardReadError(error)
  }
  try {
    const { size } = await handle.stat()
    const entries = await readZipDirectory(handle, size, ctx.signal)
    if (entries.length === 0) return { id, name: rel, status: 'not-checked', reason: 'This zip holds no files.' }
    const inner: InnerResult[] = []
    for (const e of entries) {
      try {
        inner.push(await checkZipEntry(handle, e, size, ctx))
      } catch (error) {
        if (isAbort(error)) throw error
        inner.push(failure(e.name, error))
      }
    }
    return { id, name: rel, status: sumUp(inner), inner }
  } finally {
    await handle.close().catch(() => {})
  }
}

async function checkZipEntry(handle: FileHandle, e: ZipEntry, size: number, ctx: Context): Promise<InnerResult> {
  const name = e.name
  if (e.link) return { name, status: 'not-checked', reason: 'A link inside the zip. Links are not followed.' }
  if (!isSafeEntryName(name)) return { name, status: 'not-checked', reason: 'A name that points outside the zip. Not checked.' }
  if (e.flags & 1) return { name, status: 'not-checked', reason: 'Password-protected inside the zip, so not checked.' }
  if (e.method !== 0 && e.method !== 8) return { name, status: 'not-checked', reason: 'A compression method this app does not read.' }
  const chunks = () => zipEntryChunks(handle, e, size, ctx.signal)
  const crc = hex8(e.crc)
  if (ctx.quick) {
    const head = await firstBytes(chunks(), HEAD_BYTES)
    if (!headerRule(ctx.folder, head, e.usize)) return judgeRecord(ctx.list, name, e.usize, crc)
  }
  const hashed = await hashChunks(chunks(), e.usize, ctx.folder, ctx.signal)
  if (hashed.full.crc !== crc) throw new DamagedError('A file inside the zip fails its own check, so the zip is damaged.')
  return { ...judge(ctx.list, name, hashed), name }
}

async function check7z(id: number, rel: string, path: string, ctx: Context): Promise<FileResult> {
  const entries = await list7z(ctx.sevenZipPath, path, ctx.signal)
  if (entries.length === 0) return { id, name: rel, status: 'not-checked', reason: 'This 7z holds no files.' }
  const inner: InnerResult[] = []
  for (const e of entries) {
    try {
      inner.push(await check7zEntry(path, e, entries.length, ctx))
    } catch (error) {
      if (isAbort(error)) throw error
      inner.push(failure(e.name, error))
    }
  }
  return { id, name: rel, status: sumUp(inner), inner }
}

async function check7zEntry(path: string, e: SevenEntry, count: number, ctx: Context): Promise<InnerResult> {
  const name = e.name
  if (!isSafeEntryName(name)) return { name, status: 'not-checked', reason: 'A name that points outside the archive. Not checked.' }
  if (e.encrypted) return { name, status: 'not-checked', reason: 'Password-protected, so not checked.' }
  if (name.includes('*') || name.includes('?')) return { name, status: 'not-checked', reason: 'A file name this app will not pass to 7-Zip.' }
  // A single-file archive is read in one go. Inside a bigger one, each file is pulled out by name.
  const chunks = () => sevenZipChunks(ctx.sevenZipPath, path, count === 1 ? null : name, ctx.signal)
  if (ctx.quick && e.crc && !folderHasHeaderRule(ctx.folder)) return judgeRecord(ctx.list, name, e.size, e.crc)
  const hashed = await hashChunks(chunks(), e.size, ctx.folder, ctx.signal)
  if (e.crc && hashed.full.crc !== e.crc) throw new DamagedError('A file inside the 7z fails its own check, so it is damaged.')
  return { ...judge(ctx.list, name, hashed), name }
}

function folderHasHeaderRule(folder: string): boolean {
  const f = folder.toLowerCase()
  return NES_FOLDERS.has(f) || SNES_FOLDERS.has(f) || f === 'atari7800' || f === 'atarilynx'
}

async function checkPlain(id: number, rel: string, path: string, ctx: Context): Promise<FileResult> {
  const { size } = await stat(path).catch((error: unknown) => {
    throw new CardReadError(error)
  })
  const hashed = await hashChunks(fileChunks(path, ctx.signal), size, ctx.folder, ctx.signal)
  return { id, ...judge(ctx.list, rel, hashed), name: rel }
}

async function checkFile(id: number, file: WalkedFile, ctx: Context): Promise<FileResult> {
  const rel = file.rel
  if (file.link) return { id, name: rel, status: 'not-checked', reason: 'A link. Links are not followed.' }
  if (SHEET_EXTENSIONS.has(file.ext)) return { id, name: rel, status: 'not-checked', reason: 'A sheet that lists disc tracks, not game data.' }
  if (COMPRESSED_DISC_EXTENSIONS.has(file.ext)) {
    return { id, name: rel, status: 'not-checked', reason: "A compressed disc. Its checksum is not the original disc's, so it is not checked." }
  }
  try {
    if (file.ext === '.zip') return await checkZip(id, rel, file.path, ctx)
    if (file.ext === '.7z') return await check7z(id, rel, file.path, ctx)
    return await checkPlain(id, rel, file.path, ctx)
  } catch (error) {
    if (isAbort(error)) throw error
    return { id, ...failure(rel, error) }
  }
}

/** Lists the files of one console folder that have its game file types. Never follows a link. */
export async function walkConsole(root: string, extensions: string[], signal?: AbortSignal): Promise<{ files: WalkedFile[]; incomplete: boolean }> {
  const files: WalkedFile[] = []
  let incomplete = false
  const wanted = new Set(extensions.map((e) => e.toLowerCase()))
  const visit = async (dir: string, prefix: string, depth: number) => {
    signal?.throwIfAborted()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      incomplete = true
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) {
        incomplete = true
        return
      }
      const rel = prefix + entry.name
      const path = join(dir, entry.name)
      const ext = posix.extname(entry.name).toLowerCase()
      if (entry.isSymbolicLink()) {
        if (wanted.has(ext)) files.push({ rel, path, name: entry.name, ext, link: true })
      } else if (entry.isDirectory()) {
        if (depth < MAX_WALK_DEPTH && !SKIP_FOLDERS.has(entry.name.toLowerCase())) await visit(path, rel + '/', depth + 1)
      } else if (entry.isFile() && !entry.name.startsWith('._') && wanted.has(ext)) {
        files.push({ rel, path, name: entry.name, ext, link: false })
      }
    }
  }
  await visit(root, '', 0)
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  return { files, incomplete }
}

/** The console folders on the card that this app knows, in name order. Only reads folder names. */
export async function presentConsoles(gamesRoot: string): Promise<{ folder: string; name: string }[]> {
  const names = new Map((await readdir(gamesRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => [e.name.toLowerCase(), e.name]))
  return allConsoles()
    .filter((info) => names.has(info.folder))
    .map((info) => ({ folder: names.get(info.folder)!, name: info.name }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Checks every game file of one console folder against a list. Sequential, so a slow card isn't asked for
 * several reads at once. Stops at the signal and returns what was checked so far.
 */
export async function checkConsole(options: {
  gamesRoot: string
  folder: string
  list: ChecksumList
  mode: CheckMode
  sevenZipPath: string
  signal: AbortSignal
  progress(done: number, total: number): void
}): Promise<ConsoleCheck> {
  const { folder, list, signal } = options
  const info = consoleInfo(folder)
  if (!info) throw new Error('Unknown console folder')
  const root = join(options.gamesRoot, folder)
  const walk = await walkConsole(root, info.extensions, signal)
  const quick = options.mode === 'quick' && list.entries.some((e) => e.crc !== null)
  const ctx: Context = { list, folder, quick, sevenZipPath: options.sevenZipPath, signal }
  const files: FileResult[] = []
  const paths: Record<number, string> = {}
  let stopped = false
  for (let i = 0; i < walk.files.length; i++) {
    if (signal.aborted) {
      stopped = true
      break
    }
    const file = walk.files[i]
    if (!file) break
    options.progress(i, walk.files.length)
    try {
      files.push(await checkFile(i, file, ctx))
      paths[i] = file.rel
    } catch (error) {
      if (isAbort(error)) {
        stopped = true
        break
      }
      throw error
    }
  }
  if (!stopped) options.progress(walk.files.length, walk.files.length)
  const counts: Record<Status, number> = { matches: 0, 'other-name': 0, 'not-on-list': 0, unreadable: 0, 'not-checked': 0 }
  for (const f of files) counts[f.status]++
  return {
    folder,
    consoleName: info.name,
    stopped,
    fellBackToFull: options.mode === 'quick' && !quick,
    incomplete: walk.incomplete,
    files,
    counts,
    paths
  }
}
