import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { matchIds } from '../src/core/game-filter'
import { readFacts, relativeIdOf } from '../src/core/game-facts'
import { readLibrary } from '../src/core/library'
import type { Drive, Game } from '../src/core/types'

/*
 * The card reader for the Games filters, on a real folder: a gamelist.xml with an odd year, an &amp; name, a rating,
 * a damaged list, a console with no list, and a game in a sub-folder. Reads only.
 */

let root: string
let drive: Drive
let games: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-facts-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'snes', 'hacks'), { recursive: true })
  await mkdir(join(games, 'gb'), { recursive: true })
  await mkdir(join(games, 'nes'), { recursive: true })
  await writeFile(join(games, 'snes', 'Tom & Jerry (USA).sfc'), 'x')
  await writeFile(join(games, 'snes', 'hacks', 'Puzzle Hack.sfc'), 'x')
  await writeFile(join(games, 'snes', 'Odd Year.sfc'), 'x')
  await writeFile(join(games, 'gb', 'Tetris (Europe).gb'), 'x')
  await writeFile(join(games, 'nes', 'Plain.nes'), 'x')
  await writeFile(
    join(games, 'snes', 'gamelist.xml'),
    `<?xml version="1.0"?>
<gameList>
  <game>
    <path>./Tom &amp; Jerry (USA).sfc</path>
    <name>Tom &amp; Jerry</name>
    <genre>Action &amp; Adventure</genre>
    <developer>Hanna &amp; Barbera</developer>
    <rating>0.7</rating>
    <playcount>3</playcount>
    <lastplayed>20260101T120000</lastplayed>
    <desc>Chase &lt;3</desc>
    <favorite>true</favorite>
  </game>
  <game>
    <path>./hacks/Puzzle Hack.sfc</path>
    <genre>Puzzle</genre>
    <releasedate>199X</releasedate>
    <rating>7</rating>
  </game>
  <game>
    <path>./Odd Year.sfc</path>
    <releasedate>19950101T000000</releasedate>
    <players>2</players>
  </game>
</gameList>
`
  )
  await writeFile(join(games, 'gb', 'gamelist.xml'), '<gameList><game><path>./Tetris (Europe).gb</path><name>Tetris</name>')
  drive = {
    id: 'facts-card',
    name: 'Facts card',
    size: 8_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 8_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function library(): Promise<Game[]> {
  return (await readLibrary(drive)).games
}

describe('relative id', () => {
  it('is the part after the console folder, with "/" between folders', () => {
    expect(relativeIdOf({ id: 'snes/hacks/A.sfc', consoleFolder: 'snes' })).toBe('hacks/A.sfc')
    expect(relativeIdOf({ id: 'EASYROMS/snes/A.sfc', consoleFolder: 'snes' })).toBe('A.sfc')
    expect(relativeIdOf({ id: 'snes', consoleFolder: 'snes' })).toBeNull()
  })
})

describe('readFacts on a real folder', () => {
  it('reads the list: genre, year, rating, play count, last played, favourite, description', async () => {
    const all = await library()
    const result = await readFacts(drive, all, { signal: new AbortController().signal })
    expect(result).not.toBeNull()
    const tom = result!.facts.find((f) => f.fileName.startsWith('Tom'))!
    expect(tom.genre).toEqual({ state: 'value', value: 'Action & Adventure' })
    expect(tom.developer).toEqual({ state: 'value', value: 'Hanna & Barbera' })
    expect(tom.description).toEqual({ state: 'value', value: 'Chase <3' })
    expect(tom.rating).toEqual({ state: 'value', value: 3.5 })
    expect(tom.playCount).toEqual({ state: 'value', value: 3 })
    expect(tom.favourite).toEqual({ state: 'value', value: true })
    expect(tom.lastPlayed.state).toBe('value')
    expect(tom.year).toEqual({ state: 'missing' })
  })

  it('an odd year is unknown, a full date gives the year, and a rating above 1 is unknown', async () => {
    const result = (await readFacts(drive, await library(), { signal: new AbortController().signal }))!
    const hack = result.facts.find((f) => f.fileName === 'Puzzle Hack.sfc')!
    expect(hack.year).toEqual({ state: 'unknown' })
    expect(hack.rating).toEqual({ state: 'unknown' })
    expect(hack.genre).toEqual({ state: 'value', value: 'Puzzle' })
    const odd = result.facts.find((f) => f.fileName === 'Odd Year.sfc')!
    expect(odd.year).toEqual({ state: 'value', value: 1995 })
    expect(odd.players).toEqual({ state: 'value', value: 2 })
  })

  it('a game with no entry in its console\'s list: the details are missing, not unknown', async () => {
    const result = (await readFacts(drive, await library(), { signal: new AbortController().signal }))!
    const plain = result.facts.find((f) => f.fileName === 'Plain.nes')!
    expect(plain.entry).toEqual({ state: 'missing' })
    expect(plain.genre).toEqual({ state: 'missing' })
    expect(result.damaged.map((d) => d.folder)).toEqual(['gb'])
  })

  it('a damaged list: every detail in that console is unknown, and the console is named', async () => {
    const result = (await readFacts(drive, await library(), { signal: new AbortController().signal }))!
    expect(result.damaged).toEqual([{ folder: 'gb', name: expect.any(String) }])
    const tetris = result.facts.find((f) => f.consoleFolder === 'gb')!
    expect(tetris.entry).toEqual({ state: 'unknown' })
    expect(tetris.genre).toEqual({ state: 'unknown' })
    expect(tetris.year).toEqual({ state: 'unknown' })
    expect(tetris.regions).toEqual(['Europe'])
  })

  it('a damaged list keeps its games findable by name, and never counts them as lacking', async () => {
    const result = (await readFacts(drive, await library(), { signal: new AbortController().signal }))!
    const all = result.facts
    expect(matchIds(all, { lacks: ['genre'] }, 0)).not.toContain(all.find((f) => f.consoleFolder === 'gb')!.id)
    expect(matchIds(all, { text: 'tetris' }, 0)).toEqual(all.filter((f) => f.consoleFolder === 'gb').map((f) => f.id))
  })

  it('a game in a sub-folder is matched to its entry by the path after the console', async () => {
    const result = (await readFacts(drive, await library(), { signal: new AbortController().signal }))!
    const hack = result.facts.find((f) => f.fileName === 'Puzzle Hack.sfc')!
    expect(hack.entry).toEqual({ state: 'value', value: true })
  })

  it('an aborted read returns nothing, so nothing half-read is used', async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await readFacts(drive, await library(), { signal: controller.signal })).toBeNull()
  })

  it('the names from the file, not the list, when the card is read', async () => {
    const result = (await readFacts(drive, await library(), { signal: new AbortController().signal }))!
    const tom = result.facts.find((f) => f.fileName.startsWith('Tom'))!
    expect(tom.ext).toBe('sfc')
    expect(tom.consoleFolder).toBe('snes')
  })
})
