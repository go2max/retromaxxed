import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, checkChanges, listChanges, planFiles, readChanges, undoChange } from '../src/core/changes'
import type { Drive } from '../src/core/types'
import { cardOf, put } from './saves-helpers'

/*
 * What History does when a change stopped partway: the Overview's check, damaged records, and cards that were copied.
 * A record lives in its own card's folder, so a card can only be put back from its own records and files.
 */

const ZIP = 'gba/Beta (USA).zip'
let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-recovery-'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A card folder with one plain game file, in its own sub-folder of the test's temp root. */
async function freshCard(name: string): Promise<{ games: string; drive: Drive }> {
  const games = join(root, name, 'EASYROMS')
  await mkdir(games, { recursive: true })
  await put(games, ZIP, 'beta rom')
  await put(games, 'gba/Gamma (Europe).gba', 'gamma rom')
  return { games, drive: cardOf(name, [{ label: 'EASYROMS', mountPath: games }]) }
}

/** Sets a change's record to "running", the state a change is left in when it stops partway. */
async function markRunning(games: string, id: string): Promise<void> {
  const path = join(games, '.rk3326-studio', 'history', `${id}.json`)
  const data = JSON.parse(await readFile(path, 'utf8')) as { state: string }
  data.state = 'running'
  await writeFile(path, JSON.stringify(data, null, 2) + '\n')
}

/** Moves a file aside as one change, then marks it as stopped. Returns the change id. */
async function stopAfterMove(games: string, drive: Drive): Promise<string> {
  const plan = await planFiles(drive, [ZIP], 'Set aside the rom')
  const outcome = await applyPlan(drive, plan)
  if (outcome.status !== 'done') throw new Error(`setup failed: ${outcome.status}`)
  await markRunning(games, outcome.changeId)
  return outcome.changeId
}

describe('a change that stopped partway', () => {
  let games: string
  let drive: Drive

  beforeEach(async () => {
    ;({ games, drive } = await freshCard(`stop-${Math.random().toString(36).slice(2, 8)}`))
  })

  it('is reported by the Overview check, and nothing on the card is changed by looking', async () => {
    const id = await stopAfterMove(games, drive)
    const before = await readdir(join(games, '.rk3326-studio', 'archive', id))
    const check = await checkChanges(drive)
    expect(check?.interrupted.map((c) => c.id)).toEqual([id])
    expect(check?.unreadable).toBe(0)
    expect(await readdir(join(games, '.rk3326-studio', 'archive', id))).toEqual(before)
    await expect(readFile(join(games, ...ZIP.split('/')), 'utf8')).rejects.toThrow()
  })

  it('is finished by undo, which puts the file back and makes the record undone', async () => {
    const id = await stopAfterMove(games, drive)
    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 1 })
    expect(await readFile(join(games, ...ZIP.split('/')), 'utf8')).toBe('beta rom')
    expect((await checkChanges(drive))?.interrupted).toEqual([])
  })
})

describe('records that cannot be read', () => {
  it('are counted and said, never dropped silently', async () => {
    const { games, drive } = await freshCard('damaged')
    await stopAfterMove(games, drive)
    const history = join(games, '.rk3326-studio', 'history')
    // A record whose name looks right, but whose contents are cut off.
    await writeFile(join(history, '20250101-120000-abcdef.json'), '{"id": "20250101-120000-abcdef", "tit')
    // A record with the right name and a state nothing knows.
    await writeFile(join(history, '20250101-120001-abcdef.json'), JSON.stringify({ id: '20250101-120001-abcdef', title: 'x', created: 'not a date', state: 'running' }))

    const read = await readChanges(drive)
    expect(read?.unreadable).toBe(2)
    expect(read?.records.length).toBe(1)
    expect((await checkChanges(drive))?.unreadable).toBe(2)
    expect(await listChanges(drive)).toHaveLength(1)
  })

  it('ignores files whose names are not change records at all', async () => {
    const { games, drive } = await freshCard('other-files')
    const history = join(games, '.rk3326-studio', 'history')
    await mkdir(history, { recursive: true })
    await writeFile(join(history, 'notes.txt'), 'not a record')
    expect(await readChanges(drive)).toEqual({ records: [], unreadable: 0 })
  })
})

describe('a copied card', () => {
  it('keeps its own records, and undoing one card leaves the copy as it was', async () => {
    const a = await freshCard('card-a')
    const id = await stopAfterMove(a.games, a.drive)

    // Copy the whole card: its files and its records, as they are at the moment the change stopped.
    const copyGames = join(root, 'card-copy', 'EASYROMS')
    await mkdir(join(root, 'card-copy'), { recursive: true })
    await cp(a.games, copyGames, { recursive: true })
    const b = cardOf('card-copy', [{ label: 'EASYROMS', mountPath: copyGames }])

    expect((await checkChanges(b))?.interrupted.map((c) => c.id)).toEqual([id])

    // Finish the change on card A. The copy must not change.
    expect((await undoChange(a.drive, id)).status).toBe('done')
    expect(await readFile(join(a.games, ...ZIP.split('/')), 'utf8')).toBe('beta rom')
    expect((await checkChanges(b))?.interrupted.map((c) => c.id)).toEqual([id])
    await expect(readFile(join(copyGames, ...ZIP.split('/')), 'utf8')).rejects.toThrow()

    // Each card finishes from its own records.
    expect((await undoChange(b, id)).status).toBe('done')
    expect(await readFile(join(copyGames, ...ZIP.split('/')), 'utf8')).toBe('beta rom')
  })

  it('a different card with the same record is not put back over its own file', async () => {
    const a = await freshCard('card-x')
    const id = await stopAfterMove(a.games, a.drive)

    // Card C has the old record and its archived copy, but a different file where the rom belongs.
    const other = join(root, 'card-other', 'EASYROMS')
    await mkdir(join(root, 'card-other'), { recursive: true })
    await cp(join(a.games, '.rk3326-studio'), join(other, '.rk3326-studio'), { recursive: true })
    await put(other, ZIP, 'a different rom, on another card')
    const c = cardOf('card-other', [{ label: 'EASYROMS', mountPath: other }])

    const outcome = await undoChange(c, id)
    expect(outcome.status).not.toBe('done')
    // Nothing on card C was overwritten.
    expect(await readFile(join(other, ...ZIP.split('/')), 'utf8')).toBe('a different rom, on another card')
  })
})
