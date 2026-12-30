import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import type { Drive, Partition } from '../src/core/types'
import { initialState, nextState, type CardSeen, type NewCardsState } from '../src/core/new-cards'
import { noteCardListing } from '../src/core/confirmed-card'
import {
  createNewCards,
  parseWindowEvent,
  readSaved,
  writeSaved,
  type NewCardsHost,
  type NewCardsWork,
  type LookOutcome,
  type SavedNewCards,
  type WorkOutcome
} from '../src/main/new-cards'

const GB = 1024 * 1024 * 1024
const root = mkdtempSync(join(tmpdir(), 'newcards-main-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const twoParts: Partition[] = [
  { label: 'boot', filesystem: 'vfat', size: 64 * 1024 * 1024, mountPath: null },
  { label: 'roms', filesystem: 'exfat', size: 8 * GB, mountPath: null }
]

const printOf = (d: Drive) => ({ id: d.id, size: d.size ?? 0, partitions: d.partitions })

const drive = (id: string, size: number, partitions: Partition[] = twoParts): Drive => ({
  id,
  name: 'Card',
  size,
  bus: 'usb',
  removable: true,
  system: false,
  partitions
})

/** A fake card world: a card has a size and a head (its first MB). The work engines just report what the test sets. */
function world(opts: { copyIsGood?: boolean } = {}) {
  const cards = new Map<string, Drive>()
  const layouts: Record<string, CardSeen['layout']> = {}
  const calls = { copy: 0, system: 0, games: 0, eject: 0, blocked: 0 }
  const gamesOpts: Array<{ formatted: boolean }> = []
  const work: NewCardsWork & {
    nextCopy: WorkOutcome
    nextSystem: WorkOutcome
    nextEject: boolean
    nextLook: LookOutcome
    nextGames: WorkOutcome
    gate: boolean
    copyWait: Promise<void> | null
  } = {
    nextCopy: { status: 'done', checked: true, head: 'OLD', file: join(root, 'old-card.img') },
    nextSystem: { status: 'done', checked: true, head: 'SYS' },
    nextEject: true,
    nextLook: { status: 'done', notCopied: [] },
    nextGames: { status: 'done', checked: true, head: null },
    gate: false,
    copyWait: null,
    async copyIsGood() {
      return opts.copyIsGood ?? true
    },
    async copyLook() {
      return this.nextLook
    },
    async layoutOf(d) {
      // The card from the handheld has a system on it; the new ones are empty.
      return layouts[d.id] ?? (d.id === 'old' ? 'system' : 'empty')
    },
    async copyOld(_d, _folder, progress, signal) {
      calls.copy++
      progress({ stage: 'reading', done: 1, total: 2 })
      if (this.copyWait) {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true })
          void this.copyWait!.then(resolve)
        })
        if (signal.aborted) return { status: 'stopped', touched: 'no' }
      }
      return this.nextCopy
    },
    async writeSystem(d) {
      calls.system++
      // After a real write the card has the system's partitions: the fake does the same.
      if (this.nextSystem.status === 'done') {
        cards.set(d.id, { ...d, partitions: twoParts })
        layouts[d.id] = 'system'
      }
      return this.nextSystem
    },
    async writeGames(d, _copy, opts) {
      calls.games++
      gamesOpts.push(opts)
      // The format (when not formatted yet) leaves one games partition, as the app's format does.
      if (!opts.formatted) cards.set(d.id, { ...d, partitions: [{ label: 'ROMS2', filesystem: 'exfat', size: d.size ?? 0, mountPath: null }] })
      const out = this.nextGames
      const print = printOf(cards.get(d.id)!)
      return out.status === 'done' || out.status === 'stopped' || out.status === 'failed' || out.status === 'pulled'
        ? ({ ...out, games: out.games ? { ...out.games, print } : { print, copied: 1, skipped: 0, notCopied: [], saveNotCopied: [] } } as WorkOutcome)
        : out
    },
    async eject() {
      calls.eject++
      return this.nextEject
    },
    async measureCard() {
      // The speed test is not run in these fakes: its own tests (new-cards-speed) cover it.
      return { status: 'not-measured', reason: 'not measured in this test' }
    }
  }
  const host: NewCardsHost = {
    practice: true,
    findCard: async (id) => cards.get(id) ?? null,
    writeBlocked: async () => {
      calls.blocked++
      return work.gate
    },
    claimBusy: () => true,
    releaseBusy: () => undefined,
    dataFolder: () => root,
    copiesFolder: () => root,
    freeBytes: async () => 10 * 1024 * GB,
    context: () => ({ minSystemBytes: 4 * GB, minGamesBytes: 4 * GB }),
    work
  }
  return { cards, calls, work, host, gamesOpts }
}

describe('new cards: what the window may send', () => {
  it('accepts only the known choices, with the right fields', () => {
    expect(parseWindowEvent({ type: 'check-card', driveId: 'sdb' })).toEqual({ type: 'check-card', driveId: 'sdb' })
    expect(parseWindowEvent({ type: 'type-erase', text: 'ERASE' })).toEqual({ type: 'type-erase', text: 'ERASE' })
    expect(parseWindowEvent({ type: 'start' })).toEqual({ type: 'start' })
  })

  it('refuses unknown choices, empty or long ids, and long text', () => {
    expect(parseWindowEvent({ type: 'format-everything' })).toBeNull()
    expect(parseWindowEvent({ type: 'check-card', driveId: '' })).toBeNull()
    expect(parseWindowEvent({ type: 'check-card', driveId: 'x'.repeat(201) })).toBeNull()
    expect(parseWindowEvent({ type: 'check-card' })).toBeNull()
    expect(parseWindowEvent({ type: 'type-erase', text: 'E'.repeat(21) })).toBeNull()
    expect(parseWindowEvent(null)).toBeNull()
    expect(parseWindowEvent('start')).toBeNull()
  })

  it('ignores any path a window adds: only the id is read', () => {
    expect(parseWindowEvent({ type: 'check-card', driveId: 'sdb', path: '/etc/passwd' })).toEqual({ type: 'check-card', driveId: 'sdb' })
  })
})

describe('new cards: the saved steps', () => {
  it('a missing file is an empty start, not damage', async () => {
    const r = await readSaved(join(root, 'none', 'new-cards.json'))
    expect(r.damaged).toBe(false)
    expect(r.saved.state).toEqual(initialState())
  })

  it('a file that is not ours is reported as damaged, never as empty', async () => {
    const path = join(root, 'bad.json')
    writeFileSync(path, '{ not json')
    expect((await readSaved(path)).damaged).toBe(true)
    writeFileSync(path, JSON.stringify({ hello: 1 }))
    expect((await readSaved(path)).damaged).toBe(true)
  })

  it('saves the step and the copy, but never the card or the typed ERASE', async () => {
    const path = join(root, 'saved', 'new-cards.json')
    const state: NewCardsState = { ...initialState(), step: 'system-card', phase: 'needs-erase', eraseTyped: true, card: { sizeBytes: GB, layout: 'empty', isOldCard: false, isSystemCardOfThisRun: false, readable: true } }
    const saved: SavedNewCards = { state, copy: { file: '/x/copy.img', cardBytes: GB, head: 'H', source: { id: 'old', size: GB, partitions: [] } }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }
    await writeSaved(path, saved)
    const text = readFileSync(path, 'utf8')
    expect(text).not.toMatch(/"eraseTyped": true/)
    expect(text).not.toMatch(/"sizeBytes"/)
    const back = await readSaved(path)
    expect(back.saved.state.phase).toBe('needs-erase')
    expect(back.saved.state.eraseTyped).toBe(false)
    expect(back.saved.state.card).toBeNull()
    expect(back.saved.copy?.head).toBe('H')
  })
})

describe('new cards: the whole flow with fakes', () => {
  it('old card to two ready cards, with the old card refused as a new one and ERASE asked', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newA', drive('newA', 16 * GB))
    w.cards.set('newB', drive('newB', 16 * GB))
    const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)

    await c.event({ type: 'check-card', driveId: 'old' })
    const copied = await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(1)
    expect(copied.page.step).toBe('old-card')
    expect(copied.page.button?.id).toBe('next')

    // The copy is done; the step moves on.
    await c.event({ type: 'next' })
    expect(c.view().page.step).toBe('system-card')

    // The old card is not accepted as the new system card.
    const refused = await c.event({ type: 'check-card', driveId: 'old' })
    expect(refused.page.lines.join(' ')).toMatch(/your old card/)

    // A new card: needs ERASE; start alone writes nothing.
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'start' })
    expect(w.calls.system).toBe(0)
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(w.calls.system).toBe(1)
    expect(w.calls.eject).toBe(1)
    expect(c.view().page.step).toBe('system-card')
    expect(c.view().page.slots[0]).toMatch(/ready/)

    // The games card: the system card is refused, a different new card is accepted.
    await c.event({ type: 'next' })
    let v = await c.event({ type: 'check-card', driveId: 'newA' })
    expect(v.page.lines.join(' ')).toMatch(/system card we just made/)
    v = await c.event({ type: 'check-card', driveId: 'newB' })
    expect(v.page.lines.join(' ')).toMatch(/second new card/)
  })

  it('the write gate: a card the file-list check blocks is not written, and the page says so', async () => {
    const w = world()
    w.work.gate = true
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newA', drive('newA', 16 * GB))
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    const v = await c.event({ type: 'start' })
    expect(w.calls.system).toBe(0)
    expect(v.notice).toMatch(/file-list check/)
  })

  it('stop at any moment ends the copy: at once, in the first moment, while it runs, and for a second start still waiting', async () => {
    for (const wait of [null, 0, 1, 5, 40]) {
      const w = world()
      let release!: () => void
      w.work.copyWait = new Promise<void>((r) => (release = r))
      w.cards.set('old', drive('old', 32 * GB))
      const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
      await c.event({ type: 'check-card', driveId: 'old' })
      const running = c.event({ type: 'start' })
      const again = c.event({ type: 'start' })
      if (wait !== null) await new Promise((r) => setTimeout(r, wait))
      await c.event({ type: 'stop' })
      // Without the stop both would wait here for ever.
      await Promise.all([running, again])
      await c.idle()
      expect(w.calls.copy, `stop after ${wait}`).toBeLessThanOrEqual(1)
      expect(c.view().busy).toBe(false)
      expect(c.view().page.step).toBe('old-card')
      expect(c.view().page.button?.id).not.toBe('next')
      expect(w.calls.eject).toBe(0)
      // A new start after the stop works again.
      release()
      await c.event({ type: 'check-card', driveId: 'old' })
      expect((await c.event({ type: 'start' })).page.button?.id, `new start after ${wait}`).toBe('next')
    }
  })

  it('a stopped write never says that nothing changed on the card', () => {
    const stopped = (step: 'old-card' | 'system-card' | 'games-card') =>
      nextState({ ...initialState(), step, phase: 'working' }, { type: 'stop' }, world().host.context()).reason
    expect(stopped('old-card')).toMatch(/Nothing on the old card was changed/)
    expect(stopped('system-card')).toMatch(/isn't finished/)
    expect(stopped('games-card')).toMatch(/isn't finished/)
  })

  it('"Finish" starts fresh for the next pair, keeps the old card known, and works only at the end', async () => {
    const copy = { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }
    const start = (step: 'games-card' | 'compare') => {
      const w = world({ copyIsGood: true })
      w.cards.set('old', drive('old', 32 * GB))
      const print = printOf(drive('newA', 16 * GB))
      return createNewCards(w.host, { state: { ...initialState(), step, oldCopyReady: true, systemDone: true, gamesDone: step === 'compare' }, copy, systemPrint: print, lookPending: false, gamesPrint: print, gamesPending: false }, false)
    }
    const middle = start('games-card')
    expect((await middle.event({ type: 'finish' })).page.step).toBe('games-card')

    const end = start('compare')
    expect(end.view().page.title).toBe('Your cards are ready')
    const fresh = await end.event({ type: 'finish' })
    expect(fresh.page.step).toBe('old-card')
    expect(fresh.page.slots.join(' ')).not.toMatch(/ready/)
    // The copy can be used again, and the old card is still refused as a new card.
    await end.event({ type: 'use-copy' })
    if (end.view().page.step === 'old-card') await end.event({ type: 'next' })
    expect(end.view().page.step).toBe('system-card')
    expect((await end.event({ type: 'check-card', driveId: 'old' })).page.lines.join(' ')).toMatch(/your old card/)
  })

  it('a different card of the same size put in after ERASE was typed for another is not erased on that ERASE', async () => {
    const w = world()
    w.work.layoutOf = async (d) => (d.partitions.length > 0 ? 'games' : 'empty')
    // Linux gives each partition its own volume id, so two new cards of one make can be told apart.
    const gamesOn = (label: string, volumeId: string): Partition[] => [{ label, filesystem: 'exfat', size: 15 * GB, mountPath: null, volumeId }]
    w.cards.set('X', drive('X', 16 * GB, gamesOn('MYGAMES', 'AAAA-1111')))
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'games-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'X' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    // The person does not pull the card through the app: another card of the same size is in the same slot.
    w.cards.set('X', drive('X', 16 * GB, gamesOn('OTHERS', 'BBBB-2222')))
    await c.event({ type: 'start' })
    expect(w.calls.games, 'nothing is erased on the old ERASE').toBe(0)
    expect(c.view().page.button?.id).not.toBe('stop')
  })

  it('a same-make card swapped in with no volume id, after a listing could not be read, does not keep the ERASE', async () => {
    const w = world()
    w.work.layoutOf = async (d) => (d.partitions.length > 0 ? 'games' : 'empty')
    // Without volume ids the two cards look the same: only "seen gone since" can tell them apart.
    const gamesOn = (label: string): Partition[] => [{ label, filesystem: 'exfat', size: 15 * GB, mountPath: null }]
    w.cards.set('X', drive('X', 16 * GB, gamesOn('MYGAMES')))
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'games-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'X' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    // The app's drive list could not be read while the card was out of sight: that ends the ERASE.
    noteCardListing(null)
    w.cards.set('X', drive('X', 16 * GB, gamesOn('OTHERS')))
    await c.event({ type: 'start' })
    expect(w.calls.games, 'nothing is erased on the old ERASE').toBe(0)
    expect(c.view().page.button?.id).toBe('erase')
  })

  it('the same card, with its ERASE typed and no listing showing it gone, is written on Start', async () => {
    const w = world()
    w.work.layoutOf = async (d) => (d.partitions.length > 0 ? 'games' : 'empty')
    const gamesOn = (label: string): Partition[] => [{ label, filesystem: 'exfat', size: 15 * GB, mountPath: null }]
    w.cards.set('X', drive('X', 16 * GB, gamesOn('MYGAMES')))
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'games-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'X' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    // A listing that shows the same card is not a reason to ask again.
    noteCardListing([drive('X', 16 * GB, gamesOn('MYGAMES'))])
    await c.event({ type: 'start' })
    expect(w.calls.games).toBe(1)
  })

  it('a card pulled in the first second says nothing was written; pulled at the end says it was partly written', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.work.nextCopy = { status: 'pulled', touched: 'no' }
    const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    expect(c.view().page.lines.join(' ')).toMatch(/taken out while it was working\. Nothing was written to the card\./)

    const w2 = world()
    w2.cards.set('old', drive('old', 32 * GB))
    w2.cards.set('newA', drive('newA', 16 * GB, []))
    w2.work.nextSystem = { status: 'pulled', touched: 'partly' }
    const copy = { file: join(root, 'c2.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }
    const c2 = createNewCards(w2.host, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c2.event({ type: 'check-card', driveId: 'newA' })
    await c2.event({ type: 'type-erase', text: 'ERASE' })
    await c2.event({ type: 'start' })
    expect(c2.view().page.lines.join(' ')).toMatch(/taken out while it was working\. The card was partly written, so it must be prepared again/)
  })

  it('a helper that gave no answer says "can\'t tell", never "nothing written"', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newA', drive('newA', 16 * GB, []))
    w.work.nextSystem = { status: 'failed', reason: 'other', touched: 'unknown' }
    const copy = { file: join(root, 'c3.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(c.view().page.lines.join(' ')).toMatch(/We can't tell whether something was written\. Treat the card as empty and start this step again\./)
    expect(c.view().page.lines.join(' ')).not.toMatch(/Nothing was written/)
  })

  it('a card pulled during the copy is not used again until it is put back and ready', async () => {
    const w = world()
    w.work.nextCopy = { status: 'pulled', touched: 'no' }
    w.cards.set('old', drive('old', 32 * GB))
    const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    expect(c.view().page.lines.join(' ')).toMatch(/taken out/)
  })

  it('a card that disappears before the start is treated as taken out', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    w.cards.delete('old')
    await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(0)
    expect(c.view().page.step).toBe('old-card')
    expect(c.view().page.button?.id).not.toBe('stop')
  })

  it('eject that fails shows "try eject again", and the retry ejects', async () => {
    const w = world()
    w.cards.set('newA', drive('newA', 16 * GB))
    w.work.nextEject = false
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(c.view().page.button?.id).toBe('eject-again')
    w.work.nextEject = true
    await c.event({ type: 'eject-again' })
    expect(w.calls.eject).toBe(2)
    expect(c.view().page.lines.join(' ')).toMatch(/ready and ejected/)
  })

  it('a copy that is missing or changed is not used: the step stays, and the page says why', async () => {
    const w = world({ copyIsGood: false })
    const c = createNewCards(w.host, { state: { ...initialState(), step: 'old-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'gone.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    const v = await c.event({ type: 'use-copy' })
    expect(v.page.step).toBe('old-card')
    expect(v.notice).toMatch(/missing or changed/)
  })

  it('a damaged saved file shows damaged, and steps start again', async () => {
    const w = world()
    const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, true)
    expect(c.view().damaged).toBe(true)
    expect(c.view().page.step).toBe('old-card')
  })

  it('the app closed while writing: the step opens as stopped, card not remembered', async () => {
    const saved: SavedNewCards = {
      state: { ...initialState(), step: 'system-card', phase: 'working', eraseTyped: true, progress: { stage: 'writing', done: 3, total: 10 } },
      copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) },
      systemPrint: null,
      lookPending: false, gamesPrint: null, gamesPending: false
    }
    const w = world()
    const c = createNewCards(w.host, saved, false)
    await c.idle()
    expect(c.view().page.lines.join(' ')).toMatch(/closed|Go on/)
    expect(c.view().page.canLeaveAlone).toBe(false)
  })

  it('a second job while one runs is refused: the busy slot is not held by reading', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    const host = { ...w.host, claimBusy: () => false }
    const c = createNewCards(host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    const v = await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(0)
    expect(v.notice).toMatch(/Another job/)
  })

  it('a copy that would not fit the copies folder is refused before it starts', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    const host = { ...w.host, freeBytes: async () => GB }
    const c = createNewCards(host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    const v = await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(0)
    expect(v.page.button?.id).toBe('copy')
  })

  it('the page never shows a path or a card id', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    const c = createNewCards(w.host, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    const text = JSON.stringify(c.view())
    expect(text).not.toContain(root)
    expect(text).not.toContain('"old"')
  })

})

describe('new cards: the switch for real writes', () => {
  it('while writes are switched off (writesEnabled false), a real card is never copied from or written to', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    // The switch is passed as false here: the app's own value is true now, and this test keeps the off-switch working.
    const c = createNewCards({ ...w.host, practice: false, writesEnabled: false }, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    const v = await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(0)
    expect(v.notice).toMatch(/practice cards/)
  })

  it('practice cards still go through the same steps with the switch off', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    const c = createNewCards({ ...w.host, practice: true }, { state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'old' })
    await c.event({ type: 'start' })
    expect(w.calls.copy).toBe(1)
  })
})

describe('new cards: the look of the menu before a system card is ready', () => {
  it('a system card whose themes did not come across is never called ready', async () => {
    const w = world()
    w.cards.set('newA', drive('newA', 16 * GB))
    w.work.nextLook = { status: 'missing-themes' }
    const c = createNewCards({ ...w.host, practice: true }, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy: { file: join(root, 'c.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    const v = await c.event({ type: 'start' })
    expect(v.page.lines.join(' ')).toMatch(/themes are missing/)
    expect(v.page.slots).toEqual([])
  })
})


describe('new cards: the look is the last part of the system step', () => {
  const copyRef = () => ({ file: join(root, 'look.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) })

  it('a stop while the look is copied: the card is not written again when going on; only the look is copied', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newA', drive('newA', 16 * GB, []))
    const c = createNewCards({ ...w.host, practice: true }, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy: copyRef(), systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    w.work.nextLook = { status: 'stopped' }
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(w.calls.system).toBe(1)
    expect(c.view().page.step).toBe('system-card')
    expect(c.view().page.button?.id).not.toBe('next')

    w.work.nextLook = { status: 'done', notCopied: ['gb (Games are not part of the look)'] }
    await c.event({ type: 'check-card', driveId: 'newA' })
    const v = await c.event({ type: 'start' })
    expect(w.calls.system).toBe(1)
    expect(v.notice).toMatch(/Not copied from the old card/)
    expect(w.calls.eject).toBeGreaterThan(0)
  })

  it('a card other than the written system card is not taken for the look', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newA', drive('newA', 16 * GB, []))
    w.cards.set('newB', drive('newB', 16 * GB, []))
    const c = createNewCards({ ...w.host, practice: true }, { state: { ...initialState(), step: 'system-card', phase: 'waiting-for-card' }, copy: copyRef(), systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    w.work.nextLook = { status: 'stopped' }
    await c.event({ type: 'check-card', driveId: 'newA' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    const v = await c.event({ type: 'check-card', driveId: 'newB' })
    expect(v.page.step).toBe('system-card')
    expect(v.page.button?.id).not.toBe('start')
  })
})

describe('new cards: the games card is formatted once, then its games go on', () => {
  it('stop while the games are copied: going on fills the same formatted card, and does not format it again', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newB', drive('newB', 16 * GB, []))
    const copy = { file: join(root, 'g.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }
    const c = createNewCards({ ...w.host, practice: true }, { state: { ...initialState(), step: 'games-card', phase: 'waiting-for-card' }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    w.work.nextGames = { status: 'stopped', touched: 'partly' }
    await c.event({ type: 'check-card', driveId: 'newB' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    expect(w.calls.games).toBe(1)
    expect(c.view().page.step).toBe('games-card')

    w.work.nextGames = { status: 'done', checked: true, head: null }
    const seen = await c.event({ type: 'check-card', driveId: 'newB' })
    expect(seen.page.step).toBe('games-card')
    expect(seen.page.button?.id).toBe('start')
    await c.event({ type: 'start' })
    expect(w.calls.games).toBe(2)
    expect(w.gamesOpts[1]?.formatted).toBe(true)
    expect(w.calls.eject).toBeGreaterThan(0)
  })

  it('a games card that is not the one we formatted is not taken to go on with', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newB', drive('newB', 16 * GB, []))
    w.cards.set('newC', drive('newC', 16 * GB, []))
    const copy = { file: join(root, 'g2.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }
    const c = createNewCards({ ...w.host, practice: true }, { state: { ...initialState(), step: 'games-card', phase: 'waiting-for-card' }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    w.work.nextGames = { status: 'stopped', touched: 'partly' }
    await c.event({ type: 'check-card', driveId: 'newB' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    await c.event({ type: 'start' })
    const v = await c.event({ type: 'check-card', driveId: 'newC' })
    expect(v.page.button?.id).not.toBe('start')
  })

  it('the games outcome names what was not copied, saves first', async () => {
    const w = world()
    w.cards.set('old', drive('old', 32 * GB))
    w.cards.set('newB', drive('newB', 16 * GB, []))
    const copy = { file: join(root, 'g3.img'), cardBytes: 32 * GB, head: 'OLD', source: printOf(drive('old', 32 * GB)) }
    const c = createNewCards({ ...w.host, practice: true }, { state: { ...initialState(), step: 'games-card', phase: 'waiting-for-card' }, copy, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false }, false)
    w.work.nextGames = { status: 'done', checked: true, head: null, games: { print: null, copied: 3, skipped: 0, notCopied: ['gb/Tetris.sav (A save that can\'t be read whole, so it was NOT copied.)', 'tools (x)'], saveNotCopied: ['gb/Tetris.sav (A save that can\'t be read whole, so it was NOT copied.)'] } }
    await c.event({ type: 'check-card', driveId: 'newB' })
    await c.event({ type: 'type-erase', text: 'ERASE' })
    const v = await c.event({ type: 'start' })
    expect(v.notice).toMatch(/SAVE NOT COPIED: gb\/Tetris\.sav/)
    expect(v.notice!.indexOf('SAVE NOT COPIED')).toBeLessThan(v.notice!.indexOf('tools'))
  })
})
