import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import {
  canInstall, checkGame, gameShown, gameStateText, installFileName, installPath, installPreviewText, splitGames,
  testerFormUrl, testerPreviewText, testerFields, INDIE_FOLDERS, type LibraryGame
} from '../src/core/indie-library'
import { parseIndex } from '../src/core/shared-library'
import { consoleInfo } from '../src/core/consoles'

/* Made-up entries. The hash is of a made-up text, not of any game. */
const sha = createHash('sha256').update('made-up game one').digest('hex')
const sha2 = createHash('sha256').update('made-up game two').digest('hex')

function entry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: sha.slice(0, 16),
    kind: 'game',
    title: 'Made Up Quest',
    console: 'gba',
    file: `files/${sha}.gba`,
    size: 4096,
    sha256: sha,
    maker: 'A Maker',
    licence: 'MIT',
    source: 'https://github.com/example-maker/made-up-quest',
    players: 1,
    state: 'tested',
    marks: { works: 2, problem: 0 },
    added: '2026-12-30',
    ...over
  }
}

describe('indie games: reading the index', () => {
  it('takes a well-formed tested game', () => {
    const game = checkGame(entry())
    expect(game).not.toBeNull()
    expect(game).toMatchObject({ title: 'Made Up Quest', console: 'gba', ext: '.gba', state: 'tested', works: 2, problem: 0 })
  })

  it.each([
    ['a licence that is not open', { licence: 'Proprietary' }],
    ['an unknown console', { console: 'psp' }],
    ['a console name where the folder should be', { console: 'Game Boy' }],
    ['a file not named by its hash', { file: `files/${sha2}.gba` }],
    ['an extension the console does not use', { file: `files/${sha}.nes` }],
    ['a source that is not a GitHub address', { source: 'http://example.org/game' }],
    ['a source with a path after the repository', { source: 'https://github.com/a/b/tree/main' }],
    ['zero players', { players: 0 }],
    ['a fraction of a player', { players: 1.5 }],
    ['an unknown state', { state: 'released' }],
    ['a size of zero', { size: 0 }],
    ['a size bigger than the console allows', { size: 64 * 1024 * 1024 }],
    ['a negative mark', { marks: { works: -1, problem: 0 } }],
    ['missing marks', { marks: undefined }],
    ['a date with no day', { added: '2026-12' }],
    ['an empty title', { title: '   ' }],
    ['a title over 200 letters', { title: 'x'.repeat(201) }],
    ['an id that is not the start of the hash', { id: sha2.slice(0, 16) }],
    ['a missing maker', { maker: '' }],
    ['the prototype name as folder', { console: 'constructor' }]
  ])('refuses %s', (_name, over) => {
    expect(checkGame(entry(over))).toBeNull()
  })

  it('leaves out and counts damaged games, and never shows them half-way', () => {
    const { games, refused } = splitGames([entry(), entry({ licence: 'Proprietary' }), { kind: 'film', title: 'x' }, { id: 'save' }])
    expect(games.map((g) => g.title)).toEqual(['Made Up Quest'])
    // One damaged game and one unknown kind are counted. A save (no kind) is not counted here.
    expect(refused).toBe(2)
  })

  it('keeps games and saves apart in the index reader, and does not count games as damaged saves', () => {
    const save = { id: sha2.slice(0, 16), console: 'gba', game: 'Save', emulator: '', progress: '', bytes: 10, sha256: sha2, save: sha2, date: '2026-12-30', path: `files/${sha2}.zip` }
    const parsed = parseIndex(JSON.stringify({ format: 1, items: [entry(), save, entry({ licence: 'Proprietary' })] }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.value.items.map((i) => i.game)).toEqual(['Save'])
    expect(parsed.value.skipped).toBe(0)
  })

  it('uses the same console folders the rules name', () => {
    for (const folder of Object.keys(INDIE_FOLDERS)) expect(consoleInfo(folder)).toBeDefined()
  })
})

describe('indie games: what is shown and what can be installed', () => {
  const base = checkGame(entry())!
  const waiting: LibraryGame = { ...base, state: 'waiting' }
  const gone: LibraryGame = { ...base, state: 'source-gone' }

  it('shows waiting games only with the tester setting on', () => {
    expect(gameShown(waiting, false)).toBe(false)
    expect(gameShown(waiting, true)).toBe(true)
    expect(gameShown(base, false)).toBe(true)
  })

  it('never offers a new install of a game whose source is gone', () => {
    expect(canInstall(gone, true)).toBe(false)
    expect(canInstall(gone, false)).toBe(false)
    expect(canInstall(base, false)).toBe(true)
    expect(canInstall(waiting, false)).toBe(false)
    expect(canInstall(waiting, true)).toBe(true)
  })

  it('says each state in plain words', () => {
    expect(gameStateText(waiting)).toMatch(/Waiting for testers/)
    expect(gameStateText(base)).toBe('Tested: 2 testers say it works.')
    expect(gameStateText({ ...base, works: 1 })).toBe('Tested: 1 tester says it works.')
    expect(gameStateText(gone)).toMatch(/Its source is gone.*copy already on your card stays/)
  })

  it('makes a plain file name, with no path characters', () => {
    expect(installFileName('Pac-Man: Deluxe / Sequel?', '.gba')).toBe('Pac-Man Deluxe Sequel.gba')
    expect(installFileName('../../etc/passwd', '.gba')).toBe('etc passwd.gba')
    expect(installFileName('Ok\\bad', '.gba')).not.toContain('\\')
    expect(installFileName('...', '.nes')).toBe('Game.nes')
    expect(installFileName('x'.repeat(300), '.gb').length).toBe(83)
  })

  it('builds the card path with "/" only', () => {
    const folder = consoleInfo('gba')!
    expect(installPath(base, folder)).toBe('gba/Made Up Quest.gba')
    expect(installPath(base, folder)).not.toContain('\\')
  })

  it('shows the preview with the folder, the name and the size', () => {
    const folder = consoleInfo('gba')!
    const text = installPreviewText(base, folder, installPath(base, folder))
    expect(text).toContain('"Made Up Quest"')
    expect(text).toContain('Game Boy Advance folder as Made Up Quest.gba')
    expect(text).toContain('4 KB')
    expect(text).toContain('History can undo it')
  })
})

describe('indie games: tell how it went', () => {
  const game = checkGame(entry())!

  it('fills in the game id, the result, the handheld and the system', () => {
    const fields = testerFields(game, 'problem', '1.0.0', 'Linux')
    expect(fields).toEqual({
      game_id: sha.slice(0, 16),
      result: 'There is a problem',
      handheld: 'not known to the app',
      system: 'RetroMaxxed 1.0.0 on Linux'
    })
  })

  it('shows the same text as the link carries', () => {
    const fields = testerFields(game, 'works', '1.0.0', 'Linux')
    expect(testerPreviewText(fields)).toBe(
      `Game: ${sha.slice(0, 16)}\nResult: It works\nHandheld: not known to the app\nSystem: RetroMaxxed 1.0.0 on Linux`
    )
  })

  it('opens the library form with the fields, and only that repository', () => {
    const url = testerFormUrl('owner/library', game, 'works', '1.0.0', 'Linux')
    expect(url.startsWith('https://github.com/owner/library/issues/new?template=tester-report.yml&')).toBe(true)
    expect(url).toContain(`game_id=${sha.slice(0, 16)}`)
    expect(url).toContain('result=It%20works')
    expect(url).not.toMatch(/\\|\/\.\.\//)
  })
})
