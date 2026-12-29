/*
 * Time taken by a job, in plain words. Pure: the window may import it (the card history screen does).
 */

/** A time taken in plain words: "45 s", "3 min 20 s". Null means the job was not timed. */
export function timeWords(seconds: number | null): string {
  if (seconds === null) return 'Not timed'
  if (seconds < 60) return `${seconds} s`
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

/** Whole seconds between a start time (from Date.now()) and now. Null when the start is unknown. */
export function secondsSince(startMs: number | null): number | null {
  return startMs === null ? null : Math.max(0, Math.round((Date.now() - startMs) / 1000))
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "2026-12-17" as "17 December". Anything else is returned unchanged. */
export function dayWords(date: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return date
  const month = MONTHS[Number(m[1]) - 1]
  return month ? `${Number(m[2])} ${month}` : date
}

/** "1 saves", "2 saves", "1 file", "2 files": the noun follows the count. Plain English only. */
export function countWords(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

export interface SpeedPoint {
  date: string
  writeMBps: number
  reader: string | null
  error: boolean
}

/**
 * One plain sentence about a real change in writing speed, or null. Needs at least three measurements before the newest
 * (so the middle of the earlier ones means something). A change is "less than half" or "more than twice" the middle
 * of the earlier results. Never says why: a different reader can be the reason, so the sentence says so when the
 * reader changed, and offers a backup as the safe step. Points are oldest first.
 */
export function speedChangeSentence(points: SpeedPoint[]): string | null {
  const good = points.filter((p) => !p.error && p.writeMBps > 0)
  if (good.length < 4) return null
  const latest = good[good.length - 1]!
  const earlier = good.slice(0, -1)
  const sorted = [...earlier].sort((a, b) => a.writeMBps - b.writeMBps)
  const middle = sorted[Math.floor(sorted.length / 2)]!
  const ratio = latest.writeMBps / middle.writeMBps
  if (ratio >= 0.5 && ratio <= 2) return null
  const direction = ratio < 0.5 ? 'less than half as fast' : 'more than twice as fast'
  const readerChanged = latest.reader !== null && middle.reader !== null && latest.reader !== middle.reader
  const why = readerChanged
    ? 'The reader is different from before, so the reader may be the reason.'
    : 'An old or worn card can do that.'
  return `Writing is ${direction} as on ${dayWords(middle.date)}. ${why} Keep a backup.`
}
