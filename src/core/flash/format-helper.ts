/**
 * The privileged helper's work for a games card. It runs with administrator rights, for one format, and trusts nothing:
 * the job is checked field by field, the drives are listed again right before each change, and the same refusals run
 * again. It has no Electron imports. helper.ts sends format jobs here when the job's "kind" says so.
 *
 * Order: validate the job; check the tools; list and check; unmount (Linux); list and check again right before the
 * first change; partition; (Linux) list again and check the new partition's name; make the exFAT file system.
 * Exit codes: 0 done, 3 refused before anything changed, 4 failed. The result goes to result.json in the job folder.
 */
import { access, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Drive } from '../types'
import { listDrives as realListDrives } from '../drives'
import { FLASHING_ENABLED } from './switch'
import { jobPaths } from './job'
import { readFormatJob, type FormatJob } from './format-job'
import { decideFormat } from './format-look'
import { linuxPartitionDevice, linuxSteps, macStep, MKFS_EXFAT_PATHS, windowsStep, type FormatSpec, type FormatStep } from './format-plan'
import { runCommand, type CommandRunner } from './platform'

export interface FormatHelperDeps {
  platform: NodeJS.Platform
  listDrives: (platform: NodeJS.Platform) => Promise<Drive[]>
  runner: CommandRunner
  flashingEnabled: boolean
  /** True when a program exists at this path. Checked before anything changes. */
  exists: (path: string) => Promise<boolean>
  /** Partition-table reread, Linux only. Best effort. */
  partprobe: string
  umount: string
}

const DEFAULTS: FormatHelperDeps = {
  platform: process.platform,
  listDrives: realListDrives,
  runner: runCommand,
  flashingEnabled: FLASHING_ENABLED,
  exists: (path) => access(path).then(() => true, () => false),
  partprobe: '/usr/sbin/partprobe',
  umount: '/usr/bin/umount'
}

export type FormatResult =
  | { token: string; status: 'done' }
  | { token: string; status: 'refused'; reason: string }
  | { token: string; status: 'failed'; reason: string; cardTouched: boolean }

/** The one place the helper decides "the card was touched". Unknown counts as touched. */
function failedAfter(token: string, reason: string, touched: boolean): FormatResult {
  return { token, status: 'failed', reason, cardTouched: touched }
}

/**
 * Lists the drives and runs the checks against the job's card. The first look reads the card's files (they are readable
 * while it is mounted); the second look, after the unmount, does not. Returns the card or the refusal reason.
 */
async function confirmCard(job: FormatJob, deps: FormatHelperDeps, recheck: boolean): Promise<{ ok: true; drive: Drive } | { ok: false; reason: string }> {
  let list: Drive[]
  try {
    list = await deps.listDrives(deps.platform)
  } catch {
    return { ok: false, reason: 'The computer could not list its drives.' }
  }
  const fresh = list.find((d) => d.id === job.targetId)
  if (!fresh) return { ok: false, reason: 'The card is no longer listed.' }
  const decision = await decideFormat(
    { id: job.targetId, name: job.targetName, size: job.expectedSize, partitions: job.partitions },
    list,
    job.systemCards,
    deps.platform,
    job.rememberedFingerprints,
    [],
    recheck
  )
  if (!decision.ok) return { ok: false, reason: decision.text }
  return { ok: true, drive: fresh }
}

/** The steps for this system, from the job's values. Throws only if a value is bad, which validation already refused. */
function stepsFor(job: FormatJob, platform: NodeJS.Platform, mkfsPath: string | null): { first: FormatStep; mkfs: ((part: string) => FormatStep) | null } {
  const spec: FormatSpec = { id: job.targetId, label: job.label, size: job.expectedSize }
  if (platform === 'linux') {
    const steps = linuxSteps(spec, mkfsPath ?? '/usr/sbin/mkfs.exfat')
    return { first: steps.partition, mkfs: steps.mkfs }
  }
  if (platform === 'darwin') return { first: macStep(spec), mkfs: null }
  return { first: windowsStep(spec), mkfs: null }
}

/** Runs the whole format. Each failure says whether the card may have changed. */
export async function formatInHelper(job: FormatJob, overrides: Partial<FormatHelperDeps> = {}): Promise<FormatResult> {
  const deps: FormatHelperDeps = { ...DEFAULTS, ...overrides }
  const platform = deps.platform
  const token = job.token

  // Tools first: a missing program is refused before any change.
  let mkfsPath: string | null = null
  if (platform === 'linux') {
    if (!(await deps.exists('/usr/sbin/sfdisk'))) return { token, status: 'refused', reason: 'sfdisk is not installed on this computer.' }
    for (const candidate of MKFS_EXFAT_PATHS) {
      if (await deps.exists(candidate)) {
        mkfsPath = candidate
        break
      }
    }
    if (!mkfsPath) return { token, status: 'refused', reason: 'mkfs.exfat is not installed on this computer, so no exFAT card can be made here.' }
  }

  // The first look: the card must be the one confirmed.
  const first = await confirmCard(job, deps, false)
  if (!first.ok) return { token, status: 'refused', reason: first.reason }

  const steps = stepsFor(job, platform, mkfsPath)

  if (platform === 'linux') {
    // Unmount changes no data. Everything after it must look at the card again.
    for (const part of first.drive.partitions) {
      if (!part.mountPath) continue
      try {
        await deps.runner(deps.umount, [part.mountPath], { timeout: 60_000 })
      } catch {
        return failedAfter(token, 'A partition of the card could not be unmounted. Nothing was changed.', false)
      }
    }
  }

  // The drive is listed again right before the first change, so a card swapped in between is refused.
  const second = await confirmCard(job, deps, true)
  if (!second.ok) return { token, status: 'refused', reason: second.reason }

  // The first change. From here, a failure may have changed the card.
  try {
    const out = await deps.runner(steps.first.file, steps.first.args, { timeout: steps.first.timeout, input: steps.first.input })
    if (platform === 'win32' && /REFUSED-/.test(out.stdout)) {
      return { token, status: 'refused', reason: 'Windows refused the format: the card did not match what was confirmed.' }
    }
  } catch (error) {
    const out = String((error as { stdout?: unknown }).stdout ?? '')
    if (platform === 'win32' && /REFUSED-/.test(out)) {
      return { token, status: 'refused', reason: 'Windows refused the format: the card did not match what was confirmed.' }
    }
    return failedAfter(token, 'The partition step did not finish. The card may be partly changed.', true)
  }

  if (platform === 'win32') return { token, status: 'done' }
  if (platform === 'darwin') return { token, status: 'done' }

  // Linux: ask the kernel to reread the table, then check the new partition before making the file system on it.
  await deps.runner(deps.partprobe, [job.targetId], { timeout: 60_000 }).catch(() => undefined)
  let after: Drive | undefined
  try {
    after = (await deps.listDrives(platform)).find((d) => d.id === job.targetId)
  } catch {
    return failedAfter(token, 'The card could not be listed after the partition step.', true)
  }
  const partDevice = linuxPartitionDevice(job.targetId)
  if (!after || after.size !== job.expectedSize || after.partitions.length !== 1) {
    return failedAfter(token, 'The card does not show the one partition expected. Nothing more was written.', true)
  }
  if (!partDevice || after.partitions[0]!.device !== partDevice) {
    return failedAfter(token, 'The new partition is not the one expected for this card. Nothing more was written.', true)
  }
  const mkfs = steps.mkfs!(partDevice)
  try {
    await deps.runner(mkfs.file, mkfs.args, { timeout: mkfs.timeout })
  } catch {
    return failedAfter(token, 'The exFAT file system could not be made. The card is not ready.', true)
  }
  return { token, status: 'done' }
}

/**
 * Entry used by helper.ts for a format job. Writes result.json and returns the exit code.
 * Nothing is written to the card here: that is done by formatInHelper.
 */
export async function runFormatHelper(argv: string[], overrides: Partial<FormatHelperDeps> = {}): Promise<number> {
  const deps: FormatHelperDeps = { ...DEFAULTS, ...overrides }
  if (!deps.flashingEnabled) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'not-allowed' }) + '\n')
    return 3
  }
  if (argv.length !== 1) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'bad-arguments' }) + '\n')
    return 2
  }
  const verdict = await readFormatJob(argv[0]!, deps.platform)
  if (!verdict.ok) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: verdict.reason }) + '\n')
    return 3
  }
  const result = await formatInHelper(verdict.job, deps)
  const path = jobPaths(dirname(argv[0]!)).result
  await writeFile(path, JSON.stringify(result), { mode: 0o644 })
  return result.status === 'done' ? 0 : result.status === 'refused' ? 3 : 4
}
