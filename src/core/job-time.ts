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
