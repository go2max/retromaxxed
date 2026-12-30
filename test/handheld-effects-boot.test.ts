import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'

// The screen effect per console, on a fake root: the boot script lists the presets in RetroArch's shader folders, and
// writes the chosen one into RetroArch's per-core override file, with the journal that undo uses. Runs bash, so it runs
// only on Linux, as the other script tests do. Nothing here was tried on a handheld.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

d('screen effect per console (boot script, fake root)', () => {
  let base: string
  let fs: string
  let bin: string
  const RA = 'home/ark/.config/retroarch/retroarch.cfg'
  const RA32 = 'home/ark/.config/retroarch32/retroarch.cfg'
  const SHADERS = 'home/ark/.config/retroarch/shaders'
  const SHADERS32 = 'home/ark/.config/retroarch32/shaders'
  const SNES = 'home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg'
  const SNES32 = 'home/ark/.config/retroarch32/config/Snes9x/Snes9x.cfg'
  const NES = 'home/ark/.config/retroarch/config/FCEUmm/FCEUmm.cfg'
  const ORIGINAL = 'rewind_enable = "false"\nrun_ahead_enabled = "false"\n'
  const SNES_OLD = 'video_smooth = "false"\n'
  const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'
  const LIST = 'roms/rk3326-studio/screen-effects.txt'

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
  function sha(rel: string): string {
    return createHash('sha256').update(readFileSync(join(fs, rel))).digest('hex')
  }
  function preset(rel: string, passes: string | null, folder = SHADERS): void {
    put(`${folder}/${rel}`, passes === null ? '# no pass count\n' : `shaders = "${passes}"\n`)
  }
  function settingsConf(lines: string[]): void {
    put('roms/rk3326-studio/settings.conf', ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0', ...lines].join('\n') + '\n')
  }
  function boot(stage: string, extraEnv: Record<string, string> = {}): ReturnType<typeof spawnSync> {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, ...extraEnv },
      encoding: 'utf8',
      timeout: 120_000
    })
  }
  function notes(): string {
    const f = join(fs, 'roms/rk3326-studio/handheld-changes.txt')
    return existsSync(f) ? readFileSync(f, 'utf8') : ''
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-effects-boot-'))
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
    preset('scanline.glslp', '1')
    preset('crt/crt-geom.glslp', '6')
    preset('lcd/grid.glslp', null)
    preset('scanline.glslp', '1', SHADERS32)
    preset('only32.slangp', '2', SHADERS32)
    settingsConf([])
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('lists the presets of both RetroArch folders, names only, lightest first, with the folders they are in', () => {
    expect(boot('before').status).toBe(0)
    const text = read(LIST)
    expect(text).toContain('format=1\n')
    expect(text).toContain('folders=2\n')
    const rows = text.split('\n').filter((line) => line.startsWith('effect='))
    expect(rows).toEqual(['effect=only32.slangp|2|32', 'effect=scanline.glslp|1|64 32', 'effect=crt/crt-geom.glslp|6|64', 'effect=lcd/grid.glslp|?|64'].sort((a, b) => {
      const pa = a.split('|')[1]
      const pb = b.split('|')[1]
      const ka = pa === '?' ? 9999 : Number(pa)
      const kb = pb === '?' ? 9999 : Number(pb)
      return ka - kb
    }))
    expect(text).not.toContain('home/ark')
  })

  it('leaves out odd names and counts them, and keeps names with spaces', () => {
    preset('CRT (v2).glslp', '1')
    preset('a..b.glslp', '1')
    preset('bad$name.glslp', '1')
    preset('Scan Lines 2x.glslp', '1')
    expect(boot('before').status).toBe(0)
    const text = read(LIST)
    expect(text).toContain('effect=Scan Lines 2x.glslp|1|64\n')
    expect(text).not.toContain('(v2)')
    expect(text).not.toContain('a..b')
    expect(text).toContain('skipped=3\n')
  })

  it('a link inside the shader folder is not followed or listed', () => {
    mkdirSync(join(base, 'outside'), { recursive: true })
    writeFileSync(join(base, 'outside/x.glslp'), 'shaders = "1"\n')
    symlinkSync(join(base, 'outside'), join(fs, SHADERS, 'linked'))
    expect(boot('before').status).toBe(0)
    expect(read(LIST)).not.toContain('linked')
    settingsConf(['effect.shader_snes=linked/x.glslp'])
    expect(boot('before').status).toBe(0)
    expect(exists(SNES)).toBe(false)
  })

  it('lists no more than 300 presets, and counts the rest as left out', () => {
    for (let i = 0; i < 305; i++) preset(`bulk/p${String(i).padStart(3, '0')}.glslp`, '1')
    expect(boot('before').status).toBe(0)
    const rows = read(LIST).split('\n').filter((line) => line.startsWith('effect='))
    expect(rows.length).toBe(300)
    expect(read(LIST)).toMatch(/skipped=\d{1,3}\n/)
  })

  it('no shader folder at all: the list says so, with no names', () => {
    rmSync(join(fs, SHADERS), { recursive: true, force: true })
    rmSync(join(fs, SHADERS32), { recursive: true, force: true })
    expect(boot('before').status).toBe(0)
    expect(read(LIST)).toContain('folders=0\n')
    expect(read(LIST)).not.toContain('effect=')
  })

  it('choosing one preset writes it for that console only, with the device path of the 64-bit folder', () => {
    settingsConf(['effect.shader_snes=scanline.glslp'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('video_shader_enable = "true"\nvideo_shader = "/home/ark/.config/retroarch/shaders/scanline.glslp"\n')
    expect(exists(NES)).toBe(false)
    expect(read(RA)).toBe(ORIGINAL)
    expect(notes()).toBe('')
  })

  it('a preset only in the 32-bit folder is written there, and not in the 64-bit one', () => {
    settingsConf(['effect.shader_snes=only32.slangp'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES32)).toBe('video_shader_enable = "true"\nvideo_shader = "/home/ark/.config/retroarch32/shaders/only32.slangp"\n')
    expect(exists(SNES)).toBe(false)
    expect(notes()).toMatch(/not on this handheld any more/)
  })

  it('a preset in a sub-folder is written with its folder in the path', () => {
    settingsConf(['effect.shader_snes=crt/crt-geom.glslp'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toContain('video_shader = "/home/ark/.config/retroarch/shaders/crt/crt-geom.glslp"')
  })

  it('None (no line) gives back an existing file byte for byte, and removes the file and folders the app made', () => {
    put(SNES, SNES_OLD)
    const before = sha(SNES)
    settingsConf(['effect.shader_snes=scanline.glslp'])
    boot('before')
    expect(sha(SNES)).not.toBe(before)
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(sha(SNES)).toBe(before)
    expect(exists('home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg')).toBe(true)
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('a made file is removed when None is chosen', () => {
    settingsConf(['effect.shader_snes=scanline.glslp'])
    boot('before')
    settingsConf([])
    boot('before')
    expect(exists(SNES)).toBe(false)
    expect(exists('home/ark/.config/retroarch/config/Snes9x')).toBe(false)
  })

  it('undo gives back identical files, for a file that existed and one that did not', () => {
    put(SNES, SNES_OLD)
    const before = sha(SNES)
    settingsConf(['effect.shader_snes=scanline.glslp', 'effect.shader_nes=scanline.glslp'])
    boot('before')
    expect(read(NES)).toContain('video_shader = "/home/ark/.config/retroarch/shaders/scanline.glslp"')
    expect(read(SNES)).toContain('video_shader =')
    expect(boot('undo').status).toBe(0)
    expect(sha(SNES)).toBe(before)
    expect(exists(NES)).toBe(false)
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('a preset that is gone: nothing is written, the choice is reported, and the list no longer has it', () => {
    settingsConf(['effect.shader_snes=crt/crt-geom.glslp'])
    rmSync(join(fs, SHADERS, 'crt/crt-geom.glslp'))
    expect(boot('before').status).toBe(0)
    expect(exists(SNES)).toBe(false)
    expect(read(LIST)).not.toContain('crt-geom')
    expect(notes()).toMatch(/not on this handheld any more/)
  })

  it('a preset that is gone after it was written is taken back on the next start', () => {
    settingsConf(['effect.shader_snes=scanline.glslp'])
    boot('before')
    rmSync(join(fs, SHADERS, 'scanline.glslp'))
    expect(boot('before').status).toBe(0)
    expect(exists(SNES)).toBe(false)
  })

  it('a name the app cannot use is ignored, and so is a journal line that names a path outside the shader folders', () => {
    settingsConf(['effect.shader_snes=../scanline.glslp', 'effect.shader_nes=CRT (v2).glslp'])
    expect(boot('before').status).toBe(0)
    expect(exists(SNES)).toBe(false)
    expect(exists(NES)).toBe(false)
    put(SNES, SNES_OLD)
    const before = sha(SNES)
    put(JOURNAL, `ovkey\tov:retroarch:Snes9x\t${join(fs, SNES)}\tvideo_shader\t/home/ark/../../etc/x.glslp\t-\n`)
    expect(boot('undo').status).toBe(0)
    expect(sha(SNES)).toBe(before)
  })

  it('a setting the person already set is kept and reported, never replaced', () => {
    put(SNES, 'video_shader = "/home/ark/mine.glslp"\n')
    settingsConf(['effect.shader_snes=scanline.glslp'])
    expect(boot('before').status).toBe(0)
    // Only the key the person did not set is added; their own video_shader line is never replaced.
    expect(read(SNES)).toBe('video_shader = "/home/ark/mine.glslp"\nvideo_shader_enable = "true"\n')
    expect(notes()).toMatch(/video_shader is already set/)
  })

  it('a line the person changed after the app set it is left alone by undo', () => {
    settingsConf(['effect.shader_snes=scanline.glslp'])
    boot('before')
    put(SNES, 'video_shader_enable = "true"\nvideo_shader = "/home/ark/.config/retroarch/shaders/crt/crt-geom.glslp"\n')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    // The line the app added and the person did not change is taken back. The line they changed stays.
    expect(read(SNES)).toBe('video_shader = "/home/ark/.config/retroarch/shaders/crt/crt-geom.glslp"\n')
  })

  it('power cut after the journal line, before the file changes: undo leaves the file as it was', () => {
    put(SNES, SNES_OLD)
    const before = sha(SNES)
    // A mv that fails only for the override file: the state a cut would leave between the journal and the swap.
    const realMv = spawnSync('which', ['mv'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(join(bin, 'mv'), `#!/bin/bash\nfor a in "$@"; do case "$a" in *Snes9x.cfg) exit 1 ;; esac; done\nexec "${realMv}" "$@"\n`)
    chmodSync(join(bin, 'mv'), 0o755)
    settingsConf(['effect.shader_snes=scanline.glslp'])
    boot('before')
    rmSync(join(bin, 'mv'))
    expect(sha(SNES)).toBe(before)
    expect(existsSync(join(fs, SNES) + '.rk3326-tmp')).toBe(false)
    expect(boot('undo').status).toBe(0)
    expect(sha(SNES)).toBe(before)
    expect(read(JOURNAL)).not.toMatch(/video_shader/)
  })

  it('a temporary file left by a cut is replaced, not used', () => {
    put(SNES, SNES_OLD)
    put(SNES + '.rk3326-tmp', 'garbage = "yes"\n')
    settingsConf(['effect.shader_snes=scanline.glslp'])
    expect(boot('before').status).toBe(0)
    expect(read(SNES)).toBe('video_smooth = "false"\nvideo_shader_enable = "true"\nvideo_shader = "/home/ark/.config/retroarch/shaders/scanline.glslp"\n')
    expect(read(SNES)).not.toContain('garbage')
  })

  it('a second start with the same choice changes nothing', () => {
    settingsConf(['effect.shader_snes=crt/crt-geom.glslp'])
    boot('before')
    const first = sha(SNES)
    expect(boot('before').status).toBe(0)
    expect(sha(SNES)).toBe(first)
  })
})
