/**
 * Seconds left for a copy, from the speed measured so far. Null until there is enough measured to be honest:
 * at least 3 seconds and 8 MB. Never a guess before that. Pure, so the window can use it too.
 */
export function estimateSeconds(doneBytes: number, totalBytes: number, elapsedMs: number): number | null {
  if (elapsedMs < 3000 || doneBytes < 8 * 1024 * 1024 || totalBytes <= doneBytes) return null
  const bytesPerMs = doneBytes / elapsedMs
  return Math.ceil((totalBytes - doneBytes) / bytesPerMs / 1000)
}

/**
 * Card speeds, measured on a Mac with a USB card reader (issue #359). A new card writes big files at 43 MB/s and copies
 * 83 small files a second. An old stock card: 9.6 MB/s and 28 small files a second.
 */
export const CARD_SPEEDS = {
  new: { bytesPerSec: 43e6, filesPerSec: 83 },
  stock: { bytesPerSec: 9.6e6, filesPerSec: 28 }
} as const

/**
 * One measured copy (a new card, 38.35 GB in 45,154 files) took 27.4 minutes. The two rates alone gave 23.9, so the sum
 * is scaled by this to match that run. Checking the copy read back took 8.2 minutes: 30% of the copy.
 */
const MEASURED_SCALE = 1.15
const CHECK_SHARE = 0.3

/** The time for this many files and bytes at one card speed, in seconds. */
function copySeconds(files: number, bytes: number, speed: { bytesPerSec: number; filesPerSec: number }): number {
  return MEASURED_SCALE * (files / speed.filesPerSec + bytes / speed.bytesPerSec)
}

export interface FillTimeRange {
  /** A new card's time, in seconds: the fast end. */
  fastSeconds: number
  /** An old stock card's time, in seconds: the slow end. */
  slowSeconds: number
  /** The check afterwards, at the fast and slow ends. */
  checkFastSeconds: number
  checkSlowSeconds: number
}

/**
 * Before the copy: a range from the number of files and their bytes. The card's own speed is not known yet, so the range
 * runs from a new card to an old stock card. Pure.
 */
export function fillTimeRange(files: number, bytes: number): FillTimeRange {
  const fastSeconds = copySeconds(files, bytes, CARD_SPEEDS.new)
  const slowSeconds = copySeconds(files, bytes, CARD_SPEEDS.stock)
  return { fastSeconds, slowSeconds, checkFastSeconds: CHECK_SHARE * fastSeconds, checkSlowSeconds: CHECK_SHARE * slowSeconds }
}

/**
 * While it runs: the time left, from the real speed so far. The copy so far took `elapsedMs`; the rest of the work is
 * scaled by the same mix of files and bytes. Null until there is enough done to be honest (3 seconds, and 20 files or 8 MB).
 */
export function timeLeftSeconds(
  elapsedMs: number,
  done: { files: number; bytes: number },
  total: { files: number; bytes: number }
): number | null {
  if (elapsedMs < 3000 || (done.files < 20 && done.bytes < 8 * 1024 * 1024)) return null
  const work = (files: number, bytes: number) => files / CARD_SPEEDS.new.filesPerSec + bytes / CARD_SPEEDS.new.bytesPerSec
  const spent = work(done.files, done.bytes)
  if (spent <= 0) return null
  const left = work(Math.max(0, total.files - done.files), Math.max(0, total.bytes - done.bytes))
  return Math.ceil(((elapsedMs / 1000) * left) / spent)
}
