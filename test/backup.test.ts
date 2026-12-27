import { createHash } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yauzl from 'yauzl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackup, listBackups, planBackup } from '../src/core/backup'
import { isSaveFileName } from '../src/core/saves'
import { makeSampleCard, SAMPLE_SAVES } from '../src/core/sample'
import type { Drive } from '../src/core/types'

/** Lets one test make the zip writer fail with "no space left", to prove a failed write ends cleanly. */
const fsState = vi.hoisted(() => ({ failWrites: false }))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const { Writable } = await import('node:stream')
  return {
    ...real,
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

describe('backup contents', () => {
  it('keeps every save variant with its path, byte for byte', async () => {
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
    expect(outcome).toMatchObject({ status: 'complete', files: 10 + SAMPLE_SAVES.length + 2 })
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
    expect([...zip.keys()].filter((k) => k.startsWith('boot/')).sort()).toEqual([
      'boot/boot.ini',
      'boot/config.TXT',
      'boot/extras/logo.bmp',
      'boot/rk3326-r35s-linux.dtb'
    ])
    expect(zip.has('boot/kernel.img')).toBe(false)
  })

  it('lists a boot file over 16 MB as missed, and the zip says incomplete', async () => {
    const big = join(BOOT(), 'huge.conf')
    await writeFile(big, '')
    await truncate(big, 17 * 1024 * 1024)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'incomplete', missed: ['boot/huge.conf'] })
    const name = (outcome as { name: string }).name
    expect(name.endsWith(' incomplete.zip')).toBe(true)
    const zip = await readZip(await zipOf(name))
    expect(zip.has('boot/huge.conf')).toBe(false)
    expect(zip.has('boot/boot.ini')).toBe(true)
  })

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
    for (let i = 0; i < 200; i++) await put(join(EASY(), 'gba', `many${i}.srm`), `file ${i}`)
    const outcome = await createBackup(card, vault)
    expect(outcome).toMatchObject({ status: 'complete', files: 200 + SAMPLE_SAVES.length + 2 })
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
    const huge = join(EASY(), 'gba', 'huge.srm')
    await writeFile(huge, '')
    await truncate(huge, 65 * 1024 * 1024)
    const noBoot: Drive = {
      ...card,
      partitions: card.partitions.map((p) => (p.label === 'BOOT' ? { ...p, mountPath: null } : p))
    }
    const games = join(EASY(), 'gba')
    // Only the one huge save is in play: remove the other saves so nothing else can be read.
    for (const save of SAMPLE_SAVES) rmSync(join(EASY(), save.folder, save.name), { force: true })
    for (const name of await readdir(games)) if (name !== 'huge.srm') rmSync(join(games, name), { force: true })
    expect(await createBackup(noBoot, vault)).toEqual({ status: 'failed', reason: 'other' })
    expect(existsSync(vault) ? await readdir(vault) : []).toEqual([])
  })

  it('manifest lists every file with size and hash', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'abc')
    const outcome = await createBackup(card, vault)
    const zip = await readZip(await zipOf((outcome as { name: string }).name))
    const manifest = JSON.parse(zip.get('manifest.json')!.toString('utf8'))
    expect(manifest).toMatchObject({ version: 1, card: 'Sample card', missed: [] })
    expect(manifest.files).toContainEqual({ path: 'saves/EASYROMS/gba/Pokemon.srm', size: 3, sha256: sha('abc') })
    expect(Number.isNaN(Date.parse(manifest.created))).toBe(false)
  })
})

describe('the card is never changed', () => {
  it('leaves the card tree and file contents exactly as they were', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'))
    await put(join(EASY(), 'nes', 'Mario.state1'))
    const before = await snapshot(cardFolder)
    expect(before.size).toBeGreaterThan(100)
    await createBackup(card, vault)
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
  it('a file over the 64 MB limit is missed and the name says incomplete', async () => {
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'good')
    const huge = join(EASY(), 'gba', 'huge.srm')
    await writeFile(huge, '')
    await truncate(huge, 65 * 1024 * 1024)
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
  })

  it('removing the card mid-way fails with card-removed and leaves no zip', async () => {
    for (let i = 0; i < 5; i++) await put(join(EASY(), 'gba', `save${i}.srm`))
    const outcome = await createBackup(card, vault, () => {
      rmSync(cardFolder, { recursive: true, force: true })
    })
    expect(outcome).toEqual({ status: 'failed', reason: 'card-removed' })
    expect((await listBackups(vault))).toEqual([])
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
    await put(join(EASY(), 'gba', 'Pokemon.srm'), 'abcd')
    await put(join(EASY(), 'gba', 'Zelda.sav'), 'ab')
    const plan = await planBackup(card)
    const sampleFiles = SAMPLE_SAVES.length
    expect(plan.saves.files).toBe(2 + sampleFiles)
    expect(plan.saves.bytes).toBe(6 + sampleFiles * 'sample save'.length)
    expect(plan.saves.byConsole).toEqual([
      { folder: 'gba', name: 'Game Boy Advance', files: 2 + SAMPLE_SAVES.filter((s) => s.folder === 'gba').length },
      { folder: 'n64', name: 'Nintendo 64', files: 2 },
      { folder: 'psx', name: 'PlayStation', files: 3 },
      { folder: 'snes', name: 'Super Nintendo', files: 3 }
    ])
    expect(plan.boot.files).toBe(2)
    expect(plan.notes).toEqual([])
  })

  it('notes when there are no saves or start-up files', async () => {
    const plan = await planBackup({ ...card, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) })
    expect(plan.notes).toEqual([
      'No start-up files were found on this card.',
      "No saves were found. Some emulators may keep them where this computer can't look."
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
