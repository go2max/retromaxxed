import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as yazl from 'yazl'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyBootRestore } from '../src/core/boot-restore'
import { listChanges, undoChange } from '../src/core/changes'
import { planRepair } from '../src/core/system-repair'
import type { Drive } from '../src/core/types'
import { cardOf, cleanup, put } from './saves-helpers'

/* Offers to put back damaged start-up files (issue #386). Every card here is a fake under a temp folder. */

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

const SIZE = 32_000_000_000
const SCREEN = Buffer.from('dtb screen A version one')
const BOOT_INI = Buffer.from('setenv bootargs "console=tty0"\nload mmc 0:1 ${fdt_addr} screen-a.dtb\nbooti ${kernel_addr} - ${fdt_addr}\n')

let root: string
let games: string
let boot: string
let vault: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-repair-'))
  games = join(root, 'EASYROMS')
  boot = join(root, 'BOOT')
  vault = join(root, 'vault')
  await mkdir(join(games, 'tools'), { recursive: true })
  await mkdir(join(games, 'gba'), { recursive: true })
  await mkdir(boot, { recursive: true })
  await mkdir(vault, { recursive: true })
  await put(games, 'gba/Zelda.gba', 'rom')
  await put(games, 'tools/helper.sh', 'echo tool')
  await put(boot, 'screen-a.dtb', SCREEN)
  await put(boot, 'boot.ini', BOOT_INI)
  drive = cardOf('Repair test card', [
    { label: 'EASYROMS', mountPath: games },
    { label: 'BOOT', mountPath: boot }
  ])
})

afterEach(async () => {
  await cleanup(root)
})

/** A backup zip written by hand: a manifest with the card's sizes and each file's checksum, then the files. */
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

/** The good copy of this card's start-up files. */
const goodCopy = () => [
  { path: 'boot/screen-a.dtb', data: SCREEN },
  { path: 'boot/boot.ini', data: BOOT_INI }
]

/** Every file in the BOOT top folder, name to checksum. Only reads. */
async function bootFiles(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const entry of await readdir(boot, { withFileTypes: true })) {
    if (entry.isFile()) out.set(entry.name, sha(await readFile(join(boot, entry.name))))
  }
  return out
}

describe('start-up files: offers from this card\'s own checked copy', () => {
  it('gives no offer for a healthy card: the start-up files match the copy', async () => {
    await backupOf('good.zip', goodCopy())
    const report = await planRepair(drive, vault)
    expect(report.copy?.name).toBe('good.zip')
    expect(report.offers).toEqual([])
    expect(report.planId).toBeNull()
    expect(report.notes.join(' ')).toContain('match')
  })

  it('offers to replace a cut-off boot.ini, applies it, and one Undo gives back the same bytes', async () => {
    await backupOf('good.zip', goodCopy())
    await put(boot, 'boot.ini', BOOT_INI.subarray(0, 40))
    const before = await bootFiles()

    const report = await planRepair(drive, vault)
    expect(report.offers.map((o) => [o.name, o.action])).toEqual([['boot.ini', 'replace']])
    expect(report.offers[0]!.why).toContain('may be damaged or changed')
    expect(report.planId).not.toBeNull()

    const outcome = await applyBootRestore(drive, report.planId!, { secondConfirm: false })
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 'done' })
    expect(await readFile(join(boot, 'boot.ini'))).toEqual(BOOT_INI)

    const change = (await listChanges(drive)).find((c) => c.title.includes('start-up'))
    expect(change).toBeDefined()
    expect((await undoChange(drive, change!.id)).status).toBe('done')
    expect(await bootFiles()).toEqual(before)
  })

  it('offers to add a missing boot.ini from the copy, while the screen file is still on the card', async () => {
    await backupOf('good.zip', goodCopy())
    await rm(join(boot, 'boot.ini'))
    const report = await planRepair(drive, vault)
    expect(report.offers.map((o) => [o.name, o.action])).toEqual([['boot.ini', 'add']])
    expect(report.offers[0]!.why).toContain('is not on the card')
  })

  it('offers to replace a boot.ini changed to another handheld\'s text, from this card\'s copy only', async () => {
    await backupOf('good.zip', goodCopy())
    await put(boot, 'boot.ini', 'load mmc 0:1 ${fdt_addr} other-board.dtb\r\nbooti ${kernel_addr} - ${fdt_addr}\r\n')
    const report = await planRepair(drive, vault)
    expect(report.offers.map((o) => o.name)).toEqual(['boot.ini'])
    expect(report.copy?.name).toBe('good.zip')
  })

  it('never offers from a copy made from another card, even when it holds a different boot.ini', async () => {
    await backupOf('other-card.zip', [{ path: 'boot/boot.ini', data: Buffer.from('other card boot') }, { path: 'boot/screen-a.dtb', data: SCREEN }], SIZE + 512)
    await put(boot, 'boot.ini', 'damaged')
    const report = await planRepair(drive, vault)
    expect(report.copy).toBeNull()
    expect(report.offers).toEqual([])
    expect(report.planId).toBeNull()
    expect(report.notes.join(' ')).toContain('No checked copy of this card is kept')
  })

  it('skips a damaged copy and uses the next one, saying so', async () => {
    await backupOf('2026-12-02 10.00.00 newer.zip', [{ path: 'boot/boot.ini', data: BOOT_INI, shaOverride: 'f'.repeat(64) }, { path: 'boot/screen-a.dtb', data: SCREEN }])
    await backupOf('2026-11-01 10.00.00 older.zip', goodCopy())
    await put(boot, 'boot.ini', 'cut')
    const report = await planRepair(drive, vault)
    expect(report.copy?.name).toBe('2026-11-01 10.00.00 older.zip')
    expect(report.offers.map((o) => o.name)).toEqual(['boot.ini'])
    expect(report.notes.join(' ')).toContain("can't be used")
  })

  it('offers nothing when the card has no screen file to compare with', async () => {
    await backupOf('good.zip', goodCopy())
    await rm(join(boot, 'screen-a.dtb'))
    await put(boot, 'boot.ini', 'cut')
    const report = await planRepair(drive, vault)
    expect(report.offers).toEqual([])
    expect(report.planId).toBeNull()
    expect(report.notes.join(' ')).toContain('no screen file to compare')
  })

  it('names a missing tools folder and offers nothing for tools', async () => {
    await backupOf('good.zip', goodCopy())
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    await rm(join(games, 'tools'), { recursive: true })
    const report = await planRepair(drive, vault)
    expect(report.offers).toEqual([])
    expect(report.tools).toEqual([expect.objectContaining({ name: 'RK3326 Studio.sh', state: 'missing' })])
  })

  it('says a part of the card that cannot be opened is only reported', async () => {
    await backupOf('good.zip', goodCopy())
    const withLinux: Drive = { ...drive, partitions: [...drive.partitions, { label: null, filesystem: 'ext4', size: 1, mountPath: null }] }
    const report = await planRepair(withLinux, vault)
    expect(report.notes.join(' ')).toContain("can't be opened from this computer")
  })

  it('refuses to put back when the card changed after the offer was made', async () => {
    await backupOf('good.zip', goodCopy())
    await put(boot, 'boot.ini', BOOT_INI.subarray(0, 40))
    const report = await planRepair(drive, vault)
    await writeFile(join(boot, 'boot.ini'), 'changed again after the preview')
    const outcome = await applyBootRestore(drive, report.planId!, { secondConfirm: false })
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await readFile(join(boot, 'boot.ini'), 'utf8')).toBe('changed again after the preview')
  })
})

describe('start-up files and tools: what is offered and what is only named (issue #386)', () => {
  const HELPER = 'RK3326 Studio.sh'

  /** The app's own folder is on the card, so the helper is expected in the tools folder. */
  async function withAppFolder(): Promise<void> {
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  }

  it('names a cut-off (empty) tool and offers nothing; the file is left as it is', async () => {
    await backupOf('good.zip', goodCopy())
    await withAppFolder()
    await put(join(games, 'tools'), HELPER, '')
    const report = await planRepair(drive, vault)
    expect(report.tools).toEqual([expect.objectContaining({ name: HELPER, state: 'cut-off' })])
    expect(report.offers).toEqual([])
    expect(report.planId).toBeNull()
    expect((await readFile(join(games, 'tools', HELPER))).length).toBe(0)
  })

  it('names a tool that is all zeros as cut off', async () => {
    await withAppFolder()
    await put(join(games, 'tools'), HELPER, Buffer.alloc(5000))
    const report = await planRepair(drive, vault)
    expect(report.tools[0]).toEqual(expect.objectContaining({ state: 'cut-off' }))
  })

  it('names a missing tool and offers nothing when the copy holds no tools', async () => {
    await backupOf('good.zip', goodCopy())
    await withAppFolder()
    const report = await planRepair(drive, vault)
    expect(report.tools).toEqual([expect.objectContaining({ name: HELPER, state: 'missing' })])
    expect(report.offers).toEqual([])
  })

  it('reports a healthy tool as present, not compared', async () => {
    await withAppFolder()
    await put(join(games, 'tools'), HELPER, '#!/bin/sh\necho studio\n')
    const report = await planRepair(drive, vault)
    expect(report.tools[0]).toEqual(expect.objectContaining({ state: 'present' }))
  })

  it('never says "present" for a tool it could not read: a folder with the tool name is unreadable', async () => {
    await withAppFolder()
    await mkdir(join(games, 'tools', HELPER), { recursive: true })
    const report = await planRepair(drive, vault)
    expect(report.tools[0]).toEqual(expect.objectContaining({ state: 'unreadable' }))
  })

  it('expects no tool file when the app folder is not on the card', async () => {
    const report = await planRepair(drive, vault)
    expect(report.tools).toEqual([])
    expect(report.notes.join(' ')).toContain('no tool file is expected')
  })

  it('offers to replace a cut-off (empty) boot.ini from this card\'s copy, and Undo gives back the same bytes', async () => {
    await backupOf('good.zip', goodCopy())
    await put(boot, 'boot.ini', Buffer.alloc(0))
    const before = await bootFiles()
    const report = await planRepair(drive, vault)
    expect(report.offers.map((o) => [o.name, o.action])).toEqual([['boot.ini', 'replace']])
    const outcome = await applyBootRestore(drive, report.planId!, { secondConfirm: false })
    expect(outcome.status).toBe('done')
    expect(await readFile(join(boot, 'boot.ini'))).toEqual(BOOT_INI)
    const change = (await listChanges(drive))[0]!
    await undoChange(drive, change.id)
    expect(await bootFiles()).toEqual(before)
  })

  it('refuses to put back when the card was pulled in the middle of the offer', async () => {
    await backupOf('good.zip', goodCopy())
    await put(boot, 'boot.ini', BOOT_INI.subarray(0, 40))
    const report = await planRepair(drive, vault)
    const pulled: Drive = { ...drive, partitions: drive.partitions.map((p) => ({ ...p, size: (p.size ?? 0) + 4096 })) }
    const outcome = await applyBootRestore(pulled, report.planId!, { secondConfirm: false })
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await readFile(join(boot, 'boot.ini'))).toEqual(BOOT_INI.subarray(0, 40))
  })
})
