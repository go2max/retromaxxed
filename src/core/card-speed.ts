/**
 * "How fast is this card?" The engine behind the card-speed tool.
 *
 * It writes one temporary file of random data (never compressible) to the free space of the card's games partition,
 * flushes it to the card, reads it back and compares every chunk with a hash. It also writes and deletes 100 small
 * files, the kind that game lists and saves are made of. Everything it creates is in one folder with a random,
 * clearly-ours name. Only names this run created are ever removed, and each name is saved on the computer before the
 * first byte is written, so an interrupted run can be cleaned up later by exact name.
 *
 * Read speed: the computer caches files it has just written, so a plain read would be far too fast. Node can ask the
 * system to skip the cache only through O_DIRECT. That works on Linux and on Windows (libuv maps it to
 * FILE_FLAG_NO_BUFFERING). It is not reachable on macOS, so there read speed is not reported. The read-back still
 * compares every byte there, but through the cache, and the result says so.
 *
 * The file system is injected (SpeedFiles), so tests can stand in a fake card. The real one is nodeSpeedFiles().
 * This module never sends a path to the window: the tool passes only names and numbers out.
 */
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, lstat, mkdir, open, readdir, readFile, rename, rmdir, statfs, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { Drive } from './types'

export const MB = 1024 * 1024
/** The test file size when the card has room for it. Well under FAT32's 4 GB file limit. */
export const TEST_BYTES = 256 * MB
/** Below this, the test would say very little, so it refuses. */
export const MIN_TEST_BYTES = 32 * MB
/** Always left free on the card, after the test file and the small files. */
export const RESERVE_BYTES = 64 * MB
export const CHUNK_BYTES = MB
export const SMALL_FILE_COUNT = 100
export const SMALL_FILE_BYTES = 4096

const FOLDER_PREFIX = 'rk3326-studio-speed-'
const FOLDER_RE = /^rk3326-studio-speed-[0-9a-f]{8}$/
const FILE_RE = /^rk3326-studio-speed-[0-9a-f]{8}-(large\.tmp|small-\d{3}\.tmp)$/
const PENDING_FILE = 'card-speed-pending.json'
const MAX_PENDING_BYTES = 256 * 1024
/** Direct reads need a buffer whose address is aligned. Node can't say where a buffer starts, so we search. */
const ALIGN_SEARCH = 4096
const ALIGN_STEP = 16

// ---- Names, sizes and refusals ----

/** The exact names of everything one run creates. Random, so they can't collide with anything the person has. */
export interface SpeedNames {
  folder: string
  large: string
  small: string[]
}

export function makeNames(random: (n: number) => Buffer = randomBytes): SpeedNames {
  const id = random(4).toString('hex')
  const folder = `${FOLDER_PREFIX}${id}`
  return {
    folder,
    large: `${folder}-large.tmp`,
    small: Array.from({ length: SMALL_FILE_COUNT }, (_, i) => `${folder}-small-${String(i).padStart(3, '0')}.tmp`)
  }
}

export type SizePlan = { ok: true; bytes: number } | { ok: false; reason: string }

/** The test file: 256 MB, or less on a fuller card, always whole megabytes, and always leaving 64 MB free. */
export function planTestSize(freeBytes: number): SizePlan {
  const spare = Math.floor(freeBytes) - RESERVE_BYTES
  const bytes = Math.min(TEST_BYTES, Math.floor(spare / MB) * MB)
  if (!(bytes >= MIN_TEST_BYTES)) {
    return { ok: false, reason: 'There is not enough free space on this card for a speed test. The test keeps 64 MB free.' }
  }
  return { ok: true, bytes }
}

/** True when the folder is, or is inside, one of the computer's own folders. Such a drive is not a card. */
export function isOnThisComputer(mount: string, computerFolders: string[]): boolean {
  const target = resolve(mount)
  return computerFolders.some((folder) => {
    const rel = relative(resolve(folder), target)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
}

// ---- The file system, injected so tests can run on a fake card ----

export interface SpeedWriter {
  write(data: Buffer): Promise<void>
  /** Flushes to the card. Counted in the write time. */
  datasync(): Promise<void>
  close(): Promise<void>
}

export interface SpeedReader {
  size(): Promise<number>
  /** Returns exactly `length` bytes, or fewer only at the end. The buffer is only valid until the next read. */
  read(position: number, length: number): Promise<Buffer>
  close(): Promise<void>
}

export type ReadMode = 'direct' | 'cached'

export interface SpeedFiles {
  /** True when this computer can ask for reads that skip the cache at all. False on macOS. */
  readonly canSkipCache: boolean
  freeBytes(mount: string): Promise<number>
  /** False when the card is locked or the system refuses writes. */
  writable(mount: string): Promise<boolean>
  /** True when something is at the mount point. */
  mounted(mount: string): Promise<boolean>
  /** Creates a folder. Fails when it already exists. */
  makeFolder(path: string): Promise<void>
  /** Creates a new file. Fails when it already exists. */
  create(path: string): Promise<SpeedWriter>
  /** Opens for reading. Skips the cache when it can; says so in `mode`. */
  openRead(path: string): Promise<{ reader: SpeedReader; mode: ReadMode }>
  /** Like lstat: a link is reported as a link, never followed. Null when nothing is there. */
  describe(path: string): Promise<{ kind: 'file' | 'folder' | 'link' | 'other'; size: number } | null>
  list(folder: string): Promise<string[]>
  remove(path: string): Promise<void>
  removeFolder(path: string): Promise<void>
}

export function nodeSpeedFiles(): SpeedFiles {
  // O_DIRECT is absent on macOS, and fcntl(F_NOCACHE) is not reachable from Node, so there reads are never trusted.
  const direct = process.platform !== 'darwin' ? (fsConstants as { O_DIRECT?: number }).O_DIRECT : undefined
  const writerFor = (handle: Awaited<ReturnType<typeof open>>): SpeedWriter => ({
    async write(data) {
      let offset = 0
      while (offset < data.length) {
        const { bytesWritten } = await handle.write(data, offset, data.length - offset)
        offset += bytesWritten
      }
    },
    datasync: () => handle.datasync(),
    close: () => handle.close()
  })
  const plainReader = (handle: Awaited<ReturnType<typeof open>>): SpeedReader => ({
    async size() {
      return (await handle.stat()).size
    },
    async read(position, length) {
      const buffer = Buffer.allocUnsafe(length)
      let got = 0
      while (got < length) {
        const { bytesRead } = await handle.read(buffer, got, length - got, position + got)
        if (bytesRead === 0) break
        got += bytesRead
      }
      return buffer.subarray(0, got)
    },
    close: () => handle.close()
  })
  /**
   * An O_DIRECT reader. Its buffer must start at an address the system accepts, and Node doesn't expose addresses,
   * so this tries offsets into a buffer until one read succeeds. A misaligned read fails with EINVAL, never with
   * wrong data. Returns null when no offset works, so the caller falls back to a cached read and says so.
   */
  const directReader = async (path: string): Promise<SpeedReader | null> => {
    if (direct === undefined) return null
    let handle: Awaited<ReturnType<typeof open>>
    try {
      handle = await open(path, fsConstants.O_RDONLY | direct)
    } catch (error) {
      if (codeOf(error) === 'EINVAL') return null
      throw error
    }
    const buffer = Buffer.allocUnsafeSlow(CHUNK_BYTES + ALIGN_SEARCH)
    let aligned = -1
    try {
      for (let offset = 0; offset < ALIGN_SEARCH && aligned < 0; offset += ALIGN_STEP) {
        try {
          const { bytesRead } = await handle.read(buffer, offset, ALIGN_STEP * 256, 0)
          if (bytesRead > 0) aligned = offset
        } catch (error) {
          if (codeOf(error) !== 'EINVAL') throw error
        }
      }
    } catch (error) {
      await handle.close().catch(() => undefined)
      throw error
    }
    if (aligned < 0) {
      await handle.close().catch(() => undefined)
      return null
    }
    return {
      async size() {
        return (await handle.stat()).size
      },
      async read(position, length) {
        let got = 0
        while (got < length) {
          const { bytesRead } = await handle.read(buffer, aligned + got, length - got, position + got)
          if (bytesRead === 0) break
          got += bytesRead
        }
        return buffer.subarray(aligned, aligned + got)
      },
      close: () => handle.close()
    }
  }
  return {
    canSkipCache: direct !== undefined,
    async freeBytes(mount) {
      const s = await statfs(mount)
      return Number(s.bavail) * Number(s.bsize)
    },
    async writable(mount) {
      return access(mount, fsConstants.W_OK).then(
        () => true,
        () => false
      )
    },
    async mounted(mount) {
      return (await describeNode(mount)) !== null
    },
    makeFolder: (path) => mkdir(path).then(() => undefined),
    async create(path) {
      return writerFor(await open(path, 'wx'))
    },
    async openRead(path) {
      const reader = await directReader(path)
      if (reader) return { reader, mode: 'direct' }
      return { reader: plainReader(await open(path, 'r')), mode: 'cached' }
    },
    describe: describeNode,
    list: (folder) => readdir(folder).catch(() => []),
    remove: (path) => unlink(path),
    removeFolder: (path) => rmdir(path)
  }
}

async function describeNode(path: string): Promise<{ kind: 'file' | 'folder' | 'link' | 'other'; size: number } | null> {
  try {
    const s = await lstat(path)
    return { kind: s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : s.isFile() ? 'file' : 'other', size: s.size }
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null
    throw error
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

// ---- Refusals: decided before anything is written ----

export type CardCheck = { ok: true; mount: string } | { ok: false; reason: string }

/**
 * Where the test file goes: the games partition, or on any other card, such as a new and empty one, the biggest
 * partition this computer has open. Null when none is open.
 */
export function testMount(drive: Drive): string | null {
  const games = gamesPartitions(drive)[0]?.mountPath
  if (games) return games
  const open = drive.partitions.filter((p) => p.mountPath)
  return open.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0]?.mountPath ?? null
}

/** Refuses a drive that fails checkDrive, the sample card, a folder on this computer, a card with no open partition, and a locked card. */
export async function checkCard(input: {
  drive: Drive
  computerFolders: string[]
  files: SpeedFiles
}): Promise<CardCheck> {
  const { drive, files } = input
  const safe = checkDrive(drive)
  if (!safe.ok) return { ok: false, reason: safe.reason }
  if (drive.id === 'sample') return { ok: false, reason: 'The sample card is not a real card, so it has no speed to test.' }
  const mount = testMount(drive)
  if (!mount) {
    return { ok: false, reason: 'No part of this card is open on this computer. On Windows, the card needs a drive letter.' }
  }
  if (isOnThisComputer(mount, input.computerFolders)) {
    return { ok: false, reason: 'This is a folder on this computer, not a card. Nothing was tested.' }
  }
  if (!(await files.writable(mount))) {
    return { ok: false, reason: 'This card is locked (read-only), so it cannot be tested. Nothing was changed.' }
  }
  return { ok: true, mount }
}

// ---- Pending runs: saved on the computer before the first write, so a leftover can be found by exact name ----

export interface PendingRun {
  /** The folder's name. Also the id the window uses. */
  id: string
  folder: string
  /** Every file name this run may have created, exactly. */
  names: string[]
  bytes: number
  startedAt: string
}

export interface PendingStore {
  load(): Promise<PendingRun[]>
  save(runs: PendingRun[]): Promise<void>
}

/** Keeps the list in one file in the vault folder on the computer. Written to a temporary file, then renamed. */
export function fileStore(directory: string): PendingStore {
  const file = join(directory, PENDING_FILE)
  return {
    async load() {
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return []
        throw error
      }
      if (text.length > MAX_PENDING_BYTES) return []
      return parsePending(text)
    },
    async save(runs) {
      await mkdir(directory, { recursive: true })
      const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(temp, JSON.stringify({ version: 1, runs }, null, 2), { flag: 'wx' })
      await rename(temp, file)
    }
  }
}

/** Reads the list. Anything that isn't exactly the shape we write is dropped, so a damaged file can't name other files. */
export function parsePending(text: string): PendingRun[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  const runs = (data as { runs?: unknown })?.runs
  if (!Array.isArray(runs)) return []
  const out: PendingRun[] = []
  for (const run of runs.slice(0, 1000)) {
    const r = run as Partial<PendingRun>
    if (typeof r.id !== 'string' || !FOLDER_RE.test(r.id) || r.folder !== r.id) continue
    if (!Array.isArray(r.names) || r.names.length > SMALL_FILE_COUNT + 1) continue
    if (!r.names.every((n) => typeof n === 'string' && FILE_RE.test(n))) continue
    if (typeof r.bytes !== 'number' || typeof r.startedAt !== 'string') continue
    out.push({ id: r.id, folder: r.folder, names: [...r.names], bytes: r.bytes, startedAt: r.startedAt })
  }
  return out
}

export function isSpeedId(id: unknown): id is string {
  return typeof id === 'string' && FOLDER_RE.test(id)
}

// ---- Leftovers ----

/** The saved runs whose folder is on this card's games part right now. */
export async function findLeftovers(runs: PendingRun[], mount: string, files: SpeedFiles): Promise<PendingRun[]> {
  const found: PendingRun[] = []
  for (const run of runs) {
    const entry = await files.describe(join(mount, run.folder)).catch(() => null)
    if (entry?.kind === 'folder') found.push(run)
  }
  return found
}

export interface LeftoverResult {
  removed: number
  /** Names left alone, because they are not plain files: each one named so the person can see it. */
  kept: string[]
  complete: boolean
}

/** Removes exactly the names saved for this run, and the folder only when it is then empty. Nothing else is touched. */
export async function removeLeftover(run: PendingRun, mount: string, files: SpeedFiles): Promise<LeftoverResult> {
  const folder = join(mount, run.folder)
  const result: LeftoverResult = { removed: 0, kept: [], complete: true }
  for (const name of run.names) {
    const path = join(folder, name)
    const entry = await files.describe(path).catch(() => undefined)
    if (entry === null) continue
    if (entry?.kind !== 'file') {
      result.kept.push(name)
      continue
    }
    try {
      await files.remove(path)
      result.removed += 1
    } catch {
      result.kept.push(name)
    }
  }
  if (result.kept.length === 0) {
    try {
      await files.removeFolder(folder)
    } catch {
      result.kept.push(run.folder)
    }
  }
  result.complete = result.kept.length === 0
  return result
}

// ---- The run ----

export interface SmallResult {
  files: number
  /** Time to create, write and flush every small file. */
  writeSeconds: number
  deleteSeconds: number
  deleted: number
}

export type StopReason = 'cancelled' | 'full' | 'read-only' | 'card-gone' | 'error'

export type SpeedOutcome =
  | {
      status: 'done'
      bytes: number
      writeMBps: number
      /** Null when this computer can't skip its cache, so the number would not be fair. */
      readMBps: number | null
      readMode: ReadMode
      small: SmallResult | null
      leftover: string[]
    }
  | {
      /** Read back different data. A failure, never a speed. */
      status: 'mismatch'
      reason: 'data' | 'size'
      firstBadAt: number
      badChunks: number
      chunks: number
      leftover: string[]
    }
  | { status: 'stopped'; reason: StopReason; phase: 'setup' | 'write' | 'read' | 'small'; leftover: string[] }

export interface RunInput {
  mount: string
  bytes: number
  files: SpeedFiles
  store: PendingStore
  signal: AbortSignal
  progress(done: number, total: number): void
  /** Injected for tests. Defaults to the real clock and random bytes. */
  now?: () => number
  random?: (n: number) => Buffer
  names?: SpeedNames
}

class Stopped extends Error {
  constructor(
    readonly reason: StopReason,
    readonly phase: 'setup' | 'write' | 'read' | 'small'
  ) {
    super(reason)
  }
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function mbps(bytes: number, ms: number): number {
  // Millions of bytes, as card makers print it.
  return bytes / 1e6 / Math.max(ms, 1) * 1000
}

/**
 * Writes, flushes, reads back and compares, then the small files, then removes everything this run made.
 * The pending entry is saved first and removed only when nothing is left behind. Never throws for card problems:
 * they come back as `stopped`.
 */
export async function runSpeedCheck(input: RunInput): Promise<SpeedOutcome> {
  const { mount, bytes, files, signal, progress } = input
  if (!(bytes > 0) || bytes % CHUNK_BYTES !== 0) throw new Error('The test size must be whole megabytes.')
  const now = input.now ?? (() => performance.now())
  const random = input.random ?? ((n: number) => randomBytes(n))
  const names = input.names ?? makeNames()
  const run: PendingRun = {
    id: names.folder,
    folder: names.folder,
    names: [names.large, ...names.small],
    bytes,
    startedAt: new Date().toISOString()
  }
  // Saved before anything is written. If this can't be saved, nothing is written at all.
  try {
    await addRun(input.store, run)
  } catch {
    return { status: 'stopped', reason: 'error', phase: 'setup', leftover: [] }
  }

  const folder = join(mount, names.folder)
  // Only what this run created is ever removed. A name is added here after its create call succeeded.
  const created: string[] = []
  let madeFolder = false
  let outcome: SpeedOutcome
  try {
    outcome = await measure()
  } catch (error) {
    const stopped = error instanceof Stopped ? error : await classify(error, signal, mount, files)
    outcome = { status: 'stopped', reason: stopped.reason, phase: stopped.phase, leftover: [] }
  }

  // Clean up in every case: done, cancelled, failed.
  const leftover: string[] = []
  for (const name of created.splice(0)) {
    const path = join(folder, name)
    try {
      const entry = await files.describe(path)
      if (entry === null) continue
      if (entry.kind !== 'file') {
        leftover.push(name)
        continue
      }
      await files.remove(path)
    } catch {
      leftover.push(name)
    }
  }
  if (madeFolder && leftover.length === 0) {
    try {
      await files.removeFolder(folder)
    } catch {
      leftover.push(names.folder)
    }
  }
  outcome.leftover = leftover
  if (leftover.length === 0) await removeRun(input.store, run.id).catch(() => undefined)
  return outcome

  async function measure(): Promise<SpeedOutcome> {
    const largePath = join(folder, names.large)
    try {
      await files.makeFolder(folder)
    } catch (error) {
      throw await stopFor(error, 'setup')
    }
    madeFolder = true

    // Write. The timer covers writing and the final flush, never the making of random data.
    const digests: string[] = []
    const chunks = bytes / CHUNK_BYTES
    let writeMs = 0
    let writer: Awaited<ReturnType<SpeedFiles['create']>>
    try {
      writer = await files.create(largePath)
    } catch (error) {
      throw await stopFor(error, 'setup')
    }
    created.push(names.large)
    try {
      for (let i = 0; i < chunks; i++) {
        throwIfAborted(signal)
        const data = random(CHUNK_BYTES)
        digests.push(sha256(data))
        const t0 = now()
        await writer.write(data)
        writeMs += now() - t0
        progress((i + 1) * CHUNK_BYTES, 2 * bytes)
      }
      const t1 = now()
      await writer.datasync()
      writeMs += now() - t1
    } catch (error) {
      await writer.close().catch(() => undefined)
      throw await stopFor(error, 'write')
    }
    try {
      await writer.close()
    } catch (error) {
      throw await stopFor(error, 'write')
    }

    // Read back. Every chunk is hashed and compared; a difference is a failure.
    const opened = await openFor(largePath)
    const { reader, mode } = opened
    let readMs = 0
    const bad: number[] = []
    let sizeMismatch = false
    try {
      const size = await reader.size()
      if (size !== bytes) sizeMismatch = true
      for (let i = 0; i < chunks && !sizeMismatch; i++) {
        throwIfAborted(signal)
        const position = i * CHUNK_BYTES
        const t0 = now()
        const got = await reader.read(position, CHUNK_BYTES)
        readMs += now() - t0
        if (got.length !== CHUNK_BYTES || sha256(got) !== digests[i]) bad.push(i)
        progress(bytes + (i + 1) * CHUNK_BYTES, 2 * bytes)
      }
    } catch (error) {
      await reader.close().catch(() => undefined)
      throw await stopFor(error, 'read')
    }
    await reader.close().catch(() => undefined)
    if (sizeMismatch) {
      return { status: 'mismatch', reason: 'size', firstBadAt: 0, badChunks: chunks, chunks, leftover: [] }
    }
    if (bad.length > 0) {
      return { status: 'mismatch', reason: 'data', firstBadAt: bad[0]! * CHUNK_BYTES, badChunks: bad.length, chunks, leftover: [] }
    }

    // Small files: the kind game lists and saves are made of. Left out when they can't be cleaned up safely.
    const small = await smallFiles()

    return {
      status: 'done',
      bytes,
      writeMBps: mbps(bytes, writeMs),
      readMBps: mode === 'direct' ? mbps(bytes, readMs) : null,
      readMode: mode,
      small,
      leftover: []
    }
  }

  async function openFor(path: string): Promise<{ reader: SpeedReader; mode: ReadMode }> {
    try {
      return await files.openRead(path)
    } catch (error) {
      throw await stopFor(error, 'read')
    }
  }

  async function smallFiles(): Promise<SmallResult | null> {
    let writeMs = 0
    let written = 0
    try {
      for (const name of names.small) {
        throwIfAborted(signal)
        const path = join(folder, name)
        const data = random(SMALL_FILE_BYTES)
        const t0 = now()
        const writer = await files.create(path)
        created.push(name)
        try {
          await writer.write(data)
          await writer.datasync()
        } finally {
          await writer.close()
        }
        writeMs += now() - t0
        written += 1
      }
    } catch (error) {
      if (error instanceof Stopped) throw error
      if (signal.aborted) throw new Stopped('cancelled', 'small')
      const stop = await stopFor(error, 'small')
      // Full or gone is a stop. Anything else: whatever was written is cleaned up, and the small test is left out.
      if (stop.reason !== 'error') throw stop
      return null
    }
    let deleted = 0
    const t1 = now()
    for (const name of names.small.slice(0, written)) {
      try {
        await files.remove(join(folder, name))
        deleted += 1
        const at = created.indexOf(name)
        if (at >= 0) created.splice(at, 1)
      } catch {
        // Left for the clean-up step, which names it.
      }
    }
    return { files: written, writeSeconds: writeMs / 1000, deleteSeconds: (now() - t1) / 1000, deleted }
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Stopped('cancelled', 'write')
}

/** Turns a file error into a reason. Never guesses "full" or "gone" without the error saying so. */
async function stopFor(error: unknown, phase: 'setup' | 'write' | 'read' | 'small'): Promise<Stopped> {
  if (error instanceof Stopped) return error
  const code = codeOf(error)
  if (code === 'ENOSPC' || code === 'EDQUOT') return new Stopped('full', phase)
  if (phase === 'setup' && (code === 'EROFS' || code === 'EACCES' || code === 'EPERM')) return new Stopped('read-only', phase)
  if (code === 'ENODEV' || code === 'ENXIO' || code === 'ENOTCONN') return new Stopped('card-gone', phase)
  return new Stopped('error', phase)
}

async function classify(error: unknown, signal: AbortSignal, mount: string, files: SpeedFiles): Promise<Stopped> {
  if (signal.aborted) return new Stopped('cancelled', 'write')
  const code = codeOf(error)
  const gone = !(await files.mounted(mount).catch(() => false))
  if (gone && code !== 'ENOSPC' && code !== 'EDQUOT') return new Stopped('card-gone', 'write')
  return stopFor(error, 'write')
}

async function addRun(store: PendingStore, run: PendingRun): Promise<void> {
  const runs = (await store.load()).filter((r) => r.id !== run.id)
  await store.save([...runs, run])
}

async function removeRun(store: PendingStore, id: string): Promise<void> {
  const runs = await store.load()
  await store.save(runs.filter((r) => r.id !== id))
}

// ---- Plain words for the screen ----

export function formatMB(bytes: number): string {
  return `${Math.round(bytes / MB).toLocaleString('en-US')} MB`
}

/** Speed in plain words. Rounded so that a number is never shown to more precision than the test has. */
export function formatSpeed(mbPerSecond: number): string {
  return mbPerSecond >= 100 ? `${Math.round(mbPerSecond)} MB per second` : `${mbPerSecond.toFixed(1)} MB per second`
}

/** Makes preview tokens for the window: the window sends back a token it was given, never a size or a path. */
export interface PreviewTokens {
  issue(bytes: number): string
  /** The size the preview was made for, or null when the token is unknown, used, or too old. Uses the token up. */
  take(token: unknown): number | null
}

export function previewTokens(now: () => number = () => Date.now(), lifetimeMs = 10 * 60 * 1000): PreviewTokens {
  const tokens = new Map<string, { bytes: number; at: number }>()
  return {
    issue(bytes) {
      const token = randomBytes(16).toString('hex')
      tokens.set(token, { bytes, at: now() })
      if (tokens.size > 20) tokens.delete(tokens.keys().next().value!)
      return token
    },
    take(token) {
      if (typeof token !== 'string') return null
      const found = tokens.get(token)
      tokens.delete(token)
      if (!found || now() - found.at > lifetimeMs) return null
      return found.bytes
    }
  }
}

