/**
 * The helper's work for a copy job (version 3, kind "copy"): one read-only pass over a whole card into a file the
 * person chose. The job carries the card's id, size and layout, and the folder and file name. The helper lists the
 * drives again and refuses if the card is not the one the person confirmed. It opens the card for reading only.
 *
 * Exit codes: 0 done, 2 wrong arguments, 3 refused before anything was made, 4 incomplete or failed.
 * Results go to result.json in the job folder, each line with the job's token.
 */
import { appendFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Drive, Partition } from '../types'
import { checkDrive, MAX_CARD_BYTES } from '../safety'
import { JOB_FILE, jobPaths, jobPartitions, readJobFileWith, isRecord, isSafePath, safeInt, hex64, text, validPartitions, canonical } from './job'
import { isInside, isValidDriveId } from './guard'
import { partitionsMatch } from './check'
import { copyCard, COPY_KIND, COPY_VERSION, type CopyOutcome, type ReadOnlyCard } from './copy-card'
import { unmountForCopy, type Unmounted } from './unmount'
import { runWindows } from './platform'
import { DEFAULTS, makeWatch, type HelperDeps } from './helper-run'
import { createHash } from 'node:crypto'

export interface CopyJob {
  version: typeof COPY_VERSION
  kind: typeof COPY_KIND
  targetId: string
  targetName: string
  expectedSize: number
  partitions: Partition[]
  destFolder: string
  baseName: string
  /** true only when the person chose to copy past bad spots (they are filled with zeros and listed in the record). */
  gapsAllowed: boolean
  token: string
  digest: string
}

type CopyFields = Omit<CopyJob, 'version' | 'kind' | 'digest'>
const FIELD_KEYS = ['targetId', 'targetName', 'expectedSize', 'partitions', 'destFolder', 'baseName', 'gapsAllowed', 'token'] as const
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/

export function copyDigest(fields: CopyFields): string {
  const picked: Record<string, unknown> = {}
  for (const key of FIELD_KEYS) picked[key] = fields[key]
  return createHash('sha256').update(`v${COPY_VERSION}|${COPY_KIND}|${canonical(picked)}`).digest('hex')
}

export function validateCopyJob(raw: unknown, platform: NodeJS.Platform): { ok: true; job: CopyJob } | { ok: false; reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: 'not an object' }
  const expected = ['version', 'kind', 'digest', ...FIELD_KEYS].sort().join(',')
  if (Object.keys(raw).sort().join(',') !== expected) return { ok: false, reason: 'unexpected or missing fields' }
  if (raw.version !== COPY_VERSION || raw.kind !== COPY_KIND) return { ok: false, reason: 'not a copy job' }
  if (typeof raw.targetId !== 'string' || !isValidDriveId(raw.targetId, platform)) return { ok: false, reason: 'bad target id' }
  if (!text(raw.targetName, 200)) return { ok: false, reason: 'bad target name' }
  if (!safeInt(raw.expectedSize, 1, MAX_CARD_BYTES)) return { ok: false, reason: 'bad card size' }
  if (!validPartitions(raw.partitions)) return { ok: false, reason: 'bad partitions' }
  if (typeof raw.destFolder !== 'string' || !isSafePath(raw.destFolder, process.platform)) return { ok: false, reason: 'bad folder' }
  if (typeof raw.baseName !== 'string' || !NAME.test(raw.baseName)) return { ok: false, reason: 'bad file name' }
  if (typeof raw.gapsAllowed !== 'boolean') return { ok: false, reason: 'bad gaps choice' }
  if (!hex64(raw.token)) return { ok: false, reason: 'bad token' }
  if (typeof raw.digest !== 'string' || !hex64(raw.digest)) return { ok: false, reason: 'bad digest' }
  if (copyDigest(raw as unknown as CopyFields) !== raw.digest) return { ok: false, reason: 'job changed after it was written' }
  return { ok: true, job: raw as unknown as CopyJob }
}

export async function writeCopyJob(folder: string, input: CopyFields, platform: NodeJS.Platform = process.platform): Promise<string> {
  const fields: CopyFields = { ...input, partitions: jobPartitions(input.partitions) }
  const job = { version: COPY_VERSION, kind: COPY_KIND, ...fields, digest: copyDigest(fields) }
  const verdict = validateCopyJob(job, platform)
  if (!verdict.ok) throw new Error(`refusing to write an invalid copy job: ${verdict.reason}`)
  const path = join(folder, JOB_FILE)
  await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
  return path
}

/** remountFailed lists partitions the copy could not mount again: the person is told which, and why. */
type Remount = { remountFailed: Array<{ mountPath: string; reason: string }> }
type Result =
  | ({ token: string; status: 'done'; path: string; recordPath: string; bytes: number; sha256: string; gaps: Array<{ offset: number; length: number }> } & Remount)
  | ({ token: string; status: 'refused'; reason: string; message?: string } & Remount)
  | ({ token: string; status: 'incomplete'; reason: string; position: number | null; message: string } & Remount)

export async function runCopyHelper(argv: string[], overrides: Partial<HelperDeps> = {}): Promise<number> {
  const deps: HelperDeps = { ...DEFAULTS, ...overrides }
  if (!deps.flashingEnabled) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'not-allowed' }) + '\n')
    return 3
  }
  if (argv.length !== 1) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: 'bad-arguments' }) + '\n')
    return 2
  }
  const verdict = await readJobFileWith(argv[0]!, deps.platform, validateCopyJob)
  if (!verdict.ok) {
    process.stdout.write(JSON.stringify({ status: 'refused', reason: verdict.reason }) + '\n')
    return 3
  }
  const job = verdict.job
  const paths = jobPaths(dirname(argv[0]!))
  type Body = Result extends infer R ? (R extends unknown ? Omit<R, 'remountFailed'> : never) : never
  const finish = async (result: Body, remount: Remount = { remountFailed: [] }): Promise<number> => {
    const full = { ...result, ...remount } as Result
    await writeFile(paths.result, JSON.stringify(full), { mode: 0o644 })
    if (full.status === 'done') return 0
    return full.status === 'refused' ? 3 : 4
  }

  const controller = new AbortController()
  const tick = makeWatch(paths, deps, controller)
  const timer = setInterval(() => void tick(), deps.pollMs)
  timer.unref()
  try {
    await tick()
    // The card must still be the one the person confirmed: listed again, sized and laid out the same, and not refused by the safety rules.
    const list = await deps.listDrives(deps.platform)
    const drive: Drive | undefined = list.find((d) => d.id === job.targetId)
    if (!drive || drive.size !== job.expectedSize || !partitionsMatch(job.partitions, drive.partitions) || !checkDrive(drive).ok) {
      return finish({ token: job.token, status: 'refused', reason: 'changed' })
    }
    // Refused when the folder is on the card itself.
    for (const p of drive.partitions) {
      if (p.mountPath && isInside(job.destFolder, p.mountPath, deps.platform)) {
        return finish({ token: job.token, status: 'refused', reason: 'on-card' })
      }
    }
    const folderStat = await stat(job.destFolder).catch(() => null)
    const owner = process.getuid?.() === 0 && folderStat ? { uid: folderStat.uid, gid: folderStat.gid } : null

    // Linux and macOS: unmount first, the way the write path does (no data changes), and mount again afterwards.
    // Windows: the card cannot be unmounted without clearing it, so it is read while mounted, read a second time
    // and compared, after the card's buffers are flushed (Write-VolumeCache changes no data).
    const windows = deps.platform === 'win32'
    let unmount: Unmounted | null = null
    if (!windows) {
      const r = await unmountForCopy(deps.platform, drive, deps.runner)
      if (!r.ok) return finish({ token: job.token, status: 'refused', reason: 'in-use', message: r.reason })
      unmount = r.unmounted
    } else {
      await appendFile(paths.progress, JSON.stringify({ token: job.token, stage: 'note', text: 'Windows takes two reads of the card: the copy, then a check that the card did not change.' }) + '\n', { mode: 0o644 }).catch(() => undefined)
    }
    const letters = windows ? drive.partitions.map((p) => /^([A-Z]):\\$/i.exec(p.mountPath ?? '')?.[1]).filter((l): l is string => typeof l === 'string') : []
    const flush = windows
      ? async () => {
          for (const letter of letters) await runWindows(deps.runner, `Write-VolumeCache -DriveLetter '${letter.toUpperCase()}'`, { timeout: 60_000 })
        }
      : undefined

    let outcome: CopyOutcome
    let remount: Remount = { remountFailed: [] }
    // Set when the card could not be opened for reading with EPERM (macOS removable-volume permission).
    const denied = { value: false }
    try {
      outcome = await copyCard({
        openCard: async (): Promise<ReadOnlyCard> => {
          // Only the read purpose is ever asked for; the handle is wrapped so that only read and close exist.
          const h = await deps.openDevice(job.targetId, 'read').catch((error: unknown) => {
            if ((error as { code?: unknown } | null)?.code === 'EPERM') denied.value = true
            throw error
          })
          return { read: (b, o, l, p) => h.read(b, o, l, p), close: () => h.close() }
        },
        cardBytes: job.expectedSize,
        partitions: job.partitions,
        destFolder: job.destFolder,
        baseName: job.baseName,
        owner,
        signal: controller.signal,
        gapsAllowed: job.gapsAllowed,
        twoReads: windows,
        flush,
        onProgress: (done, total, stage) => {
          void appendFile(paths.progress, JSON.stringify({ token: job.token, stage, done, total }) + '\n', { mode: 0o644 }).catch(() => undefined)
        }
      })
    } finally {
      // Mount again after a stop or an error too. Whatever fails here is reported in the result.
      if (unmount) remount = { remountFailed: (await unmount.remount()).failed }
    }
    if (denied.value && outcome.status !== 'done') {
      // Nothing was copied, and the card was only read. The page explains the macOS setting.
      return finish({ token: job.token, status: 'incomplete', reason: 'not-permitted', position: null, message: 'The card could not be opened for reading.' }, remount)
    }
    if (outcome.status === 'done') {
      return finish({ token: job.token, status: 'done', path: outcome.path, recordPath: outcome.recordPath, bytes: outcome.bytes, sha256: outcome.sha256, gaps: outcome.gaps }, remount)
    }
    if (outcome.reason === 'exists' || outcome.reason === 'too-little-room' || outcome.reason === 'bad-folder' || outcome.reason === 'bad-name' || outcome.reason === 'on-card') {
      return finish({ token: job.token, status: 'refused', reason: outcome.reason }, remount)
    }
    return finish({ token: job.token, status: 'incomplete', reason: outcome.reason, position: outcome.position, message: outcome.message }, remount)
  } finally {
    clearInterval(timer)
  }
}
