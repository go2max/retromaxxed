import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))

import type { Drive, Partition } from '../src/core/types'
import { SERIAL_SENTENCE } from '../src/core/two-readers'
import { printOf, type CopyRef, type LookOutcome, type NewCardsWork, type WorkOutcome } from '../src/main/new-cards'
import { createPair, type NewCardsPair, type PairHost, type PairSide } from '../src/main/new-cards-pair'

const GB = 1024 * 1024 * 1024
const root = mkdtempSync(join(tmpdir(), 'newcards-pair-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const SYSTEM_ID = 'sdb'
const GAMES_ID = 'sdc'
const OLD_ID = 'sdd'

/** An empty card: one exFAT partition across the card. */
function emptyCard(id: string, size: number): Drive {
  const part: Partition = { label: 'ROMS', filesystem: 'exfat', size, mountPath: null, device: `/dev/${id}1` }
  return { id, name: 'Card', size, bus: 'usb', removable: true, system: false, partitions: [part] }
}

/** The old card: a handheld's system, with its own sizes. Never the same as a new card. */
function oldCard(size: number): Drive {
  return {
    id: OLD_ID,
    name: 'Card',
    size,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 64 * 1024 * 1024, mountPath: null, device: `/dev/${OLD_ID}1` },
      { label: 'roms', filesystem: 'exfat', size: size - 64 * 1024 * 1024, mountPath: null, device: `/dev/${OLD_ID}2` }
    ]
  }
}

/** The partitions a system write leaves behind. Different sizes from an empty card, so the mark changes. */
function systemPartitions(size: number): Partition[] {
  return [
    { label: 'BOOT', filesystem: 'vfat', size: 64 * 1024 * 1024, mountPath: null, device: '/dev/x1' },
    { label: 'roms', filesystem: 'exfat', size: size - 64 * 1024 * 1024, mountPath: null, device: '/dev/x2' }
  ]
}

/** Two sides meet: each waits for the other to start. Resolves false after 3 s when the other never comes. */
function meeting() {
  let arrived = 0
  let open!: () => void
  const all = new Promise<void>((resolve) => (open = resolve))
  const timer = setTimeout(() => open(), 3000)
  return {
    async arrive(): Promise<boolean> {
      arrived++
      if (arrived === 2) {
        clearTimeout(timer)
        open()
      }
      await all
      return arrived === 2
    }
  }
}

interface Opts {
  /** Both writes wait for each other (proves they run at the same time). */
  meet?: boolean
  /** The games write is held until it is stopped or pulled. */
  holdGames?: boolean
  systemOutcome?: WorkOutcome
  gamesOutcome?: WorkOutcome
  claimAllowed?: boolean
}

function world(opts: Opts = {}) {
  const store = new Map<string, Drive>()
  const calls = { system: 0, games: 0, copyLook: 0, eject: 0 }
  const overlap: boolean[] = []
  const events: string[] = []
  const meet = opts.meet ? meeting() : null
  let gamesStartedResolve!: () => void
  const gamesStarted = new Promise<void>((resolve) => (gamesStartedResolve = resolve))

  const work: NewCardsWork = {
    async layoutOf() {
      return 'empty'
    },
    async copyIsGood() {
      return true
    },
    async copyOld() {
      return { status: 'not-available' }
    },
    async writeSystem(d, _copy, _progress, signal) {
      calls.system++
      events.push('system:start')
      if (meet) overlap.push(await meet.arrive())
      if (signal.aborted) return { status: 'stopped', touched: 'no' }
      if (opts.systemOutcome) return opts.systemOutcome
      store.set(d.id, { ...d, partitions: systemPartitions(d.size ?? 0) })
      events.push('system:end')
      return { status: 'done', checked: true, head: 'SYS' }
    },
    async writeGames(d, _copy, _o, _progress, signal) {
      calls.games++
      events.push('games:start')
      gamesStartedResolve()
      if (meet) overlap.push(await meet.arrive())
      if (opts.holdGames) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      if (signal.aborted) return { status: 'stopped', touched: 'no' }
      if (opts.gamesOutcome) return opts.gamesOutcome
      const roms2: Partition = { label: 'ROMS2', filesystem: 'exfat', size: d.size ?? 0, mountPath: null, device: `/dev/${d.id}1` }
      store.set(d.id, { ...d, partitions: [roms2] })
      events.push('games:end')
      return {
        status: 'done',
        checked: true,
        head: null,
        games: { print: printOf(store.get(d.id)!), copied: 1, skipped: 0, notCopied: [], saveNotCopied: [] }
      }
    },
    async copyLook(): Promise<LookOutcome> {
      calls.copyLook++
      return { status: 'done', notCopied: [] }
    },
    async eject() {
      calls.eject++
      return true
    },
    async measureCard() {
      return { status: 'not-measured', reason: 'not measured in this test' }
    }
  }

  // Counts the calls the app's one busy flag gets from the pair (the pair must take it once and give it back once).
  let claims = 0
  let releases = 0
  const dataFolder = join(root, `world-${Math.random().toString(36).slice(2)}`)

  const listed = () => [...store.values()]
  const host: PairHost = {
    writesEnabled: true,
    findCard: async (id) => store.get(id) ?? null,
    writeBlocked: async () => false,
    claimBusy: () => {
      claims++
      return opts.claimAllowed !== false
    },
    releaseBusy: () => {
      releases++
    },
    dataFolder: () => dataFolder,
    copiesFolder: () => dataFolder,
    freeBytes: async () => 100 * GB,
    context: () => ({ minSystemBytes: 4 * GB, minGamesBytes: 4 * GB }),
    work,
    listDrives: async () => listed()
  }
  return {
    store,
    host,
    calls,
    overlap,
    events,
    gamesStarted,
    counts: () => ({ claims, releases })
  }
}

/** A copy of the old card: a real file, so the test can check it is never changed. */
function copyFile(name: string): { copy: CopyRef; path: string; hash: string } {
  const path = join(root, name)
  const bytes = randomBytes(1024 * 1024)
  writeFileSync(path, bytes)
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  const old = oldCard(8 * GB)
  return { copy: { file: path, cardBytes: 8 * GB, head: 'H', source: printOf(old) }, path, hash }
}

const hashOf = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

/** The steps a person takes on one card: check it, then type ERASE for it. */
async function prepare(pair: NewCardsPair, side: PairSide, id: string): Promise<void> {
  await pair.event(side, { type: 'check-card', driveId: id })
  await pair.event(side, { type: 'type-erase', text: 'ERASE' })
}

const start = (pair: NewCardsPair, side: PairSide): Promise<unknown> => pair.event(side, { type: 'start' })
const stop = (pair: NewCardsPair, side: PairSide): Promise<unknown> => pair.event(side, { type: 'stop' })
const both = (pair: NewCardsPair): Promise<unknown[]> => Promise.all([start(pair, 'system'), start(pair, 'games')])

/** A fresh pair with two different cards (16 GB and 32 GB) and the old card's copy. */
async function setUp(opts: Opts = {}) {
  const w = world(opts)
  const sys = emptyCard(SYSTEM_ID, 16 * GB)
  const games = emptyCard(GAMES_ID, 32 * GB)
  w.store.set(SYSTEM_ID, sys)
  w.store.set(GAMES_ID, games)
  w.store.set(OLD_ID, oldCard(8 * GB))
  const file = copyFile(`copy-${Math.random().toString(36).slice(2)}.img`)
  const made = await createPair(w.host as PairHost, file.copy, { system: sys, games })
  if (!made.ok) throw new Error(`pair refused: ${made.why}`)
  return { ...w, pair: made.pair, file, sys, games }
}

describe('two new cards at once: the pair is made only for proven different cards', () => {
  it('refuses two cards of the same size with weak marks, with the serial sentence, and makes no files', async () => {
    const w = world()
    const a = emptyCard(SYSTEM_ID, 16 * GB)
    const b = emptyCard(GAMES_ID, 16 * GB)
    w.store.set(SYSTEM_ID, a)
    w.store.set(GAMES_ID, b)
    const file = copyFile('refused-same-size.img')
    const made = await createPair(w.host as PairHost, file.copy, { system: a, games: b })
    expect(made.ok).toBe(false)
    if (made.ok) return
    expect(made.why).toBe('cannot-tell-apart')
    expect(made.sentence).toBe(SERIAL_SENTENCE)
    expect(existsSync(join(w.host.dataFolder(), 'new-cards-pair'))).toBe(false)
  })

  it('refuses when the two ids are the same card', async () => {
    const w = world()
    const a = emptyCard(SYSTEM_ID, 16 * GB)
    w.store.set(SYSTEM_ID, a)
    const file = copyFile('refused-same-id.img')
    const made = await createPair(w.host as PairHost, file.copy, { system: a, games: { ...a } })
    expect(made.ok).toBe(false)
    if (!made.ok) expect(made.why).toBe('same-id')
  })

  it('refuses when one card is not in the same listing as the other', async () => {
    const w = world()
    const a = emptyCard(SYSTEM_ID, 16 * GB)
    const b = emptyCard(GAMES_ID, 32 * GB)
    w.store.set(SYSTEM_ID, a)
    const file = copyFile('refused-one-list.img')
    const made = await createPair(w.host as PairHost, file.copy, { system: a, games: b })
    expect(made.ok).toBe(false)
    if (!made.ok) expect(made.why).toBe('not-in-one-list')
  })

  it('refuses when one of the cards is the old card', async () => {
    const w = world()
    const old = oldCard(8 * GB)
    const games = emptyCard(GAMES_ID, 32 * GB)
    w.store.set(OLD_ID, old)
    w.store.set(GAMES_ID, games)
    const file = copyFile('refused-old.img')
    const made = await createPair(w.host as PairHost, file.copy, { system: old, games })
    expect(made.ok).toBe(false)
    if (!made.ok) {
      expect(made.why).toBe('old-card')
      expect(made.sentence).toMatch(/old card/)
    }
  })
})

describe('two new cards at once: both run, each with its own ERASE', () => {
  it('both cards finish, and the second write starts before the first one ends', async () => {
    const s = await setUp({ meet: true })
    const before = hashOf(s.file.path)
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    await both(s.pair)

    // Both writes arrived before either returned: each arrival saw the other one.
    expect(s.overlap).toEqual([true, true])
    expect(s.events.indexOf('games:start')).toBeLessThan(s.events.indexOf('system:end'))
    expect(s.calls.system).toBe(1)
    expect(s.calls.games).toBe(1)

    const result = await s.pair.result()
    expect(result.system).toBe('done')
    expect(result.games).toBe('done')
    expect(result.carry.state.step).toBe('into-handheld')
    expect(result.carry.state.systemDone).toBe(true)
    expect(result.carry.state.gamesDone).toBe(true)
    expect(result.carry.systemPrint?.id).toBe(SYSTEM_ID)
    expect(result.carry.gamesPrint?.id).toBe(GAMES_ID)
    expect(result.carry.lookPending).toBe(false)
    expect(result.carry.gamesPending).toBe(false)

    // The copy of the old card is never changed, and the single flow's own save file is never written.
    expect(hashOf(s.file.path)).toBe(before)
    expect(existsSync(join(s.host.dataFolder(), 'new-cards.json'))).toBe(false)
  })

  it('takes the app busy flag once and gives it back once, when two jobs run', async () => {
    const s = await setUp({ meet: true })
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    await both(s.pair)
    expect(s.counts()).toEqual({ claims: 1, releases: 1 })
  })

  it('refuses both when the app busy flag is taken: nothing is written', async () => {
    const s = await setUp({ claimAllowed: false })
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    await both(s.pair)
    expect(s.calls.system).toBe(0)
    expect(s.calls.games).toBe(0)
    expect(s.counts()).toEqual({ claims: 2, releases: 0 })
  })

  it('each card needs its own ERASE: a card without one is not written, the other still finishes', async () => {
    const s = await setUp()
    await prepare(s.pair, 'system', SYSTEM_ID)
    await s.pair.event('games', { type: 'check-card', driveId: GAMES_ID })
    await both(s.pair)
    expect(s.calls.system).toBe(1)
    expect(s.calls.games).toBe(0)
    const result = await s.pair.result()
    expect(result.system).toBe('done')
    expect(result.games).toBe('stopped')
    expect(result.carry.state.step).toBe('games-card')
  })
})

describe('two new cards at once: a card swapped or pulled is never written wrongly', () => {
  it('swapped cards: neither is written, and each card is left as it was', async () => {
    const s = await setUp()
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    const sysBefore = s.store.get(SYSTEM_ID)!
    const gamesBefore = s.store.get(GAMES_ID)!
    // The two cards trade places in the readers.
    s.store.set(SYSTEM_ID, gamesBefore)
    s.store.set(GAMES_ID, sysBefore)
    await both(s.pair)
    expect(s.calls.system).toBe(0)
    expect(s.calls.games).toBe(0)
    expect(s.store.get(SYSTEM_ID)).toBe(gamesBefore)
    expect(s.store.get(GAMES_ID)).toBe(sysBefore)
    const result = await s.pair.result()
    expect(result.system).toBe('stopped')
    expect(result.games).toBe('stopped')
    expect(result.carry.state.step).toBe('system-card')
  })

  it('a card of the same size put in the same slot, with other partitions, is gone: the mark catches what the size does not', async () => {
    const s = await setUp()
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    const sysBefore = s.store.get(SYSTEM_ID)!
    // Same size (16 GB), different partitions: the controller's size check passes, so only the card mark can stop it.
    s.store.set(SYSTEM_ID, { ...sysBefore, partitions: systemPartitions(16 * GB) })
    await both(s.pair)
    expect(s.calls.system).toBe(0)
    expect(s.calls.games).toBe(1)
    const result = await s.pair.result()
    expect(result.system).toBe('stopped')
    expect(result.games).toBe('done')
  })

  it('a card pulled during its write ends that side as pulled, and the other still finishes', async () => {
    const s = await setUp({ gamesOutcome: { status: 'pulled', touched: 'no' } })
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    await both(s.pair)
    const result = await s.pair.result()
    expect(result.system).toBe('done')
    expect(result.games).toBe('pulled')
    expect(result.carry.state.step).toBe('games-card')
    expect(result.carry.gamesPrint).toBeNull()
  })

  it('one card fails: its side ends failed, the other finishes, and the other print is kept for the single flow', async () => {
    const s = await setUp({ systemOutcome: { status: 'failed', reason: 'write-error', touched: 'no', text: 'The write failed.' } })
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    await both(s.pair)
    const result = await s.pair.result()
    expect(result.system).toBe('failed')
    expect(result.games).toBe('done')
    expect(result.carry.state.step).toBe('system-card')
    expect(result.carry.gamesPrint?.id).toBe(GAMES_ID)
    expect(result.carry.systemPrint).toBeNull()
  })

  it('Stop on one card stops only that card: the other still finishes', async () => {
    const s = await setUp({ holdGames: true })
    await prepare(s.pair, 'system', SYSTEM_ID)
    await prepare(s.pair, 'games', GAMES_ID)
    const games = start(s.pair, 'games')
    const system = start(s.pair, 'system')
    await s.gamesStarted
    await stop(s.pair, 'games')
    await Promise.all([games, system])
    const result = await s.pair.result()
    expect(result.games).toBe('stopped')
    expect(result.system).toBe('done')
    expect(result.carry.state.step).toBe('games-card')
  })
})
