/**
 * The privileged helper's work. It runs with administrator rights, only for one write, and it trusts
 * nothing: the job is checked field by field, the drives are listed again here, and checkFlash runs again.
 * It has no Electron imports and runs from helper.ts, the separate entry file.
 *
 * Order: validate the job; hash the whole image; check cancel; list and check the drives; unmount or clear
 * the card (the first change); list and check again; write, prove, write the first MB, prove again.
 *
 * Exit codes: 0 done, 2 wrong arguments, 3 refused before anything changed, 4 failed.
 * Results go to the job folder: progress.jsonl (JSON lines) and result.json. Every line carries the job's token.
 */
import { appendFile, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Drive } from '../types'
import { listDrives as realListDrives } from '../drives'
import { checkFlash, resolveForCheck, type SourceCard } from './check'
import { FLASHING_ENABLED } from './switch'
import { jobPaths, readJobFile, type FlashJob } from './job'
import { afterHeadWrite, afterProof, openCard, prepareCard, runCommand, type CommandRunner } from './platform'
import { writeImage, type DeviceHandle, type PrepareGate, type WriteResult } from './write'
import type { FlashOutcome, FlashProgress, FlashTarget, ImageCheck } from '../move-types'

/** A missing or old alive file counts as a missed check. The helper stops only after this many misses AND this much time. */
export const STALE_MS = 60_000
export const MISSED_CHECKS = 60
const POLL_MS = 250

export interface HelperDeps {
  platform: NodeJS.Platform
  listDrives: (platform: NodeJS.Platform) => Promise<Drive[]>
  runner: CommandRunner
  openDevice: (id: string, purpose: 'write' | 'read') => Promise<DeviceHandle>
  flashingEnabled: boolean
  protectedPaths?: string[]
  now: () => number
  pollMs: number
  staleMs: number
  missedChecks: number
}

const DEFAULTS: HelperDeps = {
  platform: process.platform,
  listDrives: realListDrives,
  runner: runCommand,
  openDevice: (id, purpose) => openCard(process.platform, id, purpose),
  flashingEnabled: FLASHING_ENABLED,
  now: () => Date.now(),
  pollMs: POLL_MS,
  staleMs: STALE_MS,
  missedChecks: MISSED_CHECKS
}

type Result =
  | { token: string; status: 'done'; bytes: number; checked: boolean }
  | { token: string; status: 'refused'; reason: string }
  | { token: string; status: 'failed'; outcome: FlashOutcome; firstMismatch: number | null }

/**
 * Stops the work when the app asks (cancel file) or has gone (alive file not changing). The alive file is
 * judged by missed checks, so a computer that sleeps for a moment does not stop a write.
 */
export function makeWatch(paths: { cancel: string; alive: string }, deps: Pick<HelperDeps, 'now' | 'staleMs' | 'missedChecks'>, controller: AbortController) {
  let lastMtime: number | null = null
  let lastChange = deps.now()
  let missed = 0
  const tick = async () => {
    if (controller.signal.aborted) return
    const cancelled = await stat(paths.cancel).then(() => true, () => false)
    if (cancelled) {
      controller.abort()
      return
    }
    const mtime = await stat(paths.alive).then((s) => s.mtimeMs, () => null)
    if (mtime !== null && mtime !== lastMtime) {
      lastMtime = mtime
      lastChange = deps.now()
      missed = 0
      return
    }
    missed++
    if (missed >= deps.missedChecks && deps.now() - lastChange >= deps.staleMs) controller.abort()
  }
  return tick
}

export async function runHelper(argv: string[], overrides: Partial<HelperDeps> = {}): Promise<number> {
  const deps: HelperDeps = { ...DEFAULTS, ...overrides }
  if (!deps.flashingEnabled) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'not-allowed' }) + '\n')
    return 3
  }
  if (argv.length !== 1) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'bad-arguments' }) + '\n')
    return 2
  }
  const verdict = await readJobFile(argv[0]!, deps.platform)
  if (!verdict.ok) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: verdict.reason }) + '\n')
    return 3
  }
  const job: FlashJob = verdict.job
  const paths = jobPaths(dirname(argv[0]!))
  const platform = deps.platform
  const runner = deps.runner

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
    // A cancel that is already waiting stops the work before anything else happens.
    await tick()

    const image: Extract<ImageCheck, { ok: true }> = { ok: true, path: job.imagePath, size: job.imageSize, sha256: job.imageSha256, sha1: '', partitions: [] }
    const source: SourceCard | null = job.sourceCard
    const target: FlashTarget = { id: job.targetId, name: job.targetName, size: job.expectedSize, partitions: job.partitions }
    const options = { platform, minCardBytes: job.minCardBytes, protectedPaths: deps.protectedPaths }

    // Checked by writeImage's hook, which runs only after the image has been hashed.
    const prepare = async (): Promise<PrepareGate> => {
      const firstList = await deps.listDrives(platform)
      const first = firstList.find((d) => d.id === job.targetId)
      if (!first) return { ok: false, outcome: { status: 'refused', reason: 'not-allowed' } }
      const r1 = await resolveForCheck(firstList, image, options)
      const before = checkFlash(target, r1.drives, r1.image, source, r1.options)
      if (!before.ok) return { ok: false, outcome: { status: 'refused', reason: before.reason } }

      // The first change. From here on, a failure reports cardTouched as the command left it.
      const prep = await prepareCard(platform, { id: job.targetId, expectedSize: job.expectedSize, partitions: first.partitions }, runner)
      if (!prep.ok) return { ok: false, outcome: { status: 'failed', reason: 'other', cardTouched: prep.touched } }

      // Check again after the change. Windows' Clear-Disk removes every partition, so the expected list is empty there.
      // Mounts are not compared: unmounting is what changed them.
      const afterList = await deps.listDrives(platform)
      const after = afterList.find((d) => d.id === job.targetId)
      if (!after) return { ok: false, outcome: { status: 'failed', reason: 'card-removed', cardTouched: prep.touched } }
      let expected: FlashTarget = target
      if (platform === 'win32') {
        if (after.partitions.length !== 0) return { ok: false, outcome: { status: 'failed', reason: 'other', cardTouched: true } }
        expected = { ...target, partitions: [] }
      }
      const r2 = await resolveForCheck(afterList, image, options)
      const again = checkFlash(expected, r2.drives, r2.image, source, { ...r2.options, clearedByUs: platform === 'win32' })
      if (!again.ok) {
        if (prep.touched) return { ok: false, outcome: { status: 'failed', reason: 'other', cardTouched: true } }
        return { ok: false, outcome: { status: 'refused', reason: again.reason } }
      }
      return { ok: true, touched: prep.touched }
    }

    const result: WriteResult = await writeImage(job.targetId, job.imagePath, {
      cardBytes: job.expectedSize,
      image: { size: job.imageSize, sha256: job.imageSha256 },
      verify: job.verify,
      prepare,
      openDevice: (id, purpose) => deps.openDevice(id, purpose),
      afterHeadWrite: () => afterHeadWrite(platform, job.targetId, runner),
      afterProof: () => afterProof(platform, job.targetId, runner),
      onProgress: (p) => {
        void emitProgress(p).catch(() => undefined)
      },
      signal: controller.signal
    })
    if (result.outcome.status === 'done') return finish({ token: job.token, status: 'done', bytes: result.outcome.bytes, checked: result.outcome.checked })
    if (result.outcome.status === 'refused') return finish({ token: job.token, status: 'refused', reason: result.outcome.reason })
    return finish({ token: job.token, status: 'failed', outcome: result.outcome, firstMismatch: result.firstMismatch })
  } finally {
    clearInterval(timer)
  }
}
