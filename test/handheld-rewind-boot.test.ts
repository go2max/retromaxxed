import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'
import { SHAPE_SETTINGS } from '../src/core/handheld-catalogue'

// Per-console settings (rewind for older consoles, and the screen shape): the boot script writes RetroArch's per-core
// override files and puts back exactly what it added. Runs bash against a fake root, so it runs only on Linux, as the
// other script tests do. The fake root has no real handheld behind it; nothing here was tried on a device.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

d('per-console settings (boot script, fake root)', () => {
  let base: string
  let fs: string
  let bin: string
  const RA = 'home/ark/.config/retroarch/retroarch.cfg'
  const RA32 = 'home/ark/.config/retroarch32/retroarch.cfg'
  const SNES = 'home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg'
  const ORIGINAL = 'rewind_enable = "false"\nrun_ahead_enabled = "false"\nfastforward_ratio = "0.00"\n'
  const SNES_OLD = 'video_smooth = "false"\nrewind_buffer_size = "50"\n'
  const SNES_FOLDER = 'home/ark/.config/retroarch/config/Snes9x'
  const SHAPE_SNES = 'video_force_aspect = "true"\nvideo_scale_integer = "true"\n'

  function put(rel: string, text: string): void {
    mkdirSync(join(fs, rel, '..'), { recursive: true })
    writeFileSync(join(fs, rel), text)
  }
  function read(rel: string): string {
    return readFileSync(join(fs, rel), 'utf8')
  }
  function sha(rel: string): string {
    return createHash('sha256').update(readFileSync(join(fs, rel))).digest('hex')
  }
  function settingsConf(lines: string[]): void {
    put('roms/rk3326-studio/settings.conf', ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0', ...lines].join('\n') + '\n')
  }
  function boot(stage: string): ReturnType<typeof spawnSync> {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
      timeout: 120_000
    })
  }
  function notes(): string {
    const f = join(fs, 'roms/rk3326-studio/handheld-changes.txt')
    return existsSync(f) ? readFileSync(f, 'utf8') : ''
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-rewind-boot-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'pgrep'), '#!/bin/bash\nexit 1\n')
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
    put(RA, ORIGINAL)
    put(RA32, ORIGINAL)
    put('home/ark/.emulationstation/es_settings.cfg', '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n')
    settingsConf([])
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('a new file: writes the core override with only the rewind keys, in both RetroArch folders', () => {
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20'])
    expect(boot('before').status).toBe(0)
    const made = 'home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg'
    expect(read(made)).toBe('rewind_enable = "true"\nrewind_buffer_size = "20"\n')
    expect(existsSync(join(fs, 'home/ark/.config/retroarch32/config/FCEUmm/FCEUmm.cfg'))).toBe(true)
    expect(read(RA)).toBe(ORIGINAL)
    expect(notes()).toBe('')
  })

  it('an existing file: adds only the missing key, keeps the rest, and keeps the buffer the person set', () => {
    put(SNES, SNES_OLD)
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=10'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('video_smooth = "false"\nrewind_buffer_size = "50"\nrewind_enable = "true"\n')
    expect(notes()).toMatch(/rewind_buffer_size is already set/)
  })

  it('turning it off puts an existing file back byte for byte, and removes a file and folders the app made', () => {
    put(SNES, SNES_OLD)
    const before = sha(SNES)
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20'])
    boot('before')
    expect(sha(SNES)).not.toBe(before)
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(sha(SNES)).toBe(before)
    expect(existsSync(join(fs, 'home/ark/.config/retroarch/config/FCEUmm'))).toBe(false)
    expect(existsSync(join(fs, 'home/ark/.config/retroarch/config/Gambatte'))).toBe(false)
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('a second start that changes nothing leaves the files as they were', () => {
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=50'])
    boot('before')
    const first = sha(SNES)
    expect(boot('before').status).toBe(0)
    expect(sha(SNES)).toBe(first)
  })

  it('lines the owner added to a file the app made are kept when the app takes its lines back', () => {
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20'])
    boot('before')
    put(SNES, 'my_own = "yes"\nrewind_enable = "true"\n')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('my_own = "yes"\n')
  })

  it('a line the app added that the person changed is left alone, and the app does not take it back', () => {
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20'])
    boot('before')
    put(SNES, 'rewind_enable = "false"\nrewind_buffer_size = "20"\n')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('rewind_enable = "false"\n')
  })

  it('a journal from the rewind-only version is taken back once, byte for byte', () => {
    // The file as the rewind-only version left it: its own copy of the original, and a journal line with the file's hash.
    put(SNES, SNES_OLD)
    const originalCopy = join(fs, 'var/lib/rk3326-studio/originals/rewind-rewind_retroarch_Snes9x')
    mkdirSync(join(fs, 'var/lib/rk3326-studio/originals'), { recursive: true })
    writeFileSync(originalCopy, SNES_OLD)
    const written = SNES_OLD + 'rewind_enable = "true"\n'
    put(SNES, written)
    const hash = createHash('sha256').update(written).digest('hex')
    put('var/lib/rk3326-studio/changes.tsv', `ovold\trewind:retroarch:Snes9x\t${join(fs, SNES)}\t${originalCopy}\t-\t${hash}\n`)
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe(SNES_OLD)
    expect(read('var/lib/rk3326-studio/changes.tsv')).toBe('')
  })

  it('a folder value that is not accepted writes nothing and says so', () => {
    put(RA, 'rgui_config_directory = "/etc"\n' + ORIGINAL)
    settingsConf(['set.rewind_cores=true'])
    expect(boot('before').status).toBe(0)
    expect(existsSync(join(fs, 'etc'))).toBe(false)
    expect(existsSync(join(fs, 'home/ark/.config/retroarch/config'))).toBe(false)
    expect(notes()).toMatch(/Per-console settings for retroarch: the config folder .* is not one this app accepts/)
    expect(read(RA32)).not.toContain('rewind_enable = "true"')
  })

  it('a folder value with .. is refused', () => {
    put(RA, 'rgui_config_directory = "/home/ark/.config/../../x"\n' + ORIGINAL)
    settingsConf(['set.rewind_cores=true'])
    boot('before')
    expect(existsSync(join(fs, 'home/ark/x'))).toBe(false)
    expect(notes()).toMatch(/not one this app accepts/)
  })

  it('no RetroArch folder found: nothing is written and the app says so', () => {
    rmSync(join(fs, RA))
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20', 'set.shape_snes=integer'])
    expect(boot('before').status).toBe(0)
    expect(existsSync(join(fs, 'home/ark/.config/retroarch/config'))).toBe(false)
    expect(read('home/ark/.config/retroarch32/config/Snes9x/Snes9x.cfg')).toBe('rewind_enable = "true"\nrewind_buffer_size = "20"\n' + SHAPE_SNES)
    expect(notes()).toMatch(/Rewind for retroarch: its retroarch.cfg could not be read/)
  })

  it('a custom folder under /home/ark/.config is used when it is set', () => {
    put(RA, 'rgui_config_directory = "~/.config/retroarch/custom"\n' + ORIGINAL)
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=10'])
    boot('before')
    expect(read('home/ark/.config/retroarch/custom/Gambatte/Gambatte.cfg')).toContain('rewind_enable = "true"')
  })

  it('a buffer above 1000 in retroarch.cfg is left alone, with a note; rewind is still set', () => {
    put(RA, ORIGINAL + 'rewind_buffer_size = "20971520"\n')
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20'])
    boot('before')
    expect(read(SNES)).toBe('rewind_enable = "true"\n')
    expect(notes()).toMatch(/more than 1000, so the buffer size was left alone/)
    // The other RetroArch folder has no such value, so it still gets the chosen buffer.
    expect(read('home/ark/.config/retroarch32/config/Snes9x/Snes9x.cfg')).toBe('rewind_enable = "true"\nrewind_buffer_size = "20"\n')
  })

  it('rewind on for everything in retroarch.cfg is noted, not changed', () => {
    put(RA, 'rewind_enable = "true"\n')
    settingsConf(['set.rewind_cores=true'])
    boot('before')
    expect(read(RA)).toBe('rewind_enable = "true"\n')
    expect(notes()).toMatch(/Rewind is on for every system in retroarch/)
    expect(notes()).toMatch(/Turn Rewind off for all systems to keep it to older consoles/)
  })

  it('a PlayStation game after setup has rewind off: no override is written for its core, in either folder', () => {
    settingsConf(['set.rewind_cores=true'])
    boot('before')
    // The older consoles do get their own file, so the setting really was applied.
    expect(read(SNES)).toContain('rewind_enable = "true"')
    for (const tag of ['retroarch', 'retroarch32']) {
      expect(existsSync(join(fs, `home/ark/.config/${tag}/config/PCSX-ReARMed/PCSX-ReARMed.cfg`))).toBe(false)
      expect(existsSync(join(fs, `home/ark/.config/${tag}/config/PCSX-ReARMed`))).toBe(false)
    }
    // Global rewind stays off, so a PlayStation game starts without rewind.
    expect(read(RA)).toBe(ORIGINAL)
    expect(read(RA32)).toBe(ORIGINAL)
  })

  it('a file that is a link is never written', () => {
    mkdirSync(join(fs, 'home/ark/.config/retroarch/config/Snes9x'), { recursive: true })
    put('elsewhere.cfg', 'keep = "yes"\n')
    spawnSync('ln', ['-s', join(fs, 'elsewhere.cfg'), join(fs, SNES)])
    settingsConf(['set.rewind_cores=true'])
    boot('before')
    expect(read('elsewhere.cfg')).toBe('keep = "yes"\n')
  })
  it('integer scale on one console changes that core file in both folders, and no other core or global file', () => {
    settingsConf(['set.shape_snes=integer'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe(SHAPE_SNES)
    expect(read('home/ark/.config/retroarch32/config/Snes9x/Snes9x.cfg')).toBe(SHAPE_SNES)
    for (const core of ['FCEUmm', 'Gambatte', 'Genesis Plus GX']) {
      expect(existsSync(join(fs, `home/ark/.config/retroarch/config/${core}`))).toBe(false)
    }
    expect(read(RA)).toBe(ORIGINAL)
    expect(read(RA32)).toBe(ORIGINAL)
    expect(notes()).toBe('')
  })

  it('original shape and fill the screen write their own keys; leave as it is writes nothing', () => {
    settingsConf(['set.shape_nes=original', 'set.shape_gb=fill'])
    expect(boot('before').status).toBe(0)
    expect(read('home/ark/.config/retroarch/config/FCEUmm/FCEUmm.cfg')).toBe('video_force_aspect = "true"\nvideo_scale_integer = "false"\n')
    expect(read('home/ark/.config/retroarch/config/Gambatte/Gambatte.cfg')).toBe('video_force_aspect = "false"\nvideo_scale_integer = "false"\n')
    expect(existsSync(join(fs, 'home/ark/.config/retroarch/config/Snes9x'))).toBe(false)
  })

  it('a key the person set for the shape is kept, and reported', () => {
    put(SNES, 'video_scale_integer = "false"\n')
    settingsConf(['set.shape_snes=integer'])
    boot('before')
    expect(read(SNES)).toBe('video_scale_integer = "false"\nvideo_force_aspect = "true"\n')
    expect(notes()).toMatch(/video_scale_integer is already set/)
    settingsConf([])
    boot('before')
    expect(read(SNES)).toBe('video_scale_integer = "false"\n')
  })

  it('rewind and screen shape share one file, and each can be set, removed and undone in any order', () => {
    const rewindOnly = 'rewind_enable = "true"\nrewind_buffer_size = "20"\n'
    const shapeOnly = SHAPE_SNES
    const both = rewindOnly + shapeOnly
    const steps: Array<[string[], string | null]> = [
      [['set.rewind_cores=true', 'set.rewind_buffer=20', 'set.shape_snes=integer'], both],
      [['set.shape_snes=integer'], shapeOnly], // remove rewind, keep shape
      [['set.rewind_cores=true', 'set.rewind_buffer=20', 'set.shape_snes=integer'], both],
      [['set.rewind_cores=true', 'set.rewind_buffer=20'], rewindOnly], // remove shape, keep rewind
      [[], null] // remove rewind: the file and folders the app made are gone
    ]
    for (const [lines, expected] of steps) {
      settingsConf(lines)
      expect(boot('before').status).toBe(0)
      if (expected === null) {
        expect(existsSync(join(fs, SNES))).toBe(false)
        expect(existsSync(join(fs, SNES_FOLDER))).toBe(false)
      } else {
        expect(read(SNES)).toBe(expected)
      }
    }
    expect(notes()).toBe('')
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('removing both at once from a file that existed before puts it back byte for byte', () => {
    put(SNES, SNES_OLD)
    const before = sha(SNES)
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=10', 'set.shape_snes=fill'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe(SNES_OLD + 'rewind_enable = "true"\nvideo_force_aspect = "false"\nvideo_scale_integer = "false"\n')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(sha(SNES)).toBe(before)
  })

  it('a file that is a link is never written, for the shape either', () => {
    mkdirSync(join(fs, SNES_FOLDER), { recursive: true })
    put('elsewhere.cfg', 'keep = "yes"\n')
    spawnSync('ln', ['-s', join(fs, 'elsewhere.cfg'), join(fs, SNES)])
    settingsConf(['set.shape_snes=integer'])
    boot('before')
    expect(read('elsewhere.cfg')).toBe('keep = "yes"\n')
  })
})

describe('screen shape catalogue', () => {
  it('has one setting for each of the four RetroArch cores, with the three choices, in the screen shape section', () => {
    expect(SHAPE_SETTINGS.map((entry) => entry.id)).toEqual(['shape_nes', 'shape_snes', 'shape_gb', 'shape_md'])
    for (const entry of SHAPE_SETTINGS) {
      expect(entry).toMatchObject({ group: 'Screen shape', file: 'shape_core', style: 'ra' })
      expect(entry.values.map((choice) => choice.value)).toEqual(['original', 'fill', 'integer'])
      expect(entry.values.map((choice) => choice.label)).toEqual(['Original shape', 'Fill the screen', 'Sharp pixels'])
    }
  })
})
