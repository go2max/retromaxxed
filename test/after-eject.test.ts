import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyNewFiles, applyPlan, planFiles, undoChange } from '../src/core/changes'
import { afterEjectNotice } from '../src/core/after-eject-words'
import { checkAfterEject, clearEjected, ejectedAt, markEjected } from '../src/core/after-eject'
import type { AfterEject, Drive } from '../src/core/types'
import { cardOf, put } from './saves-helpers'

/*
 * The check after an eject: a card comes back, and the files of its last finished change are compared with the hashes
 * its record already holds. Each case uses its own temporary card folder. Nothing on a card is changed by the check.
 */

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-after-eject-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

const NEVER = () => false
let counter = 0

/** A card folder with one games partition and a plain game file. Each call is a new card. */
async function freshCard(): Promise<{ games: string; drive: Drive }> {
  const name = `card-${++counter}-${Math.random().toString(36).slice(2, 7)}`
  const games = join(root, name, 'EASYROMS')
  await mkdir(games, { recursive: true })
  await put(games, 'gba/Gamma (Europe).gba', 'gamma rom')
  return { games, drive: cardOf(name, [{ label: 'EASYROMS', mountPath: games }]) }
}

/** Writes two small text files as one change (an "add" record). Returns its id. */
async function writeChange(drive: Drive): Promise<string> {
  const outcome = await applyNewFiles(drive, [
    { path: 'notes/one.txt', text: 'first note\n' },
    { path: 'notes/two.txt', text: 'second note, a little longer\n' }
  ], 'Add two notes')
  if (outcome.status !== 'done') throw new Error(`setup failed: ${JSON.stringify(outcome)}`)
  return outcome.changeId
}

/** Marks the card as ejected at a time after the writes, so the files are not "changed after" by default. */
const EJECTED_AT = Date.now() + 60_000

function checked(outcome: AfterEject): Extract<AfterEject, { status: 'checked' }> {
  if (outcome.status !== 'checked') throw new Error(`expected checked, got ${outcome.status}`)
  return outcome
}

/** Sets a file's modified time, as seconds since the epoch. */
async function setTime(path: string, when: Date): Promise<void> {
  await utimes(path, when, when)
}

describe('the files still match', () => {
  it('reports nothing to say when every file matches', async () => {
    const { drive } = await freshCard()
    await writeChange(drive)
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.total).toBe(2)
    expect(out.missing).toEqual([])
    expect(out.different).toEqual([])
    expect(out.couldNotCheck).toEqual([])
    expect(afterEjectNotice(out)).toBeNull()
  })

  it('changes nothing on the card, and leaves the change where it was', async () => {
    const { games, drive } = await freshCard()
    const id = await writeChange(drive)
    const before = await readdir(join(games, 'notes'))
    await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT })
    expect(await readdir(join(games, 'notes'))).toEqual(before)
    expect(await readFile(join(games, 'notes', 'one.txt'), 'utf8')).toBe('first note\n')
    expect(id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{6}$/)
  })
})

describe('a file that is missing or different', () => {
  it('names a missing file, and only that file', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    await rm(join(games, 'notes', 'two.txt'))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.missing).toEqual(['notes/two.txt'])
    expect(out.different).toEqual([])
    const notice = afterEjectNotice(out)
    expect(notice?.lines.join('\n')).toContain('"notes/two.txt"')
  })

  it('says different for a file of the same size with other contents, written before the eject', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    const file = join(games, 'notes', 'one.txt')
    await writeFile(file, 'FIRST NOTE\n')
    await setTime(file, new Date(EJECTED_AT - 60_000))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.different).toEqual(['notes/one.txt'])
    expect(out.changedSince).toEqual([])
    expect(afterEjectNotice(out)?.lines.join('\n')).toContain('Not what the change wrote: "notes/one.txt"')
  })

  it('says different for a file of another size, written before the eject', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    const file = join(games, 'notes', 'two.txt')
    await writeFile(file, 'short')
    await setTime(file, new Date(EJECTED_AT - 60_000))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.different).toEqual(['notes/two.txt'])
  })

  it('never calls a file the handheld changes itself an error, whatever its clock says', async () => {
    const { games, drive } = await freshCard()
    const outcome = await applyNewFiles(drive, [
      { path: 'tools/wifikeyfile.txt', text: 'fake\n' },
      { path: 'gba/readme.txt', text: 'a file nobody changes\n' }
    ], 'Two files')
    expect(outcome.status).toBe('done')
    await rm(join(games, 'tools', 'wifikeyfile.txt'))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.missing).toEqual([])
    expect(afterEjectNotice(out)).toBeNull()
    await rm(join(games, 'gba', 'readme.txt'))
    expect(checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT })).missing).toEqual(['gba/readme.txt'])
  })

  it('does not call a file changed after the eject an error: it was most likely changed on purpose', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    const sameSize = join(games, 'notes', 'one.txt')
    await writeFile(sameSize, 'FIRST NOTE\n')
    await setTime(sameSize, new Date(EJECTED_AT + 60_000))
    const otherSize = join(games, 'notes', 'two.txt')
    await writeFile(otherSize, 'short')
    await setTime(otherSize, new Date(EJECTED_AT + 60_000))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.different).toEqual([])
    expect(out.changedSince).toEqual(['notes/one.txt', 'notes/two.txt'])
    expect(afterEjectNotice(out)).toBeNull()
  })

  it('a file that is only two seconds newer is still not "changed after" (FAT time steps)', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    const file = join(games, 'notes', 'one.txt')
    await writeFile(file, 'FIRST NOTE\n')
    await setTime(file, new Date(EJECTED_AT + 1_000))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.different).toEqual(['notes/one.txt'])
  })
})

describe("couldn't check is kept apart from different", () => {
  it('lists every file as not checked when the time limit is zero, and says so', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT, limitMs: 0 }))
    expect(out.timedOut).toBe(true)
    expect(out.couldNotCheck).toEqual(['notes/one.txt', 'notes/two.txt'])
    expect(out.different).toEqual([])
    expect(out.missing).toEqual([])
    const notice = afterEjectNotice({ ...out, different: ['x'] })
    expect(notice?.lines.join('\n')).toContain("Couldn't check 2")
    expect(notice?.lines.join('\n')).toContain('not the same as different')
    expect((await readdir(join(games, 'notes'))).length).toBe(2)
  })

  it('does not say different when a file is a link (links are never followed)', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    const file = join(games, 'notes', 'one.txt')
    await rm(file)
    // Making a link needs rights some systems don't give. If it fails here, the test fails: it is never skipped.
    await symlink(join(games, 'gba', 'Gamma (Europe).gba'), file)
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.couldNotCheck).toEqual(['notes/one.txt'])
    expect(out.different).toEqual([])
  })
})

describe('another card and a pulled card', () => {
  it('a different card with no history is said to have nothing finished, never another card\'s change', async () => {
    const first = await freshCard()
    await writeChange(first.drive)
    const other = await freshCard()
    expect(await checkAfterEject(other.drive, { blocked: NEVER, ejectedAt: EJECTED_AT })).toEqual({ status: 'nothing' })
  })

  it('a card copied from another keeps its own records: each is checked against its own files', async () => {
    const first = await freshCard()
    await writeChange(first.drive)
    const copy = join(root, `copy-${++counter}`, 'EASYROMS')
    await mkdir(join(copy, '..'), { recursive: true })
    await cp(first.games, copy, { recursive: true })
    await writeFile(join(copy, 'notes', 'one.txt'), 'CHANGED ON COPY')
    await setTime(join(copy, 'notes', 'one.txt'), new Date(EJECTED_AT - 60_000))
    const copyDrive = cardOf('copy', [{ label: 'EASYROMS', mountPath: copy }])
    const onCopy = checked(await checkAfterEject(copyDrive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(onCopy.different).toEqual(['notes/one.txt'])
    const onOriginal = checked(await checkAfterEject(first.drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(onOriginal.different).toEqual([])
  })

  it('a pulled card (its folder is gone) is "unreadable", not "nothing" and not "fine"', async () => {
    const { games, drive } = await freshCard()
    await writeChange(drive)
    await rm(games, { recursive: true, force: true })
    expect(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT })).toEqual({ status: 'unreadable' })
  })

  it('the eject mark is per card: another card\'s fingerprint finds no mark', async () => {
    const file = join(root, `marks-${++counter}.json`)
    expect(await markEjected(file, 'aaaaaaaaaaaa', 1000)).toBe(true)
    expect(await ejectedAt(file, 'aaaaaaaaaaaa')).toBe(1000)
    expect(await ejectedAt(file, 'bbbbbbbbbbbb')).toBeNull()
    expect(await ejectedAt(file, null)).toBeNull()
    expect(await clearEjected(file, 'aaaaaaaaaaaa')).toBe(true)
    expect(await ejectedAt(file, 'aaaaaaaaaaaa')).toBeNull()
  })
})

describe('when it is not run', () => {
  it('waits while a job runs, and reads nothing', async () => {
    const { drive } = await freshCard()
    await writeChange(drive)
    const out = await checkAfterEject(drive, { blocked: () => true, ejectedAt: EJECTED_AT })
    expect(out.status).toBe('skipped')
  })

  it('discards its result when a job starts during the read', async () => {
    const { drive } = await freshCard()
    await writeChange(drive)
    let calls = 0
    const out = await checkAfterEject(drive, { blocked: () => ++calls > 1, ejectedAt: EJECTED_AT })
    expect(out.status).toBe('skipped')
  })

  it('says nothing when no change has finished on the card', async () => {
    const { drive } = await freshCard()
    expect(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT })).toEqual({ status: 'nothing' })
  })

  it('never checks the sample card', async () => {
    const { drive } = await freshCard()
    expect((await checkAfterEject({ ...drive, id: 'sample' }, { blocked: NEVER })).status).toBe('skipped')
  })
})

describe('a change that was undone is not compared', () => {
  it('after undo, the last finished change is the one before it, and undone files are not checked', async () => {
    const { games, drive } = await freshCard()
    const first = await writeChange(drive)
    expect(first).toBeTruthy()
    const outcome = await applyNewFiles(drive, [{ path: 'notes/three.txt', text: 'third\n' }], 'Add a third note')
    if (outcome.status !== 'done') throw new Error('setup failed')
    expect(await undoChange(drive, outcome.changeId)).toMatchObject({ status: 'done' })
    await writeFile(join(games, 'notes', 'one.txt'), 'FIRST NOTE\n')
    await setTime(join(games, 'notes', 'one.txt'), new Date(EJECTED_AT - 60_000))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.changeId).toBe(first)
    expect(out.different).toEqual(['notes/one.txt'])
    expect(out.total).toBe(2)
  })
})

describe('a set-aside move keeps no hash, so there is nothing to compare', () => {
  it('reports nothing, and does not move or touch the card', async () => {
    const { games, drive } = await freshCard()
    await put(games, 'gba/Beta (USA).zip', 'beta rom')
    const plan = await planFiles(drive, ['gba/Beta (USA).zip'], 'Set aside the rom')
    const applied = await applyPlan(drive, plan)
    if (applied.status !== 'done') throw new Error('setup failed')
    expect(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT })).toEqual({ status: 'nothing' })
    await stat(join(games, 'gba', 'Gamma (Europe).gba'))
  })
})

describe('many files are read in order and each is named', () => {
  it('checks 50 files, and names the one that is gone', async () => {
    const { games, drive } = await freshCard()
    const files = Array.from({ length: 50 }, (_, i) => ({ path: `many/file-${String(i).padStart(3, '0')}.txt`, text: `n${i}\n` }))
    const outcome = await applyNewFiles(drive, files, 'Add 300 notes')
    if (outcome.status !== 'done') throw new Error(`setup failed: ${JSON.stringify(outcome)}`)
    await rm(join(games, 'many', 'file-025.txt'))
    const out = checked(await checkAfterEject(drive, { blocked: NEVER, ejectedAt: EJECTED_AT }))
    expect(out.total).toBe(50)
    expect(out.missing).toEqual(['many/file-025.txt'])
  })
})
