import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chosenTheme, DEFAULT_SETTINGS, formatSettings, isThemeName, parseFull, saveSettings, saveTheme } from '../src/core/handheld'
import { themeReady } from '../src/core/theme-video'
import type { Drive } from '../src/core/types'

// The theme the handheld uses is one "theme=" line in settings.conf, set from the Tools tab. These tests cover the
// desktop side: the line's shape, saving it without touching other lines, and the check that a theme can be used.

let base: string
let fs: string

function drive(): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
  }
}
function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}
function read(rel: string): string {
  return readFileSync(join(fs, rel), 'utf8')
}

describe('theme name', () => {
  it('accepts plain folder names and refuses anything that could be a path or markup', () => {
    expect(isThemeName('es-theme-two')).toBe(true)
    expect(isThemeName('Pixel Art 2.0')).toBe(true)
    expect(isThemeName('')).toBe(false)
    expect(isThemeName('.hidden')).toBe(false)
    expect(isThemeName('../other')).toBe(false)
    expect(isThemeName('a/b')).toBe(false)
    expect(isThemeName('a\\b')).toBe(false)
    expect(isThemeName('x" /><string name="Evil')).toBe(false)
    expect(isThemeName('x'.repeat(81))).toBe(false)
    expect(isThemeName(42)).toBe(false)
  })
})

describe('theme line in settings.conf', () => {
  it('is read back, and left out when the menu\'s own theme is chosen', () => {
    const text = formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1_800_000_000, 'es-theme-two')
    expect(text).toContain('\ntheme=es-theme-two\n')
    expect(parseFull(text).theme).toBe('es-theme-two')
    expect(formatSettings(DEFAULT_SETTINGS, false, {}, [], undefined, 1_800_000_000, null)).not.toMatch(/^theme=/m)
  })

  it('a theme line that is not a plain name is not read', () => {
    expect(parseFull('theme=../x\n').theme).toBeNull()
    expect(parseFull('theme=x" /><string name="Evil" value="1\n').theme).toBeNull()
    expect(parseFull('theme=good\ntheme=../bad\n').theme).toBe('good')
  })

  it('keeps the theme line when other settings are saved', () => {
    const kept = parseFull('theme=es-theme-two\nvolume=20\n')
    const text = formatSettings(kept.settings, false, kept.choices, kept.kept, kept.menu, 1_800_000_000, kept.theme)
    expect(parseFull(text).theme).toBe('es-theme-two')
    expect(parseFull(text).settings.startupVolume).toBe(20)
  })
})

describe('saving the theme on the card', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-theme-desk-'))
    fs = join(base, 'fs')
    mkdirSync(join(fs, 'roms'), { recursive: true })
    put('roms/themes/es-theme-two/theme.xml', '<theme/>\n')
  })
  afterEach(() => {
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('sets the line, keeps the other lines, and turning it off removes only that line', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\nvolume=30\nbackgrounds=every-start\nscreensaver=1\nrecordGames=0\nset.rewind=true\n')
    expect(await saveTheme(drive(), 'es-theme-two')).toEqual({ status: 'done' })
    expect(await chosenTheme(drive())).toEqual({ name: 'es-theme-two', readable: true })
    const after = read('roms/rk3326-studio/settings.conf')
    expect(after).toContain('volume=30')
    expect(after).toContain('backgrounds=every-start')
    expect(after).toContain('set.rewind=true')
    expect(await saveTheme(drive(), null)).toEqual({ status: 'done' })
    expect(await chosenTheme(drive())).toEqual({ name: null, readable: true })
    expect(read('roms/rk3326-studio/settings.conf')).not.toMatch(/^theme=/m)
    expect(read('roms/rk3326-studio/settings.conf')).toContain('volume=30')
  })

  it('a name that is not plain is refused and nothing is written', async () => {
    expect(await saveTheme(drive(), '../etc')).toEqual({ status: 'failed', reason: 'invalid' })
  })

  it('saving the other settings keeps the chosen theme', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\ntheme=es-theme-two\n')
    const text = read('roms/rk3326-studio/settings.conf')
    const parsed = parseFull(text)
    const version = createHash('sha256').update(readFileSync(join(fs, 'roms/rk3326-studio/settings.conf'))).digest('hex')
    expect(await saveSettings(drive(), { ...parsed.settings, startupVolume: 50 }, version, parsed.choices)).toEqual({ status: 'done' })
    expect(await chosenTheme(drive())).toEqual({ name: 'es-theme-two', readable: true })
  })

  it('a settings file that is too big is not replaced', async () => {
    put('roms/rk3326-studio/settings.conf', 'format=1\n' + '#'.repeat(5000) + '\n')
    const before = read('roms/rk3326-studio/settings.conf')
    expect((await saveTheme(drive(), 'es-theme-two')).status).toBe('failed')
    expect(read('roms/rk3326-studio/settings.conf')).toBe(before)
  })

  it('a theme is usable only with a readable theme.xml on the card', async () => {
    expect(await themeReady(drive(), 'es-theme-two')).toEqual({ ok: true })
    const gone = await themeReady(drive(), 'no-such-theme')
    expect(gone.ok).toBe(false)
    expect(gone.ok === false && gone.reason).toContain('not on the card any more')
    put('roms/themes/empty-theme/readme.txt', 'no xml here\n')
    const noXml = await themeReady(drive(), 'empty-theme')
    expect(noXml.ok === false && noXml.reason).toContain('no theme.xml')
  })

  it('reports a card it cannot read as unknown, not as no theme', async () => {
    const result = await chosenTheme({ ...drive(), partitions: [] })
    expect(result).toEqual({ name: null, readable: false })
  })
})
