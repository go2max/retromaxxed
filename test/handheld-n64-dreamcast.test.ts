import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper, handheldTable } from '../src/core/handheld'
import { ALL_SETTINGS, DREAMCAST_SETTINGS, N64_SETTINGS } from '../src/core/handheld-catalogue'

// The standalone N64 (Mupen64Plus) and Dreamcast (Flycast) settings. Each file below is made up, shaped like the real
// one. The boot script runs under bash against a fake root, so these tests run on Linux only, like the others.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const N64 = 'home/ark/.config/mupen64plus/mupen64plus.cfg'
const DC = 'home/ark/.config/flycast/emu.cfg'

const N64_SAMPLE = [
  '[Core]',
  'SkipFrame = True',
  'maxframeskip = 1',
  '',
  '[Video-General]',
  'ScreenWidth = 640',
  '',
  '[Video-Rice]',
  'Version = 1',
  'SkipFrame = False',
  'ResolutionWidth = "960"',
  '',
  '[Video-Glide64mk2]',
  'autoframeskip = False',
  'maxframeskip = 0',
  ''
].join('\n')

const DC_SAMPLE = [
  '[config]',
  'pvr.AutoSkipFrame = 0',
  'rend.Resolution = 480',
  'rend.ModifierVolumes = yes',
  'rend.Fog = yes',
  '',
  '[window]',
  'width = 640',
  'height = 480',
  ''
].join('\n')

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

d('N64 and Dreamcast settings in the catalogue', () => {
  it('has the two N64 and three Dreamcast settings, each in its own list', () => {
    expect(N64_SETTINGS.map((e) => e.id)).toEqual(['n64_rice_skip', 'n64_glide_skip'])
    expect(DREAMCAST_SETTINGS.map((e) => e.id)).toEqual(['dc_resolution', 'dc_auto_skip', 'dc_shadows'])
    expect(ALL_SETTINGS.length).toBe(ALL_SETTINGS.filter((e) => e.style !== 'ini' || e.file).length)
  })

  it('names the file, section and key that the sources confirmed', () => {
    expect(N64_SETTINGS.map((e) => [e.file, e.section, e.key])).toEqual([
      ['mupen64plus', 'Video-Rice', 'SkipFrame'],
      ['mupen64plus', 'Video-Glide64mk2', 'maxframeskip']
    ])
    expect(DREAMCAST_SETTINGS.map((e) => [e.file, e.section, e.key])).toEqual([
      ['flycast', 'config', 'rend.Resolution'],
      ['flycast', 'config', 'pvr.AutoSkipFrame'],
      ['flycast', 'config', 'rend.ModifierVolumes']
    ])
  })

  it('writes the table row with the section in the style, and the values as the card names them', () => {
    expect(handheldTable()).toContain("'n64_rice_skip|mupen64plus|SkipFrame|ini:Video-Rice|-|false true'")
    expect(handheldTable()).toContain("'dc_shadows|flycast|rend.ModifierVolumes|ini:config|-|yes no'")
  })

  it('every help text is one line that ends in a full stop', () => {
    for (const entry of [...N64_SETTINGS, ...DREAMCAST_SETTINGS]) {
      expect(entry.help).toMatch(/\.$/)
      expect(entry.help).not.toMatch(/[\r\n]/)
    }
  })
})

d('the boot script with N64 and Dreamcast settings', () => {
  let base: string
  let fs: string
  let bin: string

  function put(rel: string, text: string): void {
    mkdirSync(join(fs, rel, '..'), { recursive: true })
    writeFileSync(join(fs, rel), text)
  }
  function read(rel: string): string {
    return readFileSync(join(fs, rel), 'utf8')
  }
  function exists(rel: string): boolean {
    return existsSync(join(fs, rel))
  }
  function settingsConf(lines: string[]): void {
    put('roms/rk3326-studio/settings.conf', ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0', ...lines].join('\n') + '\n')
  }
  function boot(stage = 'before', extra: Record<string, string> = {}) {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, ...extra },
      encoding: 'utf8',
      timeout: 120_000
    })
  }
  function notes(): string | null {
    return exists('roms/rk3326-studio/handheld-changes.txt') ? read('roms/rk3326-studio/handheld-changes.txt') : null
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-n64dc-boot-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    // pgrep says "running" for Mupen64Plus when FAKE_MUPEN is set, for Flycast when FAKE_FLYCAST is set. Anything else: no.
    writeFileSync(
      join(bin, 'pgrep'),
      '#!/bin/bash\ncase "$*" in *mupen64plus*) [ -n "$FAKE_MUPEN" ] && exit 0 ;; *flycast*) [ -n "$FAKE_FLYCAST" ] && exit 0 ;; esac\nexit 1\n'
    )
    writeFileSync(join(bin, 'systemctl'), '#!/bin/bash\nexit 0\n')
    for (const name of ['pgrep', 'systemctl']) chmodSync(join(bin, name), 0o755)
    const bundle = buildHelper()
    const start = bundle.indexOf("PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n")
    const end = bundle.indexOf('\nRK3326_STUDIO_EOF_PAYLOAD_BOOT\n', start)
    const body = bundle.slice(start + "PAYLOAD_BOOT=$(cat <<'RK3326_STUDIO_EOF_PAYLOAD_BOOT'\n".length, end)
    put('usr/local/bin/rk3326-studio-boot', body.replace('@@ROMS_ROOT@@', '/roms') + '\n')
    chmodSync(join(fs, 'usr/local/bin/rk3326-studio-boot'), 0o755)
    mkdirSync(join(fs, 'var/lib'), { recursive: true })
    mkdirSync(join(fs, 'roms/rk3326-studio'), { recursive: true })
    put('roms/themes/.keep', '')
    put('home/ark/.config/retroarch/retroarch.cfg', 'rewind_enable = "false"\n')
    put('home/ark/.config/retroarch32/retroarch.cfg', 'rewind_enable = "false"\n')
    put('home/ark/.emulationstation/es_settings.cfg', '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n')
    settingsConf([])
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('sets the chosen N64 values in their own sections and leaves every other line as it was', () => {
    put(N64, N64_SAMPLE)
    settingsConf(['set.n64_rice_skip=true', 'set.n64_glide_skip=2'])
    expect(boot().status).toBe(0)
    const expected = N64_SAMPLE.replace('SkipFrame = False\n', 'SkipFrame = True\n').replace('maxframeskip = 0\n', 'maxframeskip = 2\n')
    expect(read(N64)).toBe(expected)
  })

  it('sets the chosen Dreamcast values and leaves the other sections alone', () => {
    put(DC, DC_SAMPLE)
    settingsConf(['set.dc_resolution=240', 'set.dc_auto_skip=1', 'set.dc_shadows=no'])
    expect(boot().status).toBe(0)
    expect(read(DC)).toBe(
      DC_SAMPLE.replace('rend.Resolution = 480', 'rend.Resolution = 240').replace('pvr.AutoSkipFrame = 0', 'pvr.AutoSkipFrame = 1').replace('rend.ModifierVolumes = yes', 'rend.ModifierVolumes = no')
    )
  })

  it('removing the setting puts the original back, byte for byte', () => {
    put(N64, N64_SAMPLE)
    put(DC, DC_SAMPLE)
    const before = [sha(N64_SAMPLE), sha(DC_SAMPLE)]
    settingsConf(['set.n64_rice_skip=true', 'set.dc_shadows=no'])
    expect(boot().status).toBe(0)
    expect(sha(read(N64))).not.toBe(before[0])
    settingsConf([])
    expect(boot().status).toBe(0)
    expect([sha(read(N64)), sha(read(DC))]).toEqual(before)
  })

  it('writes nothing when the emulator config is missing, and says so when a key is missing', () => {
    settingsConf(['set.dc_auto_skip=2'])
    expect(boot().status).toBe(0)
    expect(exists(DC)).toBe(false)
    put(DC, '[config]\nrend.Resolution = 480\n')
    expect(boot().status).toBe(0)
    expect(read(DC)).toBe('[config]\nrend.Resolution = 480\n')
    expect(notes()).toMatch(/pvr\.AutoSkipFrame is not in/)
  })

  it('does not change a file while its emulator runs, and says it will change it at the next start', () => {
    put(N64, N64_SAMPLE)
    put(DC, DC_SAMPLE)
    settingsConf(['set.n64_rice_skip=true', 'set.dc_shadows=no'])
    expect(boot('before', { FAKE_MUPEN: '1', FAKE_FLYCAST: '1' }).status).toBe(0)
    expect(read(N64)).toBe(N64_SAMPLE)
    expect(read(DC)).toBe(DC_SAMPLE)
    expect(notes()).toMatch(/Mupen64Plus is running/)
    expect(notes()).toMatch(/Flycast is running/)
  })

  it('leaves a setting alone when the person changed it after the app set it', () => {
    // The app sets Maximum (2) over the original Off (0). The person then picks Normal (1). A value the person sets
    // back to the original is treated as unchanged, so the test uses a third value.
    put(DC, DC_SAMPLE)
    settingsConf(['set.dc_auto_skip=2'])
    expect(boot().status).toBe(0)
    expect(read(DC)).toContain('pvr.AutoSkipFrame = 2')
    put(DC, read(DC).replace('pvr.AutoSkipFrame = 2', 'pvr.AutoSkipFrame = 1'))
    expect(boot().status).toBe(0)
    expect(read(DC)).toContain('pvr.AutoSkipFrame = 1')
    expect(notes()).toMatch(/dc_auto_skip: pvr\.AutoSkipFrame was changed/)
  })

  it('matches a key with a dot as plain text, so rend.Resolution never matches rendXResolution', () => {
    put(DC, '[config]\nrendXResolution = 999\nrend.Resolution = 480\n')
    settingsConf(['set.dc_resolution=240'])
    expect(boot().status).toBe(0)
    expect(read(DC)).toBe('[config]\nrendXResolution = 999\nrend.Resolution = 240\n')
    // A file with only the look-alike key: nothing is changed, and nothing is added.
    put(DC, '[config]\nrendXResolution = 999\n')
    expect(boot().status).toBe(0)
    expect(read(DC)).toBe('[config]\nrendXResolution = 999\n')
  })

  it('matches a section name with a hyphen exactly, so Video-Rice never matches VideoXRice', () => {
    put(N64, '[VideoXRice]\nSkipFrame = False\n\n[Video-Rice]\nSkipFrame = False\n')
    settingsConf(['set.n64_rice_skip=true'])
    expect(boot().status).toBe(0)
    expect(read(N64)).toBe('[VideoXRice]\nSkipFrame = False\n\n[Video-Rice]\nSkipFrame = True\n')
    // Only the look-alike section: nothing is changed.
    put(N64, '[VideoXRice]\nSkipFrame = False\n')
    expect(boot().status).toBe(0)
    expect(read(N64)).toBe('[VideoXRice]\nSkipFrame = False\n')
  })

  it('leaves a file alone when it is a link, too large, or not in the expected place', () => {
    mkdirSync(join(fs, 'home/ark/.config/flycast'), { recursive: true })
    put('elsewhere/emu.cfg', DC_SAMPLE)
    symlinkSync(join(fs, 'elsewhere/emu.cfg'), join(fs, DC))
    settingsConf(['set.dc_shadows=no'])
    expect(boot().status).toBe(0)
    expect(read('elsewhere/emu.cfg')).toBe(DC_SAMPLE)
    rmSync(join(fs, DC))
    put(DC, DC_SAMPLE + 'x'.repeat(300000) + '\n')
    expect(boot().status).toBe(0)
    expect(read(DC).startsWith(DC_SAMPLE)).toBe(true)
    expect(read(DC)).toContain('rend.ModifierVolumes = yes')
  })
})
