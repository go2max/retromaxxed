/**
 * The app's entry to flashing. The main process calls startFlash() and cancelFlash(). Nothing here has
 * Electron imports. Windows and macOS launch paths are UNTESTED on those systems (see platform.ts).
 */
import { readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { Drive } from '../types'
import { listDrives as realListDrives } from '../drives'
import type { FlashOutcome, FlashProgress, FlashRefusal, FlashTarget, ImageCheck } from '../move-types'
import { checkFlash, resolveForCheck, type SourceCard } from './check'
import { tryAcquireFlashLock } from './lock'
import { createJobFolder, jobPaths, newToken, writeJob } from './job'
import { privilegedLaunch, runCommand, type CommandRunner } from './platform'
import { checkCardAccess, type RawOpen } from './mac-access'
import { hashImageFile } from './write'
import { FLASHING_ENABLED } from './switch'

export { FLASHING_ENABLED } from './switch'
export { assertNoFlash, FlashBusyError, isFlashRunning } from './lock'

export interface FlashRequest {
  target: FlashTarget
  image: ImageCheck
  sourceCard: SourceCard | null
  /** From data/systems.json for the system being flashed. */
  minCardBytes: number
  /** Default true. false: the user skipped the read-back; the write is reported as checked: false. */
  verify?: boolean
  onProgress?: (progress: FlashProgress) => void
}

export interface FlashDeps {
  /** Overrides FLASHING_ENABLED. Tests only. */
  enabled?: boolean
  platform: NodeJS.Platform
  listDrives: (platform: NodeJS.Platform) => Promise<Drive[]>
  runner: CommandRunner
  /** The Electron binary (packaged) or node (development). */
  execPath: string
  /** The helper entry file (helper.js once built). */
  helperPath: string
  jobRoot?: string
  protectedPaths?: string[]
  pollMs?: number
  /** macOS card check (mac-access.ts). Tests inject it; the app uses the real open. */
  rawOpen?: RawOpen
  /** How long the helper may run, including the wait for the password prompt. */
  launchTimeoutMs?: number
}

export const defaultFlashDeps = (helperPath: string): FlashDeps => ({
  platform: process.platform,
  listDrives: realListDrives,
  runner: runCommand,
  execPath: process.execPath,
  helperPath,
  launchTimeoutMs: 4 * 60 * 60 * 1000
})

const REFUSALS: FlashRefusal[] = ['not-allowed', 'too-small', 'image-on-card', 'is-source-card', 'changed']
const FAILURES = ['card-removed', 'did-not-match', 'cancelled', 'not-permitted', 'other'] as const

interface Running {
  folder: string
  controller: AbortController
}
let running: Running | null = null

/**
 * Stops a write that is running. The helper sees the cancel file and stops at the next block. Before the helper
 * has started (the password prompt is still open), the launch itself is stopped. Once it has started, the launch
 * is left alone: stopping the privileged process in the middle of a write is not safe.
 */
export async function cancelFlash(): Promise<boolean> {
  if (!running) return false
  const paths = jobPaths(running.folder)
  await writeFile(paths.cancel, '').catch(() => undefined)
  const helperStarted = await stat(paths.progress).then(() => true, () => false)
  if (!helperStarted) running.controller.abort()
  return true
}

/** The result the helper wrote, if it wrote one for this job's token. */
async function readResult(path: string, token: string): Promise<unknown> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as { token?: unknown }
    return parsed.token === token ? parsed : null
  } catch {
    return null
  }
}

function toOutcome(raw: unknown): FlashOutcome | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.status === 'done') return { status: 'done', bytes: 0, checked: r.checked === true }
  if (r.status === 'refused' && REFUSALS.includes(r.reason as FlashRefusal)) return { status: 'refused', reason: r.reason as FlashRefusal }
  if (r.status === 'failed') {
    const o = r.outcome as Record<string, unknown> | undefined
    if (o && o.status === 'failed' && FAILURES.includes(o.reason as (typeof FAILURES)[number]) && typeof o.cardTouched === 'boolean') {
      return { status: 'failed', reason: o.reason as (typeof FAILURES)[number], cardTouched: o.cardTouched }
    }
  }
  return null
}

/** True when the person said no to the password prompt. Each system reports this its own way. */
function declined(error: unknown, platform: NodeJS.Platform): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
  const text = `${String(e.stdout ?? '')}\n${String(e.stderr ?? '')}`
  if (platform === 'linux') return e.code === 126 || e.code === 127
  if (platform === 'darwin') return /-128\b|User canceled/i.test(text)
  if (platform === 'win32') return /DECLINED/.test(text) || e.code === 1223
  return false
}

/**
 * Writes the image to the card. Refuses, without asking for permission, while FLASHING_ENABLED is false.
 * Only one write can run at a time; a second call is refused.
 */
export async function startFlash(request: FlashRequest, deps: FlashDeps): Promise<FlashOutcome> {
  if (!(deps.enabled ?? FLASHING_ENABLED)) return { status: 'refused', reason: 'not-allowed' }
  if (request.image.ok !== true) return { status: 'failed', reason: 'other', cardTouched: false }
  const release = tryAcquireFlashLock(request.target.id)
  if (!release) return { status: 'refused', reason: 'not-allowed' }

  let folder: string | null = null
  try {
    const platform = deps.platform
    const list = await deps.listDrives(platform)
    const r = await resolveForCheck(list, request.image, { platform, minCardBytes: request.minCardBytes, protectedPaths: deps.protectedPaths })
    const check = checkFlash(request.target, r.drives, r.image, request.sourceCard, r.options)
    if (!check.ok) return { status: 'refused', reason: check.reason }

    folder = await createJobFolder(deps.jobRoot ?? tmpdir())
    const token = newToken()
    const jobPath = await writeJob(
      folder,
      {
        targetId: request.target.id,
        targetName: request.target.name,
        expectedSize: request.target.size,
        partitions: request.target.partitions,
        sourceCard: request.sourceCard,
        minCardBytes: request.minCardBytes,
        imagePath: request.image.path,
        imageSize: request.image.size,
        imageSha256: request.image.sha256,
        verify: request.verify !== false,
        token
      },
      platform
    )
    const launch = privilegedLaunch(platform, { execPath: deps.execPath, helperPath: deps.helperPath, jobPath })
    if (!launch) return { status: 'failed', reason: 'other', cardTouched: false }

    const paths = jobPaths(folder)
    const controller = new AbortController()
    running = { folder, controller }
    // macOS: the removable-volume question comes first (the card check), then the password. Refused: nothing starts.
    const access = await checkCardAccess(request.target.id, platform, deps.rawOpen)
    if (access === 'not-permitted') {
      running = null
      return { status: 'failed', reason: 'not-permitted', cardTouched: false }
    }
    if (controller.signal.aborted) {
      running = null
      return { status: 'failed', reason: 'cancelled', cardTouched: false }
    }
    request.onProgress?.({ stage: 'waiting-for-permission', done: 0, total: 0 })

    // The app says it is still here; the helper stops if this goes quiet.
    const alive = setInterval(() => void writeFile(paths.alive, String(Date.now())).catch(() => undefined), 1000)
    let lastLine = 0
    const pollOnce = async () => {
      try {
        // Only complete lines: the helper may be part-way through writing the last one.
        const pieces = (await readFile(paths.progress, 'utf8')).split('\n')
        pieces.pop()
        const lines = pieces.filter(Boolean)
        for (const line of lines.slice(lastLine)) {
          let p: { token?: unknown; stage?: FlashProgress['stage']; done?: number; total?: number }
          try {
            p = JSON.parse(line)
          } catch {
            continue
          }
          if (p.token === token && typeof p.done === 'number' && typeof p.total === 'number' && p.stage) {
            request.onProgress?.({ stage: p.stage, done: p.done, total: p.total })
          }
        }
        lastLine = lines.length
      } catch {
        // no progress yet
      }
    }
    const poll = setInterval(() => void pollOnce(), deps.pollMs ?? 250)

    let launchError: unknown = null
    try {
      await deps.runner(launch.file, launch.args, { timeout: deps.launchTimeoutMs ?? 4 * 60 * 60 * 1000, signal: controller.signal })
    } catch (error) {
      launchError = error
    } finally {
      clearInterval(alive)
      clearInterval(poll)
      running = null
    }
    // Deliver any progress the helper wrote after the last poll.
    await pollOnce()

    const helperStarted = await stat(paths.progress).then(() => true, () => false)
    const result = await readResult(paths.result, token)
    const outcome = toOutcome(result)
    if (outcome) {
      if (outcome.status === 'done') {
        const bytes = (result as { bytes?: number }).bytes
        // Only a check that really ran counts as checked: the helper's flag must agree with the request.
        return { status: 'done', bytes: typeof bytes === 'number' ? bytes : request.image.size, checked: request.verify !== false && outcome.checked }
      }
      return outcome
    }
    if (!helperStarted) {
      if (declined(launchError, platform)) return { status: 'declined' }
      if (controller.signal.aborted) return { status: 'failed', reason: 'cancelled', cardTouched: false }
      return { status: 'failed', reason: 'other', cardTouched: false }
    }
    return { status: 'failed', reason: controller.signal.aborted ? 'cancelled' : 'other', cardTouched: true }
  } catch {
    return { status: 'failed', reason: 'other', cardTouched: false }
  } finally {
    release()
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** What a dry run finds. Nothing on the computer or the card is changed to make it. */
export type FlashPlan =
  | { status: 'ready'; bytes: number; steps: string[]; problems: string[] }
  | { status: 'refused'; reason: FlashRefusal }
  | { status: 'failed'; reason: 'other' | 'cancelled'; problems: string[] }

/**
 * Dry run: everything up to, not including, the first changing command. It hashes the image, lists the
 * drives, runs the checks, and checks the launch paths. It returns the steps a real write would take, so
 * the app can show them. It works with the switch off, because it changes nothing.
 */
export async function planFlash(request: FlashRequest, deps: FlashDeps): Promise<FlashPlan> {
  const platform = deps.platform
  if (request.image.ok !== true) return { status: 'failed', reason: 'other', problems: ['The image did not pass its check.'] }
  const image = request.image
  const hash = await hashImageFile(image.path, image.size)
  if (hash !== image.sha256) return { status: 'failed', reason: 'other', problems: ['The image has changed since it was checked.'] }

  let list: Drive[]
  try {
    list = await deps.listDrives(platform)
  } catch {
    return { status: 'failed', reason: 'other', problems: ['The computer could not list its drives.'] }
  }
  const r = await resolveForCheck(list, image, { platform, minCardBytes: request.minCardBytes, protectedPaths: deps.protectedPaths })
  const check = checkFlash(request.target, r.drives, r.image, request.sourceCard, r.options)
  if (!check.ok) return { status: 'refused', reason: check.reason }

  const problems: string[] = []
  const sampleJob = platform === 'win32' ? 'C:\\rk3326-flash-check\\job.json' : '/tmp/rk3326-flash-check/job.json'
  const launch = privilegedLaunch(platform, { execPath: deps.execPath, helperPath: deps.helperPath, jobPath: sampleJob })
  if (!launch) problems.push('The app or its helper is in a folder whose path this system cannot safely pass to the administrator prompt (for Windows: double quotes, backticks or curly quotes). Move the app to another folder, then try again.')

  const id = request.target.id
  const steps = [
    'Ask for administrator permission (the password prompt). Declining changes nothing.',
    'The helper lists the drives again and checks the card is the one you confirmed.'
  ]
  if (platform === 'linux') {
    const mounted = request.target.partitions.filter((p) => p.mountPath).map((p) => p.mountPath)
    steps.push(mounted.length ? `Unmount the card's partitions: ${mounted.map((m) => `/usr/bin/umount ${m}`).join('; ')}` : 'Nothing to unmount.')
  } else if (platform === 'darwin') {
    steps.push(`Unmount the disk: diskutil unmountDisk force ${id}`)
  } else if (platform === 'win32') {
    steps.push(`Clear the card (removes every partition): Clear-Disk on disk ${id}`)
  }
  steps.push(
    'Check the card again. Windows: no partitions must be left.',
    'Zero the first 1 MB, so no old partition table can survive a stop.',
    'Write everything after the first 1 MB, then read it back and compare it with the image.',
    'Write the first 1 MB (the partition table) last, then read back the whole card and compare its SHA-256 with the image.',
    platform === 'win32' ? 'Rescan the disk and hide its drive letters while the check runs.' : 'Ask the system to reread the partition table, if it can.',
    platform === 'win32' ? 'After both checks pass, give the drive letters back.' : 'Done. Nothing else is changed.'
  )
  return { status: 'ready', bytes: image.size, steps, problems }
}
