import { access, lstat, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { TEMP_SUFFIX } from './backup'
import { checkChanges, fileRefusal } from './changes'
import { findMacLeftovers, identOf, stillLeftover, type LeftoverFile, type TempFile } from './mac-leftovers'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * Clears the Mac leftover files (and this app's own unfinished temporary files) from a card's games partition.
 * These files are deleted for good, not set aside: they hold nothing a person made, and set-aside copies would only
 * leave more hidden files on the card.
 *
 * Only these are ever removed, one exact path at a time: "._*" and .DS_Store files that pass the marker checks in
 * mac-leftovers.ts, and "<name>.rk3326-tmp" plain files older than an hour. Each one is judged again right before it
 * is removed, with the same no-links rule: a leftover must still have the marker and size it had, a temporary file must
 * still be the same file. (Inode numbers on exFAT can change on Linux while a card is in, so leftovers don't rely on them.)
 * Folders, links, files with no marker, files 1 MB or bigger, and anything fileRefusal() protects stay. The history
 * folder, .Trashes, .Spotlight-V100, .fseventsd and System Volume Information are never walked.
 */

/** Longest a clean may run in total. When it runs out, the card is left as it is and nothing else is reported as cleaned. */
export const SWEEP_LIMIT_MS = 10_000
/** An unfinished temporary file must be at least this old before it is removed. */
export const TEMP_MIN_AGE_MS = 60 * 60 * 1000

/** What the person chose for this computer: ask first (the default), clean every time, or never. */
export type CleanChoice = 'ask' | 'always' | 'never'

export type SweepOutcome =
  | { status: 'done'; found: number; removed: number }
  /** Ran out of time. `removed` counts only files that were really removed before that. */
  | { status: 'timeout'; found: number; removed: number }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; found: number; removed: number; reason: string }

export interface SweepOptions {
  /** Only look: count what would be removed, change nothing. */
  look?: boolean
  /** Stops the clean early, for example when the window closes. */
  signal?: AbortSignal
  /** Overrides the time limit. Tests use a short one. */
  limitMs?: number
  /** Overrides the clock. Tests use it to make a temporary file old. */
  now?: number
  /** Test hook: runs after the look and before any file is removed. */
  afterLook?: () => Promise<void> | void
}

/**
 * Clears the leftover files from one card. Refuses (with a reason) any card that fails checkDrive, has more than one
 * games partition, is read-only, or has a change that stopped partway. Never throws.
 */
export async function sweepCard(drive: Drive, options: SweepOptions = {}): Promise<SweepOutcome> {
  if (drive.id === 'sample') return { status: 'skipped', reason: 'The sample card is never cleaned.' }
  const safety = checkDrive(drive)
  if (!safety.ok) return { status: 'skipped', reason: safety.reason }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { status: 'skipped', reason: "The games partition couldn't be found." }
  if (partitions.length > 1) return { status: 'skipped', reason: 'This card has more than one games partition, so nothing was cleaned.' }
  const root = partitions[0]!.mountPath!
  try {
    await access(root, constants.W_OK)
  } catch {
    return { status: 'skipped', reason: 'This card is read-only.' }
  }
  const history = await checkChanges(drive).catch(() => null)
  if (history === null) return { status: 'skipped', reason: "The card's history couldn't be read, so nothing was cleaned." }
  if (history.interrupted.length > 0) {
    return { status: 'skipped', reason: 'A change on this card stopped partway. Finish it in History first.' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.limitMs ?? SWEEP_LIMIT_MS)
  const stop = () => controller.abort()
  options.signal?.addEventListener('abort', stop)
  const signal = controller.signal
  const now = options.now ?? Date.now()
  let found = 0
  let removed = 0
  try {
    const scan = await findMacLeftovers(drive, { signal, withTemps: true, quick: true })
    const leftovers = scan.files
    const temps: TempFile[] = []
    for (const temp of scan.temps) if (await isOldTemp(root, temp.path, now)) temps.push(temp)
    found = leftovers.length + temps.length
    if (options.look) return { status: 'done', found, removed: 0 }

    await options.afterLook?.()
    for (const file of leftovers) {
      if (signal.aborted) return { status: 'timeout', found, removed }
      if (await removeOne(drive, root, file, false, now)) removed++
    }
    for (const temp of temps) {
      if (signal.aborted) return { status: 'timeout', found, removed }
      if (await removeOne(drive, root, temp, true, now)) removed++
    }
    if (signal.aborted) return { status: 'timeout', found, removed }
    return { status: 'done', found, removed }
  } catch (error) {
    if (signal.aborted) return { status: 'timeout', found, removed }
    return { status: 'failed', found, removed, reason: error instanceof Error ? error.message : 'Unknown problem.' }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', stop)
  }
}

/** Judges one candidate again and removes it, if it is still the same leftover. True only when it was removed. */
async function removeOne(drive: Drive, root: string, file: LeftoverFile | TempFile, temp: boolean, now: number): Promise<boolean> {
  if (fileRefusal(file.path) !== null) return false
  if (!(await plainParents(root, file.path))) return false
  if (temp) {
    if (!(await isOldTemp(root, file.path, now))) return false
    const again = await identOf(join(root, ...file.path.split('/')))
    if (again === null || again.ident !== file.ident || again.bytes !== file.bytes) return false
  } else {
    const still = await stillLeftover(drive, [file as LeftoverFile])
    if (still.paths.length !== 1) return false
  }
  try {
    // One exact path. unlink removes the entry itself and never follows a link.
    await unlink(join(root, ...file.path.split('/')))
    return true
  } catch {
    // Gone already, or refused: not counted as cleaned.
    return false
  }
}

/** True when every folder between the card root and the file is a real folder, not a link. */
async function plainParents(root: string, path: string): Promise<boolean> {
  const parts = path.split('/')
  let abs = root
  for (const part of parts.slice(0, -1)) {
    abs = join(abs, part)
    try {
      const info = await lstat(abs)
      if (!info.isDirectory() || info.isSymbolicLink()) return false
    } catch {
      return false
    }
  }
  return true
}

/** A plain temporary file of this app, at least an hour old. */
async function isOldTemp(root: string, path: string, now: number): Promise<boolean> {
  if (!path.endsWith(TEMP_SUFFIX)) return false
  if (!(await plainParents(root, path))) return false
  try {
    const info = await lstat(join(root, ...path.split('/')))
    return info.isFile() && !info.isSymbolicLink() && now - info.mtimeMs >= TEMP_MIN_AGE_MS
  } catch {
    return false
  }
}
