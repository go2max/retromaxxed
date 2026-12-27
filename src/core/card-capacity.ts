/**
 * "Is this card's size real?" The engine behind the card-capacity tool.
 *
 * It fills the free space of the card's roomiest partition with its own files, then reads every byte back.
 * Nothing is erased or formatted, and only this run's folder is touched. The content of each byte depends on a random
 * per-run seed and on its absolute position, so a card that wraps around, returns zeros past its real size, or
 * swaps blocks shows up as bad data.
 *
 * The file system is injected (CardFiles), so tests can stand in a fake card. The real one is nodeCardFiles().
 * Reading back is only trusted after the card has been taken out and put back in: the app asks the person to do that
 * between writing and reading. See the tool's screen for the wording.
 */
import { createCipheriv, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { checkDrive } from './safety'
import type { Drive } from './types'

/** FAT32 cannot hold a file of 4 GB or more. Files stay well under that. */
export const FILE_BYTES = 1024 ** 3
/** Left free on the card, so the file system always has room for its own records. */
export const RESERVE_BYTES = 16 * 1024 ** 2
/** Bad data is reported in blocks this size. */
export const BLOCK_BYTES = 4096
/** Each file starts with a short text header that says whose file it is. */
export const HEADER_BYTES = 512
const CHUNK_BYTES = 4 * 1024 ** 2
const PROBE_BYTES = 16 * 1024 ** 2
const MIN_TEST_BYTES = 1024 ** 2
const MAGIC = 'RK3326 Studio card capacity test, version 1'
const FOLDER_PREFIX = 'rk3326-capacity-test-'
const PROBE_PREFIX = 'rk3326-capacity-probe-'
/** A damaged region smaller than this share of the card is treated as damage, not as a size limit. */
const MIN_REGION_SHARE = 0.01

// ---- The file system, injected so tests can run on a fake card ----

export interface CardWriter {
  write(data: Buffer): Promise<void>
  sync(): Promise<void>
  close(): Promise<void>
}

export interface CardReader {
  size(): Promise<number>
  /** Returns up to `length` bytes. Fewer only at the end of the file. */
  read(position: number, length: number): Promise<Buffer>
  close(): Promise<void>
}

/** What is at a path, without following links. */
export interface CardEntry {
  kind: 'file' | 'folder' | 'link' | 'other'
  size: number
}

export interface CardFiles {
  /** Bytes free for an ordinary user on the partition mounted at `mount`. */
  freeBytes(mount: string): Promise<number>
  /** Names at the top of a folder. Empty when the folder can't be read. */
  list(folder: string): Promise<string[]>
  /** Creates a folder. Fails if it already exists. */
  makeFolder(folder: string): Promise<void>
  /** Creates a new file. Fails if it already exists. */
  create(path: string): Promise<CardWriter>
  /** Opens an existing file for reading. Fails if it is missing. */
  open(path: string): Promise<CardReader>
  exists(path: string): Promise<boolean>
  /** Like lstat: a link is reported as a link, never followed. Null when nothing is there. */
  describe(path: string): Promise<CardEntry | null>
  remove(path: string): Promise<void>
  removeFolder(path: string): Promise<void>
}

/** Where the run's state is kept on the computer. Never on the card. */
export interface RunStore {
  load(): Promise<RunState | null>
  save(state: RunState | null): Promise<void>
}

// ---- Plans and state ----

export interface RunFile {
  name: string
  /** Position of the file's first byte in the test's stream of bytes. */
  start: number
  size: number
}

export interface Plan {
  runId: string
  seedHex: string
  folderName: string
  files: RunFile[]
  totalBytes: number
}

export interface RunState extends Plan {
  driveId: string
  driveSize: number | null
  /** writing: files are being written. waiting: all written, card to be taken out. reading: being read back.
   *  leftover: stopped before the end, so files may remain. */
  phase: 'writing' | 'waiting' | 'reading' | 'leftover'
  /** The computer's folder where the test folder was made. Only a hint: reads look again. */
  mountHint: string
  startedAt: string
}

export type PlanResult = { ok: true; plan: Plan } | { ok: false; reason: string }

/** Splits the test's bytes into files of at most `fileBytes`, all about the same size. */
export function planRun(
  freeBytes: number,
  options: { reserveBytes?: number; fileBytes?: number; runId?: string; seed?: Buffer; folderName?: string } = {}
): PlanResult {
  const total = Math.floor(freeBytes) - (options.reserveBytes ?? RESERVE_BYTES)
  if (!(total >= MIN_TEST_BYTES)) return { ok: false, reason: 'There is not enough free space on the card for a test.' }
  const fileBytes = options.fileBytes ?? FILE_BYTES
  const count = Math.ceil(total / fileBytes)
  const base = Math.floor(total / count)
  const files: RunFile[] = []
  let start = 0
  for (let i = 0; i < count; i++) {
    const size = i === count - 1 ? total - start : base
    files.push({ name: `part-${String(i + 1).padStart(4, '0')}.bin`, start, size })
    start += size
  }
  const seed = options.seed ?? randomBytes(32)
  return {
    ok: true,
    plan: {
      runId: options.runId ?? randomBytes(16).toString('hex'),
      seedHex: seed.toString('hex'),
      folderName: options.folderName ?? FOLDER_PREFIX + randomBytes(4).toString('hex'),
      files,
      totalBytes: total
    }
  }
}

// ---- Content: a function of the seed and the absolute position only ----

/** Keystream for the bytes at [offset, offset+length). Same seed and offset always give the same bytes. */
export function patternBytes(seed: Buffer, offset: number, length: number): Buffer {
  const first = Math.floor(offset / 16)
  const skip = offset - first * 16
  const iv = Buffer.alloc(16)
  iv.writeBigUInt64BE(BigInt(first), 8)
  const cipher = createCipheriv('aes-256-ctr', seed, iv)
  const stream = Buffer.concat([cipher.update(Buffer.alloc(skip + length)), cipher.final()])
  return stream.subarray(skip)
}

function headerFor(runId: string, file: RunFile): Buffer {
  const out = Buffer.alloc(HEADER_BYTES)
  out.write(`${MAGIC}\nrun ${runId}\nfile ${file.name}\nstart ${file.start}\nsize ${file.size}\n`.slice(0, HEADER_BYTES), 'latin1')
  return out
}

/** The bytes a file must hold at [pos, pos+length): its header, then the pattern for each absolute position. */
function expectedBytes(seed: Buffer, runId: string, file: RunFile, pos: number, length: number): Buffer {
  const out = Buffer.alloc(length)
  if (pos < HEADER_BYTES) headerFor(runId, file).copy(out, 0, pos, Math.min(pos + length, HEADER_BYTES))
  const dataFrom = Math.max(pos, HEADER_BYTES)
  if (dataFrom < pos + length) patternBytes(seed, file.start + dataFrom, pos + length - dataFrom).copy(out, dataFrom - pos)
  return out
}

// ---- Errors ----

export type StopReason =
  | 'cancelled'
  | 'card-removed'
  | 'write-error'
  | 'ran-out-of-space'
  | 'read-errors'
  | 'missing-files'

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function classify(error: unknown, when: 'write' | 'read'): StopReason {
  const code = codeOf(error)
  if (when === 'write') {
    if (code === 'ENOSPC' || code === 'EDQUOT') return 'ran-out-of-space'
    if (code === 'ENODEV' || code === 'ENXIO' || code === 'ENOENT') return 'card-removed'
    return 'write-error'
  }
  if (code === 'ENODEV' || code === 'ENXIO') return 'card-removed'
  if (code === 'ENOENT') return 'missing-files'
  return 'read-errors'
}

// ---- Writing ----

export type WriteOutcome = { status: 'written'; bytes: number } | { status: 'not-finished'; reason: StopReason; atBytes: number }

export async function writeRun(input: {
  state: RunState
  mount: string
  files: CardFiles
  store: RunStore
  signal: AbortSignal
  progress(done: number, total: number): void
}): Promise<WriteOutcome> {
  const { state, files, signal } = input
  const seed = Buffer.from(state.seedHex, 'hex')
  const folder = join(input.mount, state.folderName)
  let written = 0
  let writer: CardWriter | null = null
  try {
    await files.makeFolder(folder)
    for (const file of state.files) {
      writer = await files.create(join(folder, file.name))
      for (let pos = 0; pos < file.size; pos += CHUNK_BYTES) {
        if (signal.aborted) return { status: 'not-finished', reason: 'cancelled', atBytes: written }
        const length = Math.min(CHUNK_BYTES, file.size - pos)
        await writer.write(expectedBytes(seed, state.runId, file, pos, length))
        written += length
        input.progress(written, state.totalBytes)
      }
      await writer.sync()
      await writer.close()
      writer = null
    }
  } catch (error) {
    const reason = signal.aborted ? 'cancelled' : classify(error, 'write')
    return { status: 'not-finished', reason, atBytes: written }
  } finally {
    if (writer) await writer.close().catch(() => undefined)
  }
  await input.store.save({ ...state, phase: 'waiting' })
  return { status: 'written', bytes: written }
}

// ---- Reading back ----

export interface Judgement {
  kind: 'pass' | 'cut-off' | 'wrap' | 'damaged' | 'read-errors'
  totalBytes: number
  /** Bytes that read back correctly and are believed to be real. Null when the damage doesn't show a size. */
  realBytes: number | null
  firstBad: number | null
  /** End of the last bad region. */
  lastBadEnd: number | null
  badBytes: number
  badBlocks: number
  /** Where the card first failed with a read error, or null. */
  readErrorFrom: number | null
}

export type VerifyOutcome = { status: 'finished'; judgement: Judgement } | { status: 'not-finished'; reason: StopReason; atBytes: number }

interface Stats {
  badBytes: number
  badBlocks: number
  firstBad: number | null
  lastBadEnd: number | null
  readErrorFrom: number | null
}

/** Chunks in a row that may fail with a read error before the read stops. */
const MAX_FAILED_CHUNKS = 16

function emptyStats(): Stats {
  return { badBytes: 0, badBlocks: 0, firstBad: null, lastBadEnd: null, readErrorFrom: null }
}

function recordBad(stats: Stats, start: number, length: number): void {
  stats.badBytes += length
  stats.badBlocks += 1
  stats.firstBad = stats.firstBad === null ? start : Math.min(stats.firstBad, start)
  stats.lastBadEnd = stats.lastBadEnd === null ? start + length : Math.max(stats.lastBadEnd, start + length)
}

/** Decides what the bad regions mean. Only a damaged tail or a damaged start that is clean after it is called a size. */
export function judge(stats: Stats, totalBytes: number): Judgement {
  const base = {
    totalBytes,
    badBytes: stats.badBytes,
    badBlocks: stats.badBlocks,
    firstBad: stats.firstBad,
    lastBadEnd: stats.lastBadEnd,
    readErrorFrom: stats.readErrorFrom
  }
  // The read went on past the errors, so they don't show where the real size ends.
  if (stats.readErrorFrom !== null) return { ...base, kind: 'read-errors', realBytes: null }
  if (stats.badBlocks === 0 || stats.firstBad === null || stats.lastBadEnd === null) {
    return { ...base, kind: 'pass', realBytes: totalBytes }
  }
  const first = stats.firstBad
  const end = stats.lastBadEnd
  const minRegion = Math.max(BLOCK_BYTES, totalBytes * MIN_REGION_SHARE)
  // Zeros or nothing past a limit: everything from `first` to the end is bad, and everything before it is fine.
  if (end >= totalBytes && stats.badBytes === totalBytes - first && totalBytes - first >= minRegion) {
    return { ...base, kind: 'cut-off', realBytes: first }
  }
  // Wrap-around: the start of the card holds data written later, and only the last part reads back correctly.
  if (first === 0 && stats.badBytes === end && totalBytes - end >= minRegion) {
    return { ...base, kind: 'wrap', realBytes: totalBytes - end }
  }
  return { ...base, kind: 'damaged', realBytes: null }
}

function compareBlocks(got: Buffer, want: Buffer, globalStart: number, stats: Stats): void {
  for (let off = 0; off < want.length; off += BLOCK_BYTES) {
    const end = Math.min(off + BLOCK_BYTES, want.length)
    const piece = got.subarray(off, Math.min(end, got.length))
    if (piece.length !== end - off || !piece.equals(want.subarray(off, end))) recordBad(stats, globalStart + off, end - off)
  }
}

/** The run's folder on one of the card's partitions, found by its random name. Never by the drive's ID, which can change. */
export async function locateFolder(folderName: string, mounts: string[], files: CardFiles): Promise<string | null> {
  for (const mount of mounts) {
    const folder = join(mount, folderName)
    const entry = await files.describe(folder).catch(() => null)
    if (entry?.kind === 'folder') return folder
  }
  return null
}

export async function verifyRun(input: {
  state: RunState
  mounts: string[]
  files: CardFiles
  signal: AbortSignal
  progress(done: number, total: number): void
}): Promise<VerifyOutcome> {
  const { state, files, signal } = input
  const seed = Buffer.from(state.seedHex, 'hex')
  const folder = await locateFolder(state.folderName, input.mounts, files)
  if (!folder) return { status: 'not-finished', reason: 'missing-files', atBytes: 0 }
  const stats = emptyStats()
  let done = 0
  let failedInRow = 0
  let failingFrom = 0
  try {
    for (const file of state.files) {
      const reader = await files.open(join(folder, file.name))
      try {
        if ((await reader.size()) !== file.size) return { status: 'not-finished', reason: 'missing-files', atBytes: done }
        for (let pos = 0; pos < file.size; pos += CHUNK_BYTES) {
          if (signal.aborted) return { status: 'not-finished', reason: 'cancelled', atBytes: done }
          const length = Math.min(CHUNK_BYTES, file.size - pos)
          const start = file.start + pos
          let got: Buffer
          try {
            got = await reader.read(pos, length)
          } catch (error) {
            if (signal.aborted) return { status: 'not-finished', reason: 'cancelled', atBytes: done }
            const reason = classify(error, 'read')
            if (reason !== 'read-errors') return { status: 'not-finished', reason, atBytes: done }
            // A read error: this chunk is bad. Go on, and stop only after too many in a row.
            stats.readErrorFrom ??= start
            recordBad(stats, start, length)
            if (failedInRow === 0) failingFrom = start
            failedInRow += 1
            // Some systems report a card that was pulled out as an ordinary read error, so look for the folder.
            if ((await files.describe(folder).catch(() => null)) === null) {
              return { status: 'not-finished', reason: 'card-removed', atBytes: done }
            }
            if (failedInRow >= MAX_FAILED_CHUNKS) return { status: 'not-finished', reason: 'read-errors', atBytes: failingFrom }
            done += length
            input.progress(done, state.totalBytes)
            continue
          }
          failedInRow = 0
          compareBlocks(got, expectedBytes(seed, state.runId, file, pos, length), start, stats)
          done += length
          input.progress(done, state.totalBytes)
        }
      } finally {
        await reader.close().catch(() => undefined)
      }
    }
  } catch (error) {
    const reason = signal.aborted ? 'cancelled' : classify(error, 'read')
    return { status: 'not-finished', reason, atBytes: done }
  }
  return { status: 'finished', judgement: judge(stats, state.totalBytes) }
}

// ---- Clean-up: only this run's files ----

export interface CleanupResult {
  /** False when the run's folder is not on any of the card's partitions. */
  found: boolean
  removed: number
  /** Names left alone, each named so the person can see it. */
  kept: string[]
  complete: boolean
}

/**
 * Removes this run's files from its own folder. A file is this run's when its name is one of the planned names and it
 * is a plain file no larger than planned (a file cut short still counts). Links, other folders and anything else are
 * kept and named. The folder itself is removed only when it is empty. Nothing outside the folder is touched.
 */
export async function cleanupRun(input: { state: RunState; mounts: string[]; files: CardFiles }): Promise<CleanupResult> {
  const { state, files } = input
  const result: CleanupResult = { found: false, removed: 0, kept: [], complete: true }
  const folder = await locateFolder(state.folderName, input.mounts, files)
  if (!folder) return result
  result.found = true
  const planned = new Map(state.files.map((f) => [f.name, f.size]))
  for (const name of await files.list(folder)) {
    const path = join(folder, name)
    const size = planned.get(name)
    const entry = size === undefined ? null : await files.describe(path).catch(() => null)
    if (size === undefined || entry?.kind !== 'file' || entry.size > size) {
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
  result.complete = result.kept.length === 0
  if (result.complete && (await files.list(folder)).length === 0) await files.removeFolder(folder).catch(() => undefined)
  return result
}

// ---- Speed and the preview ----

/** Writes and deletes a small probe file in the folder, and returns the speed in bytes per second. */
export async function measureSpeed(files: CardFiles, folder: string, signal: AbortSignal): Promise<number> {
  const path = join(folder, `${PROBE_PREFIX}${randomBytes(4).toString('hex')}.bin`)
  const data = randomBytes(CHUNK_BYTES)
  const writer = await files.create(path)
  const started = Date.now()
  try {
    for (let written = 0; written < PROBE_BYTES; written += CHUNK_BYTES) {
      if (signal.aborted) throw new Error('cancelled')
      await writer.write(data)
    }
    await writer.sync()
    await writer.close()
  } catch (error) {
    await writer.close().catch(() => undefined)
    throw error
  } finally {
    await files.remove(path).catch(() => undefined)
  }
  const seconds = Math.max((Date.now() - started) / 1000, 0.001)
  return PROBE_BYTES / seconds
}

/**
 * True when the drive is the app's sample card or a mounted folder inside one of the computer's own folders.
 * Such a drive is not a card: a test there would fill the computer's own disk.
 */
export function isOnThisComputer(drive: Drive, computerFolders: string[]): boolean {
  if (drive.id === 'sample') return true
  const own = computerFolders.map((folder) => resolve(folder))
  return drive.partitions.some((partition) => {
    if (!partition.mountPath) return false
    const mount = resolve(partition.mountPath)
    return own.some((folder) => {
      const rel = relative(folder, mount)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })
  })
}

export type PreviewResult =
  | {
      status: 'ready'
      /** Kept on the computer; the window never sees it. */
      mount: string
      freeBytes: number
      testBytes: number
      fileCount: number
      /** Entries already at the top of the partition. They are not tested or changed. */
      existingEntries: number
      bytesPerSecond: number
      seconds: number
    }
  | { status: 'refused'; reason: string }

/** The partition with the most free space, or a refusal. Writes only a probe file, which it removes. */
export async function previewCard(
  drive: Drive,
  files: CardFiles,
  options: { forbiddenFolders: string[]; signal: AbortSignal }
): Promise<PreviewResult> {
  const safe = checkDrive(drive)
  if (!safe.ok) return { status: 'refused', reason: safe.reason }
  const forbidden = new Set(options.forbiddenFolders.map((f) => resolve(f)))
  let best: { mount: string; free: number } | null = null
  for (const partition of drive.partitions) {
    const mount = partition.mountPath
    if (!mount || forbidden.has(resolve(mount))) continue
    const free = await files.freeBytes(mount)
    if (!best || free > best.free) best = { mount, free }
  }
  if (!best) {
    return {
      status: 'refused',
      reason: 'No part of this card is open on this computer. On Windows, the card needs a drive letter.'
    }
  }
  const plan = planRun(best.free)
  if (!plan.ok) return { status: 'refused', reason: plan.reason }
  const existing = await files.list(best.mount)
  const bytesPerSecond = await measureSpeed(files, best.mount, options.signal)
  // Writing and reading back take about the same time each.
  const seconds = (plan.plan.totalBytes / bytesPerSecond) * 2
  return {
    status: 'ready',
    mount: best.mount,
    freeBytes: best.free,
    testBytes: plan.plan.totalBytes,
    fileCount: plan.plan.files.length,
    existingEntries: existing.length,
    bytesPerSecond,
    seconds
  }
}

// ---- Plain words for the screen ----

export function gigabytes(bytes: number): string {
  return (bytes / 1e9).toFixed(1)
}

export function formatDuration(seconds: number): string {
  if (seconds < 90) return 'about a minute'
  const minutes = Math.round(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `about ${minutes} minutes`
  return rest === 0 ? `about ${hours} hours` : `about ${hours} hours ${rest} minutes`
}

const REASON_TEXT: Record<StopReason, string> = {
  cancelled: 'You stopped the test.',
  'card-removed': 'The card was taken out, or stopped answering.',
  'write-error': 'The card gave a write error.',
  'ran-out-of-space': 'The card stopped accepting data before the computer said it was full.',
  'read-errors': 'The card kept failing to read.',
  'missing-files': 'Some of the test files are missing, or changed size.'
}

/** One plain sentence and the next step, for a run that did not reach the end. Never a pass. */
export function describeNotFinished(reason: StopReason, atBytes: number, during: 'write' | 'read'): { heading: string; lines: string[] } {
  if (reason === 'missing-files') {
    return {
      heading: 'The test files were written, but they are gone or changed after the card was put back in.',
      lines: [
        "That is a strong warning sign. Don't trust this card with your games until it passes.",
        'First check that this is the same card, in the same reader, as before the test.'
      ]
    }
  }
  if (reason === 'read-errors') {
    return {
      heading: `The card couldn't be read from about ${gigabytes(atBytes)} GB onward.`,
      lines: ['The test stopped there, because the card kept failing to read.', 'Try another card reader before blaming the card, then read the files again.']
    }
  }
  const next =
    during === 'read'
      ? 'The test files are still on the card. Put the card in and read them back again, or remove them.'
      : 'A test that stops while writing has to start again. Remove the test files first.'
  return {
    heading: 'Not finished. Nothing is claimed about this card.',
    lines: [
      `${REASON_TEXT[reason]} It stopped at about ${gigabytes(atBytes)} GB.`,
      ...(reason === 'cancelled' ? [] : ['Try another card reader before blaming the card.']),
      next
    ]
  }
}

/** The result in plain words. */
export function describeJudgement(j: Judgement): { heading: string; lines: string[] } {
  const note = 'Files already on the card were not tested. On a counterfeit card, filling the free space can overwrite them.'
  const real = j.realBytes ?? 0
  switch (j.kind) {
    case 'pass':
      return {
        heading: `All ${gigabytes(j.totalBytes)} GB written was read back correctly.`,
        lines: ['The test used the free space on the card, less 16 MB.', 'Files already on the card were not tested.']
      }
    case 'cut-off':
      return {
        heading: `Only about ${gigabytes(real)} GB is real.`,
        lines: [
          `Data from byte ${(j.firstBad ?? 0).toLocaleString('en-US')} onward did not read back, but the card reports ${gigabytes(j.totalBytes)} GB free.`,
          'A card like this is often counterfeit. Try another card reader before blaming the card.',
          note
        ]
      }
    case 'wrap':
      return {
        heading: `Only about ${gigabytes(real)} GB is real.`,
        lines: [
          `The start of the card gave back data written later, so the card seems to wrap around. The last ${gigabytes(real)} GB read back correctly.`,
          'Try another card reader before blaming the card.',
          note
        ]
      }
    case 'read-errors':
      return {
        heading: `Parts of the card couldn't be read, the first at about ${gigabytes(j.readErrorFrom ?? 0)} GB.`,
        lines: [`About ${gigabytes(j.badBytes)} GB of ${gigabytes(j.totalBytes)} GB was unreadable or wrong. The rest read back correctly.`, 'Try another card reader before blaming the card.', note]
      }
    case 'damaged': {
      const share = j.totalBytes > 0 ? j.badBytes / j.totalBytes : 0
      const firstLine = `First bad position: byte ${(j.firstBad ?? 0).toLocaleString('en-US')}.`
      if (share > 0.01) {
        return {
          heading: `About ${Math.round(share * 100)}% of the card (${gigabytes(j.badBytes)} GB) did not read back correctly.`,
          lines: [firstLine, 'That is typical of a card smaller than it claims. Try another card reader before blaming the card.', note]
        }
      }
      return {
        heading: 'A few blocks did not read back correctly.',
        lines: [
          `${firstLine} ${j.badBlocks.toLocaleString('en-US')} blocks of ${BLOCK_BYTES} bytes did not match.`,
          'A few bad blocks can come from a faulty card or reader. Try another reader, then run the test again.',
          note
        ]
      }
    }
  }
}

// ---- The real file system ----

export function nodeCardFiles(): CardFiles {
  const writerFor = (handle: Awaited<ReturnType<typeof open>>): CardWriter => ({
    async write(data) {
      let offset = 0
      while (offset < data.length) {
        const { bytesWritten } = await handle.write(data, offset, data.length - offset)
        offset += bytesWritten
      }
    },
    sync: () => handle.datasync(),
    close: () => handle.close()
  })
  const readerFor = (handle: Awaited<ReturnType<typeof open>>): CardReader => ({
    async size() {
      return (await handle.stat()).size
    },
    async read(position, length) {
      const buffer = Buffer.alloc(length)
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
  return {
    async freeBytes(mount) {
      const s = await statfs(mount)
      return Number(s.bavail) * Number(s.bsize)
    },
    async list(folder) {
      return readdir(folder).catch(() => [])
    },
    makeFolder: (folder) => mkdir(folder).then(() => undefined),
    async create(path) {
      return writerFor(await open(path, 'wx'))
    },
    async open(path) {
      return readerFor(await open(path, 'r'))
    },
    async exists(path) {
      try {
        await stat(path)
        return true
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return false
        throw error
      }
    },
    async describe(path) {
      try {
        const s = await lstat(path)
        return { kind: s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : s.isFile() ? 'file' : 'other', size: s.size }
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return null
        throw error
      }
    },
    remove: (path) => unlink(path),
    removeFolder: (path) => rmdir(path)
  }
}

/** Keeps the run's state in a file on the computer. Written to a temporary file first, then renamed. */
export function fileRunStore(directory: string): RunStore {
  const file = join(directory, 'run.json')
  return {
    async load() {
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return null
        throw error
      }
      return JSON.parse(text) as RunState
    },
    async save(state) {
      if (!state) {
        await rm(file, { force: true })
        return
      }
      await mkdir(directory, { recursive: true })
      const temporary = `${file}.tmp`
      await writeFile(temporary, JSON.stringify(state, null, 2))
      await rename(temporary, file)
    }
  }
}
