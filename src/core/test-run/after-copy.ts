/**
 * Tests the games a copy just added, one after another, in the background. Nothing waits for them: `startCopyTests`
 * returns at once with a run that fills in as each test ends. Results are kept only for the window to read.
 * Pure: the caller gives the function that runs one test, so this file never starts an emulator itself.
 */
import type { CardTestResult } from './card-test'

/** Most games tested after one copy. The rest are listed as not tested. */
export const MAX_COPY_TESTS = 20

export interface CopyTestItem {
  name: string
  /** The game's id on the card, as the card list gives it. */
  id: string
}

export interface CopyTestEntry {
  name: string
  result: CardTestResult
}

export interface CopyTestRun {
  state: 'running' | 'done'
  /** Tests finished so far, out of `total`. */
  done: number
  total: number
  /** Games not tested because there were more than MAX_COPY_TESTS. */
  skipped: number
  items: CopyTestEntry[]
}

const CANT_FINISH: CardTestResult = { ok: false, text: "Can't tell: the test did not finish." }

export function startCopyTests(items: CopyTestItem[], runOne: (id: string) => Promise<CardTestResult>): CopyTestRun {
  const chosen = items.slice(0, MAX_COPY_TESTS)
  const run: CopyTestRun = { state: chosen.length === 0 ? 'done' : 'running', done: 0, total: chosen.length, skipped: items.length - chosen.length, items: [] }
  // Started after this returns, so the copy's answer is never held up by a test.
  void (async () => {
    for (const item of chosen) {
      const result = await runOne(item.id).catch(() => CANT_FINISH)
      run.items.push({ name: item.name, result })
      run.done += 1
    }
    run.state = 'done'
  })()
  return run
}
