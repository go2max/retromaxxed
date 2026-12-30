/**
 * Runs one job in the privileged helper, in its own job folder, and reads back what it wrote there.
 *
 * This is the same lifecycle as startFlash in src/core/flash/index.ts, kept here so that new jobs (the composed
 * system card, the copy's writes) share one runner instead of copying it again. The flash folder is not changed.
 *
 * - One job folder per run, with a token: a result or progress line with another token is ignored.
 * - The app writes an "alive" file once a second; the helper stops if it goes quiet.
 * - Stop before the helper has started: the launch is stopped. After it started: a cancel file is written and the
 *   helper stops at its next block. The privileged process is never killed in the middle of a write.
 * - Only one job runs at a time (the flash lock). A second call returns 'busy'.
 * - A declined password prompt is reported as 'declined', not as a failure.
 */
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createJobFolder, jobPaths } from '../core/flash/job'
import { privilegedLaunch, runCommand, type CommandRunner } from '../core/flash/platform'
import { tryAcquireFlashLock } from '../core/flash/lock'
import { checkCardAccess, type RawOpen } from '../core/flash/mac-access'

export type HelperJobResult = { token: string; status: string } & Record<string, unknown>

export type HelperJobOutcome =
  | { kind: 'result'; result: HelperJobResult }
  | { kind: 'declined' }
  | { kind: 'cancelled' }
  | { kind: 'no-result' }
  | { kind: 'busy' }
  /** macOS refused the card (EPERM) before the helper started. Nothing was started or written. */
  | { kind: 'not-permitted' }

export interface HelperJobProgress {
  stage: string
  done: number
  total: number
}

export interface HelperJobDeps {
  platform: NodeJS.Platform
  /** The Electron binary (packaged) or node (development). */
  execPath: string
  /** The helper entry file. */
  helperPath: string
  runner?: CommandRunner
  jobRoot?: string
  pollMs?: number
  /** macOS card check (mac-access.ts). Tests inject it; the app uses the real open. */
  rawOpen?: RawOpen
  /** How long the helper may run, including the wait for the password prompt. */
  launchTimeoutMs?: number
}

/** The same rule as the flash helper's declined check (src/core/flash/index.ts): one place to change it is the flash folder. */
export function declinedLaunch(error: unknown, platform: NodeJS.Platform): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
  const text = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`
  if (platform === 'linux') return e.code === 126 || e.code === 127
  if (platform === 'darwin') return /-128\b|User canceled/i.test(text)
  if (platform === 'win32') return /DECLINED/.test(text) || e.code === 1223
  return false
}

async function readResult(path: string, token: string): Promise<HelperJobResult | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    const r = parsed as { token?: unknown; status?: unknown }
    if (r.token !== token || typeof r.status !== 'string') return null
    return parsed as HelperJobResult
  } catch {
    return null
  }
}

/**
 * Writes the job with writeJob (given the job folder; returns the job file's path), launches the helper, and
 * waits for it. Progress lines with the job's token go to onProgress. The result is read back only when its token matches.
 */
export async function runHelperJob(opts: {
  deps: HelperJobDeps
  token: string
  /** The card the job writes or reads. Checked on macOS before the password prompt. */
  cardId: string
  writeJob: (folder: string) => Promise<string>
  onProgress?: (p: HelperJobProgress) => void
  signal?: AbortSignal
}): Promise<HelperJobOutcome> {
  const { deps, token } = opts
  const release = tryAcquireFlashLock(opts.cardId)
  if (!release) return { kind: 'busy' }
  let folder: string | null = null
  try {
    folder = await createJobFolder(deps.jobRoot ?? tmpdir())
    const jobPath = await opts.writeJob(folder)
    const launch = privilegedLaunch(deps.platform, { execPath: deps.execPath, helperPath: deps.helperPath, jobPath })
    if (!launch) return { kind: 'no-result' }
    // macOS: the removable-volume question comes first (the card check), then the password. Refused: nothing starts.
    if ((await checkCardAccess(opts.cardId, deps.platform, deps.rawOpen)) === 'not-permitted') return { kind: 'not-permitted' }
    if (opts.signal?.aborted) return { kind: 'cancelled' }

    const paths = jobPaths(folder)
    const controller = new AbortController()
    const onAbort = (): void => {
      // Before the helper has started (no progress file yet), the launch itself is stopped. After it started, only the cancel file is written.
      void writeFile(paths.cancel, '').catch(() => undefined)
      void stat(paths.progress).then(
        () => undefined,
        () => controller.abort()
      )
    }
    if (opts.signal?.aborted) onAbort()
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    const alive = setInterval(() => void writeFile(paths.alive, String(Date.now())).catch(() => undefined), 1000)
    let lastLine = 0
    const pollOnce = async (): Promise<void> => {
      try {
        // Only complete lines: the helper may be part-way through writing the last one.
        const pieces = (await readFile(paths.progress, 'utf8')).split('\n')
        pieces.pop()
        const lines = pieces.filter(Boolean)
        for (const line of lines.slice(lastLine)) {
          let p: { token?: unknown; stage?: unknown; done?: unknown; total?: unknown }
          try {
            p = JSON.parse(line) as typeof p
          } catch {
            continue
          }
          if (p.token === token && typeof p.stage === 'string' && typeof p.done === 'number' && typeof p.total === 'number') {
            opts.onProgress?.({ stage: p.stage, done: p.done, total: p.total })
          }
        }
        lastLine = lines.length
      } catch {
        // No progress yet.
      }
    }
    const poll = setInterval(() => void pollOnce(), deps.pollMs ?? 250)
    opts.onProgress?.({ stage: 'waiting-for-permission', done: 0, total: 0 })

    let launchError: unknown = null
    try {
      await (deps.runner ?? runCommand)(launch.file, launch.args, { timeout: deps.launchTimeoutMs ?? 4 * 60 * 60 * 1000, signal: controller.signal })
    } catch (error) {
      launchError = error
    } finally {
      clearInterval(alive)
      clearInterval(poll)
      opts.signal?.removeEventListener('abort', onAbort)
    }
    await pollOnce()

    const helperStarted = await stat(paths.progress).then(() => true, () => false)
    const result = await readResult(paths.result, token)
    if (result) return { kind: 'result', result }
    if (!helperStarted) {
      if (declinedLaunch(launchError, deps.platform)) return { kind: 'declined' }
      if (controller.signal.aborted || opts.signal?.aborted) return { kind: 'cancelled' }
    }
    return { kind: 'no-result' }
  } catch {
    return { kind: 'no-result' }
  } finally {
    release()
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}
