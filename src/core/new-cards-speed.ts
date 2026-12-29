/**
 * The speed of a NEW card, measured after its games are checked (issue #365, step 3). Uses the app's own speed test
 * (src/core/card-speed.ts), so the numbers mean the same as in Tools.
 *
 * Only new cards are measured here. The old card is never measured in this flow: the test writes a file to the card
 * first, and the old card is never written. Without a read that skips the cache (not possible on macOS, and not
 * through the helper), its read numbers would not be fair either. So there is no old-card number to compare with yet,
 * and the compare view stays empty; the page says so.
 *
 * Results go to their own file in the app's data folder (not the Tools store), with a label the app makes.
 */
import { randomBytes } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { join } from 'node:path'
import {
  checkCard,
  makeNames,
  nodeSpeedFiles,
  planTestSize,
  fileStore,
  runSpeedCheck,
  testMount,
  type SpeedFiles
} from './card-speed'
import { speedResultStore, type SpeedResult } from './speed-results'
import type { Drive } from './types'

export const NEW_CARDS_SPEED_FOLDER = 'new-cards-speed'

export type NewCardSpeed = { status: 'measured'; result: SpeedResult } | { status: 'not-measured'; reason: string }

export interface MeasureInput {
  drive: Drive
  /** The folders of this computer. A card is never one of them. */
  computerFolders: string[]
  /** The app's data folder: the results and the pending-run file go under it. */
  dataFolder: string
  label: string
  signal: AbortSignal
  progress: (done: number, total: number) => void
  /** Tests only: a smaller test file (whole megabytes). The app uses the size the card allows. */
  testBytes?: number
  files?: SpeedFiles
}

export async function measureNewCard(input: MeasureInput): Promise<NewCardSpeed> {
  const files = input.files ?? nodeSpeedFiles()
  const check = await checkCard({ drive: input.drive, computerFolders: input.computerFolders, files })
  if (!check.ok) return { status: 'not-measured', reason: check.reason }
  const mount = testMount(input.drive) ?? check.mount
  let bytes = input.testBytes
  if (bytes === undefined) {
    const st = await statfs(mount).catch(() => null)
    if (!st) return { status: 'not-measured', reason: "The card's free space could not be read, so no speed test was made." }
    const plan = planTestSize(Number(st.bsize) * Number(st.bavail))
    if (!plan.ok) return { status: 'not-measured', reason: plan.reason }
    bytes = plan.bytes
  }
  const dir = join(input.dataFolder, NEW_CARDS_SPEED_FOLDER)
  const outcome = await runSpeedCheck({
    mount,
    bytes,
    files,
    store: fileStore(dir),
    signal: input.signal,
    progress: input.progress,
    names: makeNames()
  })
  if (outcome.status !== 'done') {
    return { status: 'not-measured', reason: outcome.status === 'mismatch' ? 'The card did not read back what was written, so no speed is shown.' : 'The speed test did not finish, so no speed is shown.' }
  }
  if (outcome.leftover.length > 0) return { status: 'not-measured', reason: 'The test left files on the card that could not be removed. Nothing was measured as final.' }
  const small = outcome.small
  const result: SpeedResult = {
    id: randomBytes(8).toString('hex'),
    label: input.label.slice(0, 60),
    cardBytes: input.drive.size ?? 0,
    date: new Date().toISOString(),
    bigWriteMBps: outcome.writeMBps,
    bigReadMBps: outcome.readMBps,
    smallPerSecond: small && small.writeSeconds > 0 ? Math.round((small.files / small.writeSeconds) * 10) / 10 : null
  }
  await speedResultStore(dir).add(result)
  return { status: 'measured', result }
}
