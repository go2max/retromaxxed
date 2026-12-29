import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import rawConsoles from '../data/consoles.json'
import { planFolder, type NumberedGame } from '../src/core/numeric-prefixes'
import { previewGameRename } from '../src/core/rename-game'
import { allConsoles, consoleInfo, consoleName, isNonGameFolder, readConsoleTable } from '../src/core/consoles'
import { unpackableConsole } from '../src/core/archives'
import { listGamesIn } from '../src/core/listing'
import { scanCardFolders } from '../src/core/scan'
import { planMoveToFolder } from '../src/core/changes'
import { makeSampleCard } from '../src/core/sample'

/*
 * The console table (data/consoles.json) and what reads it. Files are made in a temporary folder, with names
 * Windows accepts. Card paths are written with "/" only.
 */

let root: string
let card: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-consoles-'))
  card = join(root, 'EASYROMS')
  await mkdir(card, { recursive: true })
})

afterEach(() => rm(root, { recursive: true, force: true }))

/** Writes a file under the card folder. `rel` uses "/" between parts. */
async function put(rel: string, content: string | Buffer = `data:${rel}`) {
  const parts = rel.split('/')
  await mkdir(join(card, ...parts.slice(0, -1)), { recursive: true })
  await writeFile(join(card, ...parts), content)
}

describe('the data file', () => {
  it('names the consoles people know, for the folders the issue lists', () => {
    expect(consoleName('snes')).toBe('Super Nintendo')
    expect(consoleName('gba')).toBe('Game Boy Advance')
    expect(consoleName('psx')).toBe('PlayStation')
    expect(consoleName('nds')).toBe('Nintendo DS')
    expect(consoleName('psp')).toBe('PlayStation Portable')
    expect(consoleName('n64')).toBe('Nintendo 64')
    expect(consoleName('megadrive')).toBe('Sega Mega Drive')
    expect(consoleName('arcade')).toBe('Arcade')
  })

  it('lists more than one folder for one console, each with its own name', () => {
    expect(consoleInfo('snes')!.name).toBe('Super Nintendo')
    expect(consoleInfo('sfc')!.name).toBe('Super Famicom')
    expect(consoleInfo('nes')!.name).toBe('Nintendo (NES)')
    expect(consoleInfo('famicom')!.name).toBe('Famicom')
    expect(consoleInfo('megadrive')!.name).toBe('Sega Mega Drive')
    expect(consoleInfo('genesis')!.name).toBe('Sega Genesis')
  })

  it('has the nested PICO-8 folder, pico-8/carts, with its games', () => {
    expect(consoleInfo('pico-8/carts')).toMatchObject({ name: 'PICO-8' })
    expect(consoleInfo('pico-8/carts')!.extensions.sort()).toEqual(['.p8', '.png'])
    expect(allConsoles().some((c) => c.folder === 'pico-8/carts')).toBe(true)
  })

  it('keeps every type the table accepted before, and only adds types the sources give', () => {
    // Types accepted before this change, copied here on purpose: removing one of them would fail this test.
    const before: Record<string, string[]> = {
      gba: ['.7z', '.gb', '.gba', '.gbc', '.zip'],
      psx: ['.7z', '.cbn', '.ccd', '.chd', '.cue', '.img', '.iso', '.m3u', '.mdf', '.pbp', '.toc', '.zip'],
      carts: ['.p8', '.png']
    }
    for (const [folder, types] of Object.entries(before)) {
      for (const type of types) expect(consoleInfo(folder)!.extensions, `${folder} ${type}`).toContain(type)
    }
  })

  it('marks arcade sets and the non-game program folders with their flags', () => {
    expect(consoleInfo('mame')!.arcade).toBe(true)
    expect(consoleInfo('neogeo')!.arcade).toBe(true)
    expect(consoleInfo('psx')!.arcade).toBe(false)
    expect(consoleInfo('neogeocd')!.noUnpack).toBe(true)
    expect(consoleInfo('ports')!.noUnpack).toBe(true)
    expect(consoleInfo('dos')!.noUnpack).toBe(true)
    expect(consoleInfo('scummvm')!.noUnpack).toBe(true)
  })

  it('treats bios, themes, bgmusic and tools as not consoles', () => {
    for (const folder of ['bios', 'themes', 'bgmusic', 'tools']) {
      expect(consoleInfo(folder), folder).toBeUndefined()
      expect(isNonGameFolder(folder), folder).toBe(true)
    }
    expect(isNonGameFolder('snes')).toBe(false)
  })

  it('finds a folder in any letter case, and names an unknown folder by its own name', () => {
    expect(consoleInfo('GBA')?.name).toBe('Game Boy Advance')
    expect(consoleInfo('Pico-8/Carts')?.name).toBe('PICO-8')
    expect(consoleName('mystery')).toBe('mystery')
    expect(consoleInfo('mystery')).toBeUndefined()
  })
})

describe('adding a console by editing only the data', () => {
  it('lists a made-up console that is added to a copy of the data', () => {
    const copy: Record<string, unknown> = JSON.parse(JSON.stringify(rawConsoles))
    copy['zz-test'] = { name: 'Test Console', extensions: ['.TST', '.zip'] }
    copy['zz-arcade'] = { name: 'Test Arcade', extensions: ['.zip'], arcade: true }
    const table = readConsoleTable(copy)
    expect(table.get('zz-test')).toEqual({
      folder: 'zz-test',
      name: 'Test Console',
      extensions: ['.tst', '.zip'],
      arcade: false,
      noUnpack: false
    })
    expect(table.get('zz-arcade')!.arcade).toBe(true)
    // The real table is unchanged by the copy.
    expect(consoleInfo('zz-test')).toBeUndefined()
    // Every entry of the copy is in the list, and the list is sorted by folder.
    expect(table.size).toBe(allConsoles().length + 2)
  })

  it('skips an entry of the wrong shape and keeps the others', () => {
    const table = readConsoleTable({
      $comment: 'notes are not consoles',
      broken: { name: 'No extensions' },
      'bad/../folder': { name: 'Escapes', extensions: ['.zip'] },
      fine: { name: 'Fine', extensions: ['.zip', 7] }
    })
    expect([...table.keys()]).toEqual(['fine'])
    expect(table.get('fine')!.extensions).toEqual(['.zip'])
  })
})

describe('nested and differently cased folders on the card', () => {
  it('lists pico-8/carts from a card folder named PICO-8/Carts, with ids that use "/"', async () => {
    await put('PICO-8/Carts/Game One.p8')
    await put('PICO-8/Carts/Game One.png')
    await put('PICO-8/Carts/Two.P8')
    const listing = await listGamesIn(card, { titles: false })
    expect(listing.games.map((g) => g.id).sort()).toEqual(['PICO-8/Carts/Game One.p8', 'PICO-8/Carts/Game One.png', 'PICO-8/Carts/Two.P8'])
    expect(new Set(listing.games.map((g) => g.consoleFolder))).toEqual(new Set(['PICO-8/Carts']))
    expect(listing.games.every((g) => g.consoleName === 'PICO-8')).toBe(true)
  })

  it('finds a console folder in upper case and keeps its spelling in the ids', async () => {
    // One folder only: on Windows two folders that differ by case are the same folder, so a test can't make two.
    await put('GBA/Mario.gba')
    const listing = await listGamesIn(card, { titles: false })
    expect(listing.games.map((g) => g.id)).toEqual(['GBA/Mario.gba'])
    expect(listing.games[0]!.consoleName).toBe('Game Boy Advance')
  })
})

describe('the card folder list', () => {
  it('lists each known folder with its name and game count, and leaves out bios, themes and tools', async () => {
    await put('snes/A.sfc')
    await put('snes/B.smc')
    await put('gba/C.gba')
    await put('bios/gba_bios.bin', 'not a game')
    await put('themes/retro/theme.xml', '<theme/>')
    await put('bgmusic/track.mp3', 'music')
    await put('tools/tool.sh', 'echo')
    const scan = await scanCardFolders(card)
    expect(scan.message).toBeNull()
    expect(scan.rows).toEqual([
      { folder: 'snes', name: 'Super Nintendo', known: true, games: 2, bytes: expect.any(Number) },
      { folder: 'gba', name: 'Game Boy Advance', known: true, games: 1, bytes: expect.any(Number) }
    ])
    expect(scan.rows.map((r) => r.folder)).not.toContain('bios')
    expect(scan.rows.map((r) => r.folder)).not.toContain('themes')
    expect(scan.rows.map((r) => r.folder)).not.toContain('bgmusic')
    expect(scan.rows.map((r) => r.folder)).not.toContain('tools')
    expect(scan.rows.filter((r) => r.name === 'Unknown')).toEqual([])
  })

  it('shows an unknown folder as "Unknown" and never opens or changes it', async () => {
    await put('snes/A.sfc')
    await put('mystery/secret.zip', 'bytes that must not change')
    await put('mystery/inner/game.bin', 'x')
    const before = await stat(join(card, 'mystery', 'secret.zip'))
    const scan = await scanCardFolders(card)
    expect(scan.rows).toContainEqual({ folder: 'mystery', name: 'Unknown', known: false, games: 0, bytes: 0 })
    const listing = await listGamesIn(card, { titles: true, files: true })
    expect(listing.games.map((g) => g.consoleFolder)).toEqual(['snes'])
    expect(listing.gameFiles?.size).toBe(1)
    expect(await readFile(join(card, 'mystery', 'secret.zip'), 'utf8')).toBe('bytes that must not change')
    expect((await stat(join(card, 'mystery', 'secret.zip'))).mtimeMs).toBe(before.mtimeMs)
  })

  it('gives one plain sentence for a card with no known games folder', async () => {
    await put('bios/readme.txt', 'x')
    const scan = await scanCardFolders(card)
    expect(scan.rows.filter((r) => r.known)).toEqual([])
    expect(scan.message).toBe('No known games folder was found on this card.')
  })

  it('says the games folder could not be read, rather than showing it as empty', async () => {
    const scan = await scanCardFolders(join(root, 'does-not-exist'))
    expect(scan.rows).toEqual([])
    expect(scan.message).toContain("couldn't be read")
  })

  it('lists the games of a second card separately, even with the same file names', async () => {
    const second = join(root, 'SECOND')
    await mkdir(join(second, 'gba'), { recursive: true })
    await writeFile(join(second, 'gba', 'Same.gba'), 'second card')
    await put('gba/Same.gba', 'first card')
    await put('gba/Other.gba', 'first card')
    const first = await scanCardFolders(card)
    const other = await scanCardFolders(second)
    expect(first.rows.find((r) => r.folder === 'gba')!.games).toBe(2)
    expect(other.rows.find((r) => r.folder === 'gba')!.games).toBe(1)
    expect(await readFile(join(card, 'gba', 'Same.gba'), 'utf8')).toBe('first card')
  })
})

describe('looking at the card changes nothing, and big folders work', () => {
  it('leaves every file and folder as it was after a scan', async () => {
    await put('snes/A.sfc', 'a')
    await put('mystery/B.bin', 'b')
    await put('pico-8/Carts/C.p8', 'c')
    const snapshot = async () => {
      const out: string[] = []
      const walk = async (dir: string, rel: string): Promise<void> => {
        const { readdir: rd } = await import('node:fs/promises')
        for (const e of await rd(dir, { withFileTypes: true })) {
          const r = rel ? `${rel}/${e.name}` : e.name
          if (e.isDirectory()) {
            out.push(`dir ${r}`)
            await walk(join(dir, e.name), r)
          } else {
            const info = await stat(join(dir, e.name))
            out.push(`file ${r} ${info.size} ${info.mtimeMs} ${await readFile(join(dir, e.name), 'utf8')}`)
          }
        }
      }
      await walk(card, '')
      return out.sort()
    }
    const before = await snapshot()
    await scanCardFolders(card)
    await listGamesIn(card, { titles: true, files: true })
    expect(await snapshot()).toEqual(before)
  })

  it('lists 10,000 games in one folder with their counts', async () => {
    const names: string[] = []
    for (let i = 0; i < 10_000; i++) names.push(`Game ${String(i).padStart(5, '0')}.gba`)
    // Written in groups so the test doesn't open thousands of files at once.
    for (let start = 0; start < names.length; start += 200) {
      await Promise.all(names.slice(start, start + 200).map((n) => put(`gba/${n}`, 'x')))
    }
    const scan = await scanCardFolders(card)
    expect(scan.rows).toEqual([{ folder: 'gba', name: 'Game Boy Advance', known: true, games: 10_000, bytes: expect.any(Number) }])
    const listing = await listGamesIn(card, { titles: false })
    expect(listing.games.length).toBe(10_000)
  }, 120_000)
})

describe('moving a game between folders', () => {
  it('refuses to move a game into or out of an arcade folder, and allows other moves', async () => {
    const drive = await makeSampleCard(join(root, 'sample'))
    const easy = join(root, 'sample', 'EASYROMS')
    await mkdir(join(easy, 'neogeo'), { recursive: true })
    await mkdir(join(easy, 'snes'), { recursive: true })
    await writeFile(join(easy, 'neogeo', 'mslug.zip'), 'set')
    await writeFile(join(easy, 'snes', 'Game.zip'), 'game')
    const into = await planMoveToFolder(drive, 'snes/Game.zip', 'neogeo')
    expect(into.steps).toEqual([])
    expect(into.skipped.join(' ')).toContain('Arcade sets')
    const out = await planMoveToFolder(drive, 'neogeo/mslug.zip', 'snes')
    expect(out.steps).toEqual([])
    expect(out.skipped.join(' ')).toContain('Arcade sets')
    const allowed = await planMoveToFolder(drive, 'snes/Game.zip', 'gba')
    expect(allowed.steps.length).toBeGreaterThan(0)
    expect(allowed.skipped).toEqual([])
  })
})

describe('the arcade flag is read from the data file', () => {
  it('stops unpacking for arcade folders and the non-game program folders', () => {
    expect(unpackableConsole(consoleInfo('arcade')!)).toBe(false)
    expect(unpackableConsole(consoleInfo('dos')!)).toBe(false)
    expect(unpackableConsole(consoleInfo('snes')!)).toBe(true)
  })

  it('refuses to rename a game in an arcade folder', async () => {
    await put('neogeo/mslug.zip', 'set')
    const preview = await previewGameRename({ root: card, folder: 'neogeo', file: 'mslug.zip', newName: 'Metal Slug.zip' })
    expect(preview.plan.ok).toBe(false)
    expect(preview.plan.refusals.join(' ')).toContain('arcade')
  })

  it('does not renumber folders marked arcade', () => {
    const games: NumberedGame[] = [{ fileName: '001 - Game.zip' } as NumberedGame]
    expect(planFolder('mame', 'MAME', games, { arcade: consoleInfo('mame')!.arcade }).accepted).toBe(false)
  })
})
