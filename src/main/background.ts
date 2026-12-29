/**
 * Jobs that run by themselves when a card opens (the saves copy, the Mac leftovers check). They run one at a time,
 * most useful first (lower rank first, then the order they came in). A job does not start while the person's own work
 * holds the computer (see setUserBusy), and a job that is still waiting is dropped when its card goes.
 * A running job is asked to stop at its next safe point, through the `stop` it is given.
 */

interface Task {
  driveId: string
  rank: number
  seq: number
  dropped: boolean
  run: (stop: () => boolean) => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

const waiting: Task[] = []
let running: Task | null = null
let nextSeq = 0
let userBusy: (driveId: string) => boolean = () => false
let retry: ReturnType<typeof setTimeout> | undefined
const RETRY_MS = 250

/** Tells the queue when a job holds a card (or the whole app). A job pauses only for work on its own card. */
export function setUserBusy(check: (driveId: string) => boolean): void {
  userBusy = check
}

/**
 * Queues a background job for one card. Resolves with the job's value, or null when the card went before the job ran.
 * A job that throws rejects its own promise only; the next job still runs.
 */
export function runInBackground<T>(driveId: string, rank: number, run: (stop: () => boolean) => Promise<T>): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const task: Task = {
      driveId,
      rank,
      seq: nextSeq++,
      dropped: false,
      run,
      resolve: resolve as (value: unknown) => void,
      reject
    }
    waiting.push(task)
    waiting.sort((a, b) => a.rank - b.rank || a.seq - b.seq)
    kick()
  })
}

/** The card has gone: jobs still waiting for it are dropped, and a running one stops at its next safe point. */
export function dropBackgroundFor(driveId: string): void {
  for (let i = waiting.length - 1; i >= 0; i--) {
    const task = waiting[i]!
    if (task.driveId !== driveId) continue
    task.dropped = true
    waiting.splice(i, 1)
    task.resolve(null)
  }
  if (running?.driveId === driveId) running.dropped = true
}

/** Number of jobs waiting or running. Only for tests and for the measurement notes. */
export function backgroundPending(): number {
  return waiting.length + (running ? 1 : 0)
}

function kick(): void {
  if (running || waiting.length === 0) return
  // The first waiting job whose card is free. A job on a busy card waits; the others don't wait for it.
  const index = waiting.findIndex((candidate) => !userBusy(candidate.driveId))
  if (index < 0) {
    clearTimeout(retry)
    retry = setTimeout(kick, RETRY_MS)
    return
  }
  const task = waiting.splice(index, 1)[0]!
  running = task
  const stop = () => task.dropped || userBusy(task.driveId)
  let started: Promise<unknown>
  try {
    started = Promise.resolve(task.run(stop))
  } catch (error) {
    started = Promise.reject(error)
  }
  started.then(
    (value) => task.resolve(value),
    (error: unknown) => task.reject(error)
  ).finally(() => {
    running = null
    kick()
  })
}
