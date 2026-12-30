import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishModelFiles, listChanges, snapshotModelFiles, undoChange } from '../src/core/changes'
import { applyModel, listModels, ORIGINALS_FOLDER, planModel } from '../src/core/models'
import { applyBootRestore, planBootRestore } from '../src/core/boot-restore'
import { makeDtb, cstring } from '../src/core/sample'
import type { Drive, Partition } from '../src/core/types'
import { cardOf, cleanup, put } from './saves-helpers'
import { createWriteStream } from 'node:fs'
import * as yazl from 'yazl'

/*
 * Choosing a handheld folder on a new card, and putting a backup's start-up files back. One Undo in History gives back
 * the exact files. Every card here is a fake under a temp folder. Nothing here uses a real card.
 */

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const PANEL_A = cstring('screen-A-test')
const PANEL_B = cstring('screen-B-test')

// writeReplacing renames through node:fs/promises. A test can break one rename to see the check fail.
const hooks = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string, real: (a: string, b: string) => Promise<void>) => Promise<void>)
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, rename: (from: string, to: string) => (hooks.rename ? hooks.rename(from, to, real.rename) : real.rename(from, to)) }
})

let root: string
let games: string
let card: string
let vault: string
let drive: Drive

/** Every file under the card except the studio folder and the originals folders (kept, never deleted), as name to hash. */
async function bootState(dir: string, rel = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const name of await readdir(join(dir, rel))) {
    if (rel === '' && (name === '.rk3326-studio' || name.startsWith(ORIGINALS_FOLDER))) continue
    const path = rel === '' ? name : `${rel}/${name}`
    const info = await lstat(join(dir, path))
    if (info.isDirectory()) Object.assign(out, await bootState(dir, path))
    else out[path] = sha(await readFile(join(dir, path)))
  }
  return out
}

/** A new card's BOOT part with two boards that share one screen file name, and the card's own start-up files. */
async function makeCard(): Promise<void> {
  await put(card, 'dtb/r36_devices.ini', '[Test device]\nvariant = r36s\n')
  await put(card, 'Image', 'kernel-bytes')
  await put(card, 'boot.ini', 'setenv old "yes"\n')
  await put(card, 'rk3326-r36s-linux.dtb', 'old-root-dtb')
  await put(card, 'logo.bmp', 'old-logo')
  for (const size of ['640', '720', '1024', '1280']) await put(card, `dtb/images/${size}/logo.bmp`, `logo-${size}`)
  // Two boards, each with a file of the same name, but different screens.
  await put(card, 'dtb/r36s/Board-A/boot.ini', 'boot for A')
  await put(card, 'dtb/r36s/Board-A/rk3326-r36s-linux.dtb', makeDtb('Board A', ['rockchip,rk3326'], { panelInit: PANEL_A }))
  await put(card, 'dtb/r36s/Board-B/boot.ini', 'boot for B')
  await put(card, 'dtb/r36s/Board-B/rk3326-r36s-linux.dtb', makeDtb('Board B', ['rockchip,rk3326'], { panelInit: PANEL_B }))
}

const boot = (): Partition => ({ label: 'BOOT', filesystem: 'FAT32', size: null, mountPath: card })

/** One change, from a snapshot to the card's state after it. Returns the change id. */
async function chooseFolder(folder: string, hook?: (path: string, index: number) => void | Promise<void>): Promise<{ id: string | null; status: string }> {
  const plan = await planModel(boot(), folder)
  const names = [...new Set([...plan.moveAside, ...plan.writes.map((w) => w.name)])]
  const snap = await snapshotModelFiles(drive, boot(), names, `Chose the handheld folder ${folder}`)
  if (snap === null) return { id: null, status: 'refused' }
  const result = await applyModel(boot(), folder, hook ? { afterWrite: hook } : {})
  await finishModelFiles(snap, drive)
  return { id: snap.id, status: result.status }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'model-undo-'))
  games = join(root, 'EASYROMS')
  card = join(root, 'BOOT')
  vault = join(root, 'vault')
  await mkdir(games, { recursive: true })
  await mkdir(card, { recursive: true })
  await mkdir(vault, { recursive: true })
  await put(games, 'gba/Zelda.gba', 'rom')
  await makeCard()
  drive = cardOf('Model test card', [
    { label: 'EASYROMS', mountPath: games },
    { label: 'BOOT', mountPath: card }
  ])
})

afterEach(async () => {
  hooks.rename = null
  await cleanup(root)
})

describe('handheld folder: one Undo gives back the exact originals', () => {
  it('undo after choosing Board A gives byte-identical start-up files', async () => {
    const before = await bootState(card)
    const made = await chooseFolder('dtb/r36s/Board-A')
    expect(made.status).toBe('done')
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for A')
    const changes = await listChanges(drive)
    expect(changes.some((c) => c.id === made.id && c.state === 'done')).toBe(true)

    expect(await undoChange(drive, made.id!)).toMatchObject({ status: 'done' })
    expect(await bootState(card)).toEqual(before)
  })

  it('undo after two folders in a row gives back the first set of originals each time', async () => {
    const before = await bootState(card)
    const first = await chooseFolder('dtb/r36s/Board-A')
    const second = await chooseFolder('dtb/r36s/Board-B')
    expect(first.status).toBe('done')
    expect(second.status).toBe('done')
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for B')
    // Board B's change undone first: the card is back to what Board A left.
    expect(await undoChange(drive, second.id!)).toMatchObject({ status: 'done' })
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for A')
    expect(await undoChange(drive, first.id!)).toMatchObject({ status: 'done' })
    expect(await bootState(card)).toEqual(before)
  })

  it('card pulled halfway: the files are put back, and no change is left in History', async () => {
    const before = await bootState(card)
    let writes = 0
    const made = await chooseFolder('dtb/r36s/Board-A', () => {
      writes += 1
      if (writes === 2) throw new Error('card pulled')
    })
    expect(made.status).toBe('failed')
    expect(await bootState(card)).toEqual(before)
    expect((await listChanges(drive)).some((c) => c.id === made.id)).toBe(false)
  })

  it('a folder that cannot be read back: the change stays and undo still gives the originals', async () => {
    const before = await bootState(card)
    const made = await chooseFolder('dtb/r36s/Board-A')
    expect(made.status).toBe('done')
    // The card's copy of the original is damaged after the change: undo must refuse, not guess.
    const copy = join(card, '.rk3326-studio', 'boot-before', made.id!, 'boot.ini')
    await writeFile(copy, 'damaged copy')
    const outcome = await undoChange(drive, made.id!)
    expect(outcome.status).not.toBe('done')
    expect(await readFile(join(card, 'boot.ini'), 'utf8')).toBe('boot for A')
    await writeFile(copy, 'setenv old "yes"\n')
    expect(await undoChange(drive, made.id!)).toMatchObject({ status: 'done' })
    expect(await bootState(card)).toEqual(before)
  })

  it('"I don\'t know": listing and planning change nothing on the card', async () => {
    const before = await bootState(card)
    await listModels(card, [])
    await planModel(boot(), 'dtb/r36s/Board-A')
    expect(await bootState(card)).toEqual(before)
    expect(await listChanges(drive)).toEqual([])
  })
})

describe('backup source: same file names, other board, undo', () => {
  /** A zip backup of the old card's start-up files, the way the backup app writes them. */
  async function backupOf(name: string, files: { path: string; data: Buffer }[]): Promise<string> {
    const zip = new yazl.ZipFile()
    const manifest = {
      version: 2,
      created: '2026-12-01T10:00:00.000Z',
      cardSize: 32_000_000_000,
      partitions: [{ size: 32_000_000_000 }, { size: 32_000_000_000 }],
      files: files.map((f) => ({ path: f.path, size: f.data.length, sha256: sha(f.data) }))
    }
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json')
    for (const f of files) zip.addBuffer(f.data, f.path)
    zip.end()
    await new Promise<void>((resolve, reject) => {
      zip.outputStream.pipe(createWriteStream(join(vault, name))).on('finish', () => resolve()).on('error', reject)
    })
    return name
  }

  it('a backup from another board with the same file name is not applied without a second confirm', async () => {
    const otherBoard = makeDtb('Other board', ['rockchip,rk3326'], { panelInit: PANEL_B })
    await backupOf('other.zip', [{ path: 'boot/rk3326-r36s-linux.dtb', data: otherBoard }])
    // This card's own file is Board A's screen.
    await put(card, 'rk3326-r36s-linux.dtb', makeDtb('Board A', ['rockchip,rk3326'], { panelInit: PANEL_A }))
    const preview = await planBootRestore(drive, vault, 'other.zip')
    expect(preview?.sameBoard).toBe(false)
    const refused = await applyBootRestore(drive, preview!.planId, { secondConfirm: false })
    expect(refused.status).toBe('refused')
  })

  it('a backup put back with a confirm is one Undo away from the exact original file', async () => {
    const otherBoard = makeDtb('Other board', ['rockchip,rk3326'], { panelInit: PANEL_B })
    await backupOf('other2.zip', [{ path: 'boot/rk3326-r36s-linux.dtb', data: otherBoard }])
    const ownScreen = makeDtb('Board A', ['rockchip,rk3326'], { panelInit: PANEL_A })
    await put(card, 'rk3326-r36s-linux.dtb', ownScreen)
    const preview = await planBootRestore(drive, vault, 'other2.zip')
    const outcome = await applyBootRestore(drive, preview!.planId, { secondConfirm: true })
    expect(outcome.status).toBe('done')
    expect(await readFile(join(card, 'rk3326-r36s-linux.dtb'))).toEqual(otherBoard)
    if (outcome.status !== 'done' || !outcome.changeId) throw new Error('no change')
    expect(await undoChange(drive, outcome.changeId)).toMatchObject({ status: 'done' })
    expect(await readFile(join(card, 'rk3326-r36s-linux.dtb'))).toEqual(ownScreen)
  })
})

describe('ledger of model changes', () => {
  it('shows the model change in History with its own title', async () => {
    const made = await chooseFolder('dtb/r36s/Board-B')
    expect(made.status).toBe('done')
    const record = (await listChanges(drive)).find((c) => c.id === made.id)
    expect(record?.title).toBe('Chose the handheld folder dtb/r36s/Board-B')
    expect(record?.files).toBeGreaterThan(0)
  })
})
