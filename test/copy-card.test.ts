import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync, openSync, writeSync, closeSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { copyCard, namesFor, type ReadOnlyCard, COPY_BLOCK_BYTES } from '../src/core/flash/copy-card'
import { runCopyHelper, validateCopyJob, writeCopyJob } from '../src/core/flash/copy-helper'
import { createJobFolder as makeFolder, jobPaths } from '../src/core/flash/job'
import { chown } from 'node:fs/promises'
import type { Partition } from '../src/core/types'
import type { HelperDeps } from '../src/core/flash/helper-run'
import type { Drive } from '../src/core/types'

const MB = 1024 * 1024
const CARD_BYTES = 6 * MB + 4096
const WORK = mkdtempSync(join(tmpdir(), 'copy-card-'))
const CARD = join(WORK, 'card.bin')
const CARD_SHA = (() => {
  const b = Buffer.alloc(CARD_BYTES)
  for (let i = 0; i < b.length; i++) b[i] = (i * 73 + (i >>> 12)) & 0xff
  writeFileSync(CARD, b)
  return createHash('sha256').update(b).digest('hex')
})()
const PARTS: Partition[] = [
  { filesystem: 'FAT', label: 'BOOT', mountPath: null, size: 2 * MB },
  { filesystem: 'exFAT', label: 'EASYROMS', mountPath: null, size: CARD_BYTES - 2 * MB }
]
afterAll(() => rmSync(WORK, { recursive: true, force: true }))

let counter = 0
function destination(): string {
  const dir = join(WORK, `dest-${counter++}`)
  mkdirSync(dir)
  return dir
}

/** A read-only card over the test file. `fail(position)` may throw or return a short read. */
function cardOver(file: string, fail?: (position: number, length: number) => 'throw' | 'short' | null): () => Promise<ReadOnlyCard> {
  return async () => {
    const h: FileHandle = await open(file, 'r')
    return {
      read: async (b, o, l, p) => {
        const act = fail?.(p, l)
        if (act === 'throw') throw Object.assign(new Error('I/O error'), { code: 'EIO' })
        if (act === 'short') return { bytesRead: 0 }
        return h.read(b, o, l, p)
      },
      close: () => h.close()
    }
  }
}

const base = (over: Partial<Parameters<typeof copyCard>[0]> = {}) => ({
  openCard: cardOver(CARD),
  cardBytes: CARD_BYTES,
  partitions: PARTS,
  destFolder: destination(),
  baseName: 'old-card',
  freeBytes: async () => 10 * 1024 * 1024 * 1024,
  block: MB,
  ...over
})

describe('a whole-card copy', () => {
  it('copies, checks by reading the file again, renames, makes read-only, and writes a record', async () => {
    const o = base()
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'done', bytes: CARD_BYTES, sha256: CARD_SHA })
    const names = namesFor('old-card')
    const image = join(o.destFolder, names.image)
    expect(readFileSync(image).equals(readFileSync(CARD))).toBe(true)
    if (process.platform !== 'win32') expect(statSync(image).mode & 0o777).toBe(0o444)
    // Only the final files are left: no temporary name.
    expect(readdirSync(o.destFolder).sort()).toEqual([names.image, names.record].sort())
  })

  it('the record has size, checksum, date and the card layout; no serial numbers', async () => {
    const o = base()
    await copyCard(o)
    const text = readFileSync(join(o.destFolder, 'old-card.img.json'), 'utf8')
    const record = JSON.parse(text) as Record<string, unknown>
    expect(record).toMatchObject({ format: 'rk3326-card-copy', version: 1, file: 'old-card.img', bytes: CARD_BYTES, sha256: CARD_SHA })
    expect(record.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(record.card).toEqual({ bytes: CARD_BYTES, partitions: [{ filesystem: 'FAT', size: 2 * MB }, { filesystem: 'exFAT', size: CARD_BYTES - 2 * MB }] })
    expect(text).not.toMatch(/serial|signature|label|EASYROMS|BOOT|mountPath/i)
  })

  it('the card is opened once, for reading, and only read is used', async () => {
    const seen: number[] = []
    const o = base({
      openCard: async () => {
        seen.push(1)
        const card = await cardOver(CARD)()
        return { read: card.read, close: card.close }
      }
    })
    await copyCard(o)
    expect(seen).toEqual([1])
  })

  it('room is checked first: too little room is refused and nothing is made', async () => {
    const o = base({ freeBytes: async () => 50 * MB })
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'too-little-room', needed: CARD_BYTES + 64 * MB, free: 50 * MB })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('an existing file with the same name is never overwritten', async () => {
    const o = base()
    writeFileSync(join(o.destFolder, 'old-card.img'), 'keep me')
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'exists' })
    expect(readFileSync(join(o.destFolder, 'old-card.img'), 'utf8')).toBe('keep me')
    expect(readdirSync(o.destFolder)).toEqual(['old-card.img'])
  })

  it('bad names and a folder that does not exist are refused', async () => {
    expect(await copyCard(base({ baseName: '../x' }))).toMatchObject({ reason: 'bad-name' })
    expect(await copyCard(base({ baseName: 'a/b' }))).toMatchObject({ reason: 'bad-name' })
    expect(await copyCard(base({ destFolder: join(WORK, 'no-such-folder') }))).toMatchObject({ reason: 'bad-folder' })
  })

  it('a folder on the card itself is refused', async () => {
    const o = base({ partitions: [{ filesystem: 'FAT', label: 'BOOT', mountPath: WORK, size: 2 * MB }, PARTS[1]!] })
    expect(await copyCard(o)).toMatchObject({ reason: 'on-card' })
  })
})

describe('an honest stop', () => {
  it('a read error reports its position and leaves nothing under the final name', async () => {
    const o = base({ openCard: cardOver(CARD, (p) => (p >= 2 * MB ? 'throw' : null)) })
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'read-error', position: 2 * MB })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('a card that ends early is a read error at the place it ended', async () => {
    const o = base({ openCard: cardOver(CARD, (p) => (p >= 3 * MB ? 'short' : null)) })
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'read-error', position: 3 * MB })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('stopping while reading keeps nothing', async () => {
    const ctrl = new AbortController()
    let calls = 0
    const o = base({
      signal: ctrl.signal,
      onProgress: (done, _t, stage) => {
        if (stage === 'reading' && done >= 2 * MB && calls++ === 0) ctrl.abort()
      }
    })
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'cancelled' })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('a file that changes between the copy and its second read is reported; nothing is kept', async () => {
    const o = base({
      onProgress: (d, _t, stage) => {
        // After the first block of the second look, change a byte in a block not yet read: as if something else wrote to it.
        if (stage === 'checking' && d === MB) {
          const fd = openSync(join(o.destFolder, 'old-card.img.partial'), 'r+')
          writeSync(fd, Buffer.from([0x00]), 0, 1, 3 * MB + 5)
          closeSync(fd)
        }
      }
    })
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'check-mismatch' })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('a full folder: the write fails, nothing is kept, the unfinished file is removed', async () => {
    const o = base({
      createTemp: async (path) => {
        const h = await open(path, 'wx')
        let written = 0
        return {
          write: async (b: Uint8Array, off: number, len: number, pos: number) => {
            if (written + len > 2 * MB) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' })
            written += len
            return h.write(b, off, len, pos)
          },
          sync: () => h.sync(),
          close: () => h.close()
        } as never
      }
    })
    const out = await copyCard(o)
    expect(out).toMatchObject({ status: 'incomplete', reason: 'write-error' })
    expect(readdirSync(o.destFolder)).toEqual([])
  })

  it('the default block size is 4 MB', () => {
    expect(COPY_BLOCK_BYTES).toBe(4 * MB)
  })
})

describe('the copy job', () => {
  it('written and read back; a changed field is refused', async () => {
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    const fields = {
      targetId: '/dev/sdb',
      targetName: 'Reader',
      expectedSize: CARD_BYTES,
      partitions: PARTS,
      destFolder: WORK,
      baseName: 'old-card',
      gapsAllowed: false,
      token: 'e'.repeat(64)
    }
    const path = await writeCopyJob(folder, fields, 'linux')
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    expect(validateCopyJob(raw, 'linux').ok).toBe(true)
    expect(validateCopyJob({ ...raw, baseName: 'other' }, 'linux')).toMatchObject({ ok: false, reason: 'job changed after it was written' })
    expect(validateCopyJob({ ...raw, version: 1 }, 'linux')).toMatchObject({ ok: false, reason: 'not a copy job' })
  })
})

describe('the copy helper', () => {
  const drive = (over: Partial<Drive> = {}): Drive => ({ id: '/dev/sdb', name: 'Reader', size: CARD_BYTES, bus: 'usb', removable: true, system: false, partitions: [], ...over })
  const deps = (over: Partial<HelperDeps> = {}): Partial<HelperDeps> => ({
    platform: 'linux',
    flashingEnabled: true,
    listDrives: async () => [drive()],
    runner: async () => ({ stdout: '', stderr: '' }),
    openDevice: async () => (await open(CARD, 'r')) as never,
    pollMs: 5,
    ...over
  })

  it('a good job: exit 0, the copy is kept, and the result names it', async () => {
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    const dest = destination()
    await writeCopyJob(folder, { targetId: '/dev/sdb', targetName: 'Reader', expectedSize: CARD_BYTES, partitions: [], destFolder: dest, baseName: 'helper-copy', gapsAllowed: false, token: 'f'.repeat(64) }, 'linux')
    const job = jobPaths(folder).job
    expect(await runCopyHelper([job], deps())).toBe(0)
    const result = JSON.parse(readFileSync(jobPaths(folder).result, 'utf8')) as Record<string, unknown>
    expect(result).toMatchObject({ status: 'done', sha256: CARD_SHA, bytes: CARD_BYTES })
    expect(existsSync(join(dest, 'helper-copy.img'))).toBe(true)
  })

  it('the card changed size since the person confirmed it: refused as changed, nothing made', async () => {
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    const dest = destination()
    await writeCopyJob(folder, { targetId: '/dev/sdb', targetName: 'Reader', expectedSize: CARD_BYTES, partitions: [], destFolder: dest, baseName: 'changed', gapsAllowed: false, token: 'a'.repeat(64) }, 'linux')
    expect(await runCopyHelper([jobPaths(folder).job], deps({ listDrives: async () => [drive({ size: CARD_BYTES + MB })] }))).toBe(3)
    expect(readdirSync(dest)).toEqual([])
  })

  it('no write can happen: the card handle has write methods that count and throw; the copy still completes and none is called', async () => {
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    const dest = destination()
    await writeCopyJob(folder, { targetId: '/dev/sdb', targetName: 'Reader', expectedSize: CARD_BYTES, partitions: [], destFolder: dest, baseName: 'readonly', gapsAllowed: false, token: 'c'.repeat(64) }, 'linux')
    let writes = 0
    const trap = async () => {
      const h = await open(CARD, 'r')
      const bad = () => {
        writes++
        throw new Error('a write was attempted')
      }
      return Object.assign(h, { write: bad, writeFile: bad, truncate: bad, sync: bad, writev: bad }) as never
    }
    expect(await runCopyHelper([jobPaths(folder).job], deps({ openDevice: trap }))).toBe(0)
    expect(writes).toBe(0)
  })

  it('the flashing switch off: refused', async () => {
    const folder = await makeFolder(WORK)
    if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(folder, 65534, 65534)
    await writeCopyJob(folder, { targetId: '/dev/sdb', targetName: 'Reader', expectedSize: CARD_BYTES, partitions: [], destFolder: destination(), baseName: 'off', gapsAllowed: false, token: 'b'.repeat(64) }, 'linux')
    expect(await runCopyHelper([jobPaths(folder).job], deps({ flashingEnabled: false }))).toBe(3)
  })
})
