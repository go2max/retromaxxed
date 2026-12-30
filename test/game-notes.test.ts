import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { noteTextsFor, parseNotes, planNotes, saveNotes, serialiseNotes, undoNotes, type NotePlan } from '../src/core/game-notes'
import { listGamesIn } from '../src/core/listing'
import { searchGames } from '../src/core/search'
import type { Drive } from '../src/core/types'

// Real-shaped card: one games partition (EASYROMS) with Game Boy files whose headers pass their checks, and file
// names that give languages and versions. Nothing here is a real game.

const GB_LOGO = Buffer.from(
  'CEED6666CC0D000B03730083000C000D0008111F8889000EDCCC6EE6DDDDD999BBBB67636E0EECCCDDDC999FBBB9333E',
  'hex'
)

function gameBoy(destination: number, mask: number): Buffer {
  const b = Buffer.alloc(0x8000)
  GB_LOGO.copy(b, 0x104)
  Buffer.from('TESTGAME', 'latin1').copy(b, 0x134)
  b[0x14a] = destination
  b[0x14c] = mask
  let sum = 0
  for (let i = 0x134; i <= 0x14c; i++) sum = (sum - b[i]! - 1) & 0xff
  b[0x14d] = sum
  return b
}

let card: string
let games: string
let drive: Drive
const noSignal = () => new AbortController().signal

function cardOf(root: string): Drive {
  return {
    id: 'notes-card',
    name: 'Notes card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'FAT32', size: 16_000_000_000, mountPath: root }]
  } as unknown as Drive
}

async function planOf(d: Drive = drive): Promise<NotePlan> {
  const plan = await planNotes(d, { signal: noSignal() })
  if (plan === null || 'refused' in plan) throw new Error(`plan refused: ${plan && 'refused' in plan ? plan.refused : 'stopped'}`)
  return plan
}

beforeEach(async () => {
  card = await mkdtemp(join(tmpdir(), 'studio-notes-'))
  games = join(card, 'EASYROMS')
  await mkdir(join(games, 'gb'), { recursive: true })
  await mkdir(join(games, 'nes'), { recursive: true })
  await mkdir(join(games, 'snes'), { recursive: true })
  await writeFile(join(games, 'gb', 'Game (Japan) (Rev 1).gb'), gameBoy(1, 2))
  await writeFile(join(games, 'gb', 'Plain.gb'), gameBoy(0, 0))
  await writeFile(join(games, 'nes', 'Death Race (USA) (En,Fr) (Rev 1).nes'), 'rom bytes')
  await writeFile(join(games, 'nes', 'Nothing Here.nes'), 'rom bytes 2')
  await writeFile(join(games, 'snes', 'Zipped (USA, Europe).zip'), 'zip bytes')
  drive = cardOf(games)
})

afterEach(async () => {
  await rm(card, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

describe('the note file', () => {
  it('reads what the app wrote, and says damaged or newer for anything else', () => {
    const store = { notes: new Map([['nes/A.nes', { console: 'nes', bytes: 3, language: 'English', version: 'Rev 1' }]]) }
    const bytes = serialiseNotes(store)
    expect(parseNotes(bytes)).toEqual({ kind: 'ok', store })
    expect(serialiseNotes(store).equals(bytes)).toBe(true)
    expect(parseNotes(Buffer.from('not a list'))).toEqual({ kind: 'damaged', reason: 'It is not readable as a list.' })
    expect(parseNotes(Buffer.from('{"notes":{}}'))).toMatchObject({ kind: 'damaged' })
    expect(parseNotes(Buffer.from('{"format":2,"notes":{}}'))).toEqual({ kind: 'newer' })
    expect(parseNotes(Buffer.from('{"format":1,"notes":{"../x":{"console":"nes","bytes":1,"language":null,"version":null}}}'))).toMatchObject({ kind: 'damaged' })
    expect(parseNotes(Buffer.from('{"format":1,"notes":{"nes/a":{"console":"nes","bytes":"1","language":null,"version":null}}}'))).toMatchObject({ kind: 'damaged' })
  })
})

describe('plan, save and undo', () => {
  it('counts what the names and the games say, and keeps the unread apart from "nothing"', async () => {
    const plan = await planOf()
    // Japan's file and Plain.gb read their header revision (Rev 1, Rev 0); the NES files and the zip are not read for
    // their header, so with no name for a version or language they are "could not be read", never "nothing".
    expect(plan.summary).toMatchObject({ games: 5, withLanguage: 1, withVersion: 3, nothing: 0, notRead: 2, changed: 3 })
  })

  it('changes nothing on the card by planning', async () => {
    const before = (await readdir(games, { recursive: true })).sort()
    await planOf()
    expect((await readdir(games, { recursive: true })).sort()).toEqual(before)
  })

  it('saves once, keeps the earlier file for Undo, and undo gives back the same bytes', async () => {
    const existing = serialiseNotes({ notes: new Map([['nes/Old.nes', { console: 'nes', bytes: 1, language: 'French', version: null }]]) })
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    await writeFile(join(games, 'rk3326-studio', 'game-notes.json'), existing)
    const plan = await planOf()
    const saved = await saveNotes(drive, plan)
    expect(saved.status).toBe('done')
    const written = await readFile(join(games, 'rk3326-studio', 'game-notes.json'))
    expect(parseNotes(written).kind).toBe('ok')
    expect(await readFile(join(games, '.rk3326-studio', 'game-notes-previous.json'))).toEqual(existing)
    expect(await undoNotes(drive)).toEqual({ status: 'done' })
    expect(await readFile(join(games, 'rk3326-studio', 'game-notes.json'))).toEqual(existing)
  })

  it('a first save can be undone: the earlier state is an empty list of notes', async () => {
    expect(await saveNotes(drive, await planOf())).toMatchObject({ status: 'done' })
    expect(await undoNotes(drive)).toEqual({ status: 'done' })
    expect(await readFile(join(games, 'rk3326-studio', 'game-notes.json'), 'utf8')).toBe(serialiseNotes({ notes: new Map() }).toString('utf8'))
  })

  it('refuses a save when the file changed after the plan, and changes nothing', async () => {
    const plan = await planOf()
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    await writeFile(join(games, 'rk3326-studio', 'game-notes.json'), serialiseNotes({ notes: new Map() }))
    const outcome = await saveNotes(drive, plan)
    expect(outcome).toMatchObject({ status: 'refused' })
    expect(await readFile(join(games, 'rk3326-studio', 'game-notes.json'), 'utf8')).toBe(serialiseNotes({ notes: new Map() }).toString('utf8'))
    // Nothing kept for Undo either: the refusal came before any write.
    expect(await readdir(join(games, '.rk3326-studio')).catch(() => [])).toEqual([])
  })

  it('never writes over a damaged note file, and says so', async () => {
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    const damaged = Buffer.from('{"format":1,"notes":{"nes/A.nes":{"console":"nes"')
    await writeFile(join(games, 'rk3326-studio', 'game-notes.json'), damaged)
    const plan = await planNotes(drive, { signal: noSignal() })
    expect(plan).toMatchObject({ refused: expect.stringContaining('damaged') })
    expect(await readFile(join(games, 'rk3326-studio', 'game-notes.json'))).toEqual(damaged)
  })

  it('stops when the person stops, and returns nothing to save', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await planNotes(drive, { signal: controller.signal })).toBeNull()
  })
})

describe('renames and the search', () => {
  it('follows a game the app renamed, and keeps its note', async () => {
    expect(await saveNotes(drive, await planOf())).toMatchObject({ status: 'done' })
    await rename(join(games, 'nes', 'Death Race (USA) (En,Fr) (Rev 1).nes'), join(games, 'nes', 'Death Race (USA) (En,Fr) (Rev 1) copy.nes'))
    const plan = await planOf()
    expect(plan.summary.renamed).toBe(1)
    expect(await saveNotes(drive, plan)).toMatchObject({ status: 'done' })
    const texts = new Map(await noteTextsFor(drive))
    expect(texts.get('nes/Death Race (USA) (En,Fr) (Rev 1) copy.nes')).toBe('english french rev 1')
    expect(texts.has('nes/Death Race (USA) (En,Fr) (Rev 1).nes')).toBe(false)
  })

  it('finds "english" and "rev 1" through the notes', async () => {
    expect(await saveNotes(drive, await planOf())).toMatchObject({ status: 'done' })
    const notes = new Map(await noteTextsFor(drive))
    const listed = (await listGamesIn(games, { titles: false })).games
    const english = searchGames(listed, { text: 'english', consoles: [], notes })
    const rev = searchGames(listed, { text: 'rev 1', consoles: [], notes })
    expect(english.sections.flatMap((s) => s.games.map((g) => g.fileName))).toEqual(['Death Race (USA) (En,Fr) (Rev 1).nes'])
    expect(rev.sections.flatMap((s) => s.games.map((g) => g.fileName)).sort()).toEqual(['Death Race (USA) (En,Fr) (Rev 1).nes', 'Game (Japan) (Rev 1).gb'])
  })
})

describe('a big card', () => {
  it('plans 10,000 games', async () => {
    const big = join(card, 'BIG', 'EASYROMS')
    await mkdir(join(big, 'nes'), { recursive: true })
    for (let start = 0; start < 10_000; start += 200) {
      await Promise.all(
        Array.from({ length: 200 }, (_, k) => writeFile(join(big, 'nes', `Game ${String(start + k).padStart(5, '0')} (USA) (En,Fr) (Rev 1).nes`), 'rom')).map((p) => p)
      )
    }
    const started = Date.now()
    const plan = await planOf(cardOf(big))
    expect(plan.summary).toMatchObject({ games: 10_000, withLanguage: 10_000, withVersion: 10_000, nothing: 0, notRead: 0 })
    // A generous bound: this is a check that the work is not quadratic, not a timing test.
    expect(Date.now() - started).toBeLessThan(120_000)
  }, 180_000)
})
