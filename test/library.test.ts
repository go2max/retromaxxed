import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readLibrary } from '../src/core/library'
import { makeSampleCard } from '../src/core/sample'
import { scanGames } from '../src/core/scan'
import type { Drive, Game } from '../src/core/types'

let root: string
let card: Drive
let easy: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-library-'))
  card = await makeSampleCard(join(root, 'card'))
  easy = join(root, 'card', 'EASYROMS')
})

afterEach(() => rm(root, { recursive: true, force: true }))

async function put(rel: string, content: string | Buffer = `data:${rel}`) {
  const path = join(easy, ...rel.split('/'))
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, content)
}

/** Only the sample's "Sample game" files plus whatever a test adds: the games of one console. */
function gamesIn(games: Game[], folder: string): string[] {
  return games.filter((g) => g.consoleFolder === folder).map((g) => g.fileName).sort()
}

/** Removes the sample's own games from a console, so a test sees only what it wrote. */
async function emptyConsole(folder: string) {
  await rm(join(easy, folder), { recursive: true, force: true })
  await mkdir(join(easy, folder))
}

describe('readLibrary on the sample card', () => {
  it('finds every sample game, with the same counts as the game counter', async () => {
    const library = await readLibrary(card)
    expect(library.notes).toEqual([])
    const count = (folder: string) => library.games.filter((g) => g.consoleFolder === folder).length
    expect(count('gba')).toBe(42)
    expect(count('nes')).toBe(31)
    expect(count('psx')).toBe(12)
    expect(library.games).toHaveLength(42 + 38 + 31 + 24 + 19 + 12 + 11 + 6 + 5)

    const scanned = await scanGames(easy)
    for (const summary of scanned) {
      expect(count(summary.folder), summary.folder).toBe(summary.games)
    }
  })

  it('marks games that have a save in their folder', async () => {
    const library = await readLibrary(card)
    const europe = library.games.find((g) => g.fileName === 'Starlight Racer (Europe).zip')!
    expect(europe.hasSave).toBe(true)
    expect(library.games.find((g) => g.fileName === 'Starlight Racer (USA).zip')!.hasSave).toBe(false)
    expect(library.games.find((g) => g.fileName === 'Sample game 1.zip' && g.consoleFolder === 'gba')!.hasSave).toBe(true)
  })

  it('gives the sample games believable sizes, under 200 MB in all, without reading them', async () => {
    const library = await readLibrary(card)
    const total = library.games.reduce((sum, g) => sum + g.bytes, 0)
    expect(total).toBeGreaterThan(50 * 1024 * 1024)
    expect(total).toBeLessThan(200 * 1024 * 1024)
    const psx = library.games.find((g) => g.consoleFolder === 'psx' && g.fileName === 'Sample game 1.zip')!
    expect(psx.bytes).toBe(6 * 1024 * 1024)
  })

  it('shares an invented word across at least three consoles', async () => {
    const library = await readLibrary(card)
    const folders = new Set(library.games.filter((g) => /lantern/i.test(g.title)).map((g) => g.consoleFolder))
    expect(folders.size).toBeGreaterThanOrEqual(3)
  })

  it('changes nothing on the card', async () => {
    const before = await snapshot(join(root, 'card'))
    // Guard against a snapshot that compares nothing.
    expect(before.size).toBeGreaterThan(100)
    await readLibrary(card)
    expect(await snapshot(join(root, 'card'))).toEqual(before)
  })

  it('reports a missing games partition with no games', async () => {
    const library = await readLibrary({ ...card, partitions: card.partitions.map((p) => ({ ...p, mountPath: null })) })
    expect(library.games).toEqual([])
    expect(library.notes).toEqual([
      'No readable games partition was found. On a two-card handheld, games may be on the other card.'
    ])
  })
})

describe('which files count as games', () => {
  it('matches extensions without regard to case, and ignores other folders', async () => {
    await emptyConsole('nes')
    await put('nes/GAME.ZIP')
    await put('nes/Other.nes')
    await put('nes/notes.txt')
    await put('myfolder/Game.zip')
    const games = (await readLibrary(card)).games
    expect(gamesIn(games, 'nes')).toEqual(['GAME.ZIP', 'Other.nes'])
    expect(games.some((g) => g.consoleFolder === 'myfolder')).toBe(false)
  })

  it('skips Mac leftovers, dot names, symbolic links and artwork folders', async () => {
    await emptyConsole('nes')
    await put('nes/Real.zip')
    await put('nes/._Real.zip')
    await put('nes/.hidden.zip')
    await put('nes/images/Art.zip')
    await put('nes/manuals/Manual.zip')
    await put('nes/SaveStates/Not.zip')
    await put('nes/MEDIA/Media.zip')
    await put('outside.zip')
    await symlink(join(easy, 'outside.zip'), join(easy, 'nes', 'Link.zip'))
    expect(gamesIn((await readLibrary(card)).games, 'nes')).toEqual(['Real.zip'])
  })

  it('reads at most six folder levels down, and not below that', async () => {
    await emptyConsole('nes')
    await put('nes/a/b/c/d/e/f/Six.zip')
    await put('nes/a/b/c/d/e/f/g/Seven.zip')
    expect(gamesIn((await readLibrary(card)).games, 'nes')).toEqual(['Six.zip'])
  })

  it('does not count save files as games', async () => {
    await emptyConsole('nes')
    await put('nes/Mario.zip')
    await put('nes/Mario.srm')
    await put('nes/Mario.state1')
    await put('nes/Mario.state.png')
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'nes')
    expect(games.map((g) => g.fileName)).toEqual(['Mario.zip'])
  })

  it('counts a save only when it sits in the same folder and its name starts with the game name', async () => {
    await emptyConsole('nes')
    await put('nes/Zelda.zip')
    await put('nes/Zelda Deluxe.srm')
    await put('nes/sub/Zelda.srm')
    await put('nes/Mario.zip')
    await put('nes/Mario_1.state')
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'nes')
    const byName = Object.fromEntries(games.map((g) => [g.fileName, g.hasSave]))
    expect(byName).toEqual({ 'Zelda.zip': false, 'Mario.zip': true })
  })
})

describe('multi-file games', () => {
  it('a playlist hides the discs it names, and the bytes include them', async () => {
    await emptyConsole('psx')
    await put('psx/Quest.m3u', 'Quest (Disc 1).cue\nQuest (Disc 2).cue\n')
    await put('psx/Quest (Disc 1).cue', 'FILE "Quest (Disc 1).bin" BINARY\n')
    await put('psx/Quest (Disc 1).bin', 'aaaa')
    await put('psx/Quest (Disc 2).cue', 'FILE "Quest (Disc 2).bin" BINARY\n')
    await put('psx/Quest (Disc 2).bin', 'bb')
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'psx')
    expect(games).toHaveLength(1)
    expect(games[0]!.fileName).toBe('Quest.m3u')
    const m3uSize = Buffer.byteLength('Quest (Disc 1).cue\nQuest (Disc 2).cue\n')
    const cueSizes = Buffer.byteLength('FILE "Quest (Disc 1).bin" BINARY\n') + Buffer.byteLength('FILE "Quest (Disc 2).bin" BINARY\n')
    expect(games[0]!.bytes).toBe(m3uSize + cueSizes + 4 + 2)
  })

  it('a cue sheet hides its tracks, and a track of a listed cue is not a game', async () => {
    await emptyConsole('genesis')
    await put('genesis/Sonic.cue', 'FILE "Sonic (Track 1).bin" BINARY\nTRACK 01 MODE1/2352\n')
    await put('genesis/Sonic (Track 1).bin', 'track')
    await put('genesis/Sonic (Track 2).bin', 'loose track')
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'genesis')
    // The cue is a game, its listed track is hidden, and the unlisted track is still a loose game.
    expect(games.map((g) => g.fileName).sort()).toEqual(['Sonic (Track 2).bin', 'Sonic.cue'])
    const cue = games.find((g) => g.fileName === 'Sonic.cue')!
    expect(cue.bytes).toBe(Buffer.byteLength('FILE "Sonic (Track 1).bin" BINARY\nTRACK 01 MODE1/2352\n') + 'track'.length)
  })

  it('a GDI sheet hides the tracks it names', async () => {
    await emptyConsole('dreamcast')
    await put('dreamcast/Dash.gdi', '2\n1 0 4 2352 "track01.bin" 0\n2 450 0 2352 track02.raw 0\n')
    await put('dreamcast/track01.bin', 'x')
    await put('dreamcast/track02.raw', 'y')
    // Both tracks are named by the sheet, so only the sheet is a game.
    expect(gamesIn((await readLibrary(card)).games, 'dreamcast')).toEqual(['Dash.gdi'])
  })

  it('.img, .sub and .bin with the same name as a .ccd or .cue are hidden, and bytes include them', async () => {
    await emptyConsole('psx')
    await put('psx/Disc.ccd', 'ccd')
    await put('psx/Disc.img', 'image')
    await put('psx/Disc.sub', 'sub')
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'psx')
    expect(games.map((g) => g.fileName)).toEqual(['Disc.ccd'])
    expect(games[0]!.bytes).toBe('ccd'.length + 'image'.length + 'sub'.length)
  })

  it('a .mdf and .mds pair counts once', async () => {
    await emptyConsole('psx')
    await put('psx/Pair.mdf', 'data')
    await put('psx/Pair.mds', 'desc')
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'psx')
    expect(games.map((g) => g.fileName)).toEqual(['Pair.mdf'])
    expect(games[0]!.bytes).toBe(4 + 4)
  })

  it('never resolves a reference that leaves the console folder', async () => {
    await emptyConsole('psx')
    await put('psx/Escape.m3u', '../psx/Other.zip\n../../outside.zip\n')
    await put('psx/Other.zip', 'kept')
    const names = gamesIn((await readLibrary(card)).games, 'psx')
    expect(names).toEqual(['Escape.m3u', 'Other.zip'])
  })

  it('two discs with different names are two games, not duplicates', async () => {
    const psx = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'psx').map((g) => g.fileName)
    expect(psx).toContain('Glass Orchard (Disc 1).zip')
    expect(psx).toContain('Glass Orchard (Disc 2).zip')
  })
})

describe('titles from the game list', () => {
  it('uses the names in gamelist.xml, with entities decoded, and ignores blank names', async () => {
    await emptyConsole('nes')
    await put('nes/Mario.zip')
    await put('nes/Other.zip')
    await put(
      'nes/gamelist.xml',
      '<?xml version="1.0"?><gameList><game><path>./Mario.zip</path><name>Mario &amp; Luigi &lt;Deluxe&gt;</name></game>' +
        '<game><path>./Other.zip</path><name>   </name></game></gameList>'
    )
    const games = (await readLibrary(card)).games.filter((g) => g.consoleFolder === 'nes')
    expect(Object.fromEntries(games.map((g) => [g.fileName, g.title]))).toEqual({
      'Mario.zip': 'Mario & Luigi <Deluxe>',
      'Other.zip': 'Other'
    })
  })

  it('a missing game list is quiet, and file names are shown', async () => {
    await emptyConsole('nes')
    await put('nes/Plain Name.zip')
    const library = await readLibrary(card)
    expect(library.games.find((g) => g.fileName === 'Plain Name.zip')!.title).toBe('Plain Name')
    expect(library.notes).toEqual([])
  })

  it('a broken game list falls back to file names and says so', async () => {
    await emptyConsole('nes')
    await put('nes/Plain Name.zip')
    await put('nes/gamelist.xml', 'this is not a game list at all')
    const library = await readLibrary(card)
    expect(library.games.find((g) => g.fileName === 'Plain Name.zip')!.title).toBe('Plain Name')
    expect(library.notes).toEqual([
      "The game list for Nintendo (NES) couldn't be read, so file names are shown."
    ])
  })

  it('refuses a game list that declares its own entities', async () => {
    await emptyConsole('nes')
    await put('nes/Plain Name.zip')
    await put(
      'nes/gamelist.xml',
      '<?xml version="1.0"?><!DOCTYPE gameList [<!ENTITY boom "BOOM">]><gameList><game><path>./Plain Name.zip</path><name>&boom;&boom;</name></game></gameList>'
    )
    const library = await readLibrary(card)
    expect(library.games.find((g) => g.fileName === 'Plain Name.zip')!.title).toBe('Plain Name')
    expect(library.notes).toEqual([
      "The game list for Nintendo (NES) couldn't be read, so file names are shown."
    ])
  })

  it('a game list over 20 MB is treated as broken', async () => {
    await emptyConsole('nes')
    await put('nes/Plain Name.zip')
    await put('nes/gamelist.xml', Buffer.alloc(21 * 1024 * 1024, 32))
    const library = await readLibrary(card)
    expect(library.games.find((g) => g.fileName === 'Plain Name.zip')!.title).toBe('Plain Name')
    expect(library.notes).toEqual([
      "The game list for Nintendo (NES) couldn't be read, so file names are shown."
    ])
  })
})

describe('speed', () => {
  it('lists 10,000 games', async () => {
    await emptyConsole('nes')
    const names = Array.from({ length: 10_000 }, (_, i) => `Game ${i}.zip`)
    for (let i = 0; i < names.length; i += 500) {
      await Promise.all(names.slice(i, i + 500).map((n) => writeFile(join(easy, 'nes', n), '')))
    }
    const library = await readLibrary(card)
    expect(library.games.filter((g) => g.consoleFolder === 'nes')).toHaveLength(10_000)
  }, 120_000)
})

/** Every file under a folder, with a hash of its bytes, so a before and after can be compared. */
async function snapshot(folder: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const name of (await readdir(folder, { recursive: true })).sort()) {
    const path = join(folder, name)
    const info = await stat(path).catch(() => null)
    if (!info) {
      out.set(name, 'missing')
    } else if (info.isFile() && info.size > 1024 * 1024) {
      // Big sample games are compared by size and time only, so the test never reads them whole.
      out.set(name, `size ${info.size} mtime ${info.mtimeMs}`)
    } else if (info.isFile()) {
      const data = await readFile(path)
      out.set(name, `${data.toString('base64')} mtime ${info.mtimeMs}`)
    } else {
      out.set(name, 'dir')
    }
  }
  return out
}
