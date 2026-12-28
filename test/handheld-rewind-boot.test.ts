import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'

// Rewind for older consoles: the boot script writes RetroArch's per-core override files and puts back exactly what
// it changed. Runs bash against a fake root, so it runs only on Linux, as the other script tests do.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

d('rewind per console (boot script, fake root)', () => {
  let base: string
  let fs: string
  let bin: string
  const RA = 'home/ark/.config/retroarch/retroarch.cfg'
  const RA32 = 'home/ark/.config/retroarch32/retroarch.cfg'
  const SNES = 'home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg'
  const ORIGINAL = 'rewind_enable = "false"\nrun_ahead_enabled = "false"\nfastforward_ratio = "0.00"\n'
  const SNES_OLD = 'video_smooth = "false"\nrewind_buffer_size = "50"\n'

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
      timeout: 20000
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

  it('an existing file: changes only the two keys and keeps the rest', () => {
    put(SNES, SNES_OLD)
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=10'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('video_smooth = "false"\nrewind_buffer_size = "10"\nrewind_enable = "true"\n')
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

  it('a change the owner made after the app set the file is kept when rewind is turned off', () => {
    settingsConf(['set.rewind_cores=true', 'set.rewind_buffer=20'])
    boot('before')
    put(SNES, 'rewind_enable = "true"\nmy_own = "yes"\n')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('rewind_enable = "true"\nmy_own = "yes"\n')
  })

  it('a folder value that is not accepted writes nothing and says so', () => {
    put(RA, 'rgui_config_directory = "/etc"\n' + ORIGINAL)
    settingsConf(['set.rewind_cores=true'])
    expect(boot('before').status).toBe(0)
    expect(existsSync(join(fs, 'etc'))).toBe(false)
    expect(existsSync(join(fs, 'home/ark/.config/retroarch/config'))).toBe(false)
    expect(notes()).toMatch(/Rewind for retroarch: the config folder .* is not one this app accepts/)
    expect(read(RA32)).not.toContain('rewind_enable = "true"')
  })

  it('a folder value with .. is refused', () => {
    put(RA, 'rgui_config_directory = "/home/ark/.config/../../x"\n' + ORIGINAL)
    settingsConf(['set.rewind_cores=true'])
    boot('before')
    expect(existsSync(join(fs, 'home/ark/x'))).toBe(false)
    expect(notes()).toMatch(/not one this app accepts/)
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
  })

  it('a file that is a link is never written', () => {
    mkdirSync(join(fs, 'home/ark/.config/retroarch/config/Snes9x'), { recursive: true })
    put('elsewhere.cfg', 'keep = "yes"\n')
    spawnSync('ln', ['-s', join(fs, 'elsewhere.cfg'), join(fs, SNES)])
    settingsConf(['set.rewind_cores=true'])
    boot('before')
    expect(read('elsewhere.cfg')).toBe('keep = "yes"\n')
  })
})
