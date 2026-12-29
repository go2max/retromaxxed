import { describe, expect, it } from 'vitest'
import { matchGames, searchGames } from '../src/core/search'
import type { Game } from '../src/core/types'

const games: Game[] = [
  { id: 'gba/Zelda.gba', consoleFolder: 'gba', consoleName: 'GBA', fileName: 'Zelda.gba', title: 'The Legend of Zelda', bytes: 1, hasSave: false },
  { id: 'gba/Mario.gba', consoleFolder: 'gba', consoleName: 'GBA', fileName: 'Mario.gba', title: 'Mario Advance', bytes: 1, hasSave: false },
  { id: 'snes/Zelda.sfc', consoleFolder: 'snes', consoleName: 'SNES', fileName: 'Zelda.sfc', title: 'Zelda Link', bytes: 1, hasSave: true },
  { id: 'snes/Other.sfc', consoleFolder: 'snes', consoleName: 'SNES', fileName: 'Other.sfc', title: 'Other', bytes: 1, hasSave: false }
]

describe('matchGames', () => {
  it.each(['', 'zelda', 'zelda mario', 'nothing here'])('gives the same ids and counts as searchGames for "%s"', (text) => {
    const full = searchGames(games, { text, consoles: [] })
    const quick = matchGames(games, { text })
    expect([...quick.ids].sort()).toEqual(full.sections.flatMap((s) => s.games.map((g) => g.id)).sort())
    expect(quick.countsByConsole).toEqual(full.countsByConsole)
  })

  it('respects the allowed set, as searchGames does', () => {
    const allowed = new Set(['snes/Zelda.sfc'])
    const full = searchGames(games, { text: 'zelda', consoles: [], allowed })
    const quick = matchGames(games, { text: 'zelda', allowed })
    expect([...quick.ids]).toEqual(full.sections.flatMap((s) => s.games.map((g) => g.id)))
    expect(quick.countsByConsole).toEqual(full.countsByConsole)
  })
})
