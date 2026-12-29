import { describe, expect, it } from 'vitest'
import { cheatListUrl, findCheatLists, hasCheatIndex, indexCheatList, matchCheatIndex, splitDevice } from '../src/core/cheat-index'
import indexJson from '../data/cheats/index.json'

const COMMIT = '75b018f679a938334ef4e3c4981e53ecfa6341fc'

const LIST = indexCheatList({
  folder: 'Test - System',
  commit: 'abc123',
  names: [
    'Tetra (USA) (Game Genie)',
    'Tetra (USA) (Hack) (Action Replay)',
    'Tetra (Japan) (GameShark v3.0)',
    'Tetra (Europe)',
    'Tetra (World) (Beta) (Code Breaker)',
    'Demo Land (USA) (Demo) (Game Genie)',
    'Demo Land (USA) (Xploder)',
    'Tom _ Jerry (USA) (Game Genie)',
    'Legend of Zelda, The (USA) (Game Genie)',
    "Gremlin's Quest (USA) (Pro Action Replay v1)",
    'Tetra (Europe) (Pirate)',
    'Ranger (USA) (Rev 1) (Game Genie)',
    'Ranger (USA) (Game Genie) (Rev 1)',
    'Solo (Proto) (Action Replay)',
    'Solo (USA) (Proto) (Action Replay)'
  ]
})

function refs(fileName: string, title = fileName.replace(/\.[^.]+$/, '')) {
  return matchCheatIndex(LIST, 'test', fileName, title)
}

describe('splitDevice', () => {
  it('takes a trailing device off the name', () => {
    expect(splitDevice('Tetra (USA) (Game Genie)')).toEqual({ base: 'Tetra (USA)', device: 'Game Genie' })
    expect(splitDevice('Tetra (Japan) (GameShark v3.0)')).toEqual({ base: 'Tetra (Japan)', device: 'GameShark' })
    expect(splitDevice('Tetra (USA) (Action Replay MAX)')).toEqual({ base: 'Tetra (USA)', device: 'Action Replay' })
    expect(splitDevice("Gremlin's Quest (USA) (Pro Action Replay v1)")).toEqual({
      base: "Gremlin's Quest (USA)",
      device: 'Pro Action Replay'
    })
    expect(splitDevice('Bonus (USA) (Code Breaker)')).toEqual({ base: 'Bonus (USA)', device: 'Code Breaker' })
    expect(splitDevice('Bonus (USA) (Xploder v2)')).toEqual({ base: 'Bonus (USA)', device: 'Xploder' })
    expect(splitDevice('Bonus (USA) (GameGenie)')).toEqual({ base: 'Bonus (USA)', device: 'Game Genie' })
  })

  it('leaves names without a trailing device alone', () => {
    expect(splitDevice('Tetra (USA)')).toEqual({ base: 'Tetra (USA)', device: null })
    expect(splitDevice('Ranger (USA) (Game Genie) (Rev 1)')).toEqual({ base: 'Ranger (USA) (Game Genie) (Rev 1)', device: null })
  })
})

describe('cheatListUrl', () => {
  it('points at the raw file in the collection, with each part encoded', () => {
    expect(cheatListUrl(COMMIT, 'Nintendo - Game Boy', 'Tom & Jerry (USA) (Game Genie)')).toBe(
      `https://raw.githubusercontent.com/libretro/libretro-database/${COMMIT}/cht/Nintendo%20-%20Game%20Boy/Tom%20%26%20Jerry%20(USA)%20(Game%20Genie).cht`
    )
  })
})

describe('matching by name', () => {
  it('puts the exact file name first, with the device it was written for', () => {
    const found = refs('Tetra (USA).nes')
    expect(found[0]).toMatchObject({ name: 'Tetra (USA) (Game Genie)', device: 'Game Genie', exact: true })
  })

  it('ignores Libretro character replacement in the file name', () => {
    expect(refs('Tom & Jerry (USA).gb')[0]).toMatchObject({ name: 'Tom _ Jerry (USA) (Game Genie)', exact: true })
  })

  it('understands GoodTools style names such as (J) [!]', () => {
    expect(refs('Tetra (J) [!].gb')[0]).toMatchObject({ name: 'Tetra (Japan) (GameShark v3.0)', exact: true })
  })

  it('matches "The" at the end of a title with "The" at the start', () => {
    expect(refs('The Legend of Zelda (USA).gb')[0]).toMatchObject({ name: 'Legend of Zelda, The (USA) (Game Genie)', exact: true })
  })

  it('ignores revision tags on the list side', () => {
    expect(refs('Ranger (USA).gb')[0]).toMatchObject({ name: 'Ranger (USA) (Rev 1) (Game Genie)', exact: true })
  })
})

describe('matching by title', () => {
  it('gives a list for the same title in another region, but not exact', () => {
    const found = refs('Tetra (Europe).gb')
    expect(found.map((r) => r.name)).toContain('Tetra (USA) (Game Genie)')
    expect(found.find((r) => r.name === 'Tetra (USA) (Game Genie)')).toMatchObject({ exact: false })
    expect(found.find((r) => r.name === 'Tetra (Europe)')).toMatchObject({ exact: true })
  })

  it('puts a list for the same title and region ahead of other regions', () => {
    const found = refs('Tetra (Japan).gb')
    expect(found[0]).toMatchObject({ name: 'Tetra (Japan) (GameShark v3.0)', exact: true })
  })

  it('uses the shown title when the file name has no title of its own', () => {
    const found = matchCheatIndex(LIST, 'test', '0001.gb', 'Tetra (USA)')
    expect(found.map((r) => r.name)).toContain('Tetra (USA) (Game Genie)')
  })
})

describe('tags that make a copy different', () => {
  it('never matches a normal game to a Hack, Beta, Proto or Demo list', () => {
    expect(refs('Tetra (USA).nes').map((r) => r.name)).not.toContain('Tetra (USA) (Hack) (Action Replay)')
    expect(refs('Tetra (World).gb').map((r) => r.name)).not.toContain('Tetra (World) (Beta) (Code Breaker)')
    expect(refs('Demo Land (USA).gb').map((r) => r.name)).not.toContain('Demo Land (USA) (Demo) (Game Genie)')
    expect(refs('Solo (USA).gb').map((r) => r.name)).not.toContain('Solo (USA) (Proto) (Action Replay)')
    expect(refs('Solo (USA).gb').map((r) => r.name)).not.toContain('Solo (Proto) (Action Replay)')
  })

  it('matches a Hack, Beta, Proto or Demo file to its own tagged list', () => {
    expect(refs('Tetra (USA) (Hack).nes')[0]).toMatchObject({ name: 'Tetra (USA) (Hack) (Action Replay)', exact: true })
    expect(refs('Solo (USA) (Proto).gb')[0]).toMatchObject({ name: 'Solo (USA) (Proto) (Action Replay)', exact: true })
    expect(refs('Demo Land (USA) (Demo).gb').map((r) => r.name)).toContain('Demo Land (USA) (Demo) (Game Genie)')
  })

  it('does not treat a different tag as the same copy', () => {
    expect(refs('Demo Land (USA).gb').map((r) => r.name)).toContain('Demo Land (USA) (Xploder)')
  })
})

describe('guessing', () => {
  it('returns nothing for a similar but different title', () => {
    expect(refs('Tetris (USA).nes')).toEqual([])
    expect(refs('Tet (USA).nes')).toEqual([])
  })

  it('returns nothing for an empty file name', () => {
    expect(matchCheatIndex(LIST, 'test', '', '')).toEqual([])
  })

  it('gives at most 8 lists', () => {
    const devices = ['Game Genie', 'GameShark', 'Action Replay', 'Pro Action Replay', 'Code Breaker', 'Xploder']
    const many = indexCheatList({
      folder: 'Test',
      commit: 'c',
      names: Array.from({ length: 12 }, (_, i) => `Many (USA) (${devices[i % devices.length]} v${i})`)
    })
    const found = matchCheatIndex(many, 'test', 'Many (USA).nes', 'Many')
    expect(found).toHaveLength(8)
    expect(found.every((r) => r.exact)).toBe(true)
  })
})

describe('the built-in index', () => {
  it('covers the consoles that have artwork and a cheat folder, and not nds or psp', () => {
    expect(hasCheatIndex('nes')).toBe(true)
    expect(hasCheatIndex('famicom')).toBe(true)
    expect(hasCheatIndex('snes')).toBe(true)
    expect(hasCheatIndex('psx')).toBe(true)
    expect(hasCheatIndex('nds')).toBe(false)
    expect(hasCheatIndex('psp')).toBe(false)
    expect(hasCheatIndex('arcade')).toBe(false)
    expect(hasCheatIndex('vectrex')).toBe(false)
    expect(Object.keys(indexJson).length).toBeGreaterThan(30)
  })

  it('finds real lists with their device and a URL on the pinned commit', async () => {
    const found = await findCheatLists('nes', 'Death Race (USA).nes', 'Death Race')
    const game = found.find((r) => r.name === 'Death Race (USA) (Game Genie)')
    expect(game).toMatchObject({ device: 'Game Genie', exact: true })
    expect(game!.url).toBe(
      `https://raw.githubusercontent.com/libretro/libretro-database/${COMMIT}/cht/Nintendo%20-%20Nintendo%20Entertainment%20System/Death%20Race%20(USA)%20(Game%20Genie).cht`
    )
  })

  it('returns nothing for a console without an index or an empty name', async () => {
    expect(await findCheatLists('nds', 'Anything (USA).nds', 'Anything')).toEqual([])
    expect(await findCheatLists('nes', '', '')).toEqual([])
  })

  it('matches 10,000 games in under 3 seconds', async () => {
    const snes = (await import('../data/cheats/Nintendo_-_Super_Nintendo_Entertainment_System.json')).default.names
    // Real list names, each as if it were a game on the card (with its own name as the title).
    const games = Array.from({ length: 10_000 }, (_, i) => {
      const base = splitDevice(snes[i % snes.length]!).base
      return { file: `${base}.sfc`, title: base }
    })
    await findCheatLists('snes', games[0]!.file, games[0]!.title) // loads the list, which is not part of matching
    const started = performance.now()
    let matched = 0
    for (const game of games) matched += (await findCheatLists('snes', game.file, game.title)).length
    const elapsed = performance.now() - started
    expect(matched).toBeGreaterThan(0)
    expect(elapsed).toBeLessThan(3000)
  })
})
