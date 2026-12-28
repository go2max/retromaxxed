import { describe, expect, it } from 'vitest'
import { describeFilters, matchesText, normaliseText, searchGames } from '../src/core/search'
import type { Game } from '../src/core/types'

function game(consoleFolder: string, fileName: string, title = fileName.replace(/\.[^.]+$/, ''), hasSave = false): Game {
  const names: Record<string, string> = { gba: 'Game Boy Advance', nes: 'Nintendo (NES)', psx: 'PlayStation', genesis: 'Sega Genesis' }
  return {
    id: `${consoleFolder}/${fileName}`,
    consoleFolder,
    consoleName: names[consoleFolder] ?? consoleFolder,
    fileName,
    title,
    bytes: 1,
    hasSave
  }
}

const LIBRARY: Game[] = [
  game('gba', 'Pokemon Red (USA).zip'),
  game('gba', 'Pokemon Emerald (USA).zip'),
  game('nes', 'Pokemon Red.nes'),
  game('nes', 'Super Mario Bros.zip', 'Super Mario Bros'),
  game('nes', 'Zelda.zip', 'The Legend of Zelda'),
  game('psx', 'Crash Bandicoot (USA).cue', 'Crash Bandicoot'),
  game('genesis', 'Sonic.zip', 'Sonic the Hedgehog')
]

describe('normaliseText', () => {
  it('lower-cases, strips accents, turns punctuation into spaces and collapses spaces', () => {
    expect(normaliseText('  Pokémon:   Red!  ')).toBe('pokemon red')
    expect(normaliseText('Café-Crème & Co.')).toBe('cafe creme co')
    expect(normaliseText('Ünïcödé')).toBe('unicode')
  })
})

describe('searchGames', () => {
  it('matches every typed word, in any order, against the title or the file name', () => {
    const result = searchGames(LIBRARY, { text: 'red pokemon', consoles: [] })
    expect(result.total).toBe(2)
    expect(result.sections.flatMap((s) => s.games.map((g) => g.fileName)).sort()).toEqual([
      'Pokemon Red (USA).zip',
      'Pokemon Red.nes'
    ])
  })

  it('finds a word that is only in the file name', () => {
    // Pokemon Red (USA), Pokemon Emerald (USA) and Crash Bandicoot (USA).cue all have USA in the file name.
    expect(searchGames(LIBRARY, { text: 'usa', consoles: [] }).total).toBe(3)
  })

  it('ignores accents and punctuation in the query', () => {
    expect(searchGames(LIBRARY, { text: 'POKÉMON!' , consoles: [] }).total).toBe(3)
  })

  it('does not match the file extension', () => {
    expect(searchGames(LIBRARY, { text: 'zip', consoles: [] }).total).toBe(0)
  })

  it('matches everything when the text is empty', () => {
    const result = searchGames(LIBRARY, { text: '   ', consoles: [] })
    expect(result.total).toBe(LIBRARY.length)
  })

  it('makes one section per console with matches, most matches first, then by name', () => {
    const result = searchGames(LIBRARY, { text: '', consoles: [] })
    expect(result.sections.map((s) => [s.folder, s.games.length])).toEqual([
      ['nes', 3],
      ['gba', 2],
      ['psx', 1],
      ['genesis', 1]
    ])
  })

  it('leaves out consoles with no matches', () => {
    const result = searchGames(LIBRARY, { text: 'sonic', consoles: [] })
    expect(result.sections.map((s) => s.folder)).toEqual(['genesis'])
  })

  it('filters by console, and counts ignore the console filter', () => {
    const result = searchGames(LIBRARY, { text: 'pokemon', consoles: ['nes'] })
    expect(result.sections.map((s) => s.folder)).toEqual(['nes'])
    expect(result.total).toBe(1)
    const counts = Object.fromEntries(result.countsByConsole.map((c) => [c.folder, c.games]))
    expect(counts).toEqual({ gba: 2, nes: 1, psx: 0, genesis: 0 })
  })

  it('puts exact and prefix title matches first, then titles in natural order', () => {
    const games = [
      game('nes', 'Game 10.zip', 'Game 10'),
      game('nes', 'Game 2.zip', 'Game 2'),
      game('nes', 'Game.zip', 'Game'),
      game('nes', 'Big Game.zip', 'Big Game'),
      game('nes', 'Game Over.zip', 'Game Over')
    ]
    const titles = searchGames(games, { text: 'game', consoles: [] }).sections[0]!.games.map((g) => g.title)
    expect(titles).toEqual(['Game', 'Game 2', 'Game 10', 'Game Over', 'Big Game'])
  })

  it('reports the saved flag through the game objects untouched', () => {
    const games = [game('gba', 'Saved.zip', 'Saved', true)]
    const result = searchGames(games, { text: 'saved', consoles: [] })
    expect(result.sections[0]!.games[0]!.hasSave).toBe(true)
  })

  it('searches 10,000 games quickly while typing (best of three runs)', () => {
    const big: Game[] = Array.from({ length: 10_000 }, (_, i) =>
      game(i % 2 ? 'nes' : 'gba', `Title ${i} (USA).zip`, `Title ${i} Édition`)
    )
    searchGames(big, { text: 'title', consoles: [] })
    const times: number[] = []
    for (let run = 0; run < 3; run++) {
      const start = performance.now()
      const result = searchGames(big, { text: 'edition 42', consoles: [] })
      times.push(performance.now() - start)
      expect(result.total).toBeGreaterThan(0)
    }
    // Generous: the best run is normally a few milliseconds. A slow machine still passes.
    expect(Math.min(...times)).toBeLessThan(1000)
  })
})

describe('matchesText', () => {
  it('matches every word across any of the fields, ignoring accents and capitals', () => {
    expect(matchesText(['Scan artwork', 'Finds box art'], 'ART box')).toBe(true)
    expect(matchesText(['Scan artwork', 'Finds box art'], 'art nothing')).toBe(false)
    expect(matchesText(['Éditeur'], 'EDITEUR')).toBe(true)
  })

  it('matches everything for empty text', () => {
    expect(matchesText(['anything'], '   ')).toBe(true)
  })
})

describe('describeFilters', () => {
  it('names the typed text and the consoles', () => {
    expect(describeFilters('zelda', [])).toBe('“zelda”')
    expect(describeFilters('', ['PlayStation'])).toBe('on PlayStation')
    expect(describeFilters(' zelda ', ['PlayStation', 'Game Boy', 'NES'])).toBe('“zelda” on PlayStation, Game Boy and NES')
    expect(describeFilters('', [])).toBe('')
  })
})
