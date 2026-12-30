/**
 * The job file: everything the privileged helper needs, written by the app into a private folder.
 * The helper trusts none of it. It validates every field, checks the folder and file, and checks the
 * digest, which catches any edit made after the file was written.
 */
import { createHash, randomBytes } from 'node:crypto'
import { chmod, lstat, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import type { Partition } from '../types'
import { MAX_CARD_BYTES } from '../safety'
import { isValidDriveId } from './guard'

export const JOB_VERSION = 1
/** Version 2: the composed job (see compose.ts). Its own strict validation; the digest covers its own fields. */
export const COMPOSED_VERSION = 2
export const FOLDER_PREFIX = 'rk3326-flash-'
export const JOB_FILE = 'job.json'
export const PROGRESS_FILE = 'progress.jsonl'
export const RESULT_FILE = 'result.json'
export const CANCEL_FILE = 'cancel'
export const ALIVE_FILE = 'alive'
const MAX_JOB_BYTES = 64 * 1024
/** Images are read from disk; a handheld image is a few GB. This only stops nonsense values. */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024 * 1024
const MAX_PARTITIONS = 64
const CONTROL = /[\u0000-\u001f\u007f]/

export interface JobSourceCard {
  id: string
  size: number
  partitions: Partition[]
}

export interface JobFields {
  targetId: string
  targetName: string
  expectedSize: number
  partitions: Partition[]
  sourceCard: JobSourceCard | null
  minCardBytes: number
  imagePath: string
  imageSize: number
  imageSha256: string
  /** false when the user skipped the read-back. The helper then writes without reading the card back. */
  verify: boolean
  /** Random, per job. The helper repeats it in every result so the app can match them up. */
  token: string
}

export interface FlashJob extends JobFields {
  version: typeof JOB_VERSION
  digest: string
}

const FIELD_KEYS = [
  'targetId', 'targetName', 'expectedSize', 'partitions', 'sourceCard', 'minCardBytes',
  'imagePath', 'imageSize', 'imageSha256', 'verify', 'token'
] as const

export function newToken(): string {
  return randomBytes(32).toString('hex')
}

/** A canonical form, so the digest does not depend on key order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export function digestOf(fields: JobFields): string {
  const picked: Record<string, unknown> = {}
  for (const key of FIELD_KEYS) picked[key] = fields[key]
  return createHash('sha256').update(`v${JOB_VERSION}|${canonical(picked)}`).digest('hex')
}

type Verdict = { ok: true; job: FlashJob } | { ok: false; reason: string }

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const safeInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
export const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !CONTROL.test(v)
export const hex64 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)

function validPartition(p: unknown): p is Partition {
  if (!isRecord(p)) return false
  const keys = Object.keys(p).sort().join(',')
  // The volume id is optional: a job without one is checked as before, and one with it must be a short text.
  if (keys !== 'filesystem,label,mountPath,size' && keys !== 'filesystem,label,mountPath,size,volumeId') return false
  return (p.label === null || text(p.label, 256)) &&
    (p.filesystem === null || text(p.filesystem, 64)) &&
    (p.mountPath === null || text(p.mountPath, 4096)) &&
    (p.size === null || safeInt(p.size, 0, MAX_CARD_BYTES)) &&
    (p.volumeId === undefined || p.volumeId === null || text(p.volumeId, 128))
}

/**
 * The partition fields a job carries: exactly the five the helper checks (validPartition), volume id included. The OS listing adds more (the
 * device name, the real label): those stay in the app, so a job the helper would refuse is never written.
 */
export function jobPartitions(list: Partition[]): Partition[] {
  return list.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mountPath: p.mountPath, volumeId: p.volumeId ?? null }))
}

export function validPartitions(list: unknown): list is Partition[] {
  return Array.isArray(list) && list.length <= MAX_PARTITIONS && list.every(validPartition)
}

const CURLY_QUOTES = /[\u2018-\u201b]/

/**
 * A path the helper may use. It must be absolute for the platform, with no control characters and no
 * parent-folder steps. Other characters, including letters from any language and apostrophes, are allowed:
 * they are never put into a shell. Windows also refuses double quotes, backticks and curly quotes, which
 * PowerShell treats as quoting characters.
 */
export function isSafePath(path: string, platform: NodeJS.Platform): boolean {
  if (path.length === 0 || path.length > 4096 || CONTROL.test(path)) return false
  if (platform === 'win32') {
    return /^[A-Za-z]:\\/.test(path) && !/["`]/.test(path) && !CURLY_QUOTES.test(path) && !path.split(/[\\/]/).includes('..')
  }
  return isAbsolute(path) && !path.split('/').includes('..')
}

/** Checks a parsed job from scratch. Returns the job with its digest verified, or the first reason it is refused. */
export function validateJob(raw: unknown, platform: NodeJS.Platform): Verdict {
  if (!isRecord(raw)) return { ok: false, reason: 'not an object' }
  const expected = ['version', 'digest', ...FIELD_KEYS].sort().join(',')
  if (Object.keys(raw).sort().join(',') !== expected) return { ok: false, reason: 'unexpected or missing fields' }
  if (raw.version !== JOB_VERSION) return { ok: false, reason: 'unknown version' }

  if (typeof raw.targetId !== 'string' || !isValidDriveId(raw.targetId, platform)) return { ok: false, reason: 'bad target id' }
  if (!text(raw.targetName, 200)) return { ok: false, reason: 'bad target name' }
  if (!safeInt(raw.expectedSize, 1, MAX_CARD_BYTES)) return { ok: false, reason: 'bad expected size' }
  if (!validPartitions(raw.partitions)) return { ok: false, reason: 'bad partitions' }
  if (!safeInt(raw.minCardBytes, 0, MAX_CARD_BYTES)) return { ok: false, reason: 'bad minimum size' }

  const source = raw.sourceCard
  if (source !== null) {
    if (!isRecord(source) || Object.keys(source).sort().join(',') !== 'id,partitions,size') return { ok: false, reason: 'bad source card' }
    if (typeof source.id !== 'string' || !isValidDriveId(source.id, platform)) return { ok: false, reason: 'bad source card id' }
    if (!safeInt(source.size, 1, MAX_CARD_BYTES) || !validPartitions(source.partitions)) return { ok: false, reason: 'bad source card' }
  }

  // Paths are on this computer, so they follow this computer's rules. The drive ids follow the target platform.
  if (typeof raw.imagePath !== 'string' || !isSafePath(raw.imagePath, process.platform)) return { ok: false, reason: 'bad image path' }
  if (!safeInt(raw.imageSize, 1, MAX_IMAGE_BYTES)) return { ok: false, reason: 'bad image size' }
  if (!hex64(raw.imageSha256)) return { ok: false, reason: 'bad image hash' }
  if (typeof raw.verify !== 'boolean') return { ok: false, reason: 'bad verify flag' }
  if (!hex64(raw.token)) return { ok: false, reason: 'bad token' }
  if (typeof raw.digest !== 'string' || !hex64(raw.digest)) return { ok: false, reason: 'bad digest' }

  const fields = raw as unknown as JobFields
  if (digestOf(fields) !== raw.digest) return { ok: false, reason: 'job changed after it was written' }
  return { ok: true, job: raw as unknown as FlashJob }
}

/** Creates a new private folder for one job: 0700 on Unix. */
export async function createJobFolder(root: string = tmpdir()): Promise<string> {
  const folder = await mkdtemp(join(root, FOLDER_PREFIX))
  if (process.platform !== 'win32') await chmod(folder, 0o700)
  return folder
}

/** Writes the job file. Refuses fields that would not pass validation on the helper's side. */
export async function writeJob(folder: string, fields: Omit<JobFields, 'token'> & { token?: string }, platform: NodeJS.Platform = process.platform): Promise<string> {
  const full: JobFields = { ...fields, token: fields.token ?? newToken() }
  const job = { version: JOB_VERSION, ...full, digest: digestOf(full) }
  const verdict = validateJob(job, platform)
  if (!verdict.ok) throw new Error(`refusing to write an invalid job: ${verdict.reason}`)
  const path = join(folder, JOB_FILE)
  await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
  return path
}

/**
 * Reads and checks a job file the helper was given. The folder must be a flash folder with mode 0700 and
 * not owned by root when the helper runs as root; the file must be a plain file, not writable by others.
 */
export async function readJobFile(path: string, platform: NodeJS.Platform = process.platform): Promise<Verdict> {
  return readJobFileWith(path, platform, validateJob)
}

/** Same folder and file checks for any job version. The validator decides what the JSON must look like. */
export async function readJobFileWith<T>(
  path: string,
  platform: NodeJS.Platform,
  validate: (raw: unknown, platform: NodeJS.Platform) => { ok: true; job: T } | { ok: false; reason: string }
): Promise<{ ok: true; job: T } | { ok: false; reason: string }> {
  if (!isSafePath(path, process.platform) || basename(path) !== JOB_FILE) return { ok: false, reason: 'bad job path' }
  const folder = dirname(path)
  if (!basename(folder).startsWith(FOLDER_PREFIX)) return { ok: false, reason: 'job is not in a flash folder' }
  try {
    const folderInfo = await lstat(folder)
    if (!folderInfo.isDirectory()) return { ok: false, reason: 'job folder is not a folder' }
    const fileInfo = await lstat(path)
    if (!fileInfo.isFile() || fileInfo.nlink !== 1) return { ok: false, reason: 'job is not a plain file' }
    if (fileInfo.size > MAX_JOB_BYTES) return { ok: false, reason: 'job file too large' }
    // Modes and owners are those of the computer this code runs on, whatever platform the job names.
    // Windows has no such modes: its private temporary folder is per user by default.
    if (process.platform !== 'win32') {
      if ((folderInfo.mode & 0o777) !== 0o700) return { ok: false, reason: 'job folder is not private' }
      if ((fileInfo.mode & 0o077) !== 0) return { ok: false, reason: 'job file is readable by others' }
      if (typeof process.getuid === 'function' && process.getuid() === 0 && folderInfo.uid === 0) {
        return { ok: false, reason: 'job folder belongs to root' }
      }
    }
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
    return validate(raw, platform)
  } catch {
    return { ok: false, reason: 'job could not be read' }
  }
}

/** The app's own folder for progress, results, cancel and alive files. Files written by the helper are world-readable. */
export function jobPaths(folder: string) {
  return {
    job: join(folder, JOB_FILE),
    progress: join(folder, PROGRESS_FILE),
    result: join(folder, RESULT_FILE),
    cancel: join(folder, CANCEL_FILE),
    alive: join(folder, ALIVE_FILE)
  }
}
