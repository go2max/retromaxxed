import { mkdtempSync, readFileSync, rmSync, writeFileSync, truncateSync, openSync, closeSync, statSync, readdirSync, writeSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkExfat } from '../src/core/exfat-check'
import { openReadOnly } from '../src/core/exfat-source'
import { readCardTable, SystemPartError } from '../src/core/system-part'
import { composeFor, composedDigest, prepareComposedFields, validateComposedJob, writeComposedJob, type ComposedFields, type Composition } from '../src/core/flash/compose'
import { writeComposedCard } from '../src/core/flash/compose-write'
import { createJobFolder as makeFolder, readJobFileWith, FOLDER_PREFIX, JOB_FILE } from '../src/core/flash/job'
import { chown } from 'node:fs/promises'
import type { DeviceHandle } from '../src/core/flash/write'
import { HEAD_BYTES } from '../src/core/flash/write'
import type { ByteSource } from '../src/core/exfat-check'

const MB = 1024 * 1024
const GAMES_START = 51200
const OLD_GAMES_SECTORS = 65536
const OLD_BYTES = (GAMES_START + OLD_GAMES_SECTORS) * 512
const SYSTEM_BYTES = GAMES_START * 512
const NEW_BYTES = 1200 * MB
const SIGNATURE = 0x5a3c9e21
const WORK = mkdtempSync(join(tmpdir(), 'compose-write-'))
const OLD = join(WORK, 'old-card.img')
const SOURCE_ID = '/dev/sdc'
const TARGET_ID = '/dev/sdb'

afterAll(() => rmSync(WORK, { recursive: true, force: true }))

/** A made-up old card: MBR, FAT boot, Linux root with patterns, and an old games partition with other bytes. */
function oldCardBytes(): Uint8Array {
  const b = new Uint8Array(OLD_BYTES)
  for (let i = 0; i < 440; i++) b[i] = (i * 37 + 11) & 0xff
  b[440] = SIGNATURE & 0xff
  b[441] = (SIGNATURE >>> 8) & 0xff
  b[442] = (SIGNATURE >>> 16) & 0xff
  b[443] = (SIGNATURE >>> 24) & 0xff
  const slot = (i: number, flag: number, type: number, start: number, count: number) => {
    const at = 446 + i * 16
    b[at] = flag
    b[at + 4] = type
    const put = (v: number, o: number) => {
      b[o] = v & 0xff
      b[o + 1] = (v >>> 8) & 0xff
      b[o + 2] = (v >>> 16) & 0xff
      b[o + 3] = (v >>> 24) & 0xff
    }
    put(start, at + 8)
    put(count, at + 12)
  }
  slot(0, 0x80, 0x0c, 2048, 16384)
  slot(1, 0, 0x83, 18432, 32768)
  slot(2, 0, 0x07, GAMES_START, OLD_GAMES_SECTORS)
  b[510] = 0x55
  b[511] = 0xaa
  for (let i = 512; i < SYSTEM_BYTES; i++) b[i] = (i * 131 + (i >>> 9)) & 0xff
  for (let i = SYSTEM_BYTES; i < OLD_BYTES; i++) b[i] = 0x5c
  return b
}

const OLD_CARD = oldCardBytes()
/** The record a copy leaves next to it: no gaps unless a test says so. */
function recordFor(copy: string, gaps: Array<{ offset: number; length: number }> = []): void {
  writeFileSync(copy.replace(/\.img$/, '.json'), JSON.stringify({ format: 'rk3326-card-copy', version: 1, gaps, status: gaps.length ? 'with gaps' : 'complete' }))
}

beforeAll(() => {
  writeFileSync(OLD, OLD_CARD)
  recordFor(OLD)
})

/** A fresh new card: sparse, with 0xAA in a free part of the games partition that a correct write must leave alone. */
let counter = 0
function newCard(): string {
  const path = join(WORK, `new-card-${counter++}.img`)
  closeSync(openSync(path, 'w'))
  truncateSync(path, NEW_BYTES)
  const fd = openSync(path, 'r+')
  const marker = Buffer.alloc(4 * MB, 0xaa)
  writeSync(fd, marker, 0, marker.length, SYSTEM_BYTES + 8 * MB)
  closeSync(fd)
  return path
}

const SOURCE = { id: SOURCE_ID, size: OLD_BYTES, partitions: [] as never[] }

async function fieldsFor(over: Partial<Parameters<typeof prepareComposedFields>[0]> = {}): Promise<ComposedFields> {
  return prepareComposedFields({
    copyPath: OLD,
    copySize: OLD_BYTES,
    targetId: TARGET_ID,
    targetName: 'New card',
    expectedSize: NEW_BYTES,
    partitions: [],
    sourceCard: SOURCE,
    minCardBytes: 0,
    verify: true,
    serial: 0x12345678,
    token: 'a'.repeat(64),
    ...over
  })
}

async function compositionOf(fields: ComposedFields): Promise<Composition> {
  const opened = await openReadOnly(OLD, 0, OLD_BYTES)
  try {
    return await composeFor(fields, opened.source)
  } finally {
    await opened.close()
  }
}

/** A device for tests: the card is a file, and `hook` can change what a write stores or make it fail. */
type Hook = (purpose: 'write' | 'read', position: number, buffer: Buffer, length: number) => { buffer?: Buffer; error?: string } | undefined
function device(path: string, hook?: Hook) {
  return async (_id: string, purpose: 'write' | 'read'): Promise<DeviceHandle> => {
    const h: FileHandle = await open(path, purpose === 'write' ? 'r+' : 'r')
    const wrapped = {
      read: (b: Buffer, o: number, l: number, p: number) => h.read(b, o, l, p),
      write: async (b: Buffer, o: number, l: number, p: number) => {
        const act = hook?.('write', p + o, b.subarray(o, o + l) as Buffer, l)
        if (act?.error) throw Object.assign(new Error(act.error), { code: act.error })
        if (act?.buffer) return h.write(act.buffer, 0, act.buffer.length, p + o)
        return h.write(b, o, l, p)
      },
      sync: () => h.sync(),
      close: () => h.close()
    }
    return wrapped as unknown as DeviceHandle
  }
}

async function bytesOf(path: string, start: number, length: number): Promise<Buffer> {
  const h = await open(path, 'r')
  try {
    const b = Buffer.alloc(length)
    await h.read(b, 0, length, start)
    return b
  } finally {
    await h.close()
  }
}

describe('a made-up old card becomes a new card', () => {
  it('writes the head, the system part and the exFAT volume; leaves the free games space alone', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target),
      verify: true,
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'done', bytes: comp.writtenBytes, checked: true })
    expect(result.leftAloneBytes).toBe(NEW_BYTES - comp.writtenBytes)
    expect(result.leftAloneBytes).toBeGreaterThan(0)

    const card = await bytesOf(target, 0, SYSTEM_BYTES)
    expect(card.subarray(0, HEAD_BYTES).equals(Buffer.from(comp.head))).toBe(true)
    expect(card.subarray(HEAD_BYTES).equals(Buffer.from(OLD_CARD.subarray(HEAD_BYTES, SYSTEM_BYTES)))).toBe(true)
    for (const p of comp.pieces) {
      expect((await bytesOf(target, p.offset, p.bytes.length)).equals(Buffer.from(p.bytes))).toBe(true)
    }
    // The 0xAA marker sits in free heap space the exFAT pieces do not cover: it is still there.
    expect((await bytesOf(target, SYSTEM_BYTES + 8 * MB, 4 * MB)).every((v) => v === 0xaa)).toBe(true)
  })

  it('the new card reads back as the same disk with a games partition of type 7 that fills the card', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, { openDevice: device(target), verify: true, blockBytes: MB })
    const table = await readCardTable({ size: NEW_BYTES, read: async (o, l) => new Uint8Array(await bytesOf(target, o, l)) } as ByteSource)
    expect(table.diskSignature).toBe(SIGNATURE)
    expect(table.games.type).toBe(0x07)
    expect(table.games.startSector).toBe(GAMES_START)
    expect(table.games.startSector + table.games.sectorCount).toBe(NEW_BYTES / 512)
    const opened = await openReadOnly(target, GAMES_START * 512, comp.plan.gamesBytes)
    try {
      expect((await checkExfat(opened.source)).verdict).toBe('fine')
    } finally {
      await opened.close()
    }
  })

})

describe('stopping in any stage', () => {
  const stages = ['preparing', 'writing', 'checking'] as const
  it.each(stages)('cancel while %s: failed as cancelled, and the head is never written', async (stage) => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    const ctrl = new AbortController()
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target),
      verify: true,
      blockBytes: MB,
      signal: ctrl.signal,
      onProgress: (p) => {
        if (p.stage === stage) ctrl.abort()
      }
    })
    expect(result.outcome).toMatchObject({ status: 'failed', reason: 'cancelled' })
    // An interrupted card never looks finished: sector 0 is zero or the old table, never the new one.
    const head = await bytesOf(target, 0, 512)
    expect(head.equals(Buffer.from(comp.head.subarray(0, 512)))).toBe(false)
    // The card was new and blank: an interrupted write leaves it blank too (the zeroed head is still blank).
    expect(head.every((v) => v === 0)).toBe(true)
  })

  it('cancel while preparing: the card is not touched', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    const before = createHash('sha256').update(readFileSync(target)).digest('hex')
    const ctrl = new AbortController()
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target),
      verify: true,
      blockBytes: MB,
      signal: ctrl.signal,
      onProgress: (p) => {
        if (p.stage === 'preparing') ctrl.abort()
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: false })
    expect(createHash('sha256').update(readFileSync(target)).digest('hex')).toBe(before)
  })
})

describe('damage and changes are caught', () => {
  it('a copy that changed between check and write is refused before the card changes', async () => {
    const copy = join(WORK, 'changed-copy.img')
    writeFileSync(copy, OLD_CARD)
    recordFor(copy)
    const fields = await prepareComposedFields({ ...fieldsOf(await fieldsFor()), copyPath: copy, copySize: OLD_BYTES, serial: 1, targetId: TARGET_ID, targetName: 'New card', expectedSize: NEW_BYTES, sourceCard: SOURCE, minCardBytes: 0, verify: true, partitions: [] })
    const comp = await compositionOf({ ...fields, copyPath: copy })
    const target = newCard()
    const before = createHash('sha256').update(readFileSync(target)).digest('hex')
    // Flip a byte in the system part (after the first MB, so the head check passes) once the job's hash was made.
    const h = await open(copy, 'r+')
    await h.write(Buffer.from([0x99]), 0, 1, 3 * MB + 5)
    await h.close()
    const result = await writeComposedCard(target, copy, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target),
      verify: true,
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
    expect(createHash('sha256').update(readFileSync(target)).digest('hex')).toBe(before)
  })

  it('a bad byte written to the card after the rest of the system part: proof A finds the place', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    const bad = 5 * MB + 7
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target, (purpose, pos, buffer, length) => {
        if (purpose === 'write' && pos <= bad && bad < pos + length && pos >= HEAD_BYTES) {
          const copy = Buffer.from(buffer)
          copy[bad - pos] = (copy[bad - pos] ?? 0) ^ 0xff
          return { buffer: copy }
        }
        return undefined
      }),
      verify: true,
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'did-not-match', cardTouched: true })
    expect(result.firstMismatch).toBe(bad)
  })

  it('a bad byte in the head written last: proof B finds the place', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    let headWrites = 0
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target, (purpose, pos, buffer) => {
        if (purpose === 'write' && pos === 0 && buffer.length === HEAD_BYTES) {
          headWrites++
          if (headWrites === 2) {
            const copy = Buffer.from(buffer)
            copy[100] = (copy[100] ?? 0) ^ 0x01
            return { buffer: copy }
          }
        }
        return undefined
      }),
      verify: true,
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'did-not-match', cardTouched: true })
    expect(result.firstMismatch).toBe(100)
  })

  it('a card pulled out during the write: card-removed', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target, (purpose, pos) => (purpose === 'write' && pos >= 3 * MB ? { error: 'EIO' } : undefined)),
      verify: true,
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it('the prepare gate refuses: nothing is written', async () => {
    const fields = await fieldsFor()
    const comp = await compositionOf(fields)
    const target = newCard()
    const before = createHash('sha256').update(readFileSync(target)).digest('hex')
    const result = await writeComposedCard(target, OLD, OLD_BYTES, fields.systemBytes, fields.systemSha256, comp, {
      openDevice: device(target),
      prepare: async () => ({ ok: false, outcome: { status: 'refused', reason: 'changed' } }),
      verify: true,
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'refused', reason: 'changed' })
    expect(createHash('sha256').update(readFileSync(target)).digest('hex')).toBe(before)
  })
})

describe('the composition refuses what does not match the job', () => {
  it('a different first MB than the job says', async () => {
    const fields = await fieldsFor()
    await expect(compositionOf({ ...fields, headSha256: 'f'.repeat(64) })).rejects.toMatchObject({ reason: 'mismatch' })
  })

  it('a different disk signature than the job says', async () => {
    const fields = await fieldsFor()
    await expect(compositionOf({ ...fields, diskSignature: 1 })).rejects.toMatchObject({ reason: 'mismatch' })
  })

  it('a copy with a gap in the system part cannot make a system card (the gate checks it)', async () => {
    const copy = join(WORK, 'gappy-system.img')
    writeFileSync(copy, OLD_CARD)
    recordFor(copy, [{ offset: 3 * MB, length: 4096 }])
    await expect(prepareComposedFields({ ...fieldsOf(await fieldsFor()), copyPath: copy, copySize: OLD_BYTES, serial: 1, targetId: TARGET_ID, targetName: 'New card', expectedSize: NEW_BYTES, sourceCard: SOURCE, minCardBytes: 0, verify: true, partitions: [] })).rejects.toMatchObject({ reason: 'gap-in-system' })
  })

  it('a copy with a gap only in the games part is fine for the system card', async () => {
    const copy = join(WORK, 'gappy-games.img')
    writeFileSync(copy, OLD_CARD)
    recordFor(copy, [{ offset: SYSTEM_BYTES + 4096, length: 4096 }])
    const f = await prepareComposedFields({ ...fieldsOf(await fieldsFor()), copyPath: copy, copySize: OLD_BYTES, serial: 1, targetId: TARGET_ID, targetName: 'New card', expectedSize: NEW_BYTES, sourceCard: SOURCE, minCardBytes: 0, verify: true, partitions: [] })
    expect(f.systemBytes).toBe(SYSTEM_BYTES)
  })

  it('a copy without a record is refused', async () => {
    const copy = join(WORK, 'no-record.img')
    writeFileSync(copy, OLD_CARD)
    await expect(prepareComposedFields({ ...fieldsOf(await fieldsFor()), copyPath: copy, copySize: OLD_BYTES, serial: 1, targetId: TARGET_ID, targetName: 'New card', expectedSize: NEW_BYTES, sourceCard: SOURCE, minCardBytes: 0, verify: true, partitions: [] })).rejects.toMatchObject({ reason: 'no-record' })
  })

  it('a job that turns read-back off is refused, both when made and when read', async () => {
    await expect(fieldsFor({ verify: false })).rejects.toMatchObject({ reason: 'verify-off' })
    const f = await fieldsFor()
    const raw = { version: 2, kind: 'composed', ...f, verify: false, digest: composedDigest({ ...f, verify: false }) }
    expect(validateComposedJob(raw, 'linux')).toEqual({ ok: false, reason: 'read-back is required for a composed card' })
  })

  it('a target that is too small is a typed system-part refusal', async () => {
    await expect(fieldsFor({ expectedSize: SYSTEM_BYTES + 512 * 1024 })).rejects.toBeInstanceOf(SystemPartError)
  })
})

/** A job folder owned by an ordinary user, as the app makes it; the helper refuses a root-owned folder when it runs as root. */
async function createJobFolder(root: string): Promise<string> {
  const folder = await makeFolder(root)
  if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
  return folder
}

function fieldsOf(f: ComposedFields): Partial<Parameters<typeof prepareComposedFields>[0]> {
  return {
    targetId: f.targetId,
    targetName: f.targetName,
    expectedSize: f.expectedSize,
    partitions: f.partitions,
    sourceCard: f.sourceCard,
    minCardBytes: f.minCardBytes,
    verify: f.verify,
    label: f.exfatLabel,
    token: f.token
  }
}

describe('the job file', () => {
  it('written by the app, read by the helper, checked field by field', async () => {
    const fields = await fieldsFor()
    const folder = await createJobFolder(WORK)
    const path = await writeComposedJob(folder, fields, 'linux')
    expect(path.endsWith(JOB_FILE)).toBe(true)
    const verdict = await readJobFileWith(path, 'linux', validateComposedJob)
    expect(verdict.ok).toBe(true)
    expect(folder.split(/[\\/]/).pop()?.startsWith(FOLDER_PREFIX)).toBe(true)
  })

  it('a changed field is refused: the digest no longer matches', async () => {
    const fields = await fieldsFor()
    const folder = await createJobFolder(WORK)
    const path = await writeComposedJob(folder, fields, 'linux')
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    raw.gamesSectorCount = (raw.gamesSectorCount as number) + 1
    expect(validateComposedJob(raw, 'linux')).toMatchObject({ ok: false, reason: 'job changed after it was written' })
  })

  it('an extra field, a wrong version and a bad path are refused', async () => {
    const fields = await fieldsFor()
    const folder = await createJobFolder(WORK)
    const path = await writeComposedJob(folder, fields, 'linux')
    const good = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(validateComposedJob({ ...good, extra: 1 }, 'linux')).toMatchObject({ ok: false, reason: 'unexpected or missing fields' })
    expect(validateComposedJob({ ...good, version: 1 }, 'linux')).toMatchObject({ ok: false, reason: 'not a composed job' })
    expect(validateComposedJob({ ...good, copyPath: join(WORK, '..', 'x.img') }, 'linux')).toMatchObject({ ok: false })
    expect(validateComposedJob({ ...good, targetId: '/dev/sda1' }, 'linux')).toMatchObject({ ok: false, reason: 'bad target id' })
    expect(validateComposedJob({ ...good, exfatLabel: 'A/B' }, 'linux')).toMatchObject({ ok: false, reason: 'bad label' })
  })

  it('the job never carries bytes: only fields and hashes', async () => {
    const fields = await fieldsFor()
    const folder = await createJobFolder(WORK)
    const path = await writeComposedJob(folder, fields, 'linux')
    expect(statSync(path).size).toBeLessThan(16 * 1024)
    expect(readdirSync(folder)).toEqual([JOB_FILE])
  })
})
