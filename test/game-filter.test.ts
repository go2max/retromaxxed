import { describe, expect, it } from 'vitest'
import {
  MISSING,
  UNKNOWN,
  VALUE_OF,
  cleanSpec,
  criteriaOf,
  loosenHint,
  matchIds,
  optionCounts,
  readCount,
  readFlag,
  readPlayers,
  readRating,
  readText,
  readYear,
  sizeWords,
  withoutCriterion,
  type FilterSpec,
  type GameFacts,
  type Known
} from '../src/core/game-filter'

const NOW = 1_800_000_000 // a fixed "today", in seconds
const DAY = 86400

/** A game with every detail missing, so each test sets only what it needs. */
function game(id: string, over: Partial<GameFacts> = {}): GameFacts {
  return {
    id,
    title: id.split('/').pop()!.replace(/\.[^.]+$/, ''),
    fileName: id.split('/').pop()!,
    consoleFolder: id.split('/')[0]!,
    bytes: 1024,
    hasSave: false,
    ext: 'zip',
    regions: [],
    tags: VALUE_OF([]),
    entry: VALUE_OF(true),
    genre: MISSING,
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
    innerTitle: UNKNOWN,
    innerCode: UNKNOWN,
    innerMaker: UNKNOWN,
    innerRegion: UNKNOWN,
    ...over
  }
}

const v = <T>(value: T): Known<T> => VALUE_OF(value)

const games: GameFacts[] = [
  game('snes/Super Mario World (USA).sfc', { consoleFolder: 'snes', ext: 'sfc', regions: ['USA'], genre: v('Platform'), year: v(1990), players: v(2), rating: v(5), hasSave: true, picture: v(true), description: v('A plumber jumps.'), developer: v('Nintendo'), publisher: v('Nintendo'), tags: v([{ id: 'favourite', name: 'Favourite' }]), lastPlayed: v(NOW - 2 * DAY), playCount: v(4), bytes: 512 * 1024 }),
  game('snes/Tetris (Europe).sfc', { consoleFolder: 'snes', ext: 'sfc', regions: ['Europe'], genre: v('Puzzle'), year: v(1995), players: v(1), rating: v(0), bytes: 2 * 1024 * 1024 }),
  game('gb/Tetris (Japan).gb', { consoleFolder: 'gb', ext: 'gb', regions: ['Japan'], genre: v('Puzzle'), year: v(1989), players: v(2), rating: v(1), lastPlayed: v(NOW - 400 * DAY), playCount: v(0), bytes: 64 * 1024 }),
  game('gb/Pokémon Red.gb', { consoleFolder: 'gb', ext: 'gb', genre: v('Role-Playing'), developer: v('Game Freak'), year: v(1996), players: v(1), description: v('Catch them all.'), bytes: 1024 * 1024 }),
  game('gb/Tom &amp; Jerry.gb', { consoleFolder: 'gb', ext: 'gb', publisher: v('Tom & Jerry Inc'), year: UNKNOWN, rating: UNKNOWN, lastPlayed: UNKNOWN, playCount: UNKNOWN, bytes: 100 })
]
const ids = (spec: FilterSpec) => matchIds(games, spec, NOW)

describe('cleanSpec: checks the filter from the window', () => {
  it('accepts an empty filter and drops empty lists', () => {
    const r = cleanSpec({ consoles: [], genres: [] })
    expect(r.ok && r.spec).toEqual({})
  })

  it('refuses a key it does not know', () => {
    expect(cleanSpec({ path: '/etc/passwd' }).ok).toBe(false)
  })

  it('refuses a range whose first end is after the last', () => {
    expect(cleanSpec({ yearFrom: 2000, yearTo: 1990 }).ok).toBe(false)
    expect(cleanSpec({ sizeMin: 10, sizeMax: 5 }).ok).toBe(false)
  })

  it('refuses a field in both has and lacks', () => {
    expect(cleanSpec({ has: ['save'], lacks: ['save'] }).ok).toBe(false)
  })

  it('refuses ratings and players outside their scales', () => {
    expect(cleanSpec({ ratingAtLeast: 5.5 }).ok).toBe(false)
    expect(cleanSpec({ ratingAtLeast: -1 }).ok).toBe(false)
    expect(cleanSpec({ playersAtLeast: 0 }).ok).toBe(false)
    expect(cleanSpec({ playersAtLeast: 100 }).ok).toBe(false)
  })

  it('refuses a tag id with odd characters, and a console folder with a slash', () => {
    expect(cleanSpec({ tags: ['../x'] }).ok).toBe(false)
    expect(cleanSpec({ consoles: ['snes/hacks'] }).ok).toBe(false)
  })

  it('refuses text with control characters or that is too long', () => {
    expect(cleanSpec({ text: 'a\u0000b' }).ok).toBe(false)
    expect(cleanSpec({ text: 'x'.repeat(101) }).ok).toBe(false)
  })
})

describe('each filter alone', () => {
  it('consoles: one or several, OR inside', () => {
    expect(ids({ consoles: ['gb'] })).toHaveLength(3)
    expect(ids({ consoles: ['gb', 'snes'] })).toHaveLength(5)
  })

  it('own tags', () => {
    expect(ids({ tags: ['favourite'] })).toEqual([games[0]!.id])
    expect(ids({ tags: ['other'] })).toEqual([])
  })

  it('regions from the file name', () => {
    expect(ids({ regions: ['Japan'] })).toEqual([games[2]!.id])
    expect(ids({ regions: ['usa'] })).toEqual([games[0]!.id])
  })

  it('file type', () => {
    expect(ids({ fileTypes: ['sfc'] })).toHaveLength(2)
  })

  it('genre, ignoring capitals and accents', () => {
    expect(ids({ genres: ['puzzle'] })).toEqual([games[1]!.id, games[2]!.id])
    expect(ids({ genres: ['Role Playing'] })).toEqual([games[3]!.id])
    expect(ids({ genres: ['role-playing'] })).toEqual([games[3]!.id])
  })

  it('developer and publisher', () => {
    expect(ids({ developers: ['Game Freak'] })).toEqual([games[3]!.id])
    expect(ids({ publishers: ['Nintendo'] })).toEqual([games[0]!.id])
  })

  it('year from-to includes both ends', () => {
    expect(ids({ yearFrom: 1995, yearTo: 1995 })).toEqual([games[1]!.id])
    expect(ids({ yearFrom: 1989, yearTo: 1990 })).toEqual([games[0]!.id, games[2]!.id])
    expect(ids({ yearFrom: 1996 })).toEqual([games[3]!.id])
    expect(ids({ yearTo: 1989 })).toEqual([games[2]!.id])
  })

  it('players at least', () => {
    expect(ids({ playersAtLeast: 2 })).toEqual([games[0]!.id, games[2]!.id])
  })

  it('rating at least, on the 0 to 5 scale: 0 and 5 are both real values', () => {
    expect(ids({ ratingAtLeast: 0 })).toEqual([games[0]!.id, games[1]!.id, games[2]!.id])
    expect(ids({ ratingAtLeast: 5 })).toEqual([games[0]!.id])
    expect(ids({ ratingAtLeast: 2.5 })).toEqual([games[0]!.id])
    expect(ids({ ratingAtLeast: 0.5 })).toEqual([games[0]!.id, games[2]!.id])
  })

  it('played: never, in the last N days, longer ago', () => {
    expect(ids({ played: { mode: 'never' } })).toEqual([games[1]!.id, games[3]!.id])
    expect(ids({ played: { mode: 'recent', days: 30 } })).toEqual([games[0]!.id])
    expect(ids({ played: { mode: 'older', days: 30 } })).toEqual([games[2]!.id])
  })

  it('size from-to in bytes, inclusive', () => {
    expect(ids({ sizeMin: 1024 * 1024, sizeMax: 2 * 1024 * 1024 })).toEqual([games[1]!.id, games[3]!.id])
    expect(ids({ sizeMax: 100 })).toEqual([games[4]!.id])
  })

  it('favourite and hidden', () => {
    const fav = [game('snes/A.sfc', { favourite: v(true) }), game('snes/B.sfc', { favourite: v(false) }), game('snes/C.sfc')]
    expect(matchIds(fav, { favourite: true }, NOW)).toEqual(['snes/A.sfc'])
    expect(matchIds(fav, { favourite: false }, NOW)).toEqual(['snes/B.sfc'])
  })

  it('has and lacks: save, picture, description, entry', () => {
    expect(ids({ has: ['save'] })).toEqual([games[0]!.id])
    expect(ids({ lacks: ['save'] })).toHaveLength(4)
    expect(ids({ has: ['picture', 'description'] })).toEqual([games[0]!.id])
    expect(ids({ has: ['entry'] })).toHaveLength(5)
  })

  it('text: names only by default, names and details when asked', () => {
    expect(ids({ text: 'jumps' })).toEqual([])
    expect(ids({ text: 'jumps', textDetails: true })).toEqual([games[0]!.id])
    expect(ids({ text: 'nintendo', textDetails: true })).toEqual([games[0]!.id])
    expect(ids({ text: 'nintendo' })).toEqual([])
    expect(ids({ text: 'tetris puzzle', textDetails: true })).toEqual([games[1]!.id, games[2]!.id])
    expect(ids({ text: 'tetris puzzle' })).toEqual([])
  })

  it('UTF-8 and capitals: "pokemon" finds "Pokémon", and "&amp;" text is found by its words', () => {
    expect(ids({ text: 'POKEMON' })).toEqual([games[3]!.id])
    expect(ids({ text: 'jerry' })).toEqual([games[4]!.id])
  })
})

describe('filters together', () => {
  it('different filters narrow: AND', () => {
    expect(ids({ consoles: ['gb'], genres: ['Puzzle'] })).toEqual([games[2]!.id])
    expect(ids({ consoles: ['gb'], genres: ['Puzzle'], yearFrom: 1990 })).toEqual([])
  })

  it('several values in one filter widen: OR', () => {
    expect(ids({ genres: ['Puzzle', 'Platform'] })).toHaveLength(3)
  })

  it('has and lacks in the same spec stay separate', () => {
    expect(ids({ has: ['entry'], lacks: ['picture'] })).toHaveLength(4)
  })
})

describe('missing and unknown values', () => {
  it('a missing year never matches a range, and never counts as 0', () => {
    // The fifth game's year is unknown (it can't be read), so it is not in any range and not "lacking" either.
    expect(ids({ yearTo: 2100 })).toEqual([games[0]!.id, games[1]!.id, games[2]!.id, games[3]!.id])
    expect(ids({ lacks: ['year'] })).toEqual([])
  })

  it('"lacks a year" matches a missing year, but not an unknown one', () => {
    const missingYear = game('snes/NoYear.sfc', { year: MISSING })
    const oddYear = game('snes/OddYear.sfc', { year: UNKNOWN })
    expect(matchIds([missingYear, oddYear], { lacks: ['year'] }, NOW)).toEqual(['snes/NoYear.sfc'])
    expect(matchIds([missingYear, oddYear], { yearFrom: 1900 }, NOW)).toEqual([])
  })

  it('an unreadable list is unknown for "has" and "lacks" alike', () => {
    const g = game('snes/Broken.sfc', { genre: UNKNOWN, entry: UNKNOWN, description: UNKNOWN })
    expect(matchIds([g], { lacks: ['genre'] }, NOW)).toEqual([])
    expect(matchIds([g], { has: ['genre'] }, NOW)).toEqual([])
    expect(matchIds([g], { lacks: ['entry'] }, NOW)).toEqual([])
    expect(matchIds([g], { genres: ['anything'] }, NOW)).toEqual([])
  })

  it('a game with unknown played data is not "never played"', () => {
    const g = game('snes/Unknown.sfc', { lastPlayed: UNKNOWN, playCount: UNKNOWN })
    expect(matchIds([g], { played: { mode: 'never' } }, NOW)).toEqual([])
  })

  it('an unreadable own-tag file makes tag filters unknown, not empty', () => {
    const g = game('snes/Tags.sfc', { tags: UNKNOWN })
    expect(matchIds([g], { tags: ['x'] }, NOW)).toEqual([])
  })
})

describe('reading single values from the list', () => {
  it('years: plain, full date, and odd values', () => {
    expect(readYear('1995')).toEqual(VALUE_OF(1995))
    expect(readYear('19950101T000000')).toEqual(VALUE_OF(1995))
    expect(readYear('1995-01-01')).toEqual(VALUE_OF(1995))
    expect(readYear('199X')).toEqual(UNKNOWN)
    expect(readYear('1949')).toEqual(UNKNOWN)
    expect(readYear('2101')).toEqual(UNKNOWN)
    expect(readYear('')).toEqual(MISSING)
    expect(readYear('   ')).toEqual(MISSING)
  })

  it('ratings from 0 to 1, shown as 0 to 5 stars', () => {
    expect(readRating('0')).toEqual(VALUE_OF(0))
    expect(readRating('1')).toEqual(VALUE_OF(5))
    expect(readRating('0.7')).toEqual(VALUE_OF(3.5))
    expect(readRating('1.2')).toEqual(UNKNOWN)
    expect(readRating('-0.1')).toEqual(UNKNOWN)
    expect(readRating('lots')).toEqual(UNKNOWN)
    expect(readRating('')).toEqual(MISSING)
  })

  it('players, counts, flags, text', () => {
    expect(readPlayers('4')).toEqual(VALUE_OF(4))
    expect(readPlayers('0')).toEqual(UNKNOWN)
    expect(readPlayers('100')).toEqual(UNKNOWN)
    expect(readCount('0')).toEqual(VALUE_OF(0))
    expect(readCount('-1')).toEqual(UNKNOWN)
    expect(readFlag('true')).toEqual(VALUE_OF(true))
    expect(readFlag('maybe')).toEqual(UNKNOWN)
    expect(readText('  ')).toEqual(MISSING)
    expect(readText(' Nintendo ')).toEqual(VALUE_OF('Nintendo'))
  })
})

describe('naming the filters and the "no matches" hint', () => {
  it('chips read in plain words', () => {
    const labels = criteriaOf({ genres: ['Puzzle'], yearFrom: 1995, yearTo: 1999, playersAtLeast: 2 }).map((c) => c.label)
    expect(labels).toEqual(['Genre: Puzzle', 'Year: 1995 to 1999', 'Players: 2 or more'])
  })

  it('names the one filter whose removal finds the most games', () => {
    const spec: FilterSpec = { genres: ['Puzzle'], yearFrom: 1996, yearTo: 1999 }
    expect(ids(spec)).toEqual([])
    const hint = loosenHint(games, spec, NOW)
    expect(hint.key).toBe('year')
    expect(hint.label).toBe('Year: 1996 to 1999')
    expect(hint.count).toBe(2)
  })

  it('removing one criterion keeps the others', () => {
    expect(withoutCriterion({ genres: ['a'], yearTo: 1990 }, 'year')).toEqual({ genres: ['a'] })
    expect(withoutCriterion({ has: ['save', 'picture'] }, 'has:save')).toEqual({ has: ['picture'] })
  })

  it('names the text filter when removing it finds everything', () => {
    const hint = loosenHint(games, { text: 'zzz' }, NOW)
    expect(hint.key).toBe('text')
    expect(hint.count).toBe(games.length)
  })

  it('says null when no single removal finds anything', () => {
    expect(loosenHint(games, { text: 'zzz', genres: ['Nope'] }, NOW).key).toBeNull()
  })

  it('sizes in plain words', () => {
    expect(sizeWords(0)).toBe('0 bytes')
    expect(sizeWords(512 * 1024)).toBe('512 KB')
    expect(sizeWords(1.5 * 1024 * 1024)).toBe('1.5 MB')
    expect(sizeWords(12 * 1024 ** 3)).toBe('12 GB')
  })
})

describe('option lists come from the card, with counts', () => {
  it('counts each value once per game, most common first, and joins spellings that match', () => {
    const r = optionCounts(games, 'genre')
    expect(r.options[0]).toEqual({ value: 'Puzzle', count: 2 })
    expect(r.total).toBe(3)
    const dup = optionCounts([game('snes/A.sfc', { developer: v('Nintendo') }), game('snes/B.sfc', { developer: v('nintendo') })], 'developer')
    expect(dup.options).toHaveLength(1)
    expect(dup.options[0]!.count).toBe(2)
  })
})

describe('speed', () => {
  it('answers 10,000 games in under 300 ms once read', () => {
    const big: GameFacts[] = []
    for (let i = 0; i < 10_000; i++) {
      big.push(
        game(`snes/Game ${i} (USA).sfc`, {
          genre: v(i % 3 === 0 ? 'Puzzle' : 'Action'),
          year: v(1985 + (i % 30)),
          players: v(1 + (i % 4)),
          rating: v((i % 11) / 10),
          description: v(`A long description for game number ${i}. `.repeat(20)),
          lastPlayed: i % 5 === 0 ? MISSING : v(NOW - (i % 400) * DAY),
          playCount: v(i % 7),
          regions: ['USA']
        })
      )
    }
    const spec: FilterSpec = { genres: ['Puzzle'], yearFrom: 1990, yearTo: 2000, playersAtLeast: 2, text: 'game', textDetails: true, played: { mode: 'recent', days: 200 } }
    matchIds(big, spec, NOW) // warm up
    const start = performance.now()
    const found = matchIds(big, spec, NOW)
    const took = performance.now() - start
    expect(found.length).toBeGreaterThan(0)
    expect(took).toBeLessThan(300)
  })
})

describe('play count and the window hook', () => {
  it('play count at least: a missing count is not a match', () => {
    expect(ids({ playCountAtLeast: 4 })).toEqual([games[0]!.id])
    expect(ids({ playCountAtLeast: 1 })).toEqual([games[0]!.id])
  })

  it('cleanSpec refuses zero and non-whole play counts', () => {
    expect(cleanSpec({ playCountAtLeast: 0 }).ok).toBe(false)
    expect(cleanSpec({ playCountAtLeast: 1.5 }).ok).toBe(false)
  })

  it('search can be limited to the ids the filters let through', async () => {
    const { searchGames } = await import('../src/core/search')
    const found = searchGames(
      games.map((g) => ({ id: g.id, title: g.title, fileName: g.fileName, consoleFolder: g.consoleFolder, consoleName: g.consoleFolder, bytes: 1, hasSave: false })),
      { text: '', consoles: [], allowed: new Set([games[0]!.id]) }
    )
    expect(found.total).toBe(1)
  })
})
