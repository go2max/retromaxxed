import { describe, expect, it } from 'vitest'
import { MISSING, VALUE_OF, matchGame, optionCounts, type GameFacts } from '../src/core/game-filter'
import { STYLES, isStyle, styleNamed, stylesOf } from '../src/core/game-styles'

const NOW = 1_800_000_000

function game(id: string, genre: string | null, title = id.split('/').pop()!.replace(/\.[^.]+$/, '')): GameFacts {
  return {
    id,
    title,
    fileName: id.split('/').pop()!,
    consoleFolder: id.split('/')[0]!,
    bytes: 1024,
    hasSave: false,
    ext: 'zip',
    regions: [],
    tags: VALUE_OF([]),
    entry: VALUE_OF(true),
    genre: genre === null ? MISSING : VALUE_OF(genre),
    developer: MISSING,
    publisher: MISSING,
    description: MISSING,
    year: MISSING,
    players: MISSING,
    rating: MISSING,
    playCount: MISSING,
    lastPlayed: MISSING,
    picture: MISSING,
    favourite: MISSING,
    hidden: MISSING,
    innerTitle: MISSING,
    innerCode: MISSING,
    innerMaker: MISSING,
    innerRegion: MISSING
  }
}

describe('genre texts from real cards are read as styles', () => {
  // Each line is a genre text as found in the owner's game lists (English and Portuguese, from ES-DE and ArkOS).
  const cases: [string, string[]][] = [
    ['Jogos de RPG', ['RPG']],
    ['Role-playing (RPG)', ['RPG']],
    ['ROLE PLAYING GAMES', ['RPG']],
    ['Jogos de RPG-Ação', ['Action', 'Action RPG', 'RPG']],
    ['Jogos de RPG-Estratégia', ['RPG', 'Strategy']],
    ['Ação', ['Action']],
    ['Plataforma-Plataforma / Corre e Pula', ['Platform']],
    ["Shoot'em Up / Vertical-Shoot'em Up", ['Shooter']],
    ['Tiro-Tiro / Estilo Space Invader', ['Shooter']],
    ['Luta-Luta / 2.5D', ['Fighting']],
    ['Briga de rua', ["Beat 'em up"]],
    ['Corrida, Pilotagem', ['Racing']],
    ['RACE, DRIVING', ['Racing']],
    ['Esporte-Esporte / Futebol', ['Sports']],
    ['Esporte-Esporte / Luta Livre', ['Sports']],
    ['Luta-Esporte-Esporte / Boxe', ['Fighting', 'Sports']],
    ['Quebra-cabeças-Quebra-cabeças / Queda', ['Puzzle']],
    ['Cassino / Caça-níqueis-Cassino', ['Board and cards']],
    ['Pesca-Caça e Pesca', ['Hunting and fishing']],
    ['Jogo de tabuleiro Asiático-Mahjong', ['Board and cards']],
    ['Music / Dancing', ['Music']],
    ['Educacional', ['Quiz and learning']],
    ['Plateform / Run Jump', ['Platform']],
    ['Variados', []],
    ['N/A', []]
  ]
  for (const [text, want] of cases) {
    it(`${text} -> ${want.join(', ') || 'no style'}`, () => {
      expect(stylesOf(text)).toEqual(want)
    })
  }

  it('gives styles in the fixed order and only from the fixed list', () => {
    const got = stylesOf('Sports-Platform-Adventure')
    expect(got).toEqual(['Adventure', 'Platform', 'Sports'])
    for (const s of got) expect(STYLES).toContain(s)
  })

  it('needs whole words: a title-like text is not read into a style by accident', () => {
    expect(stylesOf('Racer X')).toEqual([])
    expect(stylesOf('Simcity')).toEqual([])
  })
})

describe('what people type', () => {
  it('names a style from its name or a common word for it', () => {
    expect(styleNamed('rpg')).toBe('RPG')
    expect(styleNamed('Action RPG')).toBe('Action RPG')
    expect(styleNamed('arpg')).toBe('Action RPG')
    expect(styleNamed('platformer')).toBe('Platform')
    expect(styleNamed("beat 'em up")).toBe("Beat 'em up")
    expect(styleNamed('zelda')).toBeNull()
    expect(styleNamed('')).toBeNull()
    expect(isStyle('board AND cards')).toBe('Board and cards')
    expect(isStyle('Jogos de RPG')).toBeNull()
  })
})

describe('the Style filter and the search', () => {
  const games = [
    game('snes/Secret of Mana (USA).zip', 'Jogos de RPG-Ação'),
    game('gba/Golden Sun (USA, Europe).zip', 'Role-playing (RPG)'),
    game('gb/Final Fantasy Legend.zip', 'ROLE PLAYING GAMES'),
    game('snes/Super Mario World (USA).zip', 'Plataforma'),
    game('snes/Rock n Roll Racing.zip', 'Corrida, Pilotagem'),
    game('psx/Unknown Game.zip', null)
  ]
  const ids = (spec: Parameters<typeof matchGame>[1]) => games.filter((g) => matchGame(g, spec, NOW)).map((g) => g.title)

  it('offers one RPG choice for all three spellings, with the count', () => {
    const r = optionCounts(games, 'genre')
    expect(r.options).toContainEqual({ value: 'RPG', count: 3 })
    expect(r.options).toContainEqual({ value: 'Action RPG', count: 1 })
    expect(r.options.map((o) => o.value)).not.toContain('Jogos de RPG')
  })

  it('the RPG choice finds every spelling; Action RPG finds only the action one', () => {
    expect(ids({ genres: ['RPG'] })).toEqual(['Secret of Mana (USA)', 'Golden Sun (USA, Europe)', 'Final Fantasy Legend'])
    expect(ids({ genres: ['Action RPG'] })).toEqual(['Secret of Mana (USA)'])
  })

  it('a saved filter with an old exact genre text still works', () => {
    expect(ids({ genres: ['Plataforma'] })).toEqual(['Super Mario World (USA)'])
  })

  it('typing a style finds games of that style, as well as names that contain the word', () => {
    expect(ids({ text: 'rpg' })).toEqual(['Secret of Mana (USA)', 'Golden Sun (USA, Europe)', 'Final Fantasy Legend'])
    expect(ids({ text: 'racing' })).toEqual(['Rock n Roll Racing'])
    expect(ids({ text: 'platformer' })).toEqual(['Super Mario World (USA)'])
    expect(ids({ text: 'mana' })).toEqual(['Secret of Mana (USA)'])
  })

  it('with details on, a style word inside a longer search counts as a detail', () => {
    expect(ids({ text: 'action mana', textDetails: true })).toEqual(['Secret of Mana (USA)'])
  })

  it('a game with no genre is never given a style', () => {
    expect(ids({ genres: ['RPG', 'Platform', 'Racing'] })).not.toContain('Unknown Game')
  })
})
