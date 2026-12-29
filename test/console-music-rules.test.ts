import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, formatSettings, parseFull, saveSettings } from '../src/core/handheld'
import { SOUND_SETTINGS, settingById } from '../src/core/handheld-catalogue'
import { consoleView, type ConsoleRow } from '../src/core/menu-music'
import { analyseThemeSounds } from '../src/core/themes'
import type { Drive } from '../src/core/types'

/*
 * The music rules, as EmulationStation's music code does them with "Only play system-specific music folder" on
 * (ArkOS source: AudioManager.cpp, Settings.cpp; dArkOS may differ). Tested on a fake card. Not tested on a handheld.
 */

const ID3 = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(200, 7)])
const OGG = Buffer.concat([Buffer.from('OggS\x00\x02', 'latin1'), Buffer.alloc(200, 9)])

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-music-rules-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'rules-card',
    name: 'Rules card',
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

function rowFor(rows: ConsoleRow[], folderName: string): ConsoleRow {
  const row = rows.find((r) => r.folder === folderName)
  if (!row) throw new Error(`no row for ${folderName}`)
  return row
}

describe('the music pool, with the setting on', () => {
  it('a console with no folder of its own still plays the files directly in bgmusic', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('shared')
    expect(row.sharedPlaying).toBe(1)
    expect(row.message).not.toMatch(/plays nothing|silent/)
  })

  it('a console folder plus the files directly in bgmusic is one pool, and says so', async () => {
    await folder('gb')
    await put('bgmusic/gb/a.mp3', ID3)
    await put('bgmusic/shared.ogg', OGG)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('own')
    expect(row.message).toBe('Random pick from 1 track in bgmusic/gb and 1 directly in bgmusic.')
  })

  it("a folder named GB counts for gb only where the card's own file system ignores capitals, as exFAT does", async () => {
    await folder('gb')
    await put('bgmusic/GB/a.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    const ignoresCapitals = existsSync(join(games, 'bgmusic', 'gb', 'a.mp3'))
    expect(row.state).toBe(ignoresCapitals ? 'own' : 'none')
    expect(row.ownTracks).toHaveLength(ignoresCapitals ? 1 : 0)
  })

  it('with nothing directly in bgmusic, no folder and no theme music, it says the console is most likely silent', async () => {
    await folder('gb')
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('none')
    expect(row.message).toMatch(/Most likely silent here/)
  })

  it('says the setting is an assumption, and what off does', async () => {
    await folder('gb')
    const view = await consoleView(drive)
    expect(view.message).toMatch(/assume the setting/)
    expect(view.message).toMatch(/Off: every track in bgmusic and all its subfolders is one random pool/)
  })
})

describe('the theme plays its own music first', () => {
  it('a folder named in the theme system view counts as theme music, and the bgmusic folders are not used', async () => {
    await folder('gb')
    await put('bgmusic/gb/a.mp3', ID3)
    await put('bgmusic/shared.mp3', ID3)
    await put('themes/gb/theme.xml', '<theme><view name="system"><sound name="directory"><path>./music</path></sound></view></theme>')
    await put('themes/gb/music/loop.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('theme')
    expect(row.themeMusic).toBe(1)
  })

  it('a single file named as bgsound counts as one', async () => {
    await folder('gb')
    await put('themes/gb/theme.xml', '<theme><view name="system"><sound name="bgsound"><path>./loop.ogg</path></sound></view></theme>')
    await put('themes/gb/loop.ogg', OGG)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('theme')
    expect(row.themeMusic).toBe(1)
  })

  it('a named file that is not on the card counts as nothing, so the folders are used', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    await put('themes/gb/theme.xml', '<theme><view name="system"><sound name="bgsound"><path>./missing.ogg</path></sound></view></theme>')
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.themeMusic).toBe(0)
    expect(row.state).toBe('shared')
  })

  it('music named outside the system view is not theme music', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    await put('themes/gb/theme.xml', '<theme><view name="gamelist"><sound name="directory"><path>./music</path></sound></view></theme>')
    await put('themes/gb/music/loop.mp3', ID3)
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.state).toBe('shared')
  })

  it('a theme path that leaves the theme is not followed', async () => {
    await folder('gb')
    await put('bgmusic/shared.mp3', ID3)
    await put('music/outside.mp3', ID3)
    await put('themes/gb/theme.xml', '<theme><view name="system"><sound name="directory"><path>../../music</path></sound></view></theme>')
    const row = rowFor((await consoleView(drive)).rows, 'gb')
    expect(row.themeMusic).toBe(0)
  })

  it('the theme reader follows includes and reads only the system view', () => {
    const xml = new Map<string, string>([
      ['theme.xml', '<theme><include>sounds.xml</include></theme>'],
      ['sounds.xml', '<theme><view name="system,gamelist"><sound name="directory"><path>./tunes</path></sound></view></theme>']
    ])
    expect(analyseThemeSounds(xml)).toEqual([{ kind: 'directory', path: 'tunes' }])
  })

  it('odd names in the theme path are read as text and checked, not joined as a path', () => {
    const xml = new Map<string, string>([['theme.xml', '<theme><view name="system"><sound name="directory"><path>./Zelda\'s théme</path></sound></view></theme>']])
    expect(analyseThemeSounds(xml)).toEqual([{ kind: 'directory', path: "Zelda's théme" }])
  })
})

describe('the setting on the card', () => {
  let base: string
  let fs: string

  function cardDrive(): Drive {
    return {
      id: 'card',
      name: 'Card',
      size: 16e9,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
    }
  }
  function settingsText(): string {
    return readFileSync(join(fs, 'roms', 'rk3326-studio', 'settings.conf'), 'utf8')
  }
  /** The version the card's settings file is saved against (a hash of its bytes), as the Handheld tab reads it. */
  function versionNow(): string | null {
    try {
      return createHash('sha256').update(readFileSync(join(fs, 'roms', 'rk3326-studio', 'settings.conf'))).digest('hex')
    } catch {
      return null
    }
  }
  function put2(rel: string, text: string): void {
    const path = join(fs, rel)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-persystem-'))
    fs = join(base, 'fs')
    mkdirSync(join(fs, 'roms'), { recursive: true })
  })
  afterEach(() => {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('is in the catalogue as one es bool line for audio.persystem, on and off, with the sound list', () => {
    const entry = settingById('persystem_music')!
    expect(SOUND_SETTINGS).toContain(entry)
    expect(entry).toMatchObject({ file: 'es_settings', key: 'audio.persystem', style: 'es', tag: 'bool' })
    expect(entry.values.map((v) => v.value)).toEqual(['true', 'false'])
  })

  it('turning it on writes one line, keeps the other lines, and turning it off removes the choice again', async () => {
    put2('roms/rk3326-studio/settings.conf', 'format=1\nvolume=30\nbackgrounds=every-start\nscreensaver=1\nrecordGames=0\nset.rewind=true\n')
    const current = parseFull(settingsText())
    const on = await saveSettings(cardDrive(), current.settings, versionNow(), { ...current.choices, persystem_music: 'true' })
    expect(on.status).toBe('done')
    expect(settingsText()).toContain('set.persystem_music=true')
    expect(settingsText()).toContain('set.rewind=true')
    expect(settingsText()).toContain('volume=30')

    const after = parseFull(settingsText())
    const { persystem_music: _gone, ...rest } = after.choices
    const off = await saveSettings(cardDrive(), after.settings, versionNow(), rest)
    expect(off.status).toBe('done')
    expect(settingsText()).not.toContain('persystem_music')
    expect(settingsText()).toContain('set.rewind=true')
  })

  it('giving back the old value: a choice that was "false" is put back as "false", not removed', async () => {
    put2('roms/rk3326-studio/settings.conf', formatSettings(DEFAULT_SETTINGS, false, { persystem_music: 'false' }, [], undefined, undefined, null))
    const before = parseFull(settingsText())
    expect(before.choices.persystem_music).toBe('false')
    await saveSettings(cardDrive(), before.settings, versionNow(), { ...before.choices, persystem_music: 'true' })
    expect(parseFull(settingsText()).choices.persystem_music).toBe('true')
    // The undo: the value that was there before the change.
    const latest = parseFull(settingsText())
    await saveSettings(cardDrive(), latest.settings, versionNow(), { ...latest.choices, persystem_music: 'false' })
    expect(parseFull(settingsText()).choices.persystem_music).toBe('false')
  })

  it('a value that is not on the list is refused and nothing is written', async () => {
    put2('roms/rk3326-studio/settings.conf', 'format=1\nvolume=30\n')
    const before = settingsText()
    const current = parseFull(before)
    const bad = await saveSettings(cardDrive(), current.settings, versionNow(), { persystem_music: 'yes' })
    expect(bad.status).toBe('failed')
    expect(settingsText()).toBe(before)
  })

  it('the helper boot script accepts a dotted name for an es key, and nothing else new', () => {
    const boot = readFileSync(join(process.cwd(), 'handheld', 'payload', 'boot.sh'), 'utf8')
    expect(boot).toMatch(/es\)\s*\n\s*# EmulationStation's own names may have a dot[\s\S]*?\*\[!A-Za-z0-9_\.\]\*/)
    expect(boot).toMatch(/ra\) case "\$b" in ''\|\*\[!A-Za-z0-9_\]\*\) return 1 ;; esac ;;/)
  })
})
