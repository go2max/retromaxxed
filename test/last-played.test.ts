import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { undoChange } from '../src/core/changes'
import { cleanLastPlayed, parseListDate, planLastPlayed } from '../src/core/last-played'
import type { Drive } from '../src/core/types'

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-played-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'nes'), { recursive: true })
  await mkdir(join(games, 'snes'), { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
  for (const f of ['nes/A.nes', 'nes/B.nes', 'nes/C.nes', 'snes/D.sfc']) await writeFile(join(games, f), Buffer.alloc(3000, 9))
  await writeFile(
    join(games, 'nes/gamelist.xml'),
    '<gameList>\r\n<game><path>./A.nes</path><playcount>3</playcount><lastplayed>20240105T100000</lastplayed></game>\r\n<game><path>./B.nes</path><playcount>1</playcount><lastplayed>20240301T080000</lastplayed></game>\r\n<game><path>./C.nes</path><playcount>0</playcount></game>\r\n</gameList>\r\n'
  )
  await writeFile(
    join(games, 'snes/gamelist.xml'),
    '<gameList><game><path>./D.sfc</path><playcount>7</playcount><lastplayed>20240201T090000</lastplayed><name>D</name></game></gameList>'
  )
  await mkdir(join(games, 'rk3326-studio'), { recursive: true })
  await writeFile(join(games, 'rk3326-studio', 'plays.jsonl'), JSON.stringify({ game: 'nes/A.nes', start: 1, seconds: 60 }) + '\nnot json\n')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('last played', () => {
  it('lists played games, newest first, and says which the handheld recorded itself', async () => {
    const plan = await planLastPlayed(drive)
    expect(plan.games.map((g) => g.gameId)).toEqual(['nes/B.nes', 'snes/D.sfc', 'nes/A.nes'])
    expect(plan.games.find((g) => g.gameId === 'nes/A.nes')?.recordedHere).toBe(true)
    expect(plan.games.find((g) => g.gameId === 'nes/B.nes')?.recordedHere).toBe(false)
    expect(plan.games[0]?.lastPlayed).toBe(parseListDate('20240301T080000'))
  })

  it('removes only the two tags for chosen games, and undo restores every file exactly', async () => {
    const before = {
      nes: await readFile(join(games, 'nes/gamelist.xml')),
      snes: await readFile(join(games, 'snes/gamelist.xml'))
    }
    const plan = await planLastPlayed(drive)
    const result = await cleanLastPlayed(drive, ['nes/B.nes', 'snes/D.sfc'], plan.version)
    expect(result.status).toBe('done')
    const nes = (await readFile(join(games, 'nes/gamelist.xml'))).toString('utf8')
    expect(nes).toBe('<gameList>\r\n<game><path>./A.nes</path><playcount>3</playcount><lastplayed>20240105T100000</lastplayed></game>\r\n<game><path>./B.nes</path></game>\r\n<game><path>./C.nes</path><playcount>0</playcount></game>\r\n</gameList>\r\n')
    expect((await readFile(join(games, 'snes/gamelist.xml'))).toString('utf8')).toBe('<gameList><game><path>./D.sfc</path><name>D</name></game></gameList>')

    expect((await undoChange(drive, (result as { undoId: string }).undoId)).status).toBe('done')
    expect((await readFile(join(games, 'nes/gamelist.xml'))).equals(before.nes)).toBe(true)
    expect((await readFile(join(games, 'snes/gamelist.xml'))).equals(before.snes)).toBe(true)
  })

  it('cleans every game not recorded by the handheld, when asked', async () => {
    const plan = await planLastPlayed(drive)
    const result = await cleanLastPlayed(drive, 'all-not-recorded', plan.version)
    expect(result.status).toBe('done')
    const nes = (await readFile(join(games, 'nes/gamelist.xml'))).toString('utf8')
    expect(nes).toContain('<game><path>./A.nes</path><playcount>3</playcount>')
    expect(nes).toContain('<game><path>./B.nes</path></game>')
  })

  it('does nothing when the card changed since it was read', async () => {
    const plan = await planLastPlayed(drive)
    await writeFile(join(games, 'snes/gamelist.xml'), '<gameList><game><path>./D.sfc</path><playcount>8</playcount></game></gameList>')
    expect(await cleanLastPlayed(drive, ['nes/B.nes'], plan.version)).toEqual({ status: 'changed' })
    expect((await readFile(join(games, 'nes/gamelist.xml'))).toString('utf8')).toContain('<playcount>1</playcount>')
  })
})

describe('clean up last played leaves favourites, artwork and saves alone', () => {
  it('removes the two play tags from a game and nothing else about it, and its save and picture are the same bytes', async () => {
    await writeFile(
      join(games, 'nes/gamelist.xml'),
      '<gameList><game><path>./B.nes</path><name>Bee</name><favorite>true</favorite><hidden>false</hidden><image>./images/B.png</image><playcount>2</playcount><lastplayed>20240301T080000</lastplayed><genre>Puzzle</genre></game></gameList>'
    )
    await mkdir(join(games, 'nes', 'images'), { recursive: true })
    await writeFile(join(games, 'nes', 'images', 'B.png'), Buffer.from([137, 80, 78, 71, 1, 2, 3]))
    await writeFile(join(games, 'nes', 'B.srm'), Buffer.from('save bytes'))
    const picture = await readFile(join(games, 'nes', 'images', 'B.png'))
    const save = await readFile(join(games, 'nes', 'B.srm'))

    const plan = await planLastPlayed(drive)
    const result = await cleanLastPlayed(drive, ['nes/B.nes'], plan.version)
    expect(result.status).toBe('done')

    const xml = (await readFile(join(games, 'nes/gamelist.xml'))).toString('utf8')
    expect(xml).toBe(
      '<gameList><game><path>./B.nes</path><name>Bee</name><favorite>true</favorite><hidden>false</hidden><image>./images/B.png</image><genre>Puzzle</genre></game></gameList>'
    )
    expect((await readFile(join(games, 'nes', 'images', 'B.png'))).equals(picture)).toBe(true)
    expect((await readFile(join(games, 'nes', 'B.srm'))).equals(save)).toBe(true)
  })
})
