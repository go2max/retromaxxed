/**
 * The composed card: a new card made from three things, all checked before anything is written.
 *   1. The system part, copied from a checked copy of the old card (a file the app made earlier).
 *   2. A new partition table: same start for the games partition, the partition ends on a whole MB at the end of
 *      the new card, type 7 (exFAT), disk signature kept. See system-part.ts.
 *   3. An empty exFAT volume in the games partition. See exfat-make.ts.
 *
 * The app sends the checked fields in a job of version 2 (kind "composed"). The helper never takes ready bytes:
 * it reads the copy again, checks the system part and the first MB against the hashes in the job, and makes the
 * table and the exFAT pieces itself from the same fields. A difference anywhere refuses the job.
 *
 * This file is the job format, the composition and the app-side preparation. The writing is in compose-write.ts,
 * the helper's entry point in compose-helper.ts.
 */
import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Partition } from '../types'
import { MAX_CARD_BYTES } from '../safety'
import { readCardTable, planTarget, type CardTable, type TargetTable, SystemPartError, SECTOR } from '../system-part'
import { makeExfatVolume, DEFAULT_LABEL, ExfatMakeError, type ExfatPiece, type ExfatGeometry } from '../exfat-make'
import type { ByteSource } from '../exfat-check'
import { openReadOnly } from '../exfat-source'
import {
  canonical,
  hex64,
  isRecord,
  isSafePath,
  jobPartitions,
  JOB_FILE,
  newToken,
  safeInt,
  text,
  validPartitions,
  COMPOSED_VERSION,
  type JobSourceCard
} from './job'
import type { SourceCard } from './check'
import { isValidDriveId } from './guard'
import { HEAD_BYTES } from './write'

export const COMPOSED_KIND = 'composed'

/** Every field the helper uses. The digest covers all of them, in sorted order. */
export interface ComposedFields {
  targetId: string
  targetName: string
  /** Size of the new card in bytes. */
  expectedSize: number
  partitions: Partition[]
  /** The old card this copy came from. Required: the new card must never be the old one. */
  sourceCard: JobSourceCard
  minCardBytes: number
  /** The checked copy of the old card. A file, never a device. */
  copyPath: string
  copySize: number
  /** Bytes before the games partition, copied from the copy. */
  systemBytes: number
  systemSha256: string
  /** The first MB of the new card, as the app computed it: copy bytes with the new first sector. */
  headSha256: string
  diskSignature: number
  gamesStartSector: number
  gamesSectorCount: number
  exfatLabel: string
  exfatSerial: number
  /** false when the user skipped the read-back. */
  verify: boolean
  /**
   * The copy is one the person already had (issue #365): it has no record next to it, so there are no gaps to read, and
   * its source card has no drive id (sizes and partitions only). Written as false for a copy the app made itself.
   */
  ownCopy: boolean
  token: string
}

export interface ComposedJob extends ComposedFields {
  version: typeof COMPOSED_VERSION
  kind: typeof COMPOSED_KIND
  digest: string
}

const FIELD_KEYS = [
  'targetId', 'targetName', 'expectedSize', 'partitions', 'sourceCard', 'minCardBytes', 'copyPath', 'copySize',
  'systemBytes', 'systemSha256', 'headSha256', 'diskSignature', 'gamesStartSector', 'gamesSectorCount',
  'exfatLabel', 'exfatSerial', 'verify', 'ownCopy', 'token'
] as const

export function composedDigest(fields: ComposedFields): string {
  const picked: Record<string, unknown> = {}
  for (const key of FIELD_KEYS) picked[key] = fields[key]
  return createHash('sha256').update(`v${COMPOSED_VERSION}|${COMPOSED_KIND}|${canonical(picked)}`).digest('hex')
}

export type ComposedVerdict = { ok: true; job: ComposedJob } | { ok: false; reason: string }

/** Checks a parsed composed job from scratch, field by field, then the digest. Refuses the first thing it does not understand. */
export function validateComposedJob(raw: unknown, platform: NodeJS.Platform): ComposedVerdict {
  if (!isRecord(raw)) return { ok: false, reason: 'not an object' }
  const expected = ['version', 'kind', 'digest', ...FIELD_KEYS].sort().join(',')
  if (Object.keys(raw).sort().join(',') !== expected) return { ok: false, reason: 'unexpected or missing fields' }
  if (raw.version !== COMPOSED_VERSION || raw.kind !== COMPOSED_KIND) return { ok: false, reason: 'not a composed job' }

  if (typeof raw.targetId !== 'string' || !isValidDriveId(raw.targetId, platform)) return { ok: false, reason: 'bad target id' }
  if (!text(raw.targetName, 200)) return { ok: false, reason: 'bad target name' }
  if (!safeInt(raw.expectedSize, 1, MAX_CARD_BYTES)) return { ok: false, reason: 'bad expected size' }
  if (!validPartitions(raw.partitions)) return { ok: false, reason: 'bad partitions' }
  if (!safeInt(raw.minCardBytes, 0, MAX_CARD_BYTES)) return { ok: false, reason: 'bad minimum size' }

  const source = raw.sourceCard
  if (!isRecord(source) || Object.keys(source).sort().join(',') !== 'id,partitions,size') return { ok: false, reason: 'bad source card' }
  // A copy the person had has no drive to name: its source id is empty. Any other copy names a real drive id.
  if (raw.ownCopy !== true && raw.ownCopy !== false) return { ok: false, reason: 'bad own-copy flag' }
  const sourceIdOk = raw.ownCopy === true ? source.id === '' : typeof source.id === 'string' && isValidDriveId(source.id, platform)
  if (!sourceIdOk) return { ok: false, reason: 'bad source card id' }
  if (!safeInt(source.size, 1, MAX_CARD_BYTES) || !validPartitions(source.partitions)) return { ok: false, reason: 'bad source card' }

  if (typeof raw.copyPath !== 'string' || !isSafePath(raw.copyPath, process.platform)) return { ok: false, reason: 'bad copy path' }
  if (!safeInt(raw.copySize, 1, MAX_CARD_BYTES)) return { ok: false, reason: 'bad copy size' }
  if (!safeInt(raw.systemBytes, HEAD_BYTES, MAX_CARD_BYTES) || raw.systemBytes % SECTOR !== 0) return { ok: false, reason: 'bad system size' }
  if (!hex64(raw.systemSha256)) return { ok: false, reason: 'bad system hash' }
  if (!hex64(raw.headSha256)) return { ok: false, reason: 'bad head hash' }
  if (!safeInt(raw.diskSignature, 0, 0xffffffff)) return { ok: false, reason: 'bad disk signature' }
  if (!safeInt(raw.gamesStartSector, 1, 0xffffffff)) return { ok: false, reason: 'bad games start' }
  if (!safeInt(raw.gamesSectorCount, 1, 0xffffffff)) return { ok: false, reason: 'bad games size' }
  if (!text(raw.exfatLabel, 64) || raw.exfatLabel.length < 1 || raw.exfatLabel.length > 11 || /[\\/:*?"<>|]/.test(raw.exfatLabel)) {
    return { ok: false, reason: 'bad label' }
  }
  if (!safeInt(raw.exfatSerial, 0, 0xffffffff)) return { ok: false, reason: 'bad serial' }
  // A composed card is always read back. A job that says otherwise is refused, whatever else it says.
  if (raw.verify !== true) return { ok: false, reason: 'read-back is required for a composed card' }
  if (!hex64(raw.token)) return { ok: false, reason: 'bad token' }
  if (typeof raw.digest !== 'string' || !hex64(raw.digest)) return { ok: false, reason: 'bad digest' }

  const fields = raw as unknown as ComposedFields
  if (composedDigest(fields) !== raw.digest) return { ok: false, reason: 'job changed after it was written' }
  return { ok: true, job: raw as unknown as ComposedJob }
}

export class ComposeError extends Error {
  constructor(
    readonly reason: 'mismatch' | 'system-too-small' | 'copy-unreadable' | 'exfat' | 'no-record' | 'bad-record' | 'gap-in-system' | 'verify-off',
    message: string
  ) {
    super(message)
    this.name = 'ComposeError'
  }
}

export interface CopyGap {
  offset: number
  length: number
}

/**
 * Reads the record next to a copy (same name, .json) and its list of gaps. A copy without a readable record is
 * refused: the gate must know whether a gap lies in the system part, so it never guesses.
 */
export async function readCopyGaps(copyPath: string, readText: (path: string) => Promise<string> = (p) => readFile(p, 'utf8')): Promise<CopyGap[]> {
  // The record sits next to the copy and is named after it: x.img -> x.img.json (copy-card.ts namesFor, fill-source.ts).
  const recordPath = `${copyPath}.json`
  let record: unknown
  try {
    record = JSON.parse(await readText(recordPath))
  } catch (e) {
    if (codeOfError(e) === 'ENOENT') throw new ComposeError('no-record', 'The copy has no record next to it.')
    throw new ComposeError('bad-record', 'The record next to the copy could not be read.')
  }
  const gaps = isRecord(record) ? record.gaps : undefined
  if (!Array.isArray(gaps) || gaps.length > 100_000) throw new ComposeError('bad-record', 'The record next to the copy has no valid gap list.')
  return gaps.map((g) => {
    if (!isRecord(g) || !safeInt(g.offset, 0, MAX_CARD_BYTES) || !safeInt(g.length, 1, MAX_CARD_BYTES)) {
      throw new ComposeError('bad-record', 'The record next to the copy has a bad gap.')
    }
    return { offset: g.offset, length: g.length }
  })
}

/**
 * The gaps of a copy the person chose. No record beside it: none are known (the page says that the copy was not checked).
 * But when there is a record, it counts: a copy with known unreadable places must not pass as a whole one.
 */
async function readOwnCopyGaps(copyPath: string, readText?: (path: string) => Promise<string>): Promise<CopyGap[]> {
  try {
    return await readCopyGaps(copyPath, readText)
  } catch (e) {
    if (e instanceof ComposeError && e.reason === 'no-record') return []
    throw e
  }
}

const codeOfError = (e: unknown): string => (typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '')

/** The first MB of the new card, before it is written: the copy's first MB with the new first sector in front. */
export async function headFor(copy: ByteSource, plan: TargetTable): Promise<Uint8Array> {
  const raw = await copy.read(0, HEAD_BYTES)
  const head = raw.slice(0, HEAD_BYTES)
  head.set(plan.sector0.subarray(0, SECTOR), 0)
  return head
}

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

/** Everything the writer needs, made from the copy and the checked fields. Nothing here is written to a card. */
export interface Composition {
  plan: TargetTable
  geometry: ExfatGeometry
  /** The first MB, written last. */
  head: Uint8Array
  /** Card bytes [HEAD_BYTES, systemBytes) are copied from the copy. */
  systemBytes: number
  /** exFAT pieces at absolute card offsets. */
  pieces: ExfatPiece[]
  /** Bytes this composition writes: head, system copy and exFAT pieces. */
  writtenBytes: number
  /** Card bytes this composition does not write, left as they were: the unused rest of the games partition and any tail. */
  leftAloneBytes: number
}

/**
 * Makes the composition from the copy and the checked fields. Throws ComposeError or SystemPartError with a reason
 * when anything differs from what the job says. Used by the helper, and by the app before it writes the job.
 */
export async function composeFor(
  fields: Pick<ComposedFields, 'expectedSize' | 'systemBytes' | 'headSha256' | 'diskSignature' | 'gamesStartSector' | 'gamesSectorCount' | 'exfatLabel' | 'exfatSerial' | 'copySize' | 'copyPath' | 'ownCopy'>,
  copy: ByteSource,
  readText?: (path: string) => Promise<string>
): Promise<Composition> {
  // The system part must be free of gaps: a copy with a zero-filled bad spot there is not a system card.
  const gaps = fields.ownCopy ? await readOwnCopyGaps(fields.copyPath, readText) : await readCopyGaps(fields.copyPath, readText)
  if (gaps.some((g) => g.offset < fields.systemBytes)) {
    throw new ComposeError('gap-in-system', 'The copy has unreadable bytes in the system part. It cannot make a system card.')
  }
  if (copy.size !== fields.copySize) throw new ComposeError('copy-unreadable', 'The copy is not the size it was made with.')
  let table: CardTable
  try {
    table = await readCardTable(copy)
  } catch (e) {
    if (e instanceof SystemPartError && e.reason !== 'unreadable') throw e
    throw new ComposeError('copy-unreadable', 'The copy could not be read.')
  }
  if (table.systemBytes !== fields.systemBytes) throw new ComposeError('mismatch', 'The copy has a different system part than the job says.')
  const plan = planTarget(table, fields.expectedSize)
  if (plan.diskSignature !== fields.diskSignature || plan.gamesStartSector !== fields.gamesStartSector || plan.gamesSectorCount !== fields.gamesSectorCount) {
    throw new ComposeError('mismatch', 'The new partition table is not the one the job says.')
  }
  if (fields.systemBytes < HEAD_BYTES) throw new ComposeError('system-too-small', 'The system part is smaller than 1 MB.')

  const head = await headFor(copy, plan)
  if (sha256Hex(head) !== fields.headSha256) throw new ComposeError('mismatch', 'The first MB of the copy is not the one the job says.')

  let volume: ReturnType<typeof makeExfatVolume>
  try {
    volume = makeExfatVolume({ sizeBytes: plan.gamesBytes, startSector: plan.gamesStartSector, label: fields.exfatLabel, serial: fields.exfatSerial })
  } catch (e) {
    if (e instanceof ExfatMakeError) throw new ComposeError('exfat', e.message)
    throw e
  }
  const pieces = volume.pieces.map((p) => ({ offset: p.offset + fields.systemBytes, bytes: p.bytes }))
  const piecesBytes = pieces.reduce((sum, p) => sum + p.bytes.length, 0)
  const writtenBytes = HEAD_BYTES + (fields.systemBytes - HEAD_BYTES) + piecesBytes
  return {
    plan,
    geometry: volume.geometry,
    head,
    systemBytes: fields.systemBytes,
    pieces,
    writtenBytes,
    leftAloneBytes: fields.expectedSize - writtenBytes
  }
}

/** Hashes card bytes [0, systemBytes) of the copy in blocks. `progress` gets bytes done. */
export async function hashSystemPart(copyPath: string, copySize: number, systemBytes: number, progress?: (done: number) => void): Promise<string> {
  const opened = await openReadOnly(copyPath, 0, copySize)
  try {
    const hash = createHash('sha256')
    const block = 4 * 1024 * 1024
    for (let off = 0; off < systemBytes; off += block) {
      const n = Math.min(block, systemBytes - off)
      hash.update(await opened.source.read(off, n))
      progress?.(off + n)
    }
    return hash.digest('hex')
  } finally {
    await opened.close()
  }
}

export interface PrepareInput {
  copyPath: string
  copySize: number
  targetId: string
  targetName: string
  expectedSize: number
  partitions: Partition[]
  sourceCard: SourceCard
  minCardBytes: number
  verify: boolean
  /** True for a copy the person had (no record beside it). See ComposedFields.ownCopy. */
  ownCopy?: boolean
  label?: string
  /** Given in tests. Random otherwise. */
  serial?: number
  token?: string
  onProgress?: (done: number, total: number) => void
}

/**
 * App side: reads the checked copy and makes every field of the job: the table, the first MB's hash, the system
 * part's hash and the exFAT parameters. Read-only on the copy; touches no card.
 */
export async function prepareComposedFields(input: PrepareInput): Promise<ComposedFields> {
  if (!input.verify) throw new ComposeError('verify-off', 'A composed card is always read back.')
  const opened = await openReadOnly(input.copyPath, 0, input.copySize)
  let table: CardTable
  try {
    table = await readCardTable(opened.source)
  } finally {
    await opened.close()
  }
  if ((input.ownCopy === true ? await readOwnCopyGaps(input.copyPath) : await readCopyGaps(input.copyPath)).some((g) => g.offset < table.systemBytes)) {
    throw new ComposeError('gap-in-system', 'The copy has unreadable bytes in the system part. It cannot make a system card.')
  }
  const plan = planTarget(table, input.expectedSize)
  const reopened = await openReadOnly(input.copyPath, 0, input.copySize)
  let headHash: string
  try {
    headHash = sha256Hex(await headFor(reopened.source, plan))
  } finally {
    await reopened.close()
  }
  const systemSha256 = await hashSystemPart(input.copyPath, input.copySize, table.systemBytes, (done) =>
    input.onProgress?.(done, table.systemBytes)
  )
  const serial = input.serial ?? randomBytes(4).readUInt32BE(0)
  return {
    targetId: input.targetId,
    targetName: input.targetName,
    expectedSize: input.expectedSize,
    partitions: jobPartitions(input.partitions),
    sourceCard: { id: input.sourceCard.id, size: input.sourceCard.size, partitions: jobPartitions(input.sourceCard.partitions) },
    minCardBytes: input.minCardBytes,
    copyPath: input.copyPath,
    copySize: input.copySize,
    systemBytes: table.systemBytes,
    systemSha256,
    headSha256: headHash,
    diskSignature: plan.diskSignature,
    gamesStartSector: plan.gamesStartSector,
    gamesSectorCount: plan.gamesSectorCount,
    exfatLabel: input.label ?? DEFAULT_LABEL,
    exfatSerial: serial,
    ownCopy: input.ownCopy === true,
    verify: input.verify,
    token: input.token ?? newToken()
  }
}

/** Writes the job file in a flash folder the app made. Refuses a job the helper would refuse. */
export async function writeComposedJob(folder: string, fields: ComposedFields, platform: NodeJS.Platform = process.platform): Promise<string> {
  const job = { version: COMPOSED_VERSION, kind: COMPOSED_KIND, ...fields, digest: composedDigest(fields) }
  const verdict = validateComposedJob(job, platform)
  if (!verdict.ok) throw new Error(`refusing to write an invalid composed job: ${verdict.reason}`)
  const path = join(folder, JOB_FILE)
  await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
  return path
}

