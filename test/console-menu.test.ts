import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { consoleFoldersTable, formatSettings, installHelper, parseFull, readConsoleMenu, saveConsoleMenu } from '../src/core/handheld'
import { allConsoles } from '../src/core/consoles'
import type { Drive } from '../src/core/types'

// The console list in settings.conf: which consoles the handheld's menu hides, and its sort order. Real-shaped folders
// on a fake games partition. Names are plain (no colons or other names Windows forbids).

let root: string
let games: string

function drive(): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 16_000_000_000, mountPath: games }]
  }
}

async function put(rel: string, text: string): Promise<void> {
  await mkdir(join(games, rel, '..'), { recursive: true })
  await writeFile(join(games, rel), text)
}

async function settingsText(): Promise<string> {
  return readFile(join(games, 'rk3326-studio', 'settings.conf'), 'utf8')
}

/** A hash of every file and folder name and content under the card, so "nothing changed" can be checked. */
async function treeHash(dir = games): Promise<string> {
  const hash = createHash('sha256')
  const walk = async (folder: string): Promise<void> => {
    for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(folder, entry.name)
      hash.update(`${entry.name}\0${entry.isDirectory() ? 'd' : 'f'}\0`)
      if (entry.isDirectory()) await walk(path)
      else hash.update(await readFile(path))
    }
  }
  await walk(dir)
  return hash.digest('hex')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-consoles-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  await put('snes/Some Game.sfc', 'data')
  await put('snes/Other Game.sfc', 'data')
  await put('gba/Card Game.gba', 'data')
  await mkdir(join(games, 'alg'), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('settings lines for the console list', () => {
  it('reads hidden and sort, keeps only known folder names, and keeps every other line', () => {
    const parsed = parseFull('format=1\nvolume=40\nhidden=alg;Bad;../x;wolf;alg\nsort=alpha\nsort=bogus\nsome-other=1\n')
    expect(parsed.menu).toEqual({ hidden: ['alg', 'wolf'], sort: 'alpha' })
    expect(parsed.kept).toEqual(['some-other=1'])
  })

  it('an empty hidden line means nothing is hidden, and no line at all means the app has not set it', () => {
    expect(parseFull('hidden=\n').menu.hidden).toEqual([])
    expect(parseFull('format=1\n').menu).toEqual({ hidden: null, sort: null })
  })

  it('writes the lines it was given, after the other settings', () => {
    const text = formatSettings(
      { startupVolume: 40, timeZone: null, backgrounds: 'off', screensaver: false, recordGames: false, saveCopies: false, setClock: false },
      false,
      {},
      ['some-other=1'],
      { hidden: ['alg', 'wolf'], sort: 'hardware' }
    )
    expect(text).toContain('volume=40\n')
    expect(text).toContain('hidden=alg;wolf\nsort=hardware\nsome-other=1\n')
  })

  it('the folder list for the boot script has only plain names, and includes the known consoles', () => {
    const line = consoleFoldersTable()
    expect(line.startsWith("CONSOLE_FOLDERS=' ")).toBe(true)
    expect(line).toContain(' gba ')
    expect(line).toContain(' snes ')
    for (const name of line.slice("CONSOLE_FOLDERS=' ".length, -2).trim().split(' ')) {
      expect(name).toMatch(/^[a-z0-9][a-z0-9_-]{0,39}$/)
    }
  })
})

describe('reading the console list', () => {
  it('shows each console with games and its count, and says which ones have none', async () => {
    const status = await readConsoleMenu(drive())
    expect(status.status).toBe('ok')
    if (status.status !== 'ok') return
    expect(status.rows.map((r) => [r.folder, r.games, r.hidden])).toEqual([
      ['gba', 1, false],
      ['snes', 2, false]
    ])
    expect(status.withoutGames).toContain('alg')
    expect(status.saved).toBe(false)
    expect(status.notes.join(' ')).toContain('not on this card yet')
  })

  it('reads what the app saved, including a hidden console that has no games', async () => {
    await put('rk3326-studio/settings.conf', 'format=1\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\nhidden=alg;snes\nsort=alpha\n')
    const status = await readConsoleMenu(drive())
    if (status.status !== 'ok') throw new Error('expected ok')
    expect(status.hidden).toEqual(['alg', 'snes'])
    expect(status.rows.find((r) => r.folder === 'snes')?.hidden).toBe(true)
    expect(status.sort).toBe('alpha')
    expect(status.saved).toBe(true)
  })

  it('a settings file that is too big is not read, and the screen says so', async () => {
    await put('rk3326-studio/settings.conf', 'hidden=snes\n' + '#'.repeat(5000))
    const status = await readConsoleMenu(drive())
    if (status.status !== 'ok') throw new Error('expected ok')
    expect(status.saved).toBe(false)
    expect(status.notes.join(' ')).toContain('too big')
  })

  it('reading 10,000 games counts them without changing anything on the card', async () => {
    // 10,000 small files in one folder, and a few in another; the names carry no special characters.
    for (let i = 0; i < 10_000; i++) await put(`gba/Game ${String(i).padStart(5, '0')}.gba`, '')
    const before = await treeHash()
    const status = await readConsoleMenu(drive())
    expect(await treeHash()).toBe(before)
    if (status.status !== 'ok') throw new Error('expected ok')
    expect(status.rows.find((r) => r.folder === 'gba')?.games).toBe(10_001)
  }, 120_000)
})

describe('saving the console list', () => {
  beforeEach(async () => {
    await installHelper(drive(), 'technical')
  })

  it('writes the hidden list and sort, and leaves the other settings as they were', async () => {
    await put('rk3326-studio/settings.conf', 'format=1\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\nsome-other=kept\n')
    const version = (await readConsoleMenu(drive()))
    if (version.status !== 'ok') throw new Error('expected ok')
    const outcome = await saveConsoleMenu(drive(), ['snes'], 'alpha', version.version, ['gba', 'snes'])
    expect(outcome).toEqual({ status: 'done' })
    const text = await settingsText()
    expect(text).toContain('hidden=snes\nsort=alpha\n')
    expect(text).toContain('volume=40')
    expect(text).toContain('backgrounds=every-start')
    expect(text).toContain('screensaver=1')
    expect(text).toContain('recordGames=1')
    expect(text).toContain('some-other=kept')
    const again = await readConsoleMenu(drive())
    if (again.status !== 'ok') throw new Error('expected ok')
    expect(again.hidden).toEqual(['snes'])
    expect(again.rows.find((r) => r.folder === 'snes')?.hidden).toBe(true)
  })

  it('with no games on this card, the save checks against every known console', async () => {
    await rm(join(games, 'snes'), { recursive: true, force: true })
    await rm(join(games, 'gba'), { recursive: true, force: true })
    const version = await readConsoleMenu(drive())
    if (version.status !== 'ok') throw new Error('expected ok')
    expect(version.rows).toEqual([])
    // The handheld's menu holds single-part folder names only; nested folders such as pico-8/carts are not in it yet.
    const everyKnown = allConsoles().map((c) => c.folder).filter((f) => !f.includes('/'))
    const all = everyKnown.filter((f) => f !== 'snes')
    expect(await saveConsoleMenu(drive(), everyKnown, 'none', version.version, everyKnown)).toEqual({ status: 'failed', reason: 'all-hidden' })
    expect(await saveConsoleMenu(drive(), all, 'none', version.version, everyKnown)).toEqual({ status: 'done' })
  })

  it('refuses when the games could not be counted before the save', async () => {
    const before = await treeHash()
    const version = await readConsoleMenu(drive())
    if (version.status !== 'ok') throw new Error('expected ok')
    expect(await saveConsoleMenu(drive(), ['snes'], 'none', version.version, null)).toEqual({ status: 'failed', reason: 'games-unreadable' })
    expect(await treeHash()).toBe(before)
  })

  it('refuses to hide every console on the card, and changes nothing', async () => {
    const before = await treeHash()
    const version = await readConsoleMenu(drive())
    if (version.status !== 'ok') throw new Error('expected ok')
    const outcome = await saveConsoleMenu(drive(), ['gba', 'snes'], 'none', version.version, ['gba', 'snes'])
    expect(outcome).toEqual({ status: 'failed', reason: 'all-hidden' })
    expect(await treeHash()).toBe(before)
  })

  it('refuses when the settings file is missing, and writes nothing', async () => {
    await rm(join(games, 'rk3326-studio', 'settings.conf'))
    const before = await treeHash()
    const outcome = await saveConsoleMenu(drive(), ['snes'], 'none', null, ['gba', 'snes'])
    expect(outcome).toEqual({ status: 'failed', reason: 'settings-unreadable' })
    expect(await treeHash()).toBe(before)
  })

  it('refuses a settings file that is too big, and writes nothing', async () => {
    await put('rk3326-studio/settings.conf', '#'.repeat(5000))
    const before = await treeHash()
    const version = await readConsoleMenu(drive())
    expect(version.status).toBe('ok')
    const outcome = await saveConsoleMenu(drive(), ['snes'], 'none', null, ['gba', 'snes'])
    expect(outcome).toEqual({ status: 'failed', reason: 'settings-unreadable' })
    expect(await treeHash()).toBe(before)
  })

  it('refuses when the settings changed since they were read', async () => {
    const version = await readConsoleMenu(drive())
    if (version.status !== 'ok') throw new Error('expected ok')
    await put('rk3326-studio/settings.conf', 'format=1\nvolume=\n')
    const outcome = await saveConsoleMenu(drive(), ['snes'], 'none', version.version, ['gba', 'snes'])
    expect(outcome).toEqual({ status: 'changed' })
  })

  it('refuses names that are not known consoles, paths, and unknown sort orders', async () => {
    const before = await treeHash()
    for (const hidden of [['../rk3326-studio'], ['Snes'], ['snes/..'], ['no-such-console'], ['snes', 'alg\n'], 'snes']) {
      expect(await saveConsoleMenu(drive(), hidden, 'none', null, ['gba'])).toEqual({ status: 'failed', reason: 'invalid' })
    }
    expect(await saveConsoleMenu(drive(), ['snes'], 'sideways', null, ['gba'])).toEqual({ status: 'failed', reason: 'invalid' })
    expect(await saveConsoleMenu(drive(), ['snes'], 'none', 'not-a-hash', ['gba'])).toEqual({ status: 'failed', reason: 'invalid' })
    expect(await treeHash()).toBe(before)
  })
})
