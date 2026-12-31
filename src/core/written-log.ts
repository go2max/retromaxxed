/**
 * "What was written last" (issue #356). After each card action the app keeps, on this computer and not on the
 * card, a list of the files it wrote and proved: card-relative name, partition, size and SHA-256. "Check again"
 * later reads the card and says what matches, what differs and what is missing.
 *
 * Which card: the log is named by the sizes of the card's partitions, not by the drive's id, reader name or label
 * (those change between computers and readers). Two cards with the same partition sizes share one log, and the
 * check says so when it can't tell them apart.
 *
 * The list keeps the newest entry for each file, up to MAX_FILES. It is written with the same proof as every other
 * write (verified-write.ts). A damaged list is set aside and reported, never trusted.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import type { Drive, Partition } from './types'
import { hashFileStreamed, takeWrittenNotesWhere, writeVerified, type WrittenNote } from './verified-write'

export const MAX_FILES = 5000
const FORMAT = 1

export interface LoggedFile {
  /** The partition's label as the card names it (realLabel when shown under another name), or '' when none. */
  partition: string
  /** Card-relative name, with "/" between folders. */
  name: string
  bytes: number
  sha256: string
  /** ISO time of the write. */
  when: string
}

export interface WrittenLog {
  format: typeof FORMAT
  card: string
  files: LoggedFile[]
}

export type CheckStatus = 'same' | 'different' | 'missing' | 'unreadable' | 'partition-missing'

export interface CheckLine {
  partition: string
  name: string
  status: CheckStatus
  /** Size and SHA-256 the card gave, when it could read the file. */
  bytes: number | null
  sha256: string | null
}

export interface CheckAgainResult {
  /** The log's card key, or null when there is no log yet. */
  card: string | null
  logged: number
  same: number
  lines: CheckLine[]
  /** Set when the log exists but could not be read. Nothing is then said about the card. */
  logDamaged: boolean
}

/** Partition sizes name the card. Returns null when the drive has no partition sizes to go on. */
export function cardKeyOf(drive: Drive): string | null {
  const sizes = drive.partitions.map((p) => p.size)
  if (sizes.length === 0 || sizes.some((s) => s === null)) return null
  const text = [...sizes].sort((a, b) => (a ?? 0) - (b ?? 0)).join(',')
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function partitionName(partition: Partition): string {
  return partition.realLabel ?? partition.label ?? ''
}

/** Finds the card's partition that a note's absolute path lies under. Longest mount path wins. */
export function partitionFor(drive: Drive, path: string): { partition: Partition; name: string } | null {
  let best: { partition: Partition; name: string; length: number } | null = null
  for (const partition of drive.partitions) {
    const mount = partition.mountPath?.replace(/[\\/]+$/, '')
    if (!mount) continue
    if (path.length <= mount.length + 1) continue
    if (!path.startsWith(mount) || !/[\\/]/.test(path.charAt(mount.length))) continue
    if (best === null || mount.length > best.length) {
      best = { partition, name: path.slice(mount.length + 1).replace(/\\/g, '/'), length: mount.length }
    }
  }
  return best ? { partition: best.partition, name: best.name } : null
}

function logPath(folder: string, card: string): string {
  return `${folder}/written-${card}.json`
}

async function readLog(path: string): Promise<{ log: WrittenLog | null; damaged: boolean }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { log: null, damaged: false }
    return { log: null, damaged: true }
  }
  try {
    const parsed = JSON.parse(text) as Partial<WrittenLog>
    if (parsed.format !== FORMAT || !Array.isArray(parsed.files) || typeof parsed.card !== 'string') return { log: null, damaged: true }
    return { log: parsed as WrittenLog, damaged: false }
  } catch {
    return { log: null, damaged: true }
  }
}

/**
 * Adds the notes this process made for this card to its log. Notes for other paths are kept for later. Returns how
 * many files were added. Never throws: a log problem must not change the result the person sees.
 */
export async function flushWrittenLog(drive: Drive, folder: string): Promise<number> {
  const card = cardKeyOf(drive)
  // Only this card's notes are taken. Another card's notes stay in the queue for that card's own flush.
  const notes = takeWrittenNotesWhere((path) => partitionFor(drive, path) !== null)
  if (card === null || notes.length === 0) return 0
  const mine: Array<{ note: WrittenNote; where: { partition: Partition; name: string } }> = []
  for (const note of notes) {
    const where = partitionFor(drive, note.path)
    if (where) mine.push({ note, where })
  }
  if (mine.length === 0) return 0
  const path = logPath(folder, card)
  // Two cards with the same partition sizes share one log file: its writes run one after another, never at once.
  const turn = logQueue.get(path) ?? Promise.resolve()
  const done = turn.then(() => writeLogFile(path, card, mine))
  logQueue.set(path, done.catch(() => undefined))
  return done
}

/** The last write queued for each log file. */
const logQueue = new Map<string, Promise<unknown>>()

async function writeLogFile(path: string, card: string, mine: Array<{ note: WrittenNote; where: { partition: Partition; name: string } }>): Promise<number> {
  try {
    const { log, damaged } = await readLog(path)
    // A damaged log is not merged into: the new notes start a fresh list (the old file is replaced after the proof).
    const base = log && !damaged ? log.files : []
    const when = new Date().toISOString()
    const byKey = new Map<string, LoggedFile>()
    for (const f of base) byKey.set(`${f.partition}\u0000${f.name}`, f)
    for (const { note, where } of mine) {
      const entry: LoggedFile = { partition: partitionName(where.partition), name: where.name, bytes: note.bytes, sha256: note.sha256, when }
      byKey.delete(`${entry.partition}\u0000${entry.name}`)
      byKey.set(`${entry.partition}\u0000${entry.name}`, entry)
    }
    const files = [...byKey.values()].slice(-MAX_FILES)
    const out: WrittenLog = { format: FORMAT, card, files }
    // The first write on a computer has no folder yet: make it, or the log is never kept.
    await mkdir(path.replace(/[\\/][^\\/]*$/, ''), { recursive: true })
    await writeVerified({ path, data: Buffer.from(JSON.stringify(out, null, 2) + '\n', 'utf8'), overwrite: true })
    return mine.length
  } catch (error) {
    // Not shown on the card's screen; kept in the computer's log so a missing list can be traced.
    console.error('written-log: the what-was-written list could not be kept', path, error)
    return 0
  }
}

/**
 * Compares the logged files with the card as it is now. Each file is read from the card and its size and SHA-256
 * compared. Nothing on the card is changed.
 */
export async function checkAgainLog(drive: Drive, folder: string): Promise<CheckAgainResult> {
  const card = cardKeyOf(drive)
  if (card === null) return { card: null, logged: 0, same: 0, lines: [], logDamaged: false }
  const { log, damaged } = await readLog(logPath(folder, card))
  if (damaged) return { card, logged: 0, same: 0, lines: [], logDamaged: true }
  if (log === null) return { card, logged: 0, same: 0, lines: [], logDamaged: false }
  const lines: CheckLine[] = []
  let same = 0
  for (const f of log.files) {
    const partition = drive.partitions.find((p) => partitionName(p) === f.partition)
    const root = partition?.mountPath?.replace(/[\\/]+$/, '')
    if (!partition || !root) {
      lines.push({ partition: f.partition, name: f.name, status: 'partition-missing', bytes: null, sha256: null })
      continue
    }
    const got = await hashFileStreamed(`${root}/${f.name}`)
    if (got === null) {
      const status: CheckStatus = (await exists(`${root}/${f.name}`)) ? 'unreadable' : 'missing'
      lines.push({ partition: f.partition, name: f.name, status, bytes: null, sha256: null })
    } else if (got.bytes === f.bytes && got.sha256 === f.sha256) {
      same++
    } else {
      lines.push({ partition: f.partition, name: f.name, status: 'different', bytes: got.bytes, sha256: got.sha256 })
    }
  }
  return { card, logged: log.files.length, same, lines, logDamaged: false }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}
