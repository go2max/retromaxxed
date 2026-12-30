import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyBootRestore, planBootRestore } from '../src/core/boot-restore'
import { listChanges, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { cardOf, cleanup, put } from './saves-helpers'

/* Putting start-up files (the screen file and boot.ini) back from a backup. Every card here is a fake under a temp folder. */

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

// writeReplacing renames through node:fs/promises. A test can break that step once, to see a check fail.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>)
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to))
  }
})

const SIZE = 32_000_000_000
const SCREEN_A = Buffer.from('dtb screen A version one')
const SCREEN_B = Buffer.from('dtb screen B version two')
const BOOT_INI = Buffer.from('load mmc 0:1 ${fdt_addr} screen-a.dtb\r\n')

let root: string
let games: string
let boot: string
let vault: string
let drive: Drive

/** A card with a games partition (EASYROMS) and a BOOT partition, both under a temp folder. */
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-boot-'))
  games = join(root, 'EASYROMS')
  boot = join(root, 'BOOT')
  vault = join(root, 'vault')
  await mkdir(games, { recursive: true })
  await mkdir(boot, { recursive: true })
  await mkdir(vault, { recursive: true })
  await put(games, 'gba/Zelda.gba', 'rom')
  await put(boot, 'screen-a.dtb', SCREEN_A)
  await put(boot, 'boot.ini', 'load mmc 0:1 ${fdt_addr} screen-a.dtb\r\n')
  drive = cardOf('Boot test card', [
    { label: 'EASYROMS', mountPath: games },
    { label: 'BOOT', mountPath: boot }
  ])
})

afterEach(async () => {
  hooks.rename = null
  await cleanup(root)
})

/** A backup zip written by hand: a manifest listing each file, with the card's sizes, and the files. */
async function backupOf(name: string, files: { path: string; data: Buffer; shaOverride?: string }[], cardSize = SIZE): Promise<string> {
  const zip = new yazl.ZipFile()
  const manifest = {
    version: 2,
    created: '2026-12-01T10:00:00.000Z',
    cardSize,
    partitions: [{ size: SIZE }, { size: SIZE }],
    files: files.map((f) => ({ path: f.path, size: f.data.length, sha256: f.shaOverride ?? sha(f.data) }))
  }
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json')
  for (const f of files) zip.addBuffer(f.data, f.path)
  zip.end()
  await new Promise<void>((resolve, reject) => {
    zip.outputStream.pipe(createWriteStream(join(vault, name))).on('finish', () => resolve()).on('error', reject)
  })
  return name
}

/** Every file in the BOOT top folder, name to content. Only reads. */
async function bootFiles(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const entry of await readdir(boot, { withFileTypes: true })) {
    if (entry.isFile()) out.set(entry.name, sha(await readFile(join(boot, entry.name))))
  }
  return out
}

const goodFiles = () => [
  { path: 'boot/screen-a.dtb', data: SCREEN_A },
  { path: 'boot/boot.ini', data: BOOT_INI }
]

describe('start-up files restore', () => {
  it('restores the screen file and boot.ini byte-identical, and one Undo puts the card back as it was', async () => {
    // The card has an older screen file and no boot.ini; the backup has a newer screen file and boot.ini.
    await put(boot, 'screen-a.dtb', 'dtb screen A OLD')
    await rm(join(boot, 'boot.ini'))
    await backupOf('good.zip', goodFiles().map((f) => (f.path.endsWith('screen-a.dtb') ? { ...f, data: SCREEN_B } : f)))
    const before = await bootFiles()
    const preview = await planBootRestore(drive, vault, 'good.zip')
    expect(preview?.blocked).toBeNull()
    expect(preview?.sameCard).toBe(true)
    expect(preview?.sameBoard).toBe(true)
    expect(preview?.files.map((f) => [f.name, f.action])).toEqual([
      ['boot.ini', 'add'],
      ['screen-a.dtb', 'replace']
    ])
    // The old screen file is shown with its size.
    expect(preview?.files[1]?.card?.bytes).toBe('dtb screen A OLD'.length)

    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' })
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_B)
    expect(await readFile(join(boot, 'boot.ini'))).toEqual(BOOT_INI)

    // The change is listed in History (from the BOOT partition) and can be undone.
    const change = (await listChanges(drive)).find((c) => c.title.includes('start-up'))
    expect(change).toBeDefined()
    const undone = await undoChange(drive, change!.id)
    expect(undone.status).toBe('done')
    expect(await bootFiles()).toEqual(before)
  })

  it('Every replaced file can be restored', async () => {
    // Two start-up files differ from the backup: both are replaced, and each old copy must come back exactly.
    await put(boot, 'screen-a.dtb', 'dtb screen A OLD, not the same bytes')
    await put(boot, 'boot.ini', 'load mmc 0:1 ${fdt_addr} screen-a.dtb\r\n# old ini\r\n')
    await backupOf('restore.zip', goodFiles().map((f) => (f.path.endsWith('screen-a.dtb') ? { ...f, data: SCREEN_B } : f)))
    const before = await bootFiles()
    const beforeBytes = await readFile(join(boot, 'boot.ini'))
    const preview = await planBootRestore(drive, vault, 'restore.zip')
    expect(preview?.files.map((f) => f.action)).toEqual(['replace', 'replace'])
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' })
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_B)
    expect(await readFile(join(boot, 'boot.ini'))).toEqual(BOOT_INI)
    const change = (await listChanges(drive)).find((c) => c.title.includes('start-up'))
    const undone = await undoChange(drive, change!.id)
    expect(undone.status).toBe('done')
    expect(await bootFiles()).toEqual(before)
    expect(await readFile(join(boot, 'boot.ini'))).toEqual(beforeBytes)
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(Buffer.from('dtb screen A OLD, not the same bytes'))
  })

  it('leaves files that are already the same alone and writes nothing when all are the same', async () => {
    await backupOf('same.zip', goodFiles())
    const preview = await planBootRestore(drive, vault, 'same.zip')
    expect(preview?.files.map((f) => f.action)).toEqual(['same', 'same'])
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome).toEqual({ status: 'done', changeId: null, files: 0, check: null })
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_A)
  })

  it('refuses a damaged backup before anything changes', async () => {
    await backupOf('damaged.zip', [{ path: 'boot/screen-a.dtb', data: SCREEN_B, shaOverride: sha('something else') }])
    const preview = await planBootRestore(drive, vault, 'damaged.zip')
    expect(preview?.blocked).toMatch(/damaged/)
    expect(preview?.planId).toBe('')
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_A)
  })

  it('refuses a backup from another card unless the person confirms a second time', async () => {
    await backupOf('other-card.zip', goodFiles(), SIZE + 1)
    const preview = await planBootRestore(drive, vault, 'other-card.zip')
    expect(preview?.sameCard).toBe(false)
    expect(preview?.blocked).toBeNull()
    const refused = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(refused.status).toBe('refused')
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_A)
  })

  it('refuses another board when the screen file names differ, unless confirmed', async () => {
    await backupOf('other-board.zip', [{ path: 'boot/screen-z.dtb', data: SCREEN_B }], SIZE)
    const preview = await planBootRestore(drive, vault, 'other-board.zip')
    expect(preview?.sameBoard).toBe(false)
    const refused = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(refused.status).toBe('refused')
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_A)
    expect(await readFile(join(boot, 'screen-z.dtb')).catch(() => null)).toBeNull()

    const again = await planBootRestore(drive, vault, 'other-board.zip')
    const done = await applyBootRestore(drive, again!.planId, { secondConfirm: true })
    expect(done.status).toBe('done')
    expect(await readFile(join(boot, 'screen-z.dtb'))).toEqual(SCREEN_B)
  })

  it('refuses when the card has no screen file to compare with, unless confirmed', async () => {
    await rm(join(boot, 'screen-a.dtb'))
    await backupOf('blank.zip', goodFiles())
    const preview = await planBootRestore(drive, vault, 'blank.zip')
    expect(preview?.sameBoard).toBeNull()
    expect((await applyBootRestore(drive, preview!.planId, { secondConfirm: false })).status).toBe('refused')
  })

  it('refuses a file name that is not a start-up file, and a folder with the same name on the card', async () => {
    await mkdir(join(boot, 'boot.ini-folder'), { recursive: true })
    await backupOf('names.zip', [
      { path: 'boot/evil.sh', data: Buffer.from('echo no') },
      { path: 'boot/screen-a.dtb', data: SCREEN_B }
    ])
    const preview = await planBootRestore(drive, vault, 'names.zip')
    expect(preview?.refused.map((r) => r.name)).toEqual(['evil.sh'])
    expect(preview?.files.map((f) => f.name)).toEqual(['screen-a.dtb'])

    await mkdir(join(boot, 'screen-c.dtb'))
    await backupOf('folder.zip', [{ path: 'boot/screen-c.dtb', data: SCREEN_B }])
    const folder = await planBootRestore(drive, vault, 'folder.zip')
    expect(folder?.files).toHaveLength(0)
    expect(folder?.refused[0]?.reason).toMatch(/folder or link/)
  })

  it('says plainly why a picture in the backup is not put back, without calling it a start-up file', async () => {
    await backupOf('pictures.zip', [
      { path: 'boot/screen-a.dtb', data: SCREEN_B },
      { path: 'boot/battery_0.bmp', data: Buffer.from('a battery picture') }
    ])
    const preview = await planBootRestore(drive, vault, 'pictures.zip')
    const line = preview?.refused.find((r) => r.name === 'battery_0.bmp')
    expect(line?.reason).toBe('Only boot.ini and screen files (.dtb) are put back, so this file was left as it is on the card.')
    expect(preview?.refused.some((r) => /start-up file is not a start-up file/.test(r.reason))).toBe(false)
  })

  it('refuses a card whose BOOT folder is missing, saying so', async () => {
    await backupOf('nocard.zip', goodFiles())
    const noBoot = cardOf('No boot', [{ label: 'EASYROMS', mountPath: games }])
    const preview = await planBootRestore(noBoot, vault, 'nocard.zip')
    expect(preview?.blocked).toMatch(/BOOT/)
  })

  it('refuses when the card changed after the preview', async () => {
    await backupOf('changed.zip', goodFiles())
    const preview = await planBootRestore(drive, vault, 'changed.zip')
    await writeFile(join(boot, 'screen-a.dtb'), 'changed by someone else')
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await readFile(join(boot, 'screen-a.dtb'), 'utf8')).toBe('changed by someone else')
  })

  it('reports a read-back that differs as a failure, and leaves the old file in place', async () => {
    await backupOf('readback.zip', [{ path: 'boot/screen-a.dtb', data: SCREEN_B }])
    const preview = await planBootRestore(drive, vault, 'readback.zip')
    // Break the rename so the temporary file is never moved into place with the right bytes.
    hooks.rename = async (from, to, real) => {
      await writeFile(from, 'not what was meant to be written')
      await real(from, to)
    }
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome.status).not.toBe('done')
    expect(await readFile(join(boot, 'screen-a.dtb'))).toEqual(SCREEN_A)
  })

  it('reports a card removed mid-restore as incomplete or failed, never as done', async () => {
    await backupOf('removed.zip', [{ path: 'boot/screen-a.dtb', data: SCREEN_B }])
    const preview = await planBootRestore(drive, vault, 'removed.zip')
    hooks.rename = async () => {
      await rm(boot, { recursive: true, force: true })
      throw Object.assign(new Error('card gone'), { code: 'ENOENT' })
    }
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome.status).not.toBe('done')
  })

  it('refuses a preview that was made for a different card identity', async () => {
    await backupOf('ident.zip', goodFiles())
    const preview = await planBootRestore(drive, vault, 'ident.zip')
    const other = cardOf('Other card', [
      { label: 'EASYROMS', mountPath: games },
      { label: 'BOOT', mountPath: boot }
    ])
    other.size = SIZE * 2
    const outcome = await applyBootRestore(other, preview!.planId, { secondConfirm: true })
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
  })
})

describe('start-up files restore: removal, limit, fresh start', () => {
  // Rename calls in one restore of screen-a (replace) and boot.ini (add): 1 the running record, 2 the copy of the old
  // screen file, 3 the new screen file, 4 boot.ini, 5 the final record.
  const steps: [number, string][] = [
    [2, 'before the copy'],
    [3, 'after the copy'],
    [4, 'after the first file'],
    [5, 'before the final record']
  ]
  it.each(steps)('a card pulled out %i (%s) is reported as interrupted, never done', async (call) => {
    await rm(join(boot, 'boot.ini'))
    await backupOf('pulled.zip', goodFiles().map((f) => (f.path.endsWith('screen-a.dtb') ? { ...f, data: SCREEN_B } : f)))
    const preview = await planBootRestore(drive, vault, 'pulled.zip')
    let count = 0
    hooks.rename = async (from, to, real) => {
      count++
      if (count === call) {
        await rm(boot, { recursive: true, force: true })
        throw Object.assign(new Error('card gone'), { code: 'ENOENT' })
      }
      await real(from, to)
    }
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome.status).toBe('interrupted')
    hooks.rename = null
  })

  it('caps the restore at 64 start-up files and says how many were left out in the preview', async () => {
    const files = Array.from({ length: 66 }, (_, i) => ({ path: `boot/screen-${String(i).padStart(3, '0')}.dtb`, data: Buffer.from(`dtb ${i}`) }))
    await backupOf('many.zip', files)
    const preview = await planBootRestore(drive, vault, 'many.zip')
    expect(preview?.overLimit).toBe(2)
    expect(preview?.files).toHaveLength(64)
    expect(preview?.refused.filter((r) => /Only 64/.test(r.reason))).toHaveLength(2)
  })

  it('reports the start-up check result after a write', async () => {
    await backupOf('check.zip', goodFiles())
    await rm(join(boot, 'boot.ini'))
    const preview = await planBootRestore(drive, vault, 'check.zip')
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome.status).toBe('done')
    if (outcome.status === 'done') expect(outcome.check?.lines.length).toBeGreaterThan(0)
  })

  it('Undo works from a fresh start of the app, with nothing kept in memory', async () => {
    await put(boot, 'screen-a.dtb', 'dtb screen A OLD')
    await backupOf('fresh.zip', [{ path: 'boot/screen-a.dtb', data: SCREEN_B }])
    const before = await bootFiles()
    const preview = await planBootRestore(drive, vault, 'fresh.zip')
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(outcome.status).toBe('done')
    const changeId = outcome.status === 'done' ? outcome.changeId : null
    expect(changeId).not.toBeNull()
    // A fresh module load: every in-memory map and busy flag is new, as after restarting the app.
    vi.resetModules()
    const fresh = await import('../src/core/changes')
    const undone = await fresh.undoChange(drive, changeId!)
    expect(undone.status).toBe('done')
    expect(await bootFiles()).toEqual(before)
  })
})
