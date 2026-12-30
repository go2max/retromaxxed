import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CardLocks } from '../src/core/card-locks'
import type { Drive } from '../src/core/types'
import { createCardLookup, SHARED_CARD_LOOKUP_MS } from '../src/main/card-lookup'

// Made-up cards: only the id and name matter for the lookup.
const card = (id: string, name = id): Drive => ({ id, name }) as unknown as Drive

/** A scan that counts its calls and answers with whatever list is set. The clock is moved by hand. */
function fakeScan(first: Drive[]) {
  let list = first
  let calls = 0
  let clock = 1_000_000
  let release: (() => void) | null = null
  let holdNext = false
  const scan = (): Promise<Drive[]> => {
    calls++
    if (!holdNext) return Promise.resolve(list)
    holdNext = false
    return new Promise((resolve) => {
      release = () => resolve(list)
    })
  }
  return {
    scan,
    calls: () => calls,
    set: (next: Drive[]) => (list = next),
    tick: (ms: number) => (clock += ms),
    now: () => clock,
    holdNext: () => (holdNext = true),
    finish: () => release?.()
  }
}

describe('the shared card lookup for readers', () => {
  it('two reads at once ask the computer once and get the same list', async () => {
    const fake = fakeScan([card('a')])
    const lookup = createCardLookup(fake.scan, { now: fake.now })
    const [one, two] = await Promise.all([lookup.shared(), lookup.shared()])
    expect(fake.calls()).toBe(1)
    expect(one).toBe(two)
  })

  it('a read a second later reuses the list; a read after five seconds asks again', async () => {
    const fake = fakeScan([card('a')])
    const lookup = createCardLookup(fake.scan, { now: fake.now })
    await lookup.shared()
    fake.tick(1_000)
    await lookup.shared()
    expect(fake.calls()).toBe(1)
    fake.tick(SHARED_CARD_LOOKUP_MS)
    await lookup.shared()
    expect(fake.calls()).toBe(2)
  })

  it('a read that joins a lookup still running gets its answer, not an older one', async () => {
    const fake = fakeScan([card('a')])
    const lookup = createCardLookup(fake.scan, { now: fake.now })
    fake.holdNext()
    const waiting = lookup.shared()
    const joined = lookup.shared()
    expect(fake.calls()).toBe(1)
    fake.finish()
    expect((await waiting).map((d) => d.id)).toEqual(['a'])
    expect((await joined).map((d) => d.id)).toEqual(['a'])
  })

  it('after an eject the reader says the card is not there', async () => {
    const fake = fakeScan([card('a'), card('b')])
    const lookup = createCardLookup(fake.scan, { now: fake.now })
    expect((await lookup.shared()).map((d) => d.id)).toEqual(['a', 'b'])
    // The eject takes card a out, then forgets the list (the handler does this at once).
    fake.set([card('b')])
    lookup.forget()
    const after = await lookup.shared()
    expect(after.find((d) => d.id === 'a')).toBeUndefined()
    expect(fake.calls()).toBe(2)
  })

  it('a card that came or went is seen at once, when the poll reports the fresh list', async () => {
    const fake = fakeScan([card('a')])
    const lookup = createCardLookup(fake.scan, { now: fake.now })
    await lookup.shared()
    lookup.remember([card('a'), card('c')])
    expect((await lookup.shared()).map((d) => d.id)).toEqual(['a', 'c'])
    expect(fake.calls()).toBe(1)
  })

  it('a lookup that started before a forget is not kept, so an old card is not brought back', async () => {
    const fake = fakeScan([card('a')])
    const lookup = createCardLookup(fake.scan, { now: fake.now })
    fake.holdNext()
    const old = lookup.shared()
    lookup.forget()
    fake.set([])
    const fresh = lookup.shared()
    fake.finish()
    await old
    expect(await fresh).toEqual([])
    // The old answer did not overwrite the newer one, and the newer one is kept: no third ask.
    expect(await lookup.shared()).toEqual([])
    expect(fake.calls()).toBe(2)
  })

  it('a failed lookup is not kept, and the next reader asks again', async () => {
    let calls = 0
    const lookup = createCardLookup(() => {
      calls++
      return calls === 1 ? Promise.reject(new Error('no drives')) : Promise.resolve([card('a')])
    })
    await expect(lookup.shared()).rejects.toThrow('no drives')
    expect((await lookup.shared()).map((d) => d.id)).toEqual(['a'])
    expect(calls).toBe(2)
  })
})

describe('when the stored list is thrown away', () => {
  it('every taken or given-back card claim calls the listener; a refused claim does not', () => {
    let changes = 0
    const locks = new CardLocks(() => changes++)
    const first = locks.claim({ job: 'Fill the card', cards: [{ cardId: 'a', mode: 'write' }] })
    expect(changes).toBe(1)
    const refused = locks.claim({ job: 'Second job', cards: [{ cardId: 'a', mode: 'write' }] })
    expect(refused.ok).toBe(false)
    expect(changes).toBe(1)
    if (first.ok) first.release()
    expect(changes).toBe(2)
  })
})

// Which handlers may use the shared lookup. A writer must never: it asks afresh, as it always did.
const READERS = [
  'library:read', 'cards:scan', 'cards:scan-quick', 'cards:kinds', 'logs:read', 'backup:plan', 'backup:list',
  'backup:checks', 'backup:room', 'changes:list', 'cheats:read', 'cheats:list', 'cards:copy-report',
  'duplicates:compare', 'saves:view', 'saves:versions', 'saves:copies-view', 'saves:plan', 'saves:keep-choice-get',
  'saves:card-question', 'bootrestore:plan', 'plays:lastPlayed'
]
const WRITERS = [
  'cards:eject', 'cards:cleanup-now', 'cards:file-list', 'cards:repaired', 'cards:set-kind', 'changes:plan',
  'changes:apply', 'changes:freePreview', 'changes:free', 'changes:check', 'changes:undo', 'changes:undoGroup',
  'backup:create', 'backup:open-folder', 'library:take', 'art:pick-picture', 'art:drop-picture', 'art:picture-apply',
  'games:drop', 'saves:keep', 'saves:apply', 'saves:keep-version', 'saves:dismiss', 'saves:copies-plan',
  'saves:copies-apply', 'saves:retention-plan', 'saves:retention-apply', 'saves:card-answer', 'saves:keep-choice-set',
  'saves:keep-told', 'cheats:save', 'changes:after-eject'
]
const SHARED_CALL = /findSharedDrive|findSharedRawDrive|cardLookup\.shared|readDrive\(/

/** The source text of each handler, from its ipcMain.handle('name' to the next one. */
function handlerBodies(): Map<string, string> {
  const files = ['src/main/index.ts', 'src/main/saves.ts', 'src/main/library.ts', 'src/main/handheld.ts', 'src/main/save-share.ts']
  const bodies = new Map<string, string>()
  for (const file of files) {
    const text = readFileSync(join(process.cwd(), file), 'utf8')
    for (const part of text.split("ipcMain.handle('").slice(1)) {
      const name = part.slice(0, part.indexOf("'"))
      if (!bodies.has(name)) bodies.set(name, part)
    }
  }
  return bodies
}

describe('which handlers may use the shared lookup', () => {
  const bodies = handlerBodies()

  it.each(READERS)('%s only reads, so it uses the shared lookup', (name) => {
    expect(bodies.get(name), `handler ${name} exists`).toBeDefined()
    expect(SHARED_CALL.test(bodies.get(name)!)).toBe(true)
  })

  it.each(WRITERS)('%s writes or decides about a write, so it always asks afresh', (name) => {
    const body = bodies.get(name)
    if (body === undefined) return // not in this file: nothing can share it by accident
    expect(SHARED_CALL.test(body)).toBe(false)
  })
})
