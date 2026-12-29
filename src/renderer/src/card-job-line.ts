/**
 * The one line under each card in the sidebar: what runs on it, how far, and about how long is left. Plain words,
 * and never colour alone. Pure: the window passes in the numbers from the main process.
 */
export type CardOutcome = 'done' | 'needs-look'

/** What each card is doing, as the main process reports it (see tools.ts jobStatus). */
export interface JobStatusView {
  running: Array<{ driveId: string; toolId: string; done: number; total: number; startedAt: number; changed: boolean }>
  outcomes: Array<{ driveId: string; outcome: CardOutcome }>
}

/** Words for the tools that change a card. Any other tool is shown as "Working". */
const VERBS: Record<string, string> = {
  'fill-from-folder': 'Filling'
}

export function verbFor(toolId: string): string {
  return VERBS[toolId] ?? 'Working'
}

/** "about 6 minutes", "about 1 minute", "less than a minute". Null when there is not yet enough to tell. */
export function timeLeftWords(startedAt: number, done: number, total: number, now: number): string | null {
  if (done <= 0 || total <= 0 || done >= total) return null
  const elapsed = now - startedAt
  if (elapsed <= 0) return null
  const minutes = (elapsed * (total - done)) / done / 60_000
  if (minutes < 1) return 'less than a minute'
  if (minutes < 1.5) return 'about 1 minute'
  return `about ${Math.round(minutes)} minutes`
}

/** The line for one card, or null when nothing is running and nothing is waiting to be seen. */
export function cardJobLine(view: JobStatusView | null, driveId: string, now: number): { text: string; state: 'running' | CardOutcome } | null {
  if (!view) return null
  const job = view.running.find((j) => j.driveId === driveId && j.changed)
  if (job) {
    const percent = job.total > 0 ? Math.floor((job.done / job.total) * 100) : null
    const parts = [verbFor(job.toolId)]
    if (percent !== null) parts.push(`${percent} %`)
    const left = timeLeftWords(job.startedAt, job.done, job.total, now)
    if (left) parts.push(left)
    return { text: parts.join(', '), state: 'running' }
  }
  const outcome = view.outcomes.find((o) => o.driveId === driveId)
  if (outcome) return { text: outcome.outcome === 'done' ? 'Done' : 'Needs a look', state: outcome.outcome }
  return null
}
