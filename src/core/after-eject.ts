import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, lstat, readFile, rename, writeFile } from 'node:fs/promises'
import { lastFinishedChange, type WrittenFile } from './changes'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import { isSaveFileName } from './saves'
import type { AfterEject, Drive } from './types'

/*
 * The check after an eject. When a card comes back, the files written by the last finished change are compared with
 * the hashes that change's record already holds. Reading only: nothing on the card is changed, nothing is written to it.
 *
 * It runs only for a card this computer ejected (a mark kept on this computer, keyed by the card's sizes), never while a
 * job runs, and within a time limit. A file that is missing, or whose size or contents differ, is reported by name. A file
 * that couldn't be read, or wasn't reached before time ran out, is kept apart in its own list. A file changed after the
 * eject (newer time) is not an error: it was most likely changed on purpose, on the handheld or by the person.
 */

/** Longest the check may read for. Files not reached in time are listed as "couldn't check". */
export const AFTER_EJECT_LIMIT_MS = 8_000
/** FAT and exFAT store times to two seconds, so a file is only "changed after" when it is later than this margin. */
const TIME_MARGIN_MS = 2_000
const HASH_CHUNK = 1024 * 1024

/** Marks on this computer: which cards were ejected here, and when. Kept in the app's data folder, never on a card. */
interface MarkFile {
  ejected: Record<string, number>
}

async function readMarks(file: string): Promise<MarkFile> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { ejected?: unknown }
    const out: Record<string, number> = {}
    if (parsed && typeof parsed.ejected === 'object' && parsed.ejected !== null) {
      for (const [key, value] of Object.entries(parsed.ejected as Record<string, unknown>)) {
        if (/^[0-9a-f]{12}$/.test(key) && typeof value === 'number' && Number.isFinite(value)) out[key] = value
      }
    }
    return { ejected: out }
  } catch {
    return { ejected: {} }
  }
}

async function writeMarks(file: string, marks: MarkFile): Promise<boolean> {
  // Written to a temporary file first, then renamed, so a crash never leaves half a file.
  const temp = `${file}.${process.pid}.tmp`
  try {
    await writeFile(temp, JSON.stringify(marks, null, 2) + '\n')
    await rename(temp, file)
    return true
  } catch {
    return false
  }
}

/** Remembers that the card with this fingerprint was ejected from this computer, at `now`. */
export async function markEjected(file: string, fingerprint: string, now: number): Promise<boolean> {
  if (!/^[0-9a-f]{12}$/.test(fingerprint)) return false
  const marks = await readMarks(file)
  marks.ejected[fingerprint] = now
  return writeMarks(file, marks)
}

/** When this card was last ejected from this computer, or null when there is no mark for it. */
export async function ejectedAt(file: string, fingerprint: string | null): Promise<number | null> {
  if (fingerprint === null) return null
  const marks = await readMarks(file)
  return marks.ejected[fingerprint] ?? null
}

/** Removes the mark for this card once its check has finished. */
export async function clearEjected(file: string, fingerprint: string): Promise<boolean> {
  const marks = await readMarks(file)
  if (!(fingerprint in marks.ejected)) return true
  delete marks.ejected[fingerprint]
  return writeMarks(file, marks)
}

/** SHA-256 of a file, read in pieces. Stops with an error as soon as the signal is aborted. */
async function sha256Of(abs: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(abs, { highWaterMark: HASH_CHUNK })) {
    if (signal.aborted) throw new Error('time ran out')
    hash.update(chunk)
  }
  if (signal.aborted) throw new Error('time ran out')
  return hash.digest('hex')
}

/**
 * Files the handheld itself changes or removes when it is used: game lists (last played), saves, settings, the Wi-Fi
 * file it deletes after joining, and our own folder. A handheld's clock is often wrong, so their dates prove nothing:
 * a difference there is normal and never reported.
 */
const THEIRS = [/(^|\/)gamelist\.xml$/i, /^tools\/wifikeyfile\.txt$/i, /^rk3326-studio\//i, /\.(cfg|opt|rmp|conf|ini|lpl)$/i]

function handheldChanges(rel: string): boolean {
  return isSaveFileName(rel.split('/').pop()!) || THEIRS.some((pattern) => pattern.test(rel))
}

type FileState = 'same' | 'missing' | 'different' | 'changed-since' | 'couldnt-check'

/** Looks at one file the change wrote. Never follows a link. Never throws. */
async function judge(file: WrittenFile, ejectedMs: number, signal: AbortSignal): Promise<FileState> {
  if (signal.aborted) return 'couldnt-check'
  let info: Awaited<ReturnType<typeof lstat>>
  try {
    info = await lstat(file.abs)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return 'couldnt-check'
    // Removed by the change, as it should be: nothing to compare.
    return file.sha256 === null ? 'same' : 'missing'
  }
  // The change removed this file, but it is back: not what the change left.
  if (file.sha256 === null) return 'different'
  if (info.isSymbolicLink()) return 'couldnt-check'
  if (!info.isFile()) return 'different'
  const changedAfter = info.mtimeMs > ejectedMs + TIME_MARGIN_MS
  if (info.size !== file.bytes) return changedAfter ? 'changed-since' : 'different'
  let sha: string
  try {
    sha = await sha256Of(file.abs, signal)
  } catch {
    return 'couldnt-check'
  }
  if (sha === file.sha256) return 'same'
  return changedAfter ? 'changed-since' : 'different'
}

/**
 * Compares the last finished change's files with the hashes its record holds. Reads only. Skips (and says why) when
 * `blocked()` is true now or becomes true during the read, because a job may be changing the same files.
 * `ejectedAt` is when this computer ejected the card, in ms; files newer than that were changed after the eject.
 */
export async function checkAfterEject(
  drive: Drive,
  options: { blocked: () => boolean; ejectedAt?: number; limitMs?: number }
): Promise<AfterEject> {
  if (drive.id === 'sample') return { status: 'skipped', reason: 'The sample card is not checked.' }
  if (!checkDrive(drive).ok) return { status: 'skipped', reason: "This card can't be checked." }
  if (options.blocked()) return { status: 'skipped', reason: 'A job is running, so the check waits.' }

  // A games folder that is gone (the card was pulled) can't be read: say so, rather than that nothing was written.
  for (const partition of gamesPartitions(drive)) {
    try {
      await access(partition.mountPath!, constants.R_OK)
    } catch {
      return { status: 'unreadable' }
    }
  }
  const last = await lastFinishedChange(drive)
  if (last.status !== 'change') return { status: last.status === 'unreadable' ? 'unreadable' : 'nothing' }
  const change = last.change
  if (change.files.length === 0) return { status: 'nothing' }

  const controller = new AbortController()
  const limit = options.limitMs ?? AFTER_EJECT_LIMIT_MS
  // No time at all means nothing is read: stop now, rather than racing a zero-length timer.
  if (limit <= 0) controller.abort()
  const timer = setTimeout(() => controller.abort(), Math.max(limit, 0))
  const ejectedMs = options.ejectedAt ?? Number.POSITIVE_INFINITY
  const missing: string[] = []
  const different: string[] = []
  const changedSince: string[] = []
  const couldNotCheck: string[] = []
  try {
    for (const file of change.files) {
      let state = await judge(file, ejectedMs, controller.signal)
      if ((state === 'missing' || state === 'different') && handheldChanges(file.rel)) state = 'changed-since'
      if (state === 'missing') missing.push(file.rel)
      else if (state === 'different') different.push(file.rel)
      else if (state === 'changed-since') changedSince.push(file.rel)
      else if (state === 'couldnt-check') couldNotCheck.push(file.rel)
    }
  } finally {
    clearTimeout(timer)
  }
  // A job may have started while reading: then the reads can't be trusted, so say nothing.
  if (options.blocked()) return { status: 'skipped', reason: 'A job started during the check, so it was not used.' }

  return {
    status: 'checked',
    changeId: change.id,
    title: change.title,
    total: change.files.length,
    unhashed: change.unhashed,
    missing,
    different,
    changedSince,
    couldNotCheck,
    timedOut: controller.signal.aborted
  }
}
