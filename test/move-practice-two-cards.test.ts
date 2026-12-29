import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Issue #212: the practice run covers the two-card choice. Practice uses fake cards in temporary folders only.
// A real drive (the computer's own disk here) must never be listed or chosen in practice.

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

// The flash engine is replaced: no test may write to a disk.
const flash = vi.hoisted(() => ({ startFlash: vi.fn(), planFlash: vi.fn() }))
vi.mock('../src/core/flash', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/flash')>()),
  startFlash: flash.startFlash,
  planFlash: flash.planFlash
}))

// The computer's own disk: a real drive that practice must never show.
const drives = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('../src/core/drives', () => ({ listDrives: async () => drives.list }))

import { makeSampleCard } from '../src/core/sample'
import { cleanupMovePractice, registerMoveHandlers, type MoveHost } from '../src/main/move'
import type { Drive } from '../src/core/types'

const REAL_DISK_ID = '/dev/sda'
const SAMPLE = 'sample'

let folder: string
let sample: Drive
const realDisk: Drive = {
  id: REAL_DISK_ID,
  name: 'Computer disk',
  size: 500_000_000_000,
  bus: 'sata',
  removable: false,
  system: true,
  partitions: [{ label: 'Data', filesystem: 'ext4', size: 500_000_000_000, mountPath: '/' }]
}

type Call = (driveId: string, ...rest: unknown[]) => Promise<any>
function handler(name: string): Call {
  const fn = electron.handlers.get(name)
  if (!fn) throw new Error(`no handler ${name}`)
  return async (driveId, ...rest) => fn({}, driveId, ...rest)
}

function host(): MoveHost {
  return {
    findCard: async (id) => (id === SAMPLE ? sample : null),
    findBackupDrive: async () => null,
    writeBlocked: async () => false,
    claimBusy: () => true,
    releaseBusy: () => undefined,
    vaultFor: () => join(folder, 'vault')
  }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'studio-practice-two-'))
  electron.userData = join(folder, 'user-data')
  await mkdir(electron.userData)
  await writeFile(join(electron.userData, 'move-settings.json'), JSON.stringify({ allowCardWriting: true }))
  sample = { ...(await makeSampleCard(join(folder, 'sample-card'))), id: SAMPLE, name: 'Sample card' }
  drives.list = [realDisk]
  electron.handlers.clear()
  registerMoveHandlers(host(), 'helper-not-used-in-these-tests')
  flash.startFlash.mockReset()
  flash.planFlash.mockReset()
})

afterEach(async () => {
  await cleanupMovePractice()
  await rm(folder, { recursive: true, force: true })
})

describe('practice run: the two-card choice (#212)', () => {
  it('lists practice cards only, never the computer disk', async () => {
    await handler('move:begin')(SAMPLE)
    const list = (await handler('move:games-cards')(SAMPLE)) as { cards: { id: string; name: string }[] }
    const ids = list.cards.map((c) => c.id)
    expect(ids).not.toContain(REAL_DISK_ID)
    expect(list.cards.some((c) => c.name === 'Practice games card')).toBe(true)
    expect(list.cards.some((c) => c.name === 'Practice second games card')).toBe(true)
    for (const id of ids) expect(id).not.toBe(REAL_DISK_ID)
  })

  it('offers two empty games cards, and each one can be chosen', async () => {
    await handler('move:begin')(SAMPLE)
    const list = (await handler('move:games-cards')(SAMPLE)) as { cards: { id: string; name: string; verdict: { ok: boolean } }[] }
    const games = list.cards.filter((c) => c.name.endsWith('games card'))
    expect(games).toHaveLength(2)
    expect(games.every((c) => c.verdict.ok)).toBe(true)
    for (const card of games) {
      const view = await handler('move:games-choice')(SAMPLE, 'separate', card.id)
      expect(view.gamesCard).toMatchObject({ choice: 'separate', card: { name: card.name } })
    }
  })

  it('chooses the second card, and the first choice is replaced by it', async () => {
    await handler('move:begin')(SAMPLE)
    const list = (await handler('move:games-cards')(SAMPLE)) as { cards: { id: string; name: string }[] }
    const first = list.cards.find((c) => c.name === 'Practice games card')!
    const second = list.cards.find((c) => c.name === 'Practice second games card')!
    await handler('move:games-choice')(SAMPLE, 'separate', first.id)
    const view = await handler('move:games-choice')(SAMPLE, 'separate', second.id)
    expect(view.gamesCard.card.name).toBe('Practice second games card')
  })

  it('one card as before: keeping games on the new system card still works', async () => {
    await handler('move:begin')(SAMPLE)
    const view = await handler('move:games-choice')(SAMPLE, 'same')
    expect(view.gamesCard).toEqual({ choice: 'same' })
  })

  it('refuses the old card as the games card, and writes nothing', async () => {
    await handler('move:begin')(SAMPLE)
    const out = await handler('move:games-choice')(SAMPLE, 'separate', SAMPLE)
    expect(out.status).toBe('refused')
    expect(flash.startFlash).not.toHaveBeenCalled()
  })

  it('a real disk id is not found in practice, so it cannot be chosen', async () => {
    await handler('move:begin')(SAMPLE)
    const out = await handler('move:games-choice')(SAMPLE, 'separate', REAL_DISK_ID)
    expect(out.status).toBe('refused')
    expect(flash.startFlash).not.toHaveBeenCalled()
  })
})
