/*
 * The way in to "Set up my new cards" (issue 365): the switch is on, the room for the copy is said before it starts,
 * the steps saved half way can be gone on with or started over (the copy of the old card is kept, no card is touched),
 * and the start page is the calm first choice. Source checks read the screens; the rest runs the steps in memory.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import type { Drive, Partition } from '../src/core/types'
import { NEW_CARDS_WRITES_ENABLED, initialState, pageFor, startedBefore } from '../src/core/new-cards'
import { createNewCards, parseWindowEvent, type NewCardsHost, type NewCardsWork, type SavedNewCards, type WorkOutcome } from '../src/main/new-cards'
import { ROOM_MARGIN_BYTES } from '../src/core/flash/copy-card'

const ROOT = join(__dirname, '..')
const GB = 1024 * 1024 * 1024
const root = mkdtempSync(join(tmpdir(), 'newcards-way-in-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const parts: Partition[] = [
  { label: 'boot', filesystem: 'vfat', size: 64 * 1024 * 1024, mountPath: null },
  { label: 'roms', filesystem: 'exfat', size: 8 * GB, mountPath: null }
]
const drive = (id: string, size: number): Drive => ({ id, name: 'Card', size, bus: 'usb', removable: true, system: false, partitions: parts })
const fresh = (): SavedNewCards => ({ state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false })

/** A host with fake work: counts every call to the card work, so "nothing touched" can be checked. */
function world(opts: { free: number; folder?: string | null }) {
  const cards = new Map<string, Drive>([['old', drive('old', 32 * GB)]])
  const calls = { copy: 0, system: 0, games: 0, eject: 0, look: 0 }
  const work: NewCardsWork = {
    async copyIsGood() {
      return true
    },
    async copyLook() {
      calls.look++
      return { status: 'done', notCopied: [] }
    },
    async layoutOf() {
      return 'system'
    },
    async copyOld(): Promise<WorkOutcome> {
      calls.copy++
      return { status: 'done', checked: true, head: 'OLD', file: join(root, 'old-card.img') }
    },
    async writeSystem(): Promise<WorkOutcome> {
      calls.system++
      return { status: 'done', checked: true, head: 'SYS' }
    },
    async writeGames(): Promise<WorkOutcome> {
      calls.games++
      return { status: 'done', checked: true, head: null }
    },
    async eject() {
      calls.eject++
      return true
    },
    async measureCard() {
      return { status: 'not-measured', reason: 'not measured in this test' }
    }
  }
  const state = { free: opts.free, folder: opts.folder === undefined ? root : opts.folder }
  const host: NewCardsHost = {
    writesEnabled: true,
    findCard: async (id) => cards.get(id) ?? null,
    writeBlocked: async () => false,
    claimBusy: () => true,
    releaseBusy: () => undefined,
    dataFolder: () => root,
    copiesFolder: () => state.folder,
    freeBytes: async () => state.free,
    context: () => ({ minSystemBytes: 4 * GB, minGamesBytes: 4 * GB }),
    work
  }
  return { cards, calls, host, state }
}

describe('the way in: the switch', () => {
  it('real writes are on in the app now', () => {
    expect(NEW_CARDS_WRITES_ENABLED).toBe(true)
  })
})

describe('the way in: room for the copy is said before it starts', () => {
  it('too little room: the step stops before the copy, and says how much is missing', async () => {
    const w = world({ free: 10 * GB })
    const c = createNewCards(w.host, fresh(), false)
    const v = await c.event({ type: 'check-card', driveId: 'old' })
    expect(v.page.button?.enabled).toBe(true)
    expect(v.room).toEqual({ neededBytes: 32 * GB + ROOM_MARGIN_BYTES, freeBytes: 10 * GB })
    expect(v.page.reason).toMatch(/not enough room/)
    expect(v.page.reason).toMatch(/more is needed/)
    await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(0)
  })

  it('enough room: the card is ready and the room is shown, and the copy starts', async () => {
    const w = world({ free: 100 * GB })
    const c = createNewCards(w.host, fresh(), false)
    const v = await c.event({ type: 'check-card', driveId: 'old' })
    expect(v.page.step).toBe('old-card')
    expect(v.room).toEqual({ neededBytes: 32 * GB + ROOM_MARGIN_BYTES, freeBytes: 100 * GB })
    await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(1)
  })

  it('another place chosen: the room is looked at again and the step goes on without a new card check', async () => {
    const w = world({ free: 10 * GB })
    const c = createNewCards(w.host, fresh(), false)
    await c.event({ type: 'check-card', driveId: 'old' })
    w.state.free = 100 * GB
    const v = await c.event({ type: 'recheck-room' })
    expect(v.page.reason).not.toMatch(/more is needed/)
    expect(v.page.reason).toMatch(/has room for the copy now/)
    expect(v.room?.freeBytes).toBe(100 * GB)
    expect(w.calls.copy).toBe(0)
  })

  it('no backup place at all: says the place is not ready, and nothing is copied', async () => {
    const w = world({ free: 100 * GB, folder: null })
    const c = createNewCards(w.host, fresh(), false)
    const v = await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    expect(v.notice ?? '').toMatch(/backup place isn't ready/)
    expect(w.calls.copy).toBe(0)
  })
})

describe('the way in: steps saved half way', () => {
  it('a fresh start is not half way; a copy made is', async () => {
    const w = world({ free: 100 * GB })
    const c = createNewCards(w.host, fresh(), false)
    expect(c.status()).toEqual({ halfway: false })
    await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    expect(c.status()).toEqual({ halfway: true })
  })

  it('start over: the steps go back to the first one, the copy of the old card is kept, and no card is touched', async () => {
    const w = world({ free: 100 * GB })
    const c = createNewCards(w.host, fresh(), false)
    await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    const before = w.cards.get('old')
    const callsBefore = { ...w.calls }
    const v = await c.event({ type: 'start-over' })
    expect(v.page.step).toBe('old-card')
    expect(c.status()).toEqual({ halfway: false })
    expect(w.cards.get('old')).toBe(before)
    expect(w.calls).toEqual(callsBefore)
    expect(v.notice).toBeNull()
  })

  it('the copy kept by start over is still there for the next pair of cards (saved state)', async () => {
    const w = world({ free: 100 * GB })
    const c = createNewCards(w.host, fresh(), false)
    await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    // The copy is kept by start over: the page starts again, and copying again is not needed for "use a copy".
    await c.event({ type: 'start-over' })
    const v = await c.event({ type: 'use-copy' })
    expect(v.page.reason).toBe('Your copy of the old card is ready. Its record was checked.')
  })

  it('startedBefore: only after the first step has something done', () => {
    expect(startedBefore(initialState())).toBe(false)
    expect(startedBefore({ ...initialState(), oldCopyReady: true })).toBe(true)
    expect(startedBefore({ ...initialState(), step: 'system-card' })).toBe(true)
  })
})

describe('the way in: after the app was closed in a step, the card is asked for again', () => {
  it('a stopped system step with no card: the card list is shown, and Go on is not offered without a card', () => {
    const p = pageFor({ ...initialState(), step: 'system-card', phase: 'stopped', card: null, oldCopyReady: true })
    expect(p.needsCard).toBe(true)
    expect(p.button).toEqual({ id: 'start', label: 'Go on', enabled: false })
  })

  it('the same step with its card in the reader: Go on is there and the list is not asked for again', () => {
    const card = { sizeBytes: 16 * GB, layout: 'empty' as const, isOldCard: false, isSystemCardOfThisRun: false, readable: true }
    const p = pageFor({ ...initialState(), step: 'system-card', phase: 'stopped', card, oldCopyReady: true })
    expect(p.needsCard).toBe(false)
    expect(p.button).toEqual({ id: 'start', label: 'Go on', enabled: true })
  })

  it('a finished or working step does not ask for a card', () => {
    expect(pageFor({ ...initialState(), step: 'old-card', phase: 'working', card: null }).needsCard).toBe(false)
    expect(pageFor({ ...initialState(), step: 'old-card', phase: 'done', card: null }).needsCard).toBe(false)
  })
})

describe('the way in: what the window may send', () => {
  it('accepts start over and recheck room, and nothing else new', () => {
    expect(parseWindowEvent({ type: 'start-over' })).toEqual({ type: 'start-over' })
    expect(parseWindowEvent({ type: 'recheck-room' })).toEqual({ type: 'recheck-room' })
    expect(parseWindowEvent({ type: 'drop-everything' })).toBeNull()
  })

  it('the card it was chosen for is a card id only: a path is refused', () => {
    expect(parseWindowEvent({ type: 'check-card', driveId: '/dev/sdb' })).toEqual({ type: 'check-card', driveId: '/dev/sdb' })
    expect(parseWindowEvent({ type: 'check-card', driveId: '' })).toBeNull()
  })
})

describe('the way in: the screens say what they must', () => {
  const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

  it('the start page has the three entries, the green button and the quiet practice link', () => {
    // The translated entries: their words are in the English locale file, the entry's code uses the keys.
    const setup = read('src/renderer/src/setup/SetUp.tsx')
    const en = JSON.parse(read('data/locales/en.json')) as Record<string, string>
    expect(en['start.new.title']).toBe('New cards for my handheld')
    expect(en['start.new.setUp']).toBe('Set up my new cards')
    expect(en['start.new.practice']).toBe('Try it with practice cards first')
    expect(en['start.older.button']).toBe('Put another system on a card')
    expect(setup).toContain("t('start.new.setUp')")
    expect(setup).toContain("t('start.older.button')")
    // The steps saved half way stay English, in their own file.
    const resume = read('src/renderer/src/setup/ResumeSteps.tsx')
    expect(resume).toContain('Go on with my new cards')
    expect(resume).toContain('Start over')
    // The older way's explanations sit behind their own entry.
    expect(setup.indexOf("t('start.older.button')")).toBeGreaterThan(setup.indexOf("t('start.new.setUp')"))
  })

  it('the old "Choose a backup folder first" text is gone from the code', () => {
    for (const p of ['src/main/new-cards.ts', 'src/core/new-cards.ts', 'src/renderer/src/new-cards/NewCardsPage.tsx']) {
      expect(read(p)).not.toMatch(/Choose a backup folder first/)
    }
  })

  it('the system card page offers "Make new cards from this one", and the app passes that card to the steps', () => {
    expect(read('src/renderer/src/Report.tsx')).toContain('Make new cards from this one')
    const app = read('src/renderer/src/App.tsx')
    expect(app).toContain('onNewCards={() => makeNewCards(r.driveId)}')
    expect(app).toContain('presetCardId={guidedFirst ?? undefined}')
    // The guided steps still keep a plugged-in card from opening its own page.
    expect(app).toContain('!guidedRef.current')
  })

  it('the real way says it is new and only reads the old card; the page names the two new cards', () => {
    const page = read('src/renderer/src/new-cards/NewCardsPage.tsx')
    expect(page).toMatch(/This is new and has not been tried on real cards yet/)
    expect(page).toMatch(/two new cards \(one for the system, one for games\)/)
    expect(page).toContain('Choose another place')
  })
})
