import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createBackup, listBackups } from '../src/core/backup'
import { makeDtb, makeSampleCard, SAMPLE_PANEL_INIT } from '../src/core/sample'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'
import { tool } from '../src/main/tools/hardware-compare'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

let root: string
let card: Drive
let cardFolder: string
let vault: string
let saveTo: string | null
let openPick: string[]

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    drive: card,
    vault,
    signal: new AbortController().signal,
    progress() {},
    change: async <T>(task: () => Promise<T>) => task(),
    record: async () => {},
    askSave: async () => saveTo,
    askOpen: async () => openPick,
    ...overrides
  }
}

/** Calls one action and returns its value, as the window gets it. */
async function run(action: string, args?: unknown, ctx: ToolContext = context()): Promise<any> {
  return tool.actions[action]!(ctx, args)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-hardware-'))
  cardFolder = join(root, 'card')
  vault = join(root, 'vault')
  card = await makeSampleCard(cardFolder)
  saveTo = null
  openPick = []
})

afterEach(() => rm(root, { recursive: true, force: true }))

describe('start-up partition', () => {
  it('lists the device trees the scan finds, by name', async () => {
    const sources = await run('sources')
    expect(sources.startUp).toEqual(['rk3326-r35s-linux.dtb'])
    expect(sources.backups).toEqual([])
  })

  it('opens a listed file and shows its model and hardware names', async () => {
    const result = await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    expect(result.ok).toBe(true)
    expect(result.file.summary.model).toBe('Sample RK3326 handheld')
    expect(result.file.summary.compatible).toEqual(['sample,handheld', 'rockchip,rk3326'])
    expect(result.file.label).toBe('rk3326-r35s-linux.dtb (start-up partition)')
    expect(result.file.handle).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('refuses names that are not in the current listing, and any path', async () => {
    for (const name of ['../boot.ini', 'boot/rk3326-r35s-linux.dtb', 'missing.dtb', '', 42, null]) {
      const result = await run('loadStartUp', { name })
      expect(result).toEqual({ ok: false, reason: 'missing' })
    }
  })

  it('leaves the card exactly as it was', async () => {
    const path = join(cardFolder, 'BOOT', 'rk3326-r35s-linux.dtb')
    const before = sha(await readFile(path))
    await run('sources')
    await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    expect(sha(await readFile(path))).toBe(before)
  })
})

describe('compare and report', () => {
  it('shows no differences between a file and itself', async () => {
    const one = await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    const two = await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    const result = await run('compare', { a: one.file.handle, b: two.file.handle })
    expect(result.ok).toBe(true)
    expect(result.total).toBe(0)
  })

  it('shows the one value that differs between two files', async () => {
    const other = join(root, 'other.dtb')
    await writeFile(
      other,
      makeDtb('Sample RK3326 handheld', ['sample,handheld', 'rockchip,rk3326'], { panelInit: Buffer.from('changed\0') })
    )
    openPick = [other]
    const first = await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    const second = await run('chooseFile')
    const result = await run('compare', { a: first.file.handle, b: second.file.handle })
    expect(result.total).toBe(1)
    expect(result.differences[0]).toMatchObject({ name: 'panel-init-sequence', kind: 'changed', internalOnly: false })
  })

  it('refuses handles it did not hand out', async () => {
    expect(await run('compare', { a: 'not-a-handle', b: 'not-a-handle' })).toEqual({ ok: false, reason: 'missing' })
  })

  it('saves a text report to a place the person picked, and refuses the card', async () => {
    const one = await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    const target = join(root, 'report.txt')
    saveTo = target
    expect(await run('save', { a: one.file.handle })).toEqual({ ok: true })
    const text = await readFile(target, 'utf8')
    expect(text).toContain('FILE 1: rk3326-r35s-linux.dtb (start-up partition)')
    expect(text).not.toContain(root)

    const onCard = join(cardFolder, 'BOOT', 'report.txt')
    saveTo = onCard
    expect(await run('save', { a: one.file.handle })).toEqual({ ok: false, reason: 'on-card' })
    await expect(stat(onCard)).rejects.toThrow()
  })

  it('does nothing when the save is cancelled', async () => {
    const one = await run('loadStartUp', { name: 'rk3326-r35s-linux.dtb' })
    saveTo = null
    expect(await run('save', { a: one.file.handle })).toEqual({ ok: false, reason: 'cancelled' })
  })
})

describe('backups', () => {
  it('reads the device trees inside a backup, and refuses backups that are not listed', async () => {
    const outcome = await createBackup(card, vault)
    expect(outcome.status).toBe('complete')
    const [backup] = await listBackups(vault)
    const listed = await run('backupFiles', { backup: backup!.name })
    expect(listed.ok).toBe(true)
    expect(listed.files.map((f: { name: string }) => f.name)).toContain('boot/rk3326-r35s-linux.dtb')

    const loaded = await run('loadBackupFile', { backup: backup!.name, file: 'boot/rk3326-r35s-linux.dtb' })
    expect(loaded.ok).toBe(true)
    expect(loaded.file.label).toBe('rk3326-r35s-linux.dtb (from a backup)')
    expect(loaded.file.summary.model).toBe('Sample RK3326 handheld')

    expect(await run('backupFiles', { backup: '../secret.zip' })).toEqual({ ok: false, reason: 'missing' })
    expect(await run('loadBackupFile', { backup: backup!.name, file: '../../boot.ini' })).toEqual({ ok: false, reason: 'missing' })
  })
})

describe('a file the person picks', () => {
  it('reports a cancelled pick as cancelled', async () => {
    openPick = []
    expect(await run('chooseFile')).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('reports a random file as not a hardware file, without a crash', async () => {
    const junk = join(root, 'junk.dtb')
    await writeFile(junk, Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37) & 0xff)))
    openPick = [junk]
    expect(await run('chooseFile')).toEqual({ ok: false, reason: 'not-a-device-tree' })
  })

  it('reports a cut-off file as cut off', async () => {
    const good = makeDtb('Cut', ['x,y'], { panelInit: SAMPLE_PANEL_INIT })
    const cut = join(root, 'cut.dtb')
    await writeFile(cut, good.subarray(0, good.length - 30))
    openPick = [cut]
    expect(await run('chooseFile')).toEqual({ ok: false, reason: 'cut-off' })
  })

  it('reports damage at any byte without throwing', async () => {
    const good = makeDtb('Test', ['rockchip,rk3326'], { panelInit: SAMPLE_PANEL_INIT })
    for (let i = 0; i < good.length; i += 7) {
      const damaged = Buffer.from(good)
      damaged[i] = 0xff
      const path = join(root, `damaged-${i}.dtb`)
      await writeFile(path, damaged)
      openPick = [path]
      const result = await run('chooseFile')
      expect(result.ok === true || typeof result.reason === 'string').toBe(true)
    }
  })

  it('refuses a link, and does not read what it points to', async () => {
    const target = join(root, 'target.dtb')
    await writeFile(target, makeDtb('Linked', ['x,y']))
    const link = join(root, 'link.dtb')
    try {
      await symlink(target, link)
    } catch {
      return // Creating links needs rights some Windows computers do not give; nothing to test then.
    }
    openPick = [link]
    expect(await run('chooseFile')).toEqual({ ok: false, reason: 'not-a-file' })
  })
})
