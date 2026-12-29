import { describe, expect, it } from 'vitest'
import { buildGuideView, indexEntries, resultsFor, systemFamilyOf } from '../src/core/compatibility'
import { entryProblems, fileProblems, NOT_TESTED, PROBABLY_THIS_GAME, resultText, type GuideEntry } from '../src/core/compatibility-format'
import type { Game } from '../src/core/types'

const GOOD: GuideEntry = {
  game: 'Test Racer',
  console: 'n64',
  rating: 'playable',
  emulator: 'Example emulator',
  core: 'example-core',
  settings: ['Lower resolution'],
  system: 'ArkOS 6.0',
  board: 'Example handheld',
  tester: 'Tester',
  date: '2026-03-14',
  source: 'Own test'
}

function game(consoleFolder: string, fileName: string, title = fileName.replace(/\.[^.]+$/, '')): Game {
  return { id: `${consoleFolder}/${fileName}`, consoleFolder, consoleName: consoleFolder.toUpperCase(), fileName, title, bytes: 1, hasSave: false }
}

describe('entry format check', () => {
  it('accepts a well-formed entry', () => {
    expect(entryProblems(GOOD, 'n64')).toEqual([])
  })

  it('names each broken field', () => {
    const cases: [Partial<Record<keyof GuideEntry, unknown>>, string][] = [
      [{ rating: 'great' }, '"rating" must be one of'],
      [{ date: '2026-02-30' }, '"date" must be a real date'],
      [{ date: '14/03/2026' }, '"date" must be a real date'],
      [{ game: '' }, '"game" must be text, not empty'],
      [{ board: undefined }, '"board" is missing'],
      [{ settings: 'Lower resolution' as unknown as string[] }, '"settings" must be a list'],
      [{ settings: [''] }, 'each "settings" item'],
      [{ console: 'nes' }, 'the file is for "n64"'],
      [{ console: 'not-a-console' }, '"console" must be a console folder we know'],
      [{ source: 'https://example.com/list' }, '"licence" is needed'],
      [{ game: 'x'.repeat(201) }, '"game" is longer than 200'],
      [{ extra: 'value' } as Partial<GuideEntry>, 'unknown field "extra"']
    ]
    for (const [change, expected] of cases) {
      const problems = entryProblems({ ...GOOD, ...change }, 'n64')
      expect(problems.join('\n'), JSON.stringify(change)).toContain(expected)
    }
  })

  it('accepts a public source with its licence', () => {
    expect(entryProblems({ ...GOOD, source: 'https://example.com/list', licence: 'CC-BY-4.0' }, 'n64')).toEqual([])
  })

  it('names the file and the entry in a file-level problem', () => {
    const problems = fileProblems('n64.json', [GOOD, { ...GOOD, rating: 'meh' }])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^data\/compatibility\/n64\.json, entry 2 \(Test Racer\): "rating"/)
  })

  it('refuses a file that is not a list', () => {
    expect(fileProblems('n64.json', GOOD)[0]).toMatch(/^data\/compatibility\/n64\.json: the file must hold a list/)
  })
})

describe('matching', () => {
  it('matches a game by name, whatever its file ending or region tag', () => {
    const index = indexEntries([GOOD])
    expect(resultsFor(index, game('n64', 'Test Racer (USA).z64'))).toEqual([GOOD])
    expect(resultsFor(index, game('n64', 'Test Racer (Europe).z64'))).toEqual([GOOD])
    expect(resultsFor(index, game('n64', 'Test Racer.n64'))).toEqual([GOOD])
  })

  it('does not match a game on another console', () => {
    expect(resultsFor(indexEntries([GOOD]), game('psp', 'Test Racer.iso'))).toEqual([])
  })

  it('shows every result, newest first, and never averages them', () => {
    const older = { ...GOOD, date: '2025-01-02', rating: 'poor' as const, tester: 'Ann' }
    const newer = { ...GOOD, date: '2026-05-06', rating: 'full-speed' as const, tester: 'Ben' }
    const view = buildGuideView([game('n64', 'Test Racer.z64')], indexEntries([older, newer]), 'unknown')
    const results = view.consoles[0]!.games[0]!.results
    expect(results.map((r) => r.date)).toEqual(['2026-05-06', '2025-01-02'])
    expect(results.map((r) => r.rating)).toEqual(['full-speed', 'poor'])
  })

  it('flags a result for another system than the card, and only when both are known', () => {
    const emuelec = { ...GOOD, system: 'EmuELEC 4.8' }
    const flagged = buildGuideView([game('n64', 'Test Racer.z64')], indexEntries([emuelec]), 'arkos-family')
    expect(flagged.consoles[0]!.games[0]!.results[0]!.otherSystem).toBe(true)
    const same = buildGuideView([game('n64', 'Test Racer.z64')], indexEntries([GOOD]), 'arkos-family')
    expect(same.consoles[0]!.games[0]!.results[0]!.otherSystem).toBe(false)
    const unknownCard = buildGuideView([game('n64', 'Test Racer.z64')], indexEntries([emuelec]), 'unknown')
    expect(unknownCard.consoles[0]!.games[0]!.results[0]!.otherSystem).toBe(false)
  })

  it('reads the system family from its name', () => {
    expect(systemFamilyOf('ArkOS 6.0')).toBe('arkos-family')
    expect(systemFamilyOf('dArkOS')).toBe('arkos-family')
    expect(systemFamilyOf('EmuELEC 4.8')).toBe('emuelec-family')
    expect(systemFamilyOf('Something else')).toBe('unknown')
  })
})

describe('the screen model', () => {
  it('marks an exact name as exact, and a similar name as similar, so only the similar one says probably', () => {
    const exact = buildGuideView([game('n64', 'Test Racer.z64')], indexEntries([GOOD]), 'unknown').consoles[0]!.games[0]!
    expect(exact.matched).toBe('exact')
    expect(exact.results[0]!.match).toBe('exact')
    const similar = buildGuideView([game('n64', 'Test Racer (USA).z64', 'Test Racer (USA)')], indexEntries([GOOD]), 'unknown').consoles[0]!.games[0]!
    expect(similar.matched).toBe('similar')
    expect(similar.results[0]!.match).toBe('similar')
    expect(PROBABLY_THIS_GAME).toBe('Probably this game')
  })

  it('keeps a game with one exact and one similar result marked exact, and labels only the similar result', () => {
    const similar = { ...GOOD, game: 'Test Racer (Europe)', date: '2025-01-01' }
    const view = buildGuideView([game('n64', 'Test Racer.z64')], indexEntries([GOOD, similar]), 'unknown')
    const g = view.consoles[0]!.games[0]!
    expect(g.matched).toBe('exact')
    expect(g.results.map((r) => r.match)).toEqual(['exact', 'similar'])
  })

  it('marks a game with a result by its name, and one without as not tested', () => {
    const view = buildGuideView(
      [game('n64', 'Test Racer.z64'), game('n64', 'Unknown Game.z64')],
      indexEntries([GOOD]),
      'arkos-family'
    )
    const games = view.consoles[0]!.games
    const racer = games.find((g) => g.title === 'Test Racer')!
    const unknown = games.find((g) => g.title === 'Unknown Game')!
    expect(racer.matched).toBe('exact')
    expect(racer.results[0]).toMatchObject({ ratingLabel: 'Playable', system: 'ArkOS 6.0', date: '2026-03-14', tester: 'Tester' })
    expect(unknown.matched).toBe('none')
    expect(unknown.results).toEqual([])
    expect(NOT_TESTED).toBe('Not tested yet')
  })

  it('counts games on the card even when the guide is empty', () => {
    const view = buildGuideView([game('n64', 'A.z64'), game('n64', 'B.z64'), game('psp', 'C.iso')], indexEntries([]), 'unknown')
    expect(view).toMatchObject({ gameCount: 3, withResults: 0, entryCount: 0 })
    expect(view.consoles.map((c) => c.games.length)).toEqual([2, 1])
  })

  it('does not change the games it reads', () => {
    const games = [game('n64', 'Test Racer.z64'), game('n64', 'Other.z64')]
    const before = JSON.stringify(games)
    buildGuideView(games, indexEntries([GOOD]), 'arkos-family')
    expect(JSON.stringify(games)).toBe(before)
  })

  it('stays quick with 10,000 games and 5,000 results', () => {
    const games: Game[] = []
    for (let i = 0; i < 10000; i++) games.push(game(i % 2 ? 'n64' : 'psp', `Game ${i} (USA).z64`))
    const entries: GuideEntry[] = []
    for (let i = 0; i < 5000; i++) entries.push({ ...GOOD, game: `Game ${i * 2 + 1}`, console: 'n64', date: '2026-01-01' })
    const started = Date.now()
    const view = buildGuideView(games, indexEntries(entries), 'arkos-family')
    const elapsed = Date.now() - started
    expect(view.gameCount).toBe(10000)
    expect(view.entryCount).toBe(5000)
    expect(view.withResults).toBeGreaterThan(0)
    expect(elapsed).toBeLessThan(15000)
  })
})

describe('the Add a result text', () => {
  const input = {
    game: '  Test Racer  ',
    console: 'n64',
    rating: 'poor' as const,
    emulator: 'Example emulator',
    core: 'example-core',
    settings: ['Lower resolution', '  ', 'Frameskip 1'],
    system: 'ArkOS 6.0',
    board: 'Example handheld',
    tester: '',
    date: '2026-03-14',
    note: 'Slow in the city.'
  }

  it('makes an entry that passes the check, with the trimmed values and a default tester', () => {
    const text = resultText(input)
    const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
    const entry = JSON.parse(json) as GuideEntry
    expect(entryProblems(entry, 'n64')).toEqual([])
    expect(entry).toMatchObject({ game: 'Test Racer', tester: 'Anonymous', settings: ['Lower resolution', 'Frameskip 1'], source: 'Own test', note: 'Slow in the city.' })
    expect(text).toContain('data/compatibility/n64.json')
  })

  it('holds only the game tested: no card name, no paths, no other games', () => {
    const text = resultText(input)
    expect(text).not.toMatch(/EASYROMS|\/home\/|\/Users\/|C:\\|\/Volumes\//)
    expect(text).not.toContain('Other')
  })
})

describe('edge cases', () => {
  it('accepts an emulator without a core, such as PPSSPP on its own', () => {
    expect(entryProblems({ ...GOOD, core: '' })).toEqual([])
    expect(entryProblems({ ...GOOD, core: undefined })).toContain('"core" is missing')
  })

  it('does not match two games whose names have nothing to compare', () => {
    const index = indexEntries([{ ...GOOD, game: '???' }])
    expect(resultsFor(index, game('n64', '!!!.z64'))).toEqual([])
  })
})
