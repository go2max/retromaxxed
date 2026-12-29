/**
 * Seconds left for a copy, from the speed measured so far. Null until there is enough measured to be honest:
 * at least 3 seconds and 8 MB. Never a guess before that. Pure, so the window can use it too.
 */
export function estimateSeconds(doneBytes: number, totalBytes: number, elapsedMs: number): number | null {
  if (elapsedMs < 3000 || doneBytes < 8 * 1024 * 1024 || totalBytes <= doneBytes) return null
  const bytesPerMs = doneBytes / elapsedMs
  return Math.ceil((totalBytes - doneBytes) / bytesPerMs / 1000)
}
