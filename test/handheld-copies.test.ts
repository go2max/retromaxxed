import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { applyHandheldRestore, planHandheldRestore, plainTitle, readHandheldCopies } from '../src/core/handheld-copies'
import type { Drive } from '../src/core/types'
import { cardOf, put } from './saves-helpers'

// The copies the handheld keeps (rk3326-studio/save-copies), built by hand in the handheld's format, so this runs on
// every system. The shell side is tested in handheld-save-copies.test.ts.
let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-hh-copies-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

let n = 0
interface Fixture {
  drive: Drive
  games: string
  store: string
}
/** One games partition (the store is on it) holding one save, and its copies. Each call is a new card. */
async function card(): Promise<Fixture> {
  const name = `hh-${++n}-${Math.random().toString(36).slice(2, 7)}`
  const games = join(root, name, 'EASYROMS')
  await mkdir(join(games, 'gba'), { recursive: true })
  const store = `${games}/rk3326-studio/save-copies`
  await mkdir(`${store}/s`, { recursive: true })
  return { drive: cardOf(name, [{ label: 'EASYROMS', mountPath: games }]), games, store }
}
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex')
const sum = (b: Buffer) => `${createHash('sha256').update(b).digest('hex')} ${b.length}\n`
const pad = (n: number, w: number) => String(n).padStart(w, '0')

/** Adds one version the way the handheld writes it: the copy, its record, and the index line. */
async function version(f: Fixture, rel: string, id: number, counter: number, bytes: Buffer, record = true): Promise<void> {
  const name = `${pad(id, 6)}-${pad(counter, 9)}`
  await writeFile(`${f.store}/s/${name}.save`, bytes)
  if (record) await writeFile(`${f.store}/s/${name}.sha`, sum(bytes))
  await writeFile(`${f.store}/index.tsv`, `#next\t${id + 1}\t${counter + 1}\n${hex(rel)}\troms\t${id}\t${bytes.length}\t0\t${counter}\t${bytes.length}\n`)
}

describe('the copies on the card', () => {
  it('lists each save with its copies, newest first, and checks each copy against its record', async () => {
    const f = await card()
    const rel = 'gba/Zelda.srm'
    await put(f.games, rel, 'now on the card')
    await version(f, rel, 1, 1, Buffer.from('first copy'))
    await version(f, rel, 1, 2, Buffer.from('second copy, longer'))
    const view = await readHandheldCopies(f.drive)
    expect(view.games).toHaveLength(1)
    const [game] = view.games
    expect(game).toMatchObject({ source: 'EASYROMS', path: rel, console: 'gba' })
    expect(game!.copies.map((c) => [c.counter, c.status])).toEqual([[2, 'ok'], [1, 'ok']])
  })

  it('shows a copy that does not match its record as damaged, and one with no record as not checked', async () => {
    const f = await card()
    await version(f, 'gba/A.srm', 1, 1, Buffer.from('good bytes'))
    await writeFile(`${f.store}/s/000001-000000001.save`, 'damaged bytes')
    await version(f, 'gba/B.srm', 2, 2, Buffer.from('no record here'), false)
    await writeFile(`${f.store}/index.tsv`, `#next\t3\t3\n${hex('gba/A.srm')}\troms\t1\t1\t0\t1\t1\n${hex('gba/B.srm')}\troms\t2\t1\t0\t2\t1\n`)
    const view = await readHandheldCopies(f.drive)
    const byPath = Object.fromEntries(view.games.map((g) => [g.path, g.copies[0]!.status]))
    expect(byPath).toEqual({ 'gba/A.srm': 'damaged', 'gba/B.srm': 'no-record' })
  })

  it('refuses a name that tries to leave the games folder, and never shows it', async () => {
    const f = await card()
    await version(f, '../outside.srm', 1, 1, Buffer.from('x'))
    const view = await readHandheldCopies(f.drive)
    expect(view.games).toEqual([])
    expect(view.skipped).toBeGreaterThan(0)
  })

  it('shows the status line the handheld wrote, cleaned', async () => {
    const f = await card()
    await version(f, 'gba/A.srm', 1, 1, Buffer.from('a'))
    await writeFile(`${f.store}/status.txt`, 'checked 1 of 1 saves; copied 0; not copied: 0 too big, 0 empty, 1 no room, 0 could not be read, 0 could not be written\n')
    const view = await readHandheldCopies(f.drive)
    expect(view.status).toEqual(['checked 1 of 1 saves; copied 0; not copied: 0 too big, 0 empty, 1 no room, 0 could not be read, 0 could not be written'])
  })

  it('cleans a name with control characters before it is shown', () => {
    expect(plainTitle('gba/Bad\nName.srm')).toBe('gba/Bad?Name.srm')
    expect(plainTitle('x'.repeat(300)).length).toBe(120)
  })
})

describe('putting a copy back', () => {
  it('puts the copy back, keeps the save that was there, and one Undo gives the old bytes back', async () => {
    const f = await card()
    const rel = 'gba/Metroid.sav'
    await put(f.games, rel, 'the save on the card now')
    await version(f, rel, 3, 4, Buffer.from('the good copy'))
    const preview = await planHandheldRestore(f.drive, [{ store: 'EASYROMS', id: 3, counter: 4 }])
    expect(preview).not.toBeNull()
    expect(preview!.refused).toEqual([])
    expect(preview!.items[0]).toMatchObject({ path: rel, replaces: true, bytes: 13 })
    const outcome = await applyHandheldRestore(f.drive, preview!.planId)
    expect(outcome.failure).toBeNull()
    expect(await readFile(`${f.games}/${rel}`, 'utf8')).toBe('the good copy')
    const part = outcome.parts[0]!
    expect(part.outcome.status).toBe('done')
    if (part.outcome.status !== 'done') return
    expect(await undoChange(f.drive, part.outcome.changeId)).toMatchObject({ status: 'done' })
    expect(await readFile(`${f.games}/${rel}`, 'utf8')).toBe('the save on the card now')
  })

  it('a damaged copy is refused, and nothing is written', async () => {
    const f = await card()
    const rel = 'gba/Mario.sav'
    await put(f.games, rel, 'mario now')
    await version(f, rel, 4, 1, Buffer.from('mario good'))
    await writeFile(`${f.store}/s/000004-000000001.save`, 'mario bad!')
    const preview = await planHandheldRestore(f.drive, [{ store: 'EASYROMS', id: 4, counter: 1 }])
    expect(preview!.items).toEqual([])
    expect(preview!.refused[0]!.reason).toMatch(/damaged/)
    expect(await readFile(`${f.games}/${rel}`, 'utf8')).toBe('mario now')
  })

  it('a preview that the card has moved on from changes nothing', async () => {
    const f = await card()
    const rel = 'gba/Kirby.sav'
    await put(f.games, rel, 'kirby now')
    await version(f, rel, 5, 1, Buffer.from('kirby good'))
    const preview = await planHandheldRestore(f.drive, [{ store: 'EASYROMS', id: 5, counter: 1 }])
    await writeFile(`${f.games}/${rel}`, 'changed after the preview')
    const outcome = await applyHandheldRestore(f.drive, preview!.planId)
    expect(outcome.failure).toBe('changed-since-preview')
    expect(await readFile(`${f.games}/${rel}`, 'utf8')).toBe('changed after the preview')
  })

  it('a save with no game folder that the card has is refused, not written', async () => {
    const f = await card()
    await version(f, 'Loose.srm', 6, 1, Buffer.from('loose'))
    const preview = await planHandheldRestore(f.drive, [{ store: 'EASYROMS', id: 6, counter: 1 }])
    expect(preview!.items).toEqual([])
    expect(preview!.refused).toHaveLength(1)
  })
})
