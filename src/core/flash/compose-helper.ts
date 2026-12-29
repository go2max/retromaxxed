/**
 * The privileged helper's work for a composed job (version 2, kind "composed"; see compose.ts). Same rules as
 * helper-run.ts: the job is checked field by field, the copy is read again and must match the job, the drives are
 * listed again, and the gate (gate.ts) runs before the first change. Nothing is taken from the job as bytes.
 *
 * Exit codes: 0 done, 2 wrong arguments, 3 refused before anything changed, 4 failed.
 * Results go to the job folder, as for the image job: progress.jsonl and result.json, each line with the job's token.
 */
import { appendFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { openReadOnly } from '../exfat-source'
import { SystemPartError } from '../system-part'
import type { FlashOutcome, FlashProgress } from '../move-types'
import { composeFor, ComposeError, validateComposedJob, type ComposedJob } from './compose'
import { writeComposedCard } from './compose-write'
import { DEFAULTS, makeWatch, type HelperDeps } from './helper-run'
import { makeGate } from './gate'
import { jobPaths, readJobFileWith } from './job'
import { afterHeadWrite, afterProof } from './platform'

type Result =
  | { token: string; status: 'done'; bytes: number; checked: boolean; leftAloneBytes: number }
  | { token: string; status: 'refused'; reason: string }
  | { token: string; status: 'failed'; outcome: FlashOutcome; firstMismatch: number | null }

export async function runComposedHelper(argv: string[], overrides: Partial<HelperDeps> = {}): Promise<number> {
  const deps: HelperDeps = { ...DEFAULTS, ...overrides }
  if (!deps.flashingEnabled) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'not-allowed' }) + '\n')
    return 3
  }
  if (argv.length !== 1) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'bad-arguments' }) + '\n')
    return 2
  }
  const verdict = await readJobFileWith(argv[0]!, deps.platform, validateComposedJob)
  if (!verdict.ok) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: verdict.reason }) + '\n')
    return 3
  }
  const job: ComposedJob = verdict.job
  const paths = jobPaths(dirname(argv[0]!))
  const platform = deps.platform

  const emitProgress = async (p: FlashProgress) => {
    await appendFile(paths.progress, JSON.stringify({ token: job.token, ...p }) + '\n', { mode: 0o644 })
  }
  const finish = async (result: Result): Promise<number> => {
    await writeFile(paths.result, JSON.stringify(result), { mode: 0o644 })
    if (result.status === 'done') return 0
    return result.status === 'refused' ? 3 : 4
  }

  const controller = new AbortController()
  const tick = makeWatch(paths, deps, controller)
  const timer = setInterval(() => void tick(), deps.pollMs)
  timer.unref()

  try {
    await tick()

    // Build the whole composition before the first change. Any difference from the job refuses here.
    const copy = await openReadOnly(job.copyPath, 0, job.copySize).catch(() => null)
    if (!copy) return finish({ token: job.token, status: 'refused', reason: 'copy-unreadable' })
    let composition
    try {
      composition = await composeFor(job, copy.source)
    } catch (error) {
      const reason = error instanceof ComposeError || error instanceof SystemPartError ? error.reason : 'copy-unreadable'
      return finish({ token: job.token, status: 'refused', reason })
    } finally {
      await copy.close()
    }

    const prepare = makeGate({
      platform,
      listDrives: deps.listDrives,
      runner: deps.runner,
      targetId: job.targetId,
      targetName: job.targetName,
      expectedSize: job.expectedSize,
      partitions: job.partitions,
      minCardBytes: job.minCardBytes,
      protectedPaths: deps.protectedPaths,
      image: { ok: true, path: job.copyPath, size: job.copySize, sha256: job.systemSha256, sha1: '', partitions: [] },
      source: job.sourceCard
    })

    const result = await writeComposedCard(job.targetId, job.copyPath, job.copySize, job.systemBytes, job.systemSha256, composition, {
      prepare,
      openDevice: (id, purpose) => deps.openDevice(id, purpose),
      afterHeadWrite: () => afterHeadWrite(platform, job.targetId, deps.runner),
      afterProof: () => afterProof(platform, job.targetId, deps.runner),
      onProgress: (p) => {
        void emitProgress(p).catch(() => undefined)
      },
      signal: controller.signal,
      verify: job.verify
    })
    if (result.outcome.status === 'done') {
      return finish({ token: job.token, status: 'done', bytes: result.outcome.bytes, checked: result.outcome.checked, leftAloneBytes: result.leftAloneBytes })
    }
    if (result.outcome.status === 'refused') return finish({ token: job.token, status: 'refused', reason: result.outcome.reason })
    return finish({ token: job.token, status: 'failed', outcome: result.outcome, firstMismatch: result.firstMismatch })
  } finally {
    clearInterval(timer)
  }
}
