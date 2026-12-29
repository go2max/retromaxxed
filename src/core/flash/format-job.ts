/**
 * The job file for making a games card. It is separate from the write job (job.ts) so the write job's strict
 * checks stay as they are. The helper reads "kind" first and sends a format job here.
 * The helper trusts none of it: every field is checked, and the digest catches any edit made after the file was written.
 */
import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Partition } from '../types'
import { MAX_CARD_BYTES } from '../safety'
import { isValidDriveId } from './guard'
import { canonical, FOLDER_PREFIX, hex64, isRecord, isSafePath, JOB_FILE, newToken, safeInt, text, validPartitions } from './job'

export const FORMAT_JOB_VERSION = 2
export const FORMAT_KIND = 'format'
const MAX_FORMAT_JOB_BYTES = 64 * 1024
const MAX_SYSTEM_CARDS = 8

/** The card the person confirmed, and the cards that must not be touched. Only sizes and partitions, never paths. */
export interface FormatJobFields {
  targetId: string
  targetName: string
  expectedSize: number
  partitions: Partition[]
  /** Already normalised: upper case, 1 to 11 of A-Z, 0-9, "_" and "-". */
  label: string
  /** The cards that must never be formatted: the system card and the card this flow wrote. */
  systemCards: { size: number | null; partitions: Partition[] }[]
  /** Fingerprints of the remembered system cards. A card with one of these is refused. */
  rememberedFingerprints: string[]
  token: string
}

export interface FormatJob extends FormatJobFields {
  version: typeof FORMAT_JOB_VERSION
  kind: typeof FORMAT_KIND
  digest: string
}

const FIELD_KEYS = ['targetId', 'targetName', 'expectedSize', 'partitions', 'label', 'systemCards', 'rememberedFingerprints', 'token'] as const

/** SHA-256 of the fields in a fixed order. Any change after the file is written makes the digest wrong. */
export function formatDigest(fields: FormatJobFields): string {
  const picked: Record<string, unknown> = {}
  for (const key of FIELD_KEYS) picked[key] = fields[key]
  return createHash('sha256').update(`format-v${FORMAT_JOB_VERSION}|${canonical(picked)}`).digest('hex')
}

type Verdict = { ok: true; job: FormatJob } | { ok: false; reason: string }

const LABEL_FORMAT = /^[A-Z0-9_-]{1,11}$/

function validSystemCard(c: unknown): boolean {
  if (!isRecord(c) || Object.keys(c).sort().join(',') !== 'partitions,size') return false
  return (c.size === null || safeInt(c.size, 1, MAX_CARD_BYTES)) && validPartitions(c.partitions)
}

/** Checks a parsed format job from scratch. Returns the job with its digest verified, or the first reason it is refused. */
export function validateFormatJob(raw: unknown, platform: NodeJS.Platform): Verdict {
  if (!isRecord(raw)) return { ok: false, reason: 'not an object' }
  const expected = ['version', 'kind', 'digest', ...FIELD_KEYS].sort().join(',')
  if (Object.keys(raw).sort().join(',') !== expected) return { ok: false, reason: 'unexpected or missing fields' }
  if (raw.version !== FORMAT_JOB_VERSION || raw.kind !== FORMAT_KIND) return { ok: false, reason: 'not a format job' }
  if (typeof raw.targetId !== 'string' || !isValidDriveId(raw.targetId, platform)) return { ok: false, reason: 'bad target id' }
  if (!text(raw.targetName, 200)) return { ok: false, reason: 'bad target name' }
  if (!safeInt(raw.expectedSize, 1, MAX_CARD_BYTES)) return { ok: false, reason: 'bad expected size' }
  if (!validPartitions(raw.partitions)) return { ok: false, reason: 'bad partitions' }
  if (typeof raw.label !== 'string' || !LABEL_FORMAT.test(raw.label) || raw.label === 'EASYROMS') return { ok: false, reason: 'bad label' }
  if (!Array.isArray(raw.systemCards) || raw.systemCards.length > MAX_SYSTEM_CARDS || !raw.systemCards.every(validSystemCard)) {
    return { ok: false, reason: 'bad system cards' }
  }
  if (!Array.isArray(raw.rememberedFingerprints) || raw.rememberedFingerprints.length > 200 || !raw.rememberedFingerprints.every((f) => typeof f === 'string' && /^[0-9a-f]{12}$/.test(f))) {
    return { ok: false, reason: 'bad remembered cards' }
  }
  if (!hex64(raw.token)) return { ok: false, reason: 'bad token' }
  if (typeof raw.digest !== 'string' || !hex64(raw.digest)) return { ok: false, reason: 'bad digest' }
  const fields = raw as unknown as FormatJobFields
  if (formatDigest(fields) !== raw.digest) return { ok: false, reason: 'job changed after it was written' }
  return { ok: true, job: raw as unknown as FormatJob }
}

/** Writes the format job into a job folder the app made. Refuses a job the helper would refuse. */
export async function writeFormatJob(folder: string, fields: Omit<FormatJobFields, 'token'> & { token?: string }, platform: NodeJS.Platform): Promise<string> {
  const full: FormatJobFields = { ...fields, token: fields.token ?? newToken() }
  const job = { version: FORMAT_JOB_VERSION, kind: FORMAT_KIND, ...full, digest: formatDigest(full) }
  const verdict = validateFormatJob(job, platform)
  if (!verdict.ok) throw new Error(`refusing to write an invalid format job: ${verdict.reason}`)
  const path = join(folder, JOB_FILE)
  await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
  return path
}

/** The "kind" of a job file, read before anything else. Null when the file can't be read as a job. */
export async function jobKind(path: string): Promise<string | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_FORMAT_JOB_BYTES) return null
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
    return isRecord(raw) && typeof raw.kind === 'string' ? raw.kind : null
  } catch {
    return null
  }
}

/** Reads a format job the helper was given, with the same folder and file checks as the write job. */
export async function readFormatJob(path: string, platform: NodeJS.Platform): Promise<Verdict> {
  if (!isSafePath(path, process.platform) || basename(path) !== JOB_FILE) return { ok: false, reason: 'bad job path' }
  const folder = dirname(path)
  if (!basename(folder).startsWith(FOLDER_PREFIX)) return { ok: false, reason: 'job is not in a flash folder' }
  try {
    const folderInfo = await lstat(folder)
    if (!folderInfo.isDirectory()) return { ok: false, reason: 'job folder is not a folder' }
    const fileInfo = await lstat(path)
    if (!fileInfo.isFile() || fileInfo.nlink !== 1) return { ok: false, reason: 'job is not a plain file' }
    if (fileInfo.size > MAX_FORMAT_JOB_BYTES) return { ok: false, reason: 'job file too large' }
    if (process.platform !== 'win32') {
      if ((folderInfo.mode & 0o777) !== 0o700) return { ok: false, reason: 'job folder is not private' }
      if ((fileInfo.mode & 0o077) !== 0) return { ok: false, reason: 'job file is readable by others' }
    }
    return validateFormatJob(JSON.parse(await readFile(path, 'utf8')) as unknown, platform)
  } catch {
    return { ok: false, reason: 'job could not be read' }
  }
}
