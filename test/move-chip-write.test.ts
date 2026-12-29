import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Issue #113 in the main process: the handheld's own card (the old card) decides whether a write may start.
// The window's tick is never trusted on its own: these tests skip it and check the refusal.

const electron = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => electron.userData, getVersion: () => '0.0.0-test' },
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => electron.handlers.set(name, fn) },
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  dialog: {},
  powerSaveBlocker: { start: () => 1, stop: () => undefined },
  shell: {}
}))

// The flash engine is replaced: a test must never write to a real disk. Only the calls are counted.
const flash = vi.hoisted(() => ({ startFlash: vi.fn(), planFlash: vi.fn() }))
vi.mock('../src/core/flash', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/flash')>()),
  startFlash: flash.startFlash,
  planFlash: flash.planFlash
}))

// Drive lookups use the test cards only, never the computer's own disks.
const drives = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('../src/core/drives', () => ({ listDrives: async () => drives.list }))

import { makeDtb, makeSampleCard } from '../src/core/sample'
import { newMoveState, type ImageRecord, type OldCardRecord } from '../src/main/move-state'
import { registerMoveHandlers, type MoveHost } from '../src/main/move'
import { SYSTEMS } from '../src/core/systems'
import type { CardReport, Drive, Partition } from '../src/core/types'

const NOW = new Date('2026-12-27T10:00:00Z')
const RK3326 = makeDtb('Handheld', ['rockchip,rk3326'])
const ALLWINNER = makeDtb('Clone', ['allwinner,sun50i-a33'])

let folder: string
/** False while the old card is out of the reader (one card reader: the new card goes in its place). */
let oldIn = true
let oldBoot: string
let oldDrive: Drive
let newDrive: Drive

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-chipwrite-'))
  electron.userData = join(folder, 'user-data')
  await mkdir(electron.userData)
  const sample = await makeSampleCard(join(folder, 'old-card'))
  oldDrive = { ...sample, id: 'old-card', name: 'Old card' }
  oldBoot = oldDrive.partitions.find((p) => p.label === 'BOOT')!.mountPath!
  newDrive = { id: 'new-card', name: 'New card', size: 16_000_000_000, bus: null, removable: true, system: false, partitions: [] }
  oldIn = true
  drives.list = [oldDrive, newDrive]
  flash.startFlash.mockReset().mockResolvedValue({ status: 'failed', reason: 'cancelled', cardTouched: false })
  flash.planFlash.mockReset()
  await writeFile(join(electron.userData, 'move-settings.json'), JSON.stringify({ allowCardWriting: true }))
  await writeStateWithChipFiles([['rk3326-r35s-linux.dtb', RK3326]])
  electron.handlers.clear()
  registerMoveHandlers(host(), 'helper-not-used-in-these-tests')
})
afterEach(() => rm(folder, { recursive: true, force: true }))

/** Replaces the old card's hardware files with these, then saves a flow that is ready to write the new card. */
async function writeStateWithChipFiles(files: [string, Buffer][]) {
  const { readdir } = await import('node:fs/promises')
  for (const name of await readdir(oldBoot)) if (name.endsWith('.dtb')) await rm(join(oldBoot, name))
  for (const [name, bytes] of files) await writeFile(join(oldBoot, name), bytes)

  const partitions: Partition[] = oldDrive.partitions.map((p) => ({ ...p, mountPath: null }))
  const oldCard: OldCardRecord = {
    id: 'old-card',
    name: 'Old card',
    size: oldDrive.size,
    partitions,
    identity: { size: oldDrive.size, partitions: [], hardware: [], historyNames: [] },
    screenKeys: [],
    board: null,
    report: { driveId: 'old-card' } as unknown as CardReport
  }
  // A real file: the write step reads it again and refuses one that isn't the file that was checked.
  const imagePath = join(folder, 'image.img')
  const imageBytes = Buffer.alloc(4096, 7)
  await writeFile(imagePath, imageBytes)
  const image: ImageRecord = {
    path: imagePath,
    original: imagePath,
    name: 'image.img',
    size: imageBytes.length,
    mtimeMs: (await stat(imagePath)).mtimeMs,
    sha256: createHash('sha256').update(imageBytes).digest('hex'),
    sha1: 'b'.repeat(40),
    partitions: [],
    practice: false
  }
  const state = newMoveState(false, oldCard, NOW)
  state.image = image
  // The person has said they go on without a published hash. The hash rules have their own tests.
  state.uncheckedOk = image.sha256
  state.systemId = SYSTEMS[0]!.id
  state.practiceOk = { cardId: 'new-card', cardSize: newDrive.size, imageSha256: image.sha256 }
  await writeFile(join(electron.userData, 'move-progress.json'), JSON.stringify(state))
}

function host(): MoveHost {
  return {
    findCard: async (id) => (id === 'new-card' ? newDrive : id === 'old-card' && oldIn ? oldDrive : null),
    findBackupDrive: async () => null,
    writeBlocked: async () => false,
    claimBusy: () => true,
    releaseBusy: () => undefined,
    vaultFor: () => join(folder, 'vault')
  }
}

/** Takes the old card out of the reader. Its chip must then come from the memory in the saved flow. */
function oldCardOut() {
  oldIn = false
  drives.list = [newDrive]
}

/** Writes a chip memory into the saved flow, as a read of the old card would have left it. */
async function saveMemory(memory: { chip: string; found: string | null; evidence: string[]; readOn: string } | null) {
  const file = join(electron.userData, 'move-progress.json')
  const state = JSON.parse(await readFile(file, 'utf8'))
  state.handheldChip = memory
  await writeFile(file, JSON.stringify(state))
}

async function savedMemory(): Promise<{ chip: string; readOn: string } | null> {
  return JSON.parse(await readFile(join(electron.userData, 'move-progress.json'), 'utf8')).handheldChip
}

const OTHER_MEMORY = { chip: 'other', found: 'an Allwinner chip', evidence: ['clone.dtb says it is for an Allwinner chip.'], readOn: '2026-12-20' }

type WriteAnswer = { status: string; why?: string; found?: string | null }
// Arguments as the window sends them: the battery "write anyway" flag comes first, then the chip tick.
const write = async (accepted?: unknown): Promise<WriteAnswer> =>
  (await electron.handlers.get('move:write')!({ sender: { send: () => undefined } }, 'old-card', 'new-card', 'ERASE', false, accepted)) as WriteAnswer

describe('the handheld chip decides the write, in the main process', () => {
  it('a known RK3326 handheld card lets the write start, with no tick needed', async () => {
    await write()
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
  })

  it('a different chip on the handheld card blocks the write, and the tick does not lift it', async () => {
    await writeStateWithChipFiles([['clone.dtb', ALLWINNER]])
    expect(await write()).toMatchObject({ status: 'blocked', why: 'other-chip', found: 'an Allwinner chip' })
    expect(await write(true)).toMatchObject({ status: 'blocked', why: 'other-chip' })
    expect(flash.startFlash).not.toHaveBeenCalled()
  })

  it('an unknown chip refuses the write when the window skipped the tick', async () => {
    await writeFile(join(oldBoot, 'boot.ini'), '')
    await writeStateWithChipFiles([['rk3326-r35s-linux.dtb', RK3326], ['spare.dtb', ALLWINNER]])
    expect(await write()).toMatchObject({ status: 'blocked', why: 'unknown-chip' })
    expect(await write(false)).toMatchObject({ status: 'blocked', why: 'unknown-chip' })
    expect(flash.startFlash).not.toHaveBeenCalled()
  })

  it('the file in use decides: an RK3326 file in use beside a spare other-chip file lets the write start', async () => {
    await writeStateWithChipFiles([['rk3326-r35s-linux.dtb', RK3326], ['spare.dtb', ALLWINNER]])
    await write()
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
  })

  it('an unknown chip lets the write start once the tick is given', async () => {
    await writeFile(join(oldBoot, 'boot.ini'), '')
    await writeStateWithChipFiles([['rk3326-r35s-linux.dtb', RK3326], ['spare.dtb', ALLWINNER]])
    await write(true)
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
  })

  it('a blank new card never blocks by itself', async () => {
    expect(newDrive.partitions).toHaveLength(0)
    await write()
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
  })

  it('the view tells the window the handheld chip, read from the old card, with words only', async () => {
    await writeStateWithChipFiles([['clone.dtb', ALLWINNER]])
    const view = (await electron.handlers.get('move:view')!({}, 'old-card')) as { handheld: { chip: string; found: string | null; evidence: string[] } }
    expect(view.handheld).toMatchObject({ chip: 'other', found: 'an Allwinner chip' })
    expect(JSON.stringify(view)).not.toContain(folder)
  })

  it('looking changes nothing on either card', async () => {
    const before = await readFile(join(oldBoot, 'rk3326-r35s-linux.dtb'))
    await electron.handlers.get('move:view')!({}, 'old-card')
    await write()
    expect(await readFile(join(oldBoot, 'rk3326-r35s-linux.dtb'))).toEqual(before)
  })

  it('reading the old card remembers its chip in the saved flow, with the date', async () => {
    await write()
    expect(await savedMemory()).toMatchObject({ chip: 'rk3326' })
    expect((await savedMemory())!.readOn).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})

describe('the old card is out of the reader (one card reader)', () => {
  it('a remembered different chip blocks the write, even with the tick', async () => {
    oldCardOut()
    await saveMemory(OTHER_MEMORY)
    expect(await write(true)).toMatchObject({ status: 'blocked', why: 'other-chip', found: 'an Allwinner chip' })
    expect(await write()).toMatchObject({ status: 'blocked', why: 'other-chip' })
    expect(flash.startFlash).not.toHaveBeenCalled()
  })

  it('the view says the answer was read from the old card, on its date', async () => {
    oldCardOut()
    await saveMemory(OTHER_MEMORY)
    const view = (await electron.handlers.get('move:view')!({}, 'old-card')) as { handheld: { chip: string; readOn: string | null; found: string | null } }
    expect(view.handheld).toMatchObject({ chip: 'other', found: 'an Allwinner chip', readOn: '2026-12-20' })
  })

  it('a remembered RK3326 chip lets the write start', async () => {
    oldCardOut()
    await saveMemory({ ...OTHER_MEMORY, chip: 'rk3326', found: null, readOn: '2026-12-20' })
    await write()
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
  })

  it('a remembered unknown needs the tick', async () => {
    oldCardOut()
    await saveMemory({ ...OTHER_MEMORY, chip: 'unknown', found: null, readOn: '2026-12-20' })
    expect(await write()).toMatchObject({ status: 'blocked', why: 'unknown-chip' })
    expect(flash.startFlash).not.toHaveBeenCalled()
    await write(true)
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
  })

  it('never read: unknown, so the tick is needed', async () => {
    oldCardOut()
    expect(await write()).toMatchObject({ status: 'blocked', why: 'unknown-chip' })
    const view = (await electron.handlers.get('move:view')!({}, 'old-card')) as { handheld: { chip: string; readOn: string | null } }
    expect(view.handheld).toMatchObject({ chip: 'unknown', readOn: null })
  })

  it('a damaged memory counts as never read', async () => {
    oldCardOut()
    await saveMemory({ chip: 'bogus', found: null, evidence: [], readOn: '2026-12-20' } as never)
    expect(await write()).toMatchObject({ status: 'blocked', why: 'unknown-chip' })
    expect(flash.startFlash).not.toHaveBeenCalled()
  })

  it('when the old card is back, its live read wins over the memory', async () => {
    await saveMemory(OTHER_MEMORY)
    await write()
    expect(flash.startFlash).toHaveBeenCalledTimes(1)
    expect(await savedMemory()).toMatchObject({ chip: 'rk3326' })
  })
})
