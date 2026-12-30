import { createHash, randomBytes } from 'node:crypto'
import { createWriteStream as realCreateWriteStream, existsSync, rmSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yauzl from 'yauzl'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { biosTotals, checkBackup, createBackup, LINUX_SAVES_NOTE, listBackups, planBackup } from '../src/core/backup'
import { makeTarGz, manyEntries } from './tar-fixtures'
import { isSaveFileName } from '../src/core/saves'
import { makeSampleCard } from '../src/core/sample'
import type { Drive } from '../src/core/types'

/**
 * Test hooks for the file system. One test can make the zip writer fail with "no space left", and
 * a streamed file can be made to fail, shrink or grow half-way through its copy.
 */
const fsState = vi.hoisted(() => ({
  failWrites: false,
  /** Reads from these paths fail straight away. */
  failReads: new Set<string>(),
  /** Whole-file reads (small files) of these paths fail. Kept apart: a file can fail as a stream and still be copied. */
  failWholeReads: new Set<string>(),
  /** Each of these paths is cut to this many bytes once its first chunk has been read. */
  shrinkAfterFirstChunk: new Map<string, number>(),
  /** Each of these paths gets this many bytes added once its first chunk has been read. */
  growAfterFirstChunk: new Map<string, number>()
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: (path: unknown, options?: unknown) => {
      if (fsState.failWholeReads.has(String(path))) {
        return Promise.reject(Object.assign(new Error('input/output error'), { code: 'EIO' }))
      }
      return (real.readFile as (p: unknown, o?: unknown) => Promise<Buffer>)(path, options)
    }
  }
})
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const { Readable, Writable } = await import('node:stream')
  return {
    ...real,
    createReadStream: (path: unknown, options: unknown) => {
      const key = String(path)
      if (fsState.failReads.has(key)) {
        return new Readable({
          read() {
            this.destroy(Object.assign(new Error('input/output error'), { code: 'EIO' }))
          }
        })
      }
      const stream = real.createReadStream(key, options as never)
      const cut = fsState.shrinkAfterFirstChunk.get(key)
      const extra = fsState.growAfterFirstChunk.get(key)
      if (cut !== undefined || extra !== undefined) {
        fsState.shrinkAfterFirstChunk.delete(key)
        fsState.growAfterFirstChunk.delete(key)
        stream.once('data', () => {
          if (cut !== undefined) real.truncateSync(key, cut)
          if (extra !== undefined) real.appendFileSync(key, Buffer.alloc(extra, 1))
        })
      }
      return stream
    },
    createWriteStream: (path: string, options: never) => {
      if (!fsState.failWrites) return real.createWriteStream(path, options)
      return new Writable({
        write(_chunk, _encoding, callback) {
          callback(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }))
        }
      })
    }
  }
})

let root: string
let card: Drive
let cardFolder: string
let vault: string

const EASY = () => join(cardFolder, 'EASYROMS')
const BOOT = () => join(cardFolder, 'BOOT')
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-backup-'))
  cardFolder = join(root, 'card')
  vault = join(root, 'vault')
  card = await makeSampleCard(cardFolder)
})

afterEach(async () => {
  vi.useRealTimers()
  fsState.failWrites = false
  fsState.failReads.clear()
  fsState.failWholeReads.clear()
  fsState.shrinkAfterFirstChunk.clear()
  fsState.growAfterFirstChunk.clear()
  await rm(root, { recursive: true, force: true })
})

/** Reads every entry of a zip into memory. */
function readZip(path: string): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error)
      const out = new Map<string, Buffer>()
      zip.on('error', reject)
      zip.on('end', () => resolve(out))
      zip.on('entry', (entry: yauzl.Entry) => {
        if (/\/$/.test(entry.fileName)) return zip.readEntry()
        zip.openReadStream(entry, (err, stream) => {
          if (err) return reject(err)
          const chunks: Buffer[] = []
          stream.on('data', (c: Buffer) => chunks.push(c))
          stream.on('end', () => {
            out.set(entry.fileName, Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

async function zipOf(name: string): Promise<string> {
  const path = join(vault, name)
  expect(existsSync(path)).toBe(true)
  return path
}

/** Every file under a folder, with a hash of its bytes (or its size and time when big), so a before and after can be compared. */
async function snapshot(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const name of (await readdir(folder, { recursive: true })).sort()) {
    const path = join(folder, name)
    const info = await stat(path).catch(() => null)
    if (!info) {
      out.set(name, 'missing')
    } else if (info.isFile() && info.size > 1024 * 1024) {
      out.set(name, `size ${info.size} mtime ${info.mtimeMs}`)
    } else if (info.isFile()) {
      out.set(name, `${sha(await readFile(path))} mtime ${info.mtimeMs}`)
    } else {
      out.set(name, 'dir')
    }
  }
  return out
}

async function put(path: string, content: string | Buffer = `data:${path}`) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

/** A small settings archive, as ArkOS makes it. Its file names are plain; no secrets. */
function settingsArchive(): Buffer {
  return makeTarGz([{ name: '.config/retroarch/retroarch.cfg', data: Buffer.from('video_smooth = "false"\n') }])
}

/** How many files a backup of the card would hold right now. Taken before a test adds its own files. */
async function baseFiles(): Promise<number> {
  const plan = await planBackup(card)
  return plan.boot.files + plan.bios.files + plan.settings.files + plan.saves.files
}

function manifestOf(zip: Map<string, Buffer>): {
  version: number
  files: { path: string; size: number; sha256: string; kind: string }[]
  partitions: { label: string | null; filesystem: string | null; size: number | null }[]
  cardSize: number | null
  missed: string[]
} {
  return JSON.parse(zip.get('manifest.json')!.toString('utf8'))
}

/** Peak growth in resident memory while `work` runs. */
async function peakGrowthDuring<T>(work: () => Promise<T>): Promise<{ result: T; growth: number }> {
  const before = process.memoryUsage().rss
  let peak = before
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss)
  }, 5)
  try {
    const result = await work()
    return { result, growth: peak - before }
  } finally {
    clearInterval(timer)
  }
}

describe('backup contents', () => {
  it('keeps every save variant with its path, byte for byte', async () => {
    const base = await baseFiles()
    const saves: Record<string, Buffer> = {
      'gba/Pokemon.srm': Buffer.from([1, 2, 3, 0, 255]),
      'gba/Zelda.sav': Buffer.from('sav'),
      'nes/Mario.state': Buffer.from('state'),
      'nes/Mario.state1': Buffer.from('state1'),
      'nes/Mario.state.auto': Buffer.from('auto'),
      'nes/Mario.state.png': Buffer.from('thumb'),
      'nes/Mario.state1.png': Buffer.from('thumb1'),
      'psp/SAVEDATA/ULUS10001/DATA.BIN': Buffer.from('psp save'),
      'psp/PPSSPP_STATE/slot.ppst': Buffer.from('ppst'),
      'psp/Other.sav': Buffer.from('psp sav')
    }
    for (const [rel, data] of Object.entries(saves)) await put(join(EASY(), ...rel.split('/')), data)
    // Not saves: must not be included.
    await put(join(EASY(), 'nes', 'Mario.zip'), 'game')

    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'complete', files: base + Object.keys(saves).length })
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    for (const [rel, data] of Object.entries(saves)) {
      const entry = zip.get(`saves/EASYROMS/${rel}`)
      expect(entry, rel).toBeDefined()
      expect(entry!.equals(data)).toBe(true)
    }
    expect(zip.has('saves/EASYROMS/nes/Mario.zip')).toBe(false)
  })

  it('keeps boot files and leaves out kernel images', async () => {
    await put(join(BOOT(), 'kernel.img'), 'kernel')
    await put(join(BOOT(), 'extras', 'logo.bmp'), 'bmp')
    await put(join(BOOT(), 'config.TXT'), 'txt')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    const boot = [...zip.keys()].filter((k) => k.startsWith('boot/'))
    expect(boot).toEqual(
      expect.arrayContaining(['boot/boot.ini', 'boot/config.TXT', 'boot/extras/logo.bmp', 'boot/rk3326-r35s-linux.dtb'])
    )
    expect(zip.has('boot/kernel.img')).toBe(false)
  })

  it('streams a boot file over 16 MB into the zip, byte for byte', async () => {
    const data = randomBytes(17 * 1024 * 1024)
    await put(join(BOOT(), 'huge.conf'), data)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'complete' })
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('boot/huge.conf')!.equals(data)).toBe(true)
  }, 30_000)

  it("passes over the folders macOS and Windows make on the card, even when they can't be opened", async () => {
    for (const name of ['.Spotlight-V100', '.Trashes', '.fseventsd', 'System Volume Information']) {
      await put(join(BOOT(), name, 'store.db'), 'index')
      await chmod(join(BOOT(), name), 0o000)
    }
    try {
      const outcome = await createBackup(card, vault)
      expect(outcome).toMatchObject({ status: 'complete' })
      const zip = await readZip(await zipOf((outcome as { name: string }).name))
      expect([...zip.keys()].some((k) => /spotlight|trashes|fseventsd|system volume/i.test(k))).toBe(false)
    } finally {
      for (const name of ['.Spotlight-V100', '.Trashes', '.fseventsd', 'System Volume Information']) await chmod(join(BOOT(), name), 0o755)
    }
  })

  it('lists a boot file over 256 MB as missed, and the zip says incomplete', async () => {
    const big = join(BOOT(), 'huge.conf')
    await writeFile(big, '')
    await truncate(big, 257 * 1024 * 1024)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete', missed: ['boot/huge.conf'] })
    const name = (outcome as { name: string }).name
    expect(name.endsWith(' incomplete.zip')).toBe(true)
    const zip = await readZip(await zipOf(name))
    expect(zip.has('boot/huge.conf')).toBe(false)
    expect(zip.has('boot/boot.ini')).toBe(true)
  }, 30_000)

  it('every save type is kept, including the new ones', async () => {
    const types = ['dsv', 'dss', 'eep', 'sra', 'fla', 'mpk', 'mcr', 'mcd', 'rtc', 'nv', 'hi']
    for (const ext of types) await put(join(EASY(), 'n64', `Game.${ext}`), `save ${ext}`)
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    for (const ext of types) {
      expect(zip.get(`saves/EASYROMS/n64/Game.${ext}`)?.toString(), ext).toBe(`save ${ext}`)
      expect(isSaveFileName(`Game.${ext}`), ext).toBe(true)
    }
  })

  it('a backup of about 200 files finishes with every file in the zip', async () => {
    const base = await baseFiles()
    for (let i = 0; i < 200; i++) await put(join(EASY(), 'gba', `many${i}.srm`), `file ${i}`)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'complete', files: base + 200 })
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('saves/EASYROMS/gba/many199.srm')!.toString()).toBe('file 199')
  }, 30_000)

  it('a failing write ends as disk-full with no zip and no partial, without hanging', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    fsState.failWrites = true
    const outcome = await createBackup(card, vault)
    expect(outcome).toEqual({ status: 'failed', reason: 'disk-full' })
    expect(existsSync(vault) ? await readdir(vault) : []).toEqual([])
  }, 10_000)

  it('when every file is unreadable, fails as other with no zip', async () => {
    const noBoot: Drive = {
      ...card,
      partitions: card.partitions.map((p) => (p.label === 'BOOT' ? { ...p, mountPath: null } : p))
    }
    // Only one file over the 256 MB limit is on the games partition: nothing can be read.
    rmSync(EASY(), { recursive: true, force: true })
    const huge = join(EASY(), 'gba', 'huge.srm')
    await put(huge, '')
    await truncate(huge, 257 * 1024 * 1024)
    expect(await createBackup(noBoot, vault)).toEqual({ status: 'failed', reason: 'other' })
    expect(existsSync(vault) ? await readdir(vault) : []).toEqual([])
  }, 30_000)

  it('manifest version 2 lists every file with size, hash and kind, and the card layout', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'abc')
    await put(join(EASY(), 'bios', 'gb', 'boot.bin'), 'bios')
    await put(join(EASY(), 'backup', 'arkosbackup.log'), 'log')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    const manifest = manifestOf(zip)
    expect(manifest).toMatchObject({ version: 2, missed: [], cardSize: card.size })
    expect(manifest.files).toContainEqual({
      path: 'saves/EASYROMS/gba/Pokemon.srm',
      size: 3,
      sha256: sha('abc'),
      kind: 'save'
    })
    expect(manifest.files).toContainEqual({
      path: 'bios/EASYROMS/gb/boot.bin',
      size: 4,
      sha256: sha('bios'),
      kind: 'bios'
    })
    expect(manifest.files).toContainEqual({
      path: 'settings/EASYROMS/arkosbackup.log',
      size: 3,
      sha256: sha('log'),
      kind: 'settings'
    })
    expect(manifest.files.find((f) => f.path === 'boot/boot.ini')?.kind).toBe('boot')
    expect(manifest.partitions).toEqual(
      card.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size }))
    )
    // No mount paths or drive ids in the manifest.
    const text = zip.get('manifest.json')!.toString('utf8')
    expect(text).not.toContain(cardFolder)
  })
})

describe('BIOS files and ArkOS settings', () => {
  it('takes every regular file under a bios folder of any case, recursively, into bios/<label>/<path>', async () => {
    await put(join(EASY(), 'bios', 'gb', 'boot.bin'), 'one')
    await put(join(EASY(), 'BIOS', 'deep', 'er', 'x.rom'), 'two')
    await put(join(EASY(), 'Bios', 'readme.txt'), 'three')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('bios/EASYROMS/gb/boot.bin')?.toString()).toBe('one')
    expect(zip.get('bios/EASYROMS/deep/er/x.rom')?.toString()).toBe('two')
    expect(zip.get('bios/EASYROMS/readme.txt')?.toString()).toBe('three')
  })

  it.skipIf(process.platform === 'win32')('skips Mac leftovers and symbolic links inside a bios folder', async () => {
    const outside = join(root, 'secret.bin')
    await writeFile(outside, 'not on the card')
    await put(join(EASY(), 'bios', 'real.bin'), 'real')
    await put(join(EASY(), 'bios', '._real.bin'), 'mac')
    await put(join(EASY(), 'bios', '.DS_Store'), 'ds')
    await symlink(outside, join(EASY(), 'bios', 'link.bin'))
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('bios/EASYROMS/real.bin')?.toString()).toBe('real')
    expect([...zip.keys()].some((k) => /link\.bin|\._|DS_Store/.test(k))).toBe(false)
  })

  it('stores a file that is also a save once, as a save', async () => {
    await put(join(EASY(), 'bios', 'Chrono.srm'), 'save in bios')
    await put(join(EASY(), 'bios', 'bios.bin'), 'bios')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('saves/EASYROMS/bios/Chrono.srm')?.toString()).toBe('save in bios')
    expect(zip.has('bios/EASYROMS/Chrono.srm')).toBe(false)
    expect(zip.get('bios/EASYROMS/bios.bin')?.toString()).toBe('bios')
    expect(manifestOf(zip).files.filter((f) => f.path.endsWith('Chrono.srm'))).toEqual([
      { path: 'saves/EASYROMS/bios/Chrono.srm', size: 12, sha256: sha('save in bios'), kind: 'save' }
    ])
  })

  it('takes settings from backup/arkosbackup.tar.gz and .log on each games partition, and ignores other files', async () => {
    const archive = settingsArchive()
    await put(join(EASY(), 'backup', 'arkosbackup.tar.gz'), archive)
    await put(join(EASY(), 'backup', 'arkosbackup.log'), 'log')
    await put(join(EASY(), 'backup', 'other.txt'), 'not a settings file')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('settings/EASYROMS/arkosbackup.tar.gz')).toEqual(archive)
    expect(zip.get('settings/EASYROMS/arkosbackup.log')?.toString()).toBe('log')
    expect([...zip.keys()].some((k) => k.endsWith('other.txt'))).toBe(false)
  })

  it('counts BIOS and settings files in the plan, from the card as it is now', async () => {
    const before = await planBackup(card)
    await put(join(EASY(), 'bios', 'x.bin'), 'bios!')
    await put(join(EASY(), 'backup', 'arkosbackup.tar.gz'), settingsArchive())
    const after = await planBackup(card)
    // The sample card may already hold BIOS and settings files, so compare against the count before.
    expect(after.bios.files).toBe(before.bios.files + 1)
    expect(after.bios.bytes).toBe(before.bios.bytes + 5)
    const settingsBefore = before.settings.files
    expect(after.settings.files).toBe(settingsBefore + (settingsBefore === 0 ? 2 : 0))
  })
})

describe('big files are streamed and checked', () => {
  it('a 40 MB file is copied byte for byte, and memory growth stays under 100 MB', async () => {
    const data = randomBytes(40 * 1024 * 1024)
    await put(join(EASY(), 'gba', 'Big.srm'), data)
    const { result, growth } = await peakGrowthDuring(() => createBackup(card, vault))
    expect(result.status).toBe('complete')
    expect(growth).toBeLessThan(100 * 1024 * 1024)
    const zip = await readZip(await zipOf((result as { name: string }).name))
    expect(zip.get('saves/EASYROMS/gba/Big.srm')!.equals(data)).toBe(true)
  }, 120_000)

  it('a streamed file that shrinks half-way is retried once with that file missed', async () => {
    const big = join(EASY(), 'gba', 'Shrinks.srm')
    await put(big, randomBytes(20 * 1024 * 1024))
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'good')
    fsState.shrinkAfterFirstChunk.set(big, 10 * 1024 * 1024)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete', missed: ['saves/EASYROMS/gba/Shrinks.srm'] })
    const name = (outcome as { name: string }).name
    expect(name.endsWith(' incomplete.zip')).toBe(true)
    const zip = await readZip(await zipOf(name))
    expect(zip.has('saves/EASYROMS/gba/Shrinks.srm')).toBe(false)
    expect(zip.get('saves/EASYROMS/gba/Pokemon.srm')!.toString()).toBe('good')
    expect(await readdir(vault)).toEqual([name])
  }, 60_000)

  it('a streamed file that grows half-way is also retried once with that file missed', async () => {
    const big = join(EASY(), 'gba', 'Grows.srm')
    await put(big, randomBytes(20 * 1024 * 1024))
    fsState.growAfterFirstChunk.set(big, 1024)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete', missed: ['saves/EASYROMS/gba/Grows.srm'] })
  }, 60_000)

  it('a streamed file that cannot be read is retried once with that file missed', async () => {
    const big = join(EASY(), 'gba', 'Broken.srm')
    await put(big, randomBytes(20 * 1024 * 1024))
    fsState.failReads.add(big)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete', missed: ['saves/EASYROMS/gba/Broken.srm'] })
  }, 60_000)

  it('a small save that cannot be read is named as missed, and the backup says incomplete', async () => {
    const small = join(EASY(), 'snes', 'Caf\u00e9 Zelda.state1')
    await put(small, 'state bytes')
    await put(join(EASY(), 'snes', 'Other.srm'), 'other bytes')
    fsState.failWholeReads.add(small)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete', missed: ['saves/EASYROMS/snes/Caf\u00e9 Zelda.state1'] })
    const [backup] = await listBackups(vault)
    const zip = await readZip(join(vault, backup!.name))
    expect(zip.has('saves/EASYROMS/snes/Other.srm')).toBe(true)
    expect(zip.has('saves/EASYROMS/snes/Caf\u00e9 Zelda.state1')).toBe(false)
  })

  it('a second streamed failure ends as failed/other with no zip left behind', async () => {
    const a = join(EASY(), 'gba', 'First.srm')
    const b = join(EASY(), 'gba', 'Second.srm')
    await put(a, randomBytes(20 * 1024 * 1024))
    await put(b, randomBytes(20 * 1024 * 1024))
    fsState.failReads.add(a)
    fsState.failReads.add(b)
    expect(await createBackup(card, vault)).toEqual({ status: 'failed', reason: 'other' })
    expect(existsSync(vault) ? await readdir(vault) : []).toEqual([])
  }, 60_000)
})

describe('the card is never changed', () => {
  it('leaves the card tree and file contents exactly as they were', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    await put(join(EASY(), 'nes', 'Mario.state1'))
    await put(join(EASY(), 'bios', 'x.bin'))
    await put(join(EASY(), 'backup', 'arkosbackup.log'))
    const before = await snapshot(cardFolder)
    expect(before.size).toBeGreaterThan(100)
    await createBackup(card, vault)
    expect(await snapshot(cardFolder)).toEqual(before)
  })

  it('checking a backup leaves the card alone too', async () => {
    await put(join(EASY(), 'bios', 'x.bin'))
    const outcome = await createBackup(card, vault)
    const before = await snapshot(cardFolder)
    await checkBackup(vault, (outcome as { name: string }).name)
    expect(await snapshot(cardFolder)).toEqual(before)
  })
})

describe('naming and repeats', () => {
  it('two backups in a row give two zips', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    const a = await createBackup(card, vault)
    const b = await createBackup(card, vault)
    expect(a.status).toBe('complete')
    expect(b.status).toBe('complete')
    expect((a as { name: string }).name).not.toBe((b as { name: string }).name)
    expect((await readdir(vault)).filter((n) => n.endsWith('.zip'))).toHaveLength(2)
  })

  it('adds " (2)" and then " (3)" when the name is taken', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 2, 10, 11, 12))
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    const names = []
    for (let i = 0; i < 3; i++) names.push((await createBackup(card, vault) as { name: string }).name)
    expect(names).toEqual([
      '2026-01-02 10.11.12 Sample card.zip',
      '2026-01-02 10.11.12 Sample card (2).zip',
      '2026-01-02 10.11.12 Sample card (3).zip'
    ])
  })

  it('never overwrites an existing zip', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 2, 10, 11, 12))
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    await mkdir(vault, { recursive: true })
    await writeFile(join(vault, '2026-01-02 10.11.12 Sample card.zip'), 'precious')
    await createBackup(card, vault)
    expect(await readFile(join(vault, '2026-01-02 10.11.12 Sample card.zip'), 'utf8')).toBe('precious')
  })
})

describe('incomplete and failed backups', () => {
  it('a file over the 256 MB limit is missed and the name says incomplete', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'good')
    const huge = join(EASY(), 'gba', 'huge.srm')
    await writeFile(huge, '')
    await truncate(huge, 257 * 1024 * 1024)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({
      status: 'incomplete',
      files: expect.any(Number),
      missed: ['saves/EASYROMS/gba/huge.srm']
    })
    const name = (outcome as { name: string }).name
    expect(name.endsWith(' incomplete.zip')).toBe(true)
    const zip = await readZip(await zipOf(name))
    expect(zip.get('saves/EASYROMS/gba/Pokemon.srm')!.toString()).toBe('good')
    expect(zip.has('saves/EASYROMS/gba/huge.srm')).toBe(false)
  }, 60_000)

  it('removing the card mid-way fails with card-removed and leaves no zip', async () => {
    for (let i = 0; i < 5; i++) await put(join(EASY(), 'gba', `save${i}.srm`))
    const outcome = await createBackup(card, vault, () => {
      rmSync(cardFolder, { recursive: true, force: true })
    })
    expect(outcome).toEqual({ status: 'failed', reason: 'card-removed' })
    expect(await listBackups(vault)).toEqual([])
    expect(existsSync(vault) ? await readdir(vault) : []).toEqual([])
  })

  it('refuses a vault inside the card and creates nothing', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    const inside = join(BOOT(), 'Backups')
    expect(await createBackup(card, inside)).toEqual({ status: 'failed', reason: 'unsafe-folder' })
    expect(existsSync(inside)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('refuses a vault reached through a symlink into the card', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    const link = join(root, 'link')
    await symlink(BOOT(), link)
    const outcome = await createBackup(card, join(link, 'Backups'))
    expect(outcome).toEqual({ status: 'failed', reason: 'unsafe-folder' })
    expect(existsSync(join(BOOT(), 'Backups'))).toBe(false)
  })

  it('says nothing when no files are found, and creates nothing', async () => {
    const empty: Drive = { ...card, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) }
    expect(await createBackup(empty, vault)).toEqual({ status: 'nothing' })
    expect(existsSync(vault)).toBe(false)
  })

  it('leaves no .partial file behind after success or failure', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    await createBackup(card, vault)
    await createBackup(card, vault, () => {
      rmSync(cardFolder, { recursive: true, force: true })
    })
    expect((await readdir(vault)).filter((n) => n.endsWith('.partial'))).toEqual([])
  })

  it('reports progress after each file', async () => {
    await put(join(EASY(), 'gba', 'a.srm'))
    await put(join(EASY(), 'gba', 'b.srm'))
    const calls: { done: number; total: number }[] = []
    await createBackup(card, vault, (p) => calls.push(p))
    expect(calls.length).toBeGreaterThan(1)
    expect(calls.map((c) => c.done)).toEqual(calls.map((_, i) => i + 1))
    expect(new Set(calls.map((c) => c.total))).toEqual(new Set([calls.length]))
  })
})

describe('rules about what is skipped', () => {
  it.skipIf(process.platform === 'win32')('never follows symlinks inside the card', async () => {
    const outside = join(root, 'secret.srm')
    await writeFile(outside, 'not on the card')
    await put(join(EASY(), 'gba', 'real.srm'))
    await symlink(outside, join(EASY(), 'gba', 'link.srm'))
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect([...zip.keys()].some((k) => k.includes('link.srm'))).toBe(false)
    expect(zip.has('saves/EASYROMS/gba/real.srm')).toBe(true)
  })

  it('skips Mac leftovers and Windows system folders', async () => {
    await put(join(EASY(), 'gba', '._Pokemon.srm'), 'mac')
    await put(join(EASY(), 'gba', '.DS_Store'), 'ds')
    await put(join(EASY(), 'gba', 'System Volume Information', 'x.srm'), 'sys')
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'real')
    await put(join(BOOT(), '._rk3326.dtb'), 'mac')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    const keys = [...zip.keys()]
    expect(keys).toContain('saves/EASYROMS/gba/Pokemon.srm')
    expect(keys.filter((k) => /\._|DS_Store|System Volume/.test(k))).toEqual([])
  })
})

describe('planBackup', () => {
  it('counts saves by console and notes what is missing', async () => {
    const before = await planBackup(card)
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'abcd')
    await put(join(EASY(), 'gba', 'Zelda.sav'), 'ab')
    const plan = await planBackup(card)
    expect(plan.saves.files).toBe(before.saves.files + 2)
    expect(plan.saves.bytes).toBe(before.saves.bytes + 6)
    const gba = (p: typeof plan) => p.saves.byConsole.find((c) => c.folder === 'gba')?.files ?? 0
    expect(gba(plan)).toBe(gba(before) + 2)
    expect(plan.boot.files).toBe(before.boot.files)
    expect(plan.notes).toEqual([LINUX_SAVES_NOTE])
  })

  it('notes when there are no saves or start-up files', async () => {
    const plan = await planBackup({ ...card, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) })
    expect(plan.notes).toEqual([
      'No start-up files were found on this card.',
      'No BIOS files were found in a bios folder on this card.',
      "No saves were found. Some emulators may keep them where this computer can't look.",
      LINUX_SAVES_NOTE
    ])
  })
})

describe('listBackups', () => {
  it('lists zips newest first, with complete flags and no .partial files', async () => {
    await mkdir(vault, { recursive: true })
    const files: [string, string][] = [
      ['2026-01-01 09.00.00 Card.zip', 'a'],
      ['2026-03-05 12.30.00 Card incomplete.zip', 'bb'],
      ['2026-02-10 08.00.00 Card (2).zip', 'ccc'],
      ['2026-02-10 08.00.00 Card.zip', 'dddd'],
      ['2026-04-01 00.00.00 Card.zip.partial', 'x'],
      ['notes.txt', 'x']
    ]
    for (const [name, data] of files) await writeFile(join(vault, name), data)
    const list = await listBackups(vault)
    expect(list.map((b) => b.name)).toEqual([
      '2026-03-05 12.30.00 Card incomplete.zip',
      '2026-02-10 08.00.00 Card (2).zip',
      '2026-02-10 08.00.00 Card.zip',
      '2026-01-01 09.00.00 Card.zip'
    ])
    expect(list.map((b) => b.complete)).toEqual([false, true, true, true])
    expect(list[0]).toMatchObject({ bytes: 2 })
    expect(list[0]!.created).toBe(new Date(2026, 2, 5, 12, 30, 0).toISOString())
  })

  it('falls back to the file time when the name has no stamp', async () => {
    await mkdir(vault, { recursive: true })
    await writeFile(join(vault, 'old.zip'), 'x')
    await writeFile(join(vault, 'Recent.zip'), 'x')
    await utimes(join(vault, 'old.zip'), new Date(2020, 0, 1), new Date(2020, 0, 1))
    await utimes(join(vault, 'Recent.zip'), new Date(2025, 0, 1), new Date(2025, 0, 1))
    expect((await listBackups(vault)).map((b) => b.name)).toEqual(['Recent.zip', 'old.zip'])
  })

  it('returns an empty list when the vault does not exist', async () => {
    expect(await listBackups(join(root, 'missing'))).toEqual([])
  })
})

describe('BIOS files: the plan note and the earlier-backups list', () => {
  it('notes when the bios folder is missing, and when it is empty, and says nothing when it has files', async () => {
    await rm(join(EASY(), 'bios'), { recursive: true, force: true })
    const missing = await planBackup(card)
    expect(missing.bios.files).toBe(0)
    expect(missing.notes).toContain('No BIOS files were found in a bios folder on this card.')

    await mkdir(join(EASY(), 'bios'), { recursive: true })
    const empty = await planBackup(card)
    expect(empty.notes).toContain('No BIOS files were found in a bios folder on this card.')

    await put(join(EASY(), 'bios', 'x.bin'), 'bios!')
    const withFiles = await planBackup(card)
    expect(withFiles.notes.some((n) => n.includes('BIOS'))).toBe(false)
  })

  it('an earlier backup reports its BIOS file count and size from its manifest', async () => {
    await put(join(EASY(), 'bios', 'gb', 'boot.bin'), 'one')
    await put(join(EASY(), 'bios', 'x.rom'), 'twotwo')
    const plan = await planBackup(card)
    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const name = (outcome as { name: string }).name
    expect(await biosTotals(vault, name)).toEqual({ files: plan.bios.files, bytes: plan.bios.bytes })
  })

  it('a backup with no BIOS files reports zero, not unreadable', async () => {
    await rm(join(EASY(), 'bios'), { recursive: true, force: true })
    const outcome = await createBackup(card, vault)
    const name = (outcome as { name: string }).name
    expect(await biosTotals(vault, name)).toEqual({ files: 0, bytes: 0 })
  })

  it('a backup whose manifest cannot be read says unreadable, never zero', async () => {
    await mkdir(vault, { recursive: true })
    await writeFile(join(vault, '2026-01-01 09.00.00 Card.zip'), 'not a zip')
    expect(await biosTotals(vault, '2026-01-01 09.00.00 Card.zip')).toBe('unreadable')
    expect(await biosTotals(vault, '../escape.zip')).toBe('unreadable')
  })
})

// ---- Checking an earlier backup ----

interface RawEntry {
  name: string
  data: Buffer
  compress?: boolean
}

/** Writes a zip with exactly these entries, in this order. Stored entries are the default, so bytes can be changed by hand. */
function writeRawZip(path: string, entries: RawEntry[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile()
    for (const entry of entries) zip.addBuffer(entry.data, entry.name, { compress: entry.compress ?? false })
    zip.end()
    const out = realCreateWriteStream(path)
    zip.outputStream.pipe(out).on('finish', () => resolve()).on('error', reject)
  })
}

function manifestEntry(files: { path: string; data: string; kind?: string }[], version = 2): RawEntry {
  const json = {
    version,
    created: new Date(2026, 0, 1).toISOString(),
    card: 'Test card',
    files: files.map((f) => ({ path: f.path, size: f.data.length, sha256: sha(f.data), kind: f.kind ?? 'save' })),
    missed: []
  }
  return { name: 'manifest.json', data: Buffer.from(JSON.stringify(json), 'utf8'), compress: true }
}

/** A zip written by hand: two stored files and a manifest that lists both. */
async function handMadeBackup(name: string): Promise<string> {
  await mkdir(vault, { recursive: true })
  const path = join(vault, name)
  await writeRawZip(path, [
    { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('abc') },
    { name: 'boot/boot.ini', data: Buffer.from('hello world') },
    manifestEntry([
      { path: 'saves/EASYROMS/gba/abc.srm', data: 'abc' },
      { path: 'boot/boot.ini', data: 'hello world', kind: 'boot' }
    ])
  ])
  return path
}

describe('checking an old backup', () => {
  it('a real backup checks as good with its file count', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'abc')
    const outcome = await createBackup(card, vault)
    const name = (outcome as { name: string }).name
    expect(await checkBackup(vault, name)).toEqual({ status: 'good', files: (outcome as { files: number }).files })
  })

  it('a hand-made zip checks as good', async () => {
    await handMadeBackup('Hand made.zip')
    expect(await checkBackup(vault, 'Hand made.zip')).toEqual({ status: 'good', files: 2 })
  })

  it('a version 1 backup lists and checks', async () => {
    await mkdir(vault, { recursive: true })
    await writeRawZip(join(vault, 'Old.zip'), [
      { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('abc') },
      manifestEntry([{ path: 'saves/EASYROMS/gba/abc.srm', data: 'abc' }], 1)
    ])
    expect((await listBackups(vault)).map((b) => b.name)).toEqual(['Old.zip'])
    expect(await checkBackup(vault, 'Old.zip')).toEqual({ status: 'good', files: 1 })
  })

  it('a name that is not in the list is missing', async () => {
    await handMadeBackup('Hand made.zip')
    expect(await checkBackup(vault, 'Nope.zip')).toEqual({ status: 'missing' })
    expect(await checkBackup(vault, '../Hand made.zip')).toEqual({ status: 'missing' })
    expect(await checkBackup(vault, 'sub/Hand made.zip')).toEqual({ status: 'missing' })
    expect(await checkBackup(vault, '..\\Hand made.zip')).toEqual({ status: 'missing' })
    expect(await checkBackup(vault, '')).toEqual({ status: 'missing' })
    expect(await checkBackup(vault, '.')).toEqual({ status: 'missing' })
    expect(await checkBackup(join(root, 'no-such-vault'), 'Hand made.zip')).toEqual({ status: 'missing' })
  })

  it.skipIf(process.platform === 'win32')('a symbolic link to a backup is missing', async () => {
    const real = await handMadeBackup('Hand made.zip')
    await symlink(real, join(vault, 'Linked.zip'))
    expect(await checkBackup(vault, 'Linked.zip')).toEqual({ status: 'missing' })
  })

  it('a truncated zip is damaged, and cannot be opened', async () => {
    const path = await handMadeBackup('Cut.zip')
    const bytes = await readFile(path)
    await writeFile(path, bytes.subarray(0, Math.floor(bytes.length / 2)))
    expect(await checkBackup(vault, 'Cut.zip')).toEqual({ status: 'damaged', problems: ["This backup can't be opened."] })
  })

  it('a flipped byte inside a file is damaged, and names the file', async () => {
    const path = await handMadeBackup('Flipped.zip')
    const bytes = await readFile(path)
    const at = bytes.indexOf(Buffer.from('hello world'))
    expect(at).toBeGreaterThan(0)
    bytes[at] = bytes[at]! ^ 0x01
    await writeFile(path, bytes)
    expect(await checkBackup(vault, 'Flipped.zip')).toEqual({
      status: 'damaged',
      problems: ['"boot/boot.ini" has changed since the backup was made.']
    })
  })

  it('a flipped byte in a real backup is caught as damage', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'some save data to check')
    const outcome = await createBackup(card, vault)
    const name = (outcome as { name: string }).name
    const path = join(vault, name)
    const bytes = await readFile(path)
    // Flip a byte inside the first entry's compressed data (its local header is skipped, as a reader does).
    const nameLength = bytes.readUInt16LE(26)
    const extraLength = bytes.readUInt16LE(28)
    bytes[30 + nameLength + extraLength + 2]! ^= 0xff
    await writeFile(path, bytes)
    expect((await checkBackup(vault, name)).status).toBe('damaged')
  })

  it('an entry that is not on the list is reported as extra', async () => {
    const path = join(vault, 'Extra.zip')
    await mkdir(vault, { recursive: true })
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('abc') },
      { name: 'boot/surprise.bin', data: Buffer.from('extra') },
      manifestEntry([{ path: 'saves/EASYROMS/gba/abc.srm', data: 'abc' }])
    ])
    expect(await checkBackup(vault, 'Extra.zip')).toEqual({
      status: 'damaged',
      problems: ['"boot/surprise.bin" is in the backup but not on its list.']
    })
  })

  it('an entry missing from the zip is reported', async () => {
    const path = join(vault, 'Missing.zip')
    await mkdir(vault, { recursive: true })
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('abc') },
      manifestEntry([
        { path: 'saves/EASYROMS/gba/abc.srm', data: 'abc' },
        { path: 'bios/EASYROMS/gone.bin', data: 'gone', kind: 'bios' }
      ])
    ])
    expect(await checkBackup(vault, 'Missing.zip')).toEqual({
      status: 'damaged',
      problems: ['"bios/EASYROMS/gone.bin" is missing from the backup.']
    })
  })

  it('an entry of the wrong size is reported with both sizes, or as bigger than its list', async () => {
    const path = join(vault, 'Size.zip')
    await mkdir(vault, { recursive: true })
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('abc') },
      { name: 'saves/EASYROMS/gba/long.srm', data: Buffer.from('abcd') },
      manifestEntry([
        { path: 'saves/EASYROMS/gba/abc.srm', data: 'abcd' },
        { path: 'saves/EASYROMS/gba/long.srm', data: 'abc' }
      ])
    ])
    expect(await checkBackup(vault, 'Size.zip')).toEqual({
      status: 'damaged',
      problems: [
        '"saves/EASYROMS/gba/abc.srm" is 3 bytes, but its list says 4.',
        '"saves/EASYROMS/gba/long.srm" is bigger than its list says.'
      ]
    })
  })

  it('an entry of the right size but other contents is reported as changed', async () => {
    const path = join(vault, 'Hash.zip')
    await mkdir(vault, { recursive: true })
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('xyz') },
      manifestEntry([{ path: 'saves/EASYROMS/gba/abc.srm', data: 'abc' }])
    ])
    expect(await checkBackup(vault, 'Hash.zip')).toEqual({
      status: 'damaged',
      problems: ['"saves/EASYROMS/gba/abc.srm" has changed since the backup was made.']
    })
  })

  it('an entry that cannot be read is reported', async () => {
    const path = join(vault, 'Unreadable.zip')
    await mkdir(vault, { recursive: true })
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/abc.srm', data: Buffer.from('abc') },
      manifestEntry([{ path: 'saves/EASYROMS/gba/abc.srm', data: 'abc' }])
    ])
    // The first central directory entry's compression method is at byte 10. 99 is not a method this reader knows.
    const bytes = await readFile(path)
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
    bytes[central + 10] = 99
    await writeFile(path, bytes)
    expect(await checkBackup(vault, 'Unreadable.zip')).toEqual({
      status: 'damaged',
      problems: ['"saves/EASYROMS/gba/abc.srm" can\'t be read.']
    })
  })

  it('a zip with no manifest is "no record", and a broken one cannot be opened', async () => {
    await mkdir(vault, { recursive: true })
    await writeRawZip(join(vault, 'No list.zip'), [{ name: 'a.srm', data: Buffer.from('a') }])
    await writeRawZip(join(vault, 'Bad list.zip'), [
      { name: 'a.srm', data: Buffer.from('a') },
      { name: 'manifest.json', data: Buffer.from('{ not json'), compress: true }
    ])
    await writeRawZip(join(vault, 'Wrong shape.zip'), [
      { name: 'manifest.json', data: Buffer.from('{"version":3,"files":[]}'), compress: true }
    ])
    expect(await checkBackup(vault, 'No list.zip')).toEqual({ status: 'no-record' })
    for (const name of ['Bad list.zip', 'Wrong shape.zip']) {
      expect(await checkBackup(vault, name), name).toEqual({
        status: 'damaged',
        problems: ["This backup can't be opened."]
      })
    }
  })

  it('a zip bomb is stopped at its listed size and reported as bigger than its list', async () => {
    const path = join(vault, 'Bomb.zip')
    await mkdir(vault, { recursive: true })
    // Five megabytes of zeros compress to almost nothing, but the list says ten bytes.
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/bomb.srm', data: Buffer.alloc(5 * 1024 * 1024), compress: true },
      manifestEntry([{ path: 'saves/EASYROMS/gba/bomb.srm', data: '0123456789' }])
    ])
    expect(await checkBackup(vault, 'Bomb.zip')).toEqual({
      status: 'damaged',
      problems: ['"saves/EASYROMS/gba/bomb.srm" is bigger than its list says.']
    })
  }, 30_000)

  it('caps the list at twenty problems and then says how many more', async () => {
    const path = join(vault, 'Many.zip')
    await mkdir(vault, { recursive: true })
    const extras: RawEntry[] = Array.from({ length: 25 }, (_, i) => ({ name: `extra${i}.bin`, data: Buffer.from('x') }))
    await writeRawZip(path, [...extras, manifestEntry([])])
    const check = await checkBackup(vault, 'Many.zip')
    expect(check.status).toBe('damaged')
    const problems = (check as { problems: string[] }).problems
    expect(problems).toHaveLength(21)
    expect(problems[0]).toBe('"extra0.bin" is in the backup but not on its list.')
    expect(problems[20]).toBe('and 5 more.')
  })

  it('checking leaves the vault unchanged', async () => {
    const path = await handMadeBackup('Still.zip')
    const before = await readFile(path)
    await checkBackup(vault, 'Still.zip')
    expect((await readFile(path)).equals(before)).toBe(true)
    expect((await readdir(vault)).sort()).toEqual(['Still.zip'])
  })
})

describe('checking: stop, progress and the saved record', () => {
  it('a check whose signal is already aborted reads nothing and says stopped', async () => {
    await handMadeBackup('Stop first.zip')
    const controller = new AbortController()
    controller.abort()
    expect(await checkBackup(vault, 'Stop first.zip', { signal: controller.signal })).toEqual({ status: 'stopped' })
    expect((await readdir(vault)).sort()).toEqual(['Stop first.zip'])
  })

  it('stopping half-way says stopped, not damaged, and the backup is not changed', async () => {
    const big = Buffer.alloc(2 * 1024 * 1024, 'a')
    await mkdir(vault, { recursive: true })
    const path = join(vault, 'Big.zip')
    await writeRawZip(path, [
      { name: 'saves/EASYROMS/gba/big.srm', data: big },
      manifestEntry([{ path: 'saves/EASYROMS/gba/big.srm', data: big.toString() }])
    ])
    const before = await readFile(path)
    const controller = new AbortController()
    let calls = 0
    const result = await checkBackup(vault, 'Big.zip', {
      signal: controller.signal,
      onProgress: () => {
        calls++
        controller.abort()
      }
    })
    expect(result).toEqual({ status: 'stopped' })
    // Stops between chunks: after the first chunk, no more are read. A 2 MB file is many chunks.
    expect(calls).toBe(1)
    expect((await readFile(path)).equals(before)).toBe(true)
  })

  it('progress goes up, never past the total, and ends at the total', async () => {
    await mkdir(vault, { recursive: true })
    const a = Buffer.alloc(300_000, 'a')
    const b = Buffer.alloc(200_000, 'b')
    await writeRawZip(join(vault, 'Two.zip'), [
      { name: 'saves/EASYROMS/gba/a.srm', data: a },
      { name: 'saves/EASYROMS/gba/b.srm', data: b },
      manifestEntry([
        { path: 'saves/EASYROMS/gba/a.srm', data: a.toString() },
        { path: 'saves/EASYROMS/gba/b.srm', data: b.toString() }
      ])
    ])
    const seen: { done: number; total: number }[] = []
    expect(await checkBackup(vault, 'Two.zip', { onProgress: (p) => seen.push({ ...p }) })).toEqual({
      status: 'good',
      files: 2
    })
    expect(seen.length).toBeGreaterThan(0)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]!.done).toBeGreaterThanOrEqual(seen[i - 1]!.done)
    }
    for (const p of seen) expect(p.done).toBeLessThanOrEqual(p.total)
    expect(seen.at(-1)).toEqual({ done: 500_000, total: 500_000 })
  })

  it('a zip that was deleted is missing, never good', async () => {
    const path = await handMadeBackup('Gone.zip')
    await rm(path)
    expect(await checkBackup(vault, 'Gone.zip')).toEqual({ status: 'missing' })
  })
})


describe('ArkOS settings archive: what the plan says and what the backup keeps', () => {
  const DAY = 24 * 60 * 60 * 1000
  const archivePath = () => join(EASY(), 'backup', 'arkosbackup.tar.gz')
  const logPath = () => join(EASY(), 'backup', 'arkosbackup.log')
  const settingsOf = async () => (await planBackup(card)).settings.archives.find((a) => a.label === 'EASYROMS')

  it('shows the file date, and lists the RetroArch, menu and emulator files and the Wi-Fi group', async () => {
    await put(archivePath(), makeTarGz([
      { name: '.config/retroarch/retroarch.cfg', data: Buffer.from('a') },
      { name: '.config/retroarch/config/x.cfg', data: Buffer.from('bb') },
      { name: '.emulationstation/es_settings.cfg', data: Buffer.from('ccc') },
      { name: '.config/ppsspp/PSP/SYSTEM/ppsspp.ini', data: Buffer.from('d') },
      { name: 'etc/wpa_supplicant/wpa_supplicant.conf', data: Buffer.from('e') }
    ]))
    const when = new Date(Date.now() - DAY)
    await utimes(archivePath(), when, when)
    const found = await settingsOf()
    expect(found).toMatchObject({ state: 'ok', damage: null, entries: 5 })
    // The file's date is kept to the millisecond by the file system, so allow for rounding.
    expect(Math.abs(Date.parse(found!.madeOn) - when.getTime())).toBeLessThan(1000)
    const byId = Object.fromEntries(found!.groups.map((g) => [g.id, g]))
    expect(byId.retroarch).toMatchObject({ files: 2, bytes: 3 })
    expect(byId.menu).toMatchObject({ files: 1, bytes: 3 })
    expect(byId.emulators).toMatchObject({ files: 1, bytes: 1 })
    expect(byId.wifi).toMatchObject({ files: 1, bytes: 1 })
  })

  it('says "old" when the file is more than 30 days old', async () => {
    await put(archivePath(), settingsArchive())
    const when = new Date(Date.now() - 31 * DAY)
    await utimes(archivePath(), when, when)
    // The sample saves are newer than this archive, so it is old for both reasons.
    expect((await settingsOf())?.oldReasons).toContain('older-than-30-days')
  })

  it('says "old" when the file is older than the newest save on the card', async () => {
    await put(archivePath(), settingsArchive())
    const archived = new Date(Date.now() - 2 * DAY)
    await utimes(archivePath(), archived, archived)
    await put(join(EASY(), 'gba', 'new-save.srm'), 'save')
    const now = new Date()
    await utimes(join(EASY(), 'gba', 'new-save.srm'), now, now)
    expect((await settingsOf())?.oldReasons).toEqual(['older-than-newest-save'])
  })

  it('a damaged archive is listed as damaged, is not counted, and is left out of the backup with its log', async () => {
    const whole = settingsArchive()
    await put(archivePath(), whole.subarray(0, Math.floor(whole.length / 2)))
    await put(logPath(), 'log')
    const found = await settingsOf()
    expect(found).toMatchObject({ state: 'damaged', groups: [] })
    expect(found?.damage).toMatch(/cut off/)

    const plan = await planBackup(card)
    const withoutDamage = plan.settings.files
    expect(withoutDamage).toBe(0)

    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete' })
    const missed = (outcome as { missed: string[] }).missed
    expect(missed).toEqual(expect.arrayContaining(['settings/EASYROMS/arkosbackup.tar.gz', 'settings/EASYROMS/arkosbackup.log']))
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect([...zip.keys()].filter((k) => k.startsWith('settings/'))).toEqual([])
  })

  it('a good archive is copied unchanged, and the rest of the backup still goes on', async () => {
    const good = settingsArchive()
    await put(archivePath(), good)
    await put(join(EASY(), 'gba', 'kept.srm'), 'kept save')
    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('settings/EASYROMS/arkosbackup.tar.gz')).toEqual(good)
    expect(zip.get('saves/EASYROMS/gba/kept.srm')?.toString()).toBe('kept save')
  })

  it('looking at the card does not change it', async () => {
    await put(archivePath(), settingsArchive())
    const before = await snapshot(cardFolder)
    await planBackup(card)
    expect(await snapshot(cardFolder)).toEqual(before)
  })
})

describe('unusual settings archives are copied byte for byte; only damaged ones are left out', () => {
  const archivePath = () => join(EASY(), 'backup', 'arkosbackup.tar.gz')
  const cases: { reason: 'too-many-entries' | 'too-big' | 'name-too-long' | 'unsafe-name' | 'unreadable'; bytes: () => Buffer }[] = [
    { reason: 'too-many-entries', bytes: () => makeTarGz(manyEntries(200_001)) },
    { reason: 'too-big', bytes: () => makeTarGz([{ name: 'huge.cfg', sizeField: 5 * 1024 ** 3 }]) },
    { reason: 'name-too-long', bytes: () => makeTarGz([{ name: `${'n'.repeat(5000)}.cfg`, data: Buffer.from('x') }]) },
    { reason: 'unsafe-name', bytes: () => makeTarGz([{ name: '../outside.cfg', data: Buffer.from('x') }]) },
    { reason: 'unreadable', bytes: () => settingsArchive() }
  ]

  it.each(cases)('a "$reason" archive is copied byte for byte, counted, and reported as not listed', async ({ reason, bytes }) => {
    const archive = bytes()
    await put(archivePath(), archive)
    if (reason === 'unreadable') fsState.failReads.add(archivePath())
    const plan = await planBackup(card)
    const found = plan.settings.archives.find((a) => a.label === 'EASYROMS')
    expect(found).toMatchObject({ state: 'unlisted', damage: null, groups: [] })
    expect(found?.listing).toMatch(/^[a-z]/)
    expect(plan.settings.files).toBeGreaterThanOrEqual(1)

    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    expect(zip.get('settings/EASYROMS/arkosbackup.tar.gz')).toEqual(archive)
  }, 120_000)

  it('a damaged archive is left out, and when it is the only thing on the card the result says so', async () => {
    // Keep only the settings archive on the card: no saves, BIOS files or start-up files.
    for (const folder of [EASY(), BOOT()]) {
      for (const name of await readdir(folder)) {
        if (folder === EASY() && name === 'backup') continue
        await rm(join(folder, name), { recursive: true, force: true })
      }
    }
    const whole = settingsArchive()
    await put(archivePath(), whole.subarray(0, Math.floor(whole.length / 2)))
    const outcome = await createBackup(card, vault)
    expect(outcome).toEqual({ status: 'failed', reason: 'only-damaged-settings' })
    expect((await listBackups(vault)).filter((b) => b.complete)).toEqual([])
  })
})
