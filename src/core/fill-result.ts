/**
 * The window copies in two runs: the saves, then the rest. What the person reads at the end is one result for both, so
 * a save that couldn't be copied in the first run is never lost behind a good second run. Pure.
 */
export interface FillRunResult {
  status: 'done' | 'failed' | 'stopped'
  part: 'saves' | 'rest' | 'all'
  copied: number
  /** Files that were on the card already with the same content. */
  skipped?: number
  doneEarlier: number
  problems: string[]
  message: string
}

/** Both runs as one. The second one says how it ended. Null: it never answered, so the copy isn't finished. */
export function joinRuns(first: FillRunResult, second: FillRunResult | null): FillRunResult {
  const last = second ?? { ...first, status: 'failed' as const, copied: 0, skipped: 0, doneEarlier: 0, problems: [], message: '' }
  return {
    status: last.status,
    part: 'all',
    copied: first.copied + last.copied,
    skipped: (first.skipped ?? 0) + (last.skipped ?? 0),
    doneEarlier: first.doneEarlier + last.doneEarlier,
    problems: [...first.problems, ...last.problems],
    message: last.message
  }
}

const files = (n: number): string => (n === 1 ? '1 file' : `${n.toLocaleString('en-US')} files`)

/** The line at the end. "Done" alone only when nothing was left out by a problem. */
export function fillDoneText(r: FillRunResult): string {
  const parts = [`${files(r.copied)} copied`]
  if (r.skipped) parts.push(`${files(r.skipped)} already on the card`)
  if (r.doneEarlier) parts.push(`${files(r.doneEarlier)} copied earlier`)
  const start = r.problems.length > 0 ? 'Finished, but not everything was copied.' : 'Done.'
  return `${start} ${parts.join(', ')}.`
}
