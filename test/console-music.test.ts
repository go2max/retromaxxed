import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import consoleTable from '../data/consoles.json'
import themeTable from '../data/console-themes.json'
import { applyPlan, applyStreamedFiles, listChanges, planFiles, undoChange, type StreamedFile } from '../src/core/changes'
import { consoleView, isMusicName, musicCardPath, musicCardPaths, themeNameFor, type ConsoleRow } from '../src/core/menu-music'
import type { Drive } from '../src/core/types'

/*
 * Per-console menu music. What is tested here is what the card shows: which folder each console would use and what
 * plays there, as the folders say. Whether the handheld plays it is not tested here (needs a real handheld).
 */

const ID3 = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(200, 7)])
const OGG = Buffer.concat([Buffer.from('OggS\x00\x02', 'latin1'), Buffer.alloc(200, 9)])

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-console-music-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function put(rel: string, content: Buffer | string): Promise<void> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
}

async function folder(rel: string): Promise<void> {
  await mkdir(join(games, ...rel.split('/')), { recursive: true })
}

async function snapshot(dir = games, base = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (base === '' && entry.name === '.rk3326-studio') continue
    const rel = base ? `${base}/${entry.name}` : entry.name
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(out, await snapshot(abs, rel))
    else out[rel] = createHash('sha256').update(await readFile(abs)).digest('hex')
  }
  return out
}

function rowFor(rows: ConsoleRow[], folderName: string): ConsoleRow {
  const row = rows.find((r) => r.folder === folderName)
  if (!row) throw new Error(`no row for ${folderName}`)
  return row
}

function streamed(path: string, name: string, data: Buffer): StreamedFile {
  return { path, bytes: data.length, crc32: crc32(data), open: async () => (async function* () { yield data })() }
}

describe('the theme folder table', () => {
  it('names only usable folder names, for consoles the app knows (or notes-only folders)', () => {
    const folders = (themeTable as { folders: Record<string, string> }).folders
    for (const [folderName, theme] of Object.entries(folders)) {
      expect(isMusicName(theme), `${folderName} -> ${theme}`).toBe(true)
      const known = folderName in consoleTable || (consoleTable as { $notGames: string[] }).$notGames.includes(folderName)
      expect(known, `${folderName} is not a console or a not-game folder`).toBe(true)
    }
  })

  it('gives the theme name that differs from the game folder (pico-8/carts -> pico-8, turbografx -> tg16)', () => {
    expect(themeNameFor('pico-8/carts')).toBe('pico-8')
    expect(themeNameFor('turbografx')).toBe('tg16')
    expect(themeNameFor('gb')).toBe('gb')
  })

  it('does not guess a theme name for a console the table does not list', () => {
    expect(themeNameFor('carts')).toBeNull()
    expect(themeNameFor('not-a-console')).toBeNull()
  })
})

describe('the folder for a track', () => {
  it('always uses "/" between parts, even for a nested console folder', () => {
    expect(musicCardPath('a.mp3', 'pico-8')).toBe('bgmusic/pico-8/a.mp3')
    expect(musicCardPaths(['a.mp3'])).toEqual(['bgmusic/a.mp3'])
    expect(musicCardPath('a.mp3', 'pico-8')).not.toContain('\\')
  })
})

describe('what plays for each console', () => {
  it('says there is no music when nothing is set up, and warns', async () => {
    await folder('gb')
    const view = await consoleView(drive)
    expect(view.state).toBe('ok')
    const row = rowFor(view.rows, 'gb')
    expect(row.state).toBe('none')
    expect(row.message).toMatch(/Most likely silent here/)
  })

  it('shows its own music from bgmusic/<theme>', async () => {
    await folder('gb')
    await put('bgmusic/gb/tune.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('own')
    expect(row.theme).toBe('gb')
    expect(row.ownTracks.map((t) => t.name)).toEqual(['tune.mp3'])
    expect(row.message).toContain('bgmusic/gb')
  })

  it('a different console with its own track plays that one, not the other', async () => {
    await folder('gb')
    await folder('gbc')
    await put('bgmusic/gb/tune.mp3', ID3)
    await put('bgmusic/gbc/other.ogg', OGG)
    const rows = (await consoleView(drive)).rows
    expect(rowFor(rows, 'gb').ownTracks.map((t) => t.name)).toEqual(['tune.mp3'])
    expect(rowFor(rows, 'gbc').ownTracks.map((t) => t.name)).toEqual(['other.ogg'])
  })

  it('shows music from the theme when the theme has music files and the console has no folder of its own', async () => {
    await folder('gb')
    await put('themes/gb/theme.xml', '<theme><view name="system"><sound name="directory"><path>./music</path></sound></view></theme>')
    await put('themes/gb/music/loop.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('theme')
    expect(row.themeMusic).toBe(1)
    expect(row.message).toMatch(/theme/)
  })

  it('says the theme music may override the folder when both exist', async () => {
    await folder('gb')
    await put('bgmusic/gb/tune.mp3', ID3)
    await put('themes/gb/theme.xml', '<theme><view name="system"><sound name="bgsound"><path>./loop.ogg</path></sound></view></theme>')
    await put('themes/gb/loop.ogg', OGG)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('theme')
    expect(row.message).toMatch(/names its own music, which plays first/)
  })

  it('says it plays from the shared list when only files directly in bgmusic exist', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    const view = await consoleView(drive)
    const row = rowFor(view.rows, 'gb')
    expect(row.state).toBe('shared')
    expect(row.sharedPlaying).toBe(1)
    expect(row.message).toContain('directly in bgmusic')
  })

  it('with no theme folder on the card, says so and still shows the rest', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    const view = await consoleView(drive)
    expect(view.message).toMatch(/No theme folders were found/)
    expect(rowFor(view.rows, 'gb').state).toBe('shared')
  })

  it('shows the game folder and the theme folder when they differ', async () => {
    await folder('pico-8/carts')
    await put('bgmusic/pico-8/loop.ogg', OGG)
    const row = rowFor((await consoleView(drive)).rows, 'pico-8/carts')
    expect(row.folder).toBe('pico-8/carts')
    expect(row.theme).toBe('pico-8')
    expect(row.state).toBe('own')
  })

  it('does not invent a folder for a console whose theme name is not known', async () => {
    await folder('carts')
    await put('bgmusic/shared.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'carts')
    expect(row.state).toBe('unknown')
    expect(row.theme).toBeNull()
    expect(row.message).toMatch(/can't be worked out/)
  })

  it('does not show a console folder that is not on the card', async () => {
    await folder('gb')
    const rows = (await consoleView(drive)).rows
    expect(rows.some((r) => r.folder === 'gbc')).toBe(false)
  })

  it('says a bgmusic folder that cannot be read is not shown as empty', async () => {
    await folder('gb')
    await put('bgmusic', 'this is a file, not a folder')
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('unknown')
    expect(row.message).toMatch(/isn't shown as empty/)
  })

  it('does not follow a link inside a console folder', async () => {
    await folder('gb')
    await folder('bgmusic/gb')
    await symlink(join(root, 'elsewhere'), join(games, 'bgmusic', 'gb', 'link.mp3')).catch(() => null)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.ownTracks.some((t) => t.name === 'link.mp3')).toBe(false)
  })

  it('leaves the card unchanged by looking', async () => {
    await folder('gb')
    await put('bgmusic/gb/tune.mp3', ID3)
    await put('themes/gb/loop.ogg', OGG)
    const before = await snapshot()
    await consoleView(drive)
    expect(await snapshot()).toEqual(before)
  })
})

describe('odd names', () => {
  it('lists console tracks with spaces, apostrophes, accents and a leading dash, and checks them', async () => {
    await folder('gb')
    await put("bgmusic/gb/-Zelda's théme live.mp3", ID3)
    await put('bgmusic/gb/not music.mp3', 'fake')
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.ownTracks.map((t) => [t.name, t.status])).toEqual([
      ["-Zelda's théme live.mp3", 'ok'],
      ['not music.mp3', 'wont-load']
    ])
    expect(row.ownTracks.find((t) => t.name === 'not music.mp3')!.reason).toMatch(/may not play/)
  })

  it('refuses a theme name the card could not hold (a backslash) and does not build a path from it', () => {
    expect(isMusicName('gb\\x')).toBe(false)
    expect(isMusicName('a:b')).toBe(false)
    expect(isMusicName('..')).toBe(false)
  })
})

describe('adding to one console and removing from it', () => {
  it('adds a track into the console folder, creating it, and undo gives back the identical card', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    const before = await snapshot()
    const outcome = await applyStreamedFiles(drive, [streamed(musicCardPath('new.ogg', 'gb'), 'new.ogg', OGG)], 'Add menu music: new.ogg')
    expect(outcome.status).toBe('done')
    expect((await readFile(join(games, 'bgmusic', 'gb', 'new.ogg'))).equals(OGG)).toBe(true)
    const change = (await listChanges(drive)).find((c) => c.title === 'Add menu music: new.ogg')
    expect((await undoChange(drive, change!.id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('sets a console track aside with a preview, and undo puts it back byte for byte', async () => {
    await folder('gb')
    await put('bgmusic/gb/tune.mp3', ID3)
    await put('bgmusic/gb/keep.ogg', OGG)
    const before = await snapshot()
    const plan = await planFiles(drive, musicCardPaths(['tune.mp3'], 'gb'), 'Set aside 1 menu track for Game Boy')
    expect(plan.steps.length).toBe(1)
    expect(await snapshot()).toEqual(before)
    expect((await applyPlan(drive, plan)).status).toBe('done')
    expect((await consoleView(drive)).rows.find((r) => r.folder === 'gb')!.ownTracks.map((t) => t.name)).toEqual(['keep.ogg'])
    expect((await undoChange(drive, plan.id)).status).toBe('done')
    expect(await snapshot()).toEqual(before)
  })

  it('refuses to set aside a file that is not in bgmusic at all', async () => {
    await put('roms/gb/game.gb', 'not music')
    const plan = await planFiles(drive, musicCardPaths(['../roms/gb/game.gb'], 'gb'), 'Set aside')
    expect(plan.steps.length).toBe(0)
  })
})

describe('a card that is not there', () => {
  it('refuses a card with no games partition, and reads nothing', async () => {
    const none: Drive = { ...drive, partitions: [] }
    const view = await consoleView(none)
    expect(view.state).toBe('refused')
    expect(view.rows).toEqual([])
  })
})
