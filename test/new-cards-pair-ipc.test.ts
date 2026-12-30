import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(channel, fn) },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
}))

import type { Drive, Partition } from '../src/core/types'
import { initialState } from '../src/core/new-cards'
import { BLOCK_SENTENCE } from '../src/core/write-gate'
import { printOf, readSaved, writeSaved, type CopyRef, type NewCardsHost, type NewCardsWork, type SavedNewCards } from '../src/main/new-cards'

const GB = 1024 * 1024 * 1024
const root = mkdtempSync(join(tmpdir(), 'pair-ipc-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** An empty card: one exFAT partition across the card. */
function emptyCard(id: string, size: number): Drive {
  const part: Partition = { label: 'ROMS', filesystem: 'exfat', size, mountPath: null, device: `/dev/${id}1` }
  return { id, name: 'Card', size, bus: 'usb', removable: true, system: false, partitions: [part] }
}

/** The old card: the handheld's own system and games. */
function oldCard(id: string, size: number): Drive {
  return {
    id,
    name: 'Card',
    size,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 64 * 1024 * 1024, mountPath: null, device: `/dev/${id}1` },
      { label: 'roms', filesystem: 'exfat', size: size - 64 * 1024 * 1024, mountPath: null, device: `/dev/${id}2` }
    ]
  }
}

interface World {
  dataFolder: string
  store: Map<string, Drive>
  layout: Map<string, 'empty' | 'system' | 'unknown'>
  blocked: Set<string>
  writes: string[]
  host: NewCardsHost & { listDrives(): Promise<Drive[]> }
}

/** A host with real card records in a store. Writes change the store and are counted; nothing touches a disk. */
function world(cards: Drive[], layout: Record<string, 'empty' | 'system' | 'unknown'>): World {
  const dataFolder = mkdtempSync(join(root, 'w-'))
  const store = new Map(cards.map((c) => [c.id, c]))
  const writes: string[] = []
  const blocked = new Set<string>()
  const layoutMap = new Map(Object.entries(layout))
  const write = (id: string, out: Drive) => {
    writes.push(id)
    store.set(id, out)
  }
  const work: NewCardsWork = {
    async layoutOf(d) {
      return layoutMap.get(d.id) ?? 'unknown'
    },
    async copyIsGood() {
      return true
    },
    async copyOld() {
      return { status: 'not-available' }
    },
    async writeSystem(d) {
      write(d.id, { ...d, partitions: [{ label: 'BOOT', filesystem: 'vfat', size: 64 * 1024 * 1024, mountPath: null, device: `/dev/${d.id}1` }] })
      return { status: 'done', checked: true, head: 'SYS' }
    },
    async writeGames(d) {
      const next: Drive = { ...d, partitions: [{ label: 'ROMS2', filesystem: 'exfat', size: d.size ?? 0, mountPath: null, device: `/dev/${d.id}1` }] }
      write(d.id, next)
      return { status: 'done', checked: true, head: null, games: { print: printOf(next), copied: 1, skipped: 0, notCopied: [], saveNotCopied: [] } }
    },
    async copyLook() {
      return { status: 'done', notCopied: [] }
    },
    async eject() {
      return true
    },
    async measureCard() {
      return { status: 'not-measured', reason: 'not measured in this test' }
    }
  }
  const host = {
    writesEnabled: true,
    findCard: async (id: string) => store.get(id) ?? null,
    writeBlocked: async (d: Drive) => blocked.has(d.id),
    claimBusy: () => true,
    releaseBusy: () => undefined,
    dataFolder: () => dataFolder,
    copiesFolder: () => dataFolder,
    freeBytes: async () => 100 * GB,
    context: () => ({ minSystemBytes: 4 * GB, minGamesBytes: 4 * GB }),
    work,
    listDrives: async () => [...store.values()]
  }
  return { dataFolder, store, layout: layoutMap, blocked, writes, host }
}

/** Saves the single flow at its system-card step, with the copy of the old card. */
async function saveCopy(w: World, old: Drive): Promise<void> {
  const copy: CopyRef = { file: join(w.dataFolder, 'copy.img'), cardBytes: 8 * GB, head: 'H', source: printOf(old) }
  const saved: SavedNewCards = {
    state: { ...initialState(), step: 'system-card', oldCopyReady: true },
    copy,
    systemPrint: null,
    lookPending: false,
    gamesPrint: null,
    gamesPending: false
  }
  await writeSaved(join(w.dataFolder, 'new-cards.json'), saved)
}

type Handler = (e: unknown, raw?: unknown) => Promise<any>
const call = (channel: string, raw?: unknown): Promise<any> => (ipc.handlers.get(channel) as Handler)(undefined, raw)

/** A fresh module (no pair alive) wired to the world. */
async function wire(w: World) {
  vi.resetModules()
  ipc.handlers.clear()
  const mod = await import('../src/main/new-cards')
  const pair = await import('../src/main/new-cards-pair')
  mod.registerPairHandlers(w.host as never, pair.createPair)
}

const OLD = oldCard('sdd', 8 * GB)
const TWO = (): Drive[] => [emptyCard('sdb', 16 * GB), emptyCard('sdc', 32 * GB)]
const EMPTY = { sdb: 'empty', sdc: 'empty', sdd: 'system' } as const

describe('pair-look: when the page offers the two cards', () => {
  beforeEach(() => ipc.handlers.clear())

  it('offers nothing without the copy of the old card', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await wire(w)
    expect(await call('newcards:pair-look')).toBeNull()
  })

  it('offers the two empty cards, with name, size, reader and label', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    const found = await call('newcards:pair-look')
    expect(found).toEqual([
      { id: 'sdb', name: 'Card', size: 16 * GB, reader: 'usb', label: TWO()[0]!.partitions[0]?.label ?? '' },
      { id: 'sdc', name: 'Card', size: 32 * GB, reader: 'usb', label: TWO()[1]!.partitions[0]?.label ?? '' }
    ])
  })

  it('offers nothing when one of the two cards has a system on it', async () => {
    const w = world([...TWO(), OLD], { sdb: 'empty', sdc: 'system', sdd: 'system' })
    await saveCopy(w, OLD)
    await wire(w)
    expect(await call('newcards:pair-look')).toBeNull()
  })

  it('offers nothing when the old card is one of the two (its layout is read as empty)', async () => {
    const w = world([emptyCard('sdb', 16 * GB), OLD], { sdb: 'empty', sdd: 'empty' })
    await saveCopy(w, OLD)
    await wire(w)
    expect(await call('newcards:pair-look')).toBeNull()
  })
})

describe('pair-start and pair-event: every value is checked', () => {
  beforeEach(() => ipc.handlers.clear())

  it('refuses bad or missing ids, and the same id twice', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    for (const bad of [undefined, 'x', { systemId: 'sdb' }, { systemId: 'sdb', gamesId: 'sdb' }, { systemId: 1, gamesId: 'sdc' }, { systemId: 'sdb', gamesId: 'x'.repeat(300) }]) {
      const r = await call('newcards:pair-start', bad)
      expect(r.ok).toBe(false)
    }
    expect(w.writes).toEqual([])
  })

  it('refuses an id that is not in the reader', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    expect((await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'nope' })).ok).toBe(false)
  })

  it('refuses events for an unknown side, an unknown type, a long ERASE, and no live pair', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    expect((await call('newcards:pair-event', { side: 'system', type: 'start' })).notice).toMatch(/not set up/)
    await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })
    expect((await call('newcards:pair-event', { side: 'both', type: 'start' })).notice).toMatch(/not known/)
    expect((await call('newcards:pair-event', { side: 'system', type: 'eject' })).notice).toMatch(/not known/)
    expect((await call('newcards:pair-event', { side: 'system', type: 'type-erase', text: 'x'.repeat(21) })).notice).toMatch(/not known/)
    expect(w.writes).toEqual([])
  })

  it('a card the write gate blocks is never written, and says why', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })
    await call('newcards:pair-event', { side: 'system', type: 'type-erase', text: 'ERASE' })
    w.blocked.add('sdb')
    const r = await call('newcards:pair-event', { side: 'system', type: 'start' })
    expect(r.notice).toBe(BLOCK_SENTENCE)
    expect(w.writes).toEqual([])
  })

  it('a chosen but unstarted pair is replaced; a started one is not', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    expect((await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })).ok).toBe(true)
    expect((await call('newcards:pair-start', { systemId: 'sdc', gamesId: 'sdb' })).ok).toBe(true)
    expect((await call('newcards:pair-view')).cards.system.id).toBe('sdc')
    await call('newcards:pair-event', { side: 'system', type: 'type-erase', text: 'ERASE' })
    await call('newcards:pair-event', { side: 'games', type: 'type-erase', text: 'ERASE' })
    await call('newcards:pair-event', { side: 'system', type: 'start' })
    expect((await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })).ok).toBe(false)
  })
})

describe('when both sides have ended, the result goes into the single flow', () => {
  beforeEach(() => ipc.handlers.clear())

  it('one written, the other left for now: the pair ends, only one card was written, and the single flow asks for the games card', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })
    await call('newcards:pair-event', { side: 'system', type: 'type-erase', text: 'ERASE' })
    await call('newcards:pair-event', { side: 'system', type: 'start' })
    const last = await call('newcards:pair-event', { side: 'games', type: 'stop' })
    expect(last.finished).toEqual({ system: 'done', games: 'stopped' })
    expect(w.writes).toEqual(['sdb'])
    const { saved } = await readSaved(join(w.dataFolder, 'new-cards.json'))
    expect(saved.state.step).toBe('games-card')
    expect((await call('newcards:pair-event', { side: 'games', type: 'stop' })).notice).toMatch(/not set up/)
  })

  it('the person sees the name the computer shows for each card', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    const cards = await call('newcards:pair-look')
    expect(cards.map((c: { label: string }) => c.label)).toEqual(TWO().map((d) => d.partitions[0]?.label ?? ''))
  })

  it('both written: the single flow goes on after the games card, and the cards were written', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })
    await call('newcards:pair-event', { side: 'system', type: 'type-erase', text: 'ERASE' })
    await call('newcards:pair-event', { side: 'games', type: 'type-erase', text: 'ERASE' })
    expect(await call('newcards:pair-event', { side: 'system', type: 'start' })).toMatchObject({ finished: null })
    const last = await call('newcards:pair-event', { side: 'games', type: 'start' })
    expect(last.finished).toEqual({ system: 'done', games: 'done' })
    expect([...w.writes].sort()).toEqual(['sdb', 'sdc'])
    const { saved } = await readSaved(join(w.dataFolder, 'new-cards.json'))
    expect(saved.state.step).toBe('into-handheld')
    expect(saved.state.systemDone).toBe(true)
    expect(saved.state.gamesDone).toBe(true)
    expect(await call('newcards:pair-view')).toBeNull()
  })

  it('games stopped: the single flow goes back to the games card', async () => {
    const w = world([...TWO(), OLD], EMPTY)
    await saveCopy(w, OLD)
    await wire(w)
    await call('newcards:pair-start', { systemId: 'sdb', gamesId: 'sdc' })
    await call('newcards:pair-event', { side: 'system', type: 'type-erase', text: 'ERASE' })
    await call('newcards:pair-event', { side: 'games', type: 'type-erase', text: 'ERASE' })
    await call('newcards:pair-event', { side: 'system', type: 'start' })
    const r = await call('newcards:pair-event', { side: 'games', type: 'stop' })
    expect(r.finished).toEqual({ system: 'done', games: 'stopped' })
    const { saved } = await readSaved(join(w.dataFolder, 'new-cards.json'))
    expect(saved.state.step).toBe('games-card')
    expect(saved.state.systemDone).toBe(true)
    expect(saved.state.gamesDone).toBe(false)
  })
})
