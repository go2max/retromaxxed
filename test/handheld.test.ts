import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyPlan, listChanges, planArchive, undoChange } from '../src/core/changes'
import {
  addBackground,
  buildApp,
  buildHelper,
  DEFAULT_SETTINGS,
  formatSettings,
  HELPER_FILE,
  HELPER_VERSION,
  installHelper,
  parseSettings,
  readHandheld,
  removeBackground,
  requestRemoval,
  saveSettings
} from '../src/core/handheld'
import type { Drive } from '../src/core/types'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 1)])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 2)])

let root: string
let games: string

function cardWith(parts: { label: string; mountPath: string | null }[], overrides: Partial<Drive> = {}): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: parts.map((p) => ({ label: p.label, filesystem: 'exFAT', size: 16_000_000_000, mountPath: p.mountPath })),
    ...overrides
  }
}

function drive(): Drive {
  return cardWith([{ label: 'EASYROMS', mountPath: games }])
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-handheld-'))
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'themes', 'es-theme-x', 'art'), { recursive: true })
  await writeFile(join(games, 'themes', 'es-theme-x', 'theme.xml'),
    '<theme><view name="system"><image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image></view></theme>')
  await writeFile(join(games, 'themes', 'es-theme-x', 'art', 'bg.png'), PNG)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('settings file', () => {
  it('reads plain key=value lines, keeps defaults for bad values, and never runs anything', () => {
    const parsed = parseSettings('format=1\nvolume=$(rm -rf x)\nvolume=150\nvolume=42\nbackgrounds=every-day\nscreensaver=yes\nrecordGames=1\nremove=1\n')
    expect(parsed.settings).toEqual({ startupVolume: 42, timeZone: null, backgrounds: 'every-day', screensaver: false, recordGames: true, saveCopies: false, setClock: false })
    expect(parsed.removeRequested).toBe(true)
  })

  it('writes what it reads, and keeps a removal request', () => {
    const text = formatSettings({ startupVolume: null, timeZone: null, backgrounds: 'every-start', screensaver: true, recordGames: false, saveCopies: false, setClock: false }, true)
    expect(parseSettings(text)).toEqual({
      settings: { startupVolume: null, timeZone: null, backgrounds: 'every-start', screensaver: true, recordGames: false, saveCopies: false, setClock: false },
      removeRequested: true
    })
    expect(text).toContain('volume=\n')
  })

  it('reads and writes the time zone, and refuses a name that could leave the zone folder', () => {
    expect(parseSettings('format=1\ntimezone=Europe/London\n').settings.timeZone).toBe('Europe/London')
    expect(parseSettings('timezone=../../etc/hosts\n').settings.timeZone).toBeNull()
    expect(parseSettings('timezone=/etc/localtime\n').settings.timeZone).toBeNull()
    expect(parseSettings('timezone=Europe/London/..\n').settings.timeZone).toBeNull()
    expect(parseSettings('timezone=-x\n').settings.timeZone).toBeNull()
    expect(parseSettings('timezone=$(rm -rf x)\n').settings.timeZone).toBeNull()
    const text = formatSettings({ ...DEFAULT_SETTINGS, timeZone: 'America/Port-au-Prince' }, false)
    expect(text).toContain('timezone=America/Port-au-Prince\n')
    expect(parseSettings(text).settings.timeZone).toBe('America/Port-au-Prince')
    expect(formatSettings(DEFAULT_SETTINGS, false)).toContain('timezone=\n')
  })
})

describe('the bundled app', () => {
  it('carries the version on every script and matches the app', () => {
    const helper = buildHelper()
    expect(helper).toContain(`# Version: ${HELPER_VERSION}\n`)
    expect(helper).not.toContain('@@HELPER_VERSION@@')
    // The payloads carry the same number, filled in at build time.
    expect(helper).toContain(`HELPER_VERSION="${HELPER_VERSION}"`)
    expect(helper.split('#@@PAYLOADS@@').length).toBe(1)
    for (const name of ['PAYLOAD_BOOT', 'PAYLOAD_GAME_START', 'PAYLOAD_GAME_END']) {
      expect(helper).toContain(`${name}=$(cat <<'RK3326_STUDIO_EOF_${name}'`)
    }
    expect(helper).not.toContain('\r')
  })

  it('keeps every script file with LF line endings and the project name, licence and version lines', async () => {
    const dir = join(__dirname, '..', 'handheld')
    const screens = (await readdir(join(dir, 'screens'))).map((n) => join(dir, 'screens', n))
    const files = [join(dir, 'app.sh'), join(dir, 'payload', 'boot.sh'), join(dir, 'payload', 'game-start.sh'), join(dir, 'payload', 'game-end.sh'), ...screens]
    for (const file of files) {
      const text = await readFile(file, 'utf8')
      expect(text, file).not.toContain('\r')
      expect(text.split('\n').slice(0, 4).join('\n'), file).toMatch(/RetroMaxxed/)
      expect(text, file).toMatch(/Licence: GPL-3\.0-only/)
      expect(text, file).toContain('# Version: @@HELPER_VERSION@@')
    }
  })

  it('builds one app with the version filled in everywhere, and one entry line per screen', async () => {
    const app = buildApp()
    expect(app).not.toContain('@@HELPER_VERSION@@')
    expect(app).not.toContain('#@@SCREENS@@')
    expect(app).not.toContain('#@@PAYLOADS@@')
    expect(app).toContain(`APP_VERSION="${HELPER_VERSION}"`)
    const dir = join(__dirname, '..', 'handheld', 'screens')
    const names = (await readdir(dir)).sort()
    expect(names.length).toBeGreaterThanOrEqual(5)
    for (const name of names) {
      const text = await readFile(join(dir, name), 'utf8')
      expect(text.match(/^screen_entry /gm) ?? [], name).toHaveLength(1)
    }
    // Every screen is in the app, and the menu is filled in the order of the file names.
    const entries = [...app.matchAll(/^screen_entry "([^"]+)" (\S+)$/gm)].map((m) => m[1])
    expect(entries).toEqual(['Leaderboard', 'Badges', 'What next?', 'Clean up Last Played', 'Bring back a save', "Use the computer's internet", 'Let the computer see this screen', 'Status', 'Facts for the project', 'Sleep and battery test', 'Find a game', 'Test this handheld', 'Find duplicates'])
  })
})

describe('readHandheld', () => {
  it('only looks when a card has just been opened: not one file is written or changed', async () => {
    await installHelper(drive(), 'technical')
    const all = async () => {
      const out: string[] = []
      for (const name of (await readdir(games, { recursive: true })).sort()) {
        const info = await stat(join(games, name))
        out.push(`${name} ${info.isFile() ? (await readFile(join(games, name))).toString('base64') : ''} ${info.mtimeMs}`)
      }
      return out
    }
    // A theme added since: the ordinary read would write the themes list for the handheld app.
    await mkdir(join(games, 'themes', 'es-theme-new'), { recursive: true })
    await writeFile(join(games, 'themes', 'es-theme-new', 'theme.xml'), '<theme><view name="system"><image name="background"><path>./bg.png</path><pos>0 0</pos><size>1 1</size></image></view></theme>')
    await writeFile(join(games, 'themes', 'es-theme-new', 'bg.png'), PNG)
    const before = await all()
    expect((await readHandheld(drive(), { refreshThemes: false })).helper).not.toBe('not-installed')
    expect(await all()).toEqual(before)
    await readHandheld(drive())
    expect(await all()).not.toEqual(before)
  })

  it('reports not installed on a card with no helper, and the pictures and themes it has', async () => {
    const status = await readHandheld(drive())
    expect(status.helper).toBe('not-installed')
    expect(status.themes).toEqual([{ theme: 'es-theme-x', places: 1 }])
    expect(status.backgrounds).toEqual([])
    expect(status.settings.backgrounds).toBe('off')
  })

  it('moves from waiting to ready once the helper has run, and to outdated when the card has an older one', async () => {
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    expect((await readHandheld(drive())).helper).toBe('waiting')
    await mkdir(join(games, 'rk3326-studio'), { recursive: true })
    await writeFile(join(games, 'rk3326-studio', 'helper.json'), JSON.stringify({ format: 1, version: HELPER_VERSION }))
    expect((await readHandheld(drive())).helper).toBe('ready')
    const tool = join(games, 'tools', HELPER_FILE)
    await writeFile(tool, (await readFile(tool, 'utf8')).replace(`# Version: ${HELPER_VERSION}`, '# Version: 0.0.1'))
    expect((await readHandheld(drive())).helper).toBe('outdated')
  })

  it('refuses a card with two games partitions, and says why', async () => {
    const second = join(root, 'EEROMS')
    await mkdir(second, { recursive: true })
    const two = cardWith([{ label: 'EASYROMS', mountPath: games }, { label: 'EEROMS', mountPath: second }])
    const status = await readHandheld(two)
    expect(status.notes.join(' ')).toContain('more than one games partition')
    expect(await installHelper(two)).toEqual({ status: 'failed', reason: 'not-supported' })
  })

  it('refuses a drive that is not a card', async () => {
    const status = await readHandheld(cardWith([{ label: 'EASYROMS', mountPath: games }], { system: true }))
    expect(status.helper).toBe('not-installed')
    expect(status.notes.join(' ')).toContain('runs your computer')
  })
})

describe('installing on the card', () => {
  it('puts one app in the tools folder under the name the Tools menu shows', async () => {
    await mkdir(join(games, 'tools'), { recursive: true })
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    expect(await readdir(join(games, 'tools'))).toEqual([HELPER_FILE])
    expect(HELPER_FILE).toBe('RetroMaxxed.sh')
  })

  it('a different file with the same name is never replaced', async () => {
    await mkdir(join(games, 'tools'), { recursive: true })
    await writeFile(join(games, 'tools', HELPER_FILE), '#!/bin/bash\necho mine\n')
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'failed', reason: 'other' })
    expect(await readFile(join(games, 'tools', HELPER_FILE), 'utf8')).toContain('echo mine')
  })
})

describe('saving settings', () => {
  it('saves when the version matches, and says changed when it does not', async () => {
    await installHelper(drive(), 'technical')
    const first = await readHandheld(drive())
    expect(await saveSettings(drive(), { ...first.settings, startupVolume: 30 }, 'a'.repeat(64))).toEqual({ status: 'changed' })
    expect(await saveSettings(drive(), { ...first.settings, startupVolume: 30 }, first.version)).toEqual({ status: 'done' })
    const second = await readHandheld(drive())
    expect(second.settings.startupVolume).toBe(30)
    expect(second.version).not.toBe(first.version)
  })

  it('refuses values that are not allowed', async () => {
    await installHelper(drive(), 'technical')
    const s = (await readHandheld(drive())).settings
    expect(await saveSettings(drive(), { ...s, startupVolume: 101 }, null)).toEqual({ status: 'failed', reason: 'invalid' })
    expect(await saveSettings(drive(), { ...s, backgrounds: 'often' as never }, null)).toEqual({ status: 'failed', reason: 'invalid' })
    expect(await saveSettings(drive(), s, 'not-a-version')).toEqual({ status: 'failed', reason: 'invalid' })
  })

  it('keeps a removal request when settings are saved', async () => {
    await installHelper(drive(), 'technical')
    const before = await readHandheld(drive())
    expect(await requestRemoval(drive())).toEqual({ status: 'done' })
    const asked = await readHandheld(drive())
    expect(asked.notes.join(' ')).toContain('Removal is waiting')
    expect(await saveSettings(drive(), { ...asked.settings, screensaver: true }, asked.version)).toEqual({ status: 'done' })
    expect((await readHandheld(drive())).notes.join(' ')).toContain('Removal is waiting')
    expect(before.version).not.toBe(asked.version)
  })

  it('removal is not asked for when the helper is not on the card', async () => {
    expect(await requestRemoval(drive())).toEqual({ status: 'done' })
    await expect(readFile(join(games, 'rk3326-studio', 'settings.conf'), 'utf8')).rejects.toThrow()
  })
})

describe('background pictures', () => {
  it('adds a PNG or JPEG under a new name and lists it', async () => {
    expect(await addBackground(drive(), 'My Hill "Sunset" & é', PNG)).toEqual({ status: 'done' })
    expect(await addBackground(drive(), 'sky', JPG)).toEqual({ status: 'done' })
    const status = await readHandheld(drive())
    expect(status.backgrounds.map((p) => p.name).sort()).toEqual(expect.arrayContaining(['sky']))
    expect(status.backgrounds).toHaveLength(2)
    for (const pic of status.backgrounds) expect(pic.size).toBeGreaterThan(0)
  })

  it('refuses anything that is not a picture, or is too big', async () => {
    expect(await addBackground(drive(), 'text', Buffer.from('hello world, not a picture'))).toEqual({ status: 'failed', reason: 'invalid' })
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024, 3)])
    expect(await addBackground(drive(), 'big', big)).toEqual({ status: 'failed', reason: 'invalid' })
  })

  it('moves a removed picture into the archive, not out of existence, and leaves the change history working', async () => {
    await addBackground(drive(), 'gone', PNG)
    const [picture] = (await readHandheld(drive())).backgrounds
    expect(await removeBackground(drive(), picture!.id)).toEqual({ status: 'done' })
    expect((await readHandheld(drive())).backgrounds).toEqual([])
    const archived = await readdir(join(games, '.rk3326-studio', 'archive', 'backgrounds'))
    expect(archived).toEqual([picture!.id])

    // A set-aside change, made after the archive exists, can still be listed and put back.
    await mkdir(join(games, 'snes'), { recursive: true })
    await writeFile(join(games, 'snes', 'Game.sfc'), 'rom bytes')
    const plan = await planArchive(drive(), ['snes/Game.sfc'])
    expect(plan.steps).toHaveLength(1)
    expect(await applyPlan(drive(), plan)).toMatchObject({ status: 'done' })
    expect((await listChanges(drive())).map((c) => c.id)).toEqual([plan.id])
    expect(await undoChange(drive(), plan.id)).toMatchObject({ status: 'done' })
    expect(await readFile(join(games, 'snes', 'Game.sfc'), 'utf8')).toBe('rom bytes')
    expect(await readdir(join(games, '.rk3326-studio', 'archive', 'backgrounds'))).toEqual([picture!.id])
  })

  it('refuses an id that is not a picture name, and never leaves the folder', async () => {
    expect(await removeBackground(drive(), '../../secret.png')).toEqual({ status: 'failed', reason: 'invalid' })
    expect(await removeBackground(drive(), 'notes.txt')).toEqual({ status: 'failed', reason: 'invalid' })
  })
})
