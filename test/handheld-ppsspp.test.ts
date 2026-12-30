import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper, handheldTable } from '../src/core/handheld'
import { ALL_SETTINGS, PSP_SETTINGS, SETTINGS_CATALOGUE } from '../src/core/handheld-catalogue'

// The PSP (PPSSPP) settings: ppsspp.ini and ppsspp.ini.sdl on the games cards, changed only inside their [Section].
// The files below are made up, shaped like PPSSPP's own (Key = value lines, True/False, [Sections]). They run on
// Linux only, as the other boot script tests do: the script runs under bash against a fake root.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const INI = 'roms/psp/ppsspp/PSP/SYSTEM/ppsspp.ini'
const SDL = 'roms/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl'
const INI2 = 'roms2/psp/ppsspp/PSP/SYSTEM/ppsspp.ini'
const SDL2 = 'roms2/psp/ppsspp/PSP/SYSTEM/ppsspp.ini.sdl'

const SAMPLE = [
  '[General]',
  'FirstRun = False',
  'RunCount = 51',
  '',
  '[Graphics]',
  'FrameSkip = 0',
  'FrameSkipType = 0',
  'AutoFrameSkip = False',
  'InternalResolution = 2',
  'SkipBufferEffects = False',
  '',
  '[Sound]',
  'FrameSkip = 9',
  ''
].join('\n')

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

d('PSP settings in the catalogue', () => {
  it('has the four PSP settings, in their own list, and keeps the RetroArch list as it was', () => {
    expect(PSP_SETTINGS.map((entry) => entry.id)).toEqual(['psp_frame_skip', 'psp_resolution', 'psp_auto_frame_skip', 'psp_skip_buffer'])
    // The other list may grow with other issues. No PSP setting is in it, and its first four are still there.
    const others = SETTINGS_CATALOGUE.map((e) => e.id)
    expect(others).toEqual(expect.arrayContaining(['rewind', 'run_ahead', 'shaders', 'fast_forward']))
    expect(others.filter((id) => id.startsWith('psp_'))).toEqual([])
    expect(SETTINGS_CATALOGUE.every((e) => e.file !== 'ppsspp')).toBe(true)
    expect(ALL_SETTINGS.length).toBe(SETTINGS_CATALOGUE.length + PSP_SETTINGS.length)
  })

  it('every PSP setting names the ppsspp file, a section, a key that PPSSPP uses, and a help text that says what it costs', () => {
    for (const entry of PSP_SETTINGS) {
      expect(entry.file).toBe('ppsspp')
      expect(entry.style).toBe('ini')
      expect(entry.section).toBe('Graphics')
      expect(entry.help).toMatch(/\.$/)
      expect(entry.help).not.toMatch(/[\r\n]/)
    }
  })

  it('the table carries the section in the style field, as ini:Section', () => {
    expect(handheldTable()).toContain("'psp_frame_skip|ppsspp|FrameSkip|ini:Graphics|-|0 1 2'")
    expect(handheldTable()).toContain("'psp_auto_frame_skip|ppsspp|AutoFrameSkip|ini:Graphics|-|true false'")
  })
})

d('the boot script with PSP settings', () => {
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
  function boot(stage: string, extra: Record<string, string> = {}) {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, ...extra },
      encoding: 'utf8',
      timeout: 120_000
    })
  }
  function notes(): string | null {
    return exists('roms/rk3326-studio/handheld-changes.txt') ? read('roms/rk3326-studio/handheld-changes.txt') : null
  }
  function putBoth(text: string, rel = [INI, SDL]): void {
    for (const f of rel) put(f, text)
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-ppsspp-boot-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    // pgrep answers "running" for PPSSPP when FAKE_PPSSPP is set, and for RetroArch when FAKE_RETROARCH is set.
    writeFileSync(join(bin, 'pgrep'), '#!/bin/bash\ncase "$*" in *PPSSPP*) [ -n "$FAKE_PPSSPP" ] && exit 0 ;; *) [ -n "$FAKE_RETROARCH" ] && exit 0 ;; esac\nexit 1\n')
    writeFileSync(join(bin, 'systemctl'), '#!/bin/bash\nexit 0\n')
    // cp fails like a full card when FAKE_FULL is set.
    writeFileSync(join(bin, 'cp'), `#!/bin/bash\nif [ -n "$FAKE_FULL" ]; then echo "cp: No space left on device" >&2; exit 1; fi\nexec ${spawnSync('bash', ['-c', 'command -v cp'], { encoding: 'utf8' }).stdout.trim()} "$@"\n`)
    for (const name of ['pgrep', 'systemctl', 'cp']) chmodSync(join(bin, name), 0o755)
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

  it('sets the chosen values in the Graphics section of both files, and leaves the other sections alone', () => {
    putBoth(SAMPLE)
    settingsConf(['set.psp_frame_skip=2', 'set.psp_resolution=1', 'set.psp_auto_frame_skip=false'])
    expect(boot('before').status).toBe(0)
    const expected = SAMPLE
      .replace('FrameSkip = 0\n', 'FrameSkip = 2\n')
      .replace('InternalResolution = 2\n', 'InternalResolution = 1\n')
    expect(read(INI)).toBe(expected)
    expect(read(SDL)).toBe(expected)
    expect(read(INI)).toContain('[Sound]\nFrameSkip = 9\n')
    expect(read(INI)).toContain('FrameSkipType = 0\n')
  })

  it('changes a value the person chose before, and going back to the original value gives the original bytes', () => {
    putBoth(SAMPLE)
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toContain('FrameSkip = 2\n')
    settingsConf(['set.psp_frame_skip=1'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toContain('FrameSkip = 1\n')
    expect(read(INI)).toContain('[Sound]\nFrameSkip = 9\n')
    settingsConf(['set.psp_frame_skip=0'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toBe(SAMPLE)
    expect(read(SDL)).toBe(SAMPLE)
  })

  it('takes a setting away: the original line comes back, and the files are byte for byte the same as before', () => {
    putBoth(SAMPLE)
    const before = sha(SAMPLE)
    settingsConf(['set.psp_frame_skip=2', 'set.psp_skip_buffer=true'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toContain('SkipBufferEffects = True\n')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(sha(read(INI))).toBe(before)
    expect(sha(read(SDL))).toBe(before)
  })

  it('Remove (undo) brings the files back byte for byte, on both cards', () => {
    putBoth(SAMPLE)
    putBoth(SAMPLE, [INI2, SDL2])
    settingsConf(['set.psp_frame_skip=2', 'set.psp_resolution=2'])
    expect(boot('before').status).toBe(0)
    expect(read(INI2)).toContain('FrameSkip = 2\n')
    expect(boot('undo').status).toBe(0)
    for (const f of [INI, SDL, INI2, SDL2]) expect(read(f)).toBe(SAMPLE)
  })

  it('stopped half-way (card full while writing) leaves the file whole; the next start finishes, and undo restores', () => {
    putBoth(SAMPLE)
    settingsConf(['set.psp_frame_skip=2'])
    boot('before', { FAKE_FULL: '1' })
    expect(read(INI)).toBe(SAMPLE)
    expect(read(SDL)).toBe(SAMPLE)
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toContain('FrameSkip = 2\n')
    expect(boot('undo').status).toBe(0)
    expect(read(INI)).toBe(SAMPLE)
  })

  it('a key that is missing from its section is never added; the note says so and nothing else changes', () => {
    const noResolution = SAMPLE.replace('InternalResolution = 2\n', '')
    putBoth(noResolution)
    settingsConf(['set.psp_resolution=1'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toBe(noResolution)
    expect(read(SDL)).toBe(noResolution)
    expect(notes()).toMatch(/InternalResolution is not in/)
  })

  it('a key that exists only in another section is not touched', () => {
    const onlySound = SAMPLE.replace('FrameSkip = 0\n', '')
    putBoth(onlySound)
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toBe(onlySound)
    expect(read(INI)).toContain('[Sound]\nFrameSkip = 9\n')
    expect(notes()).toMatch(/FrameSkip is not in/)
  })

  it('a setting the person changed after the app set it is left alone, now and at Remove', () => {
    putBoth(SAMPLE)
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    const edited = read(INI).replace('FrameSkip = 2\n', 'FrameSkip = 4\n')
    put(INI, edited)
    settingsConf(['set.psp_frame_skip=1'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toBe(edited)
    expect(notes()).toMatch(/changed in .* after the app set it/)
    // The other file is not written either, so the two never disagree; the app's own change there is taken back.
    expect(read(SDL)).toBe(SAMPLE)
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toBe(edited)
  })

  it('no PPSSPP file on the cards (PPSSPP never run): nothing is created, and the note says so', () => {
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    expect(exists(INI)).toBe(false)
    expect(exists(SDL)).toBe(false)
    expect(notes()).toMatch(/no PPSSPP settings file was found/)
  })

  it('keeps a byte-order mark and CRLF line endings, and undo gives the same bytes back', () => {
    const crlf = '\ufeff' + SAMPLE.replace(/\n/g, '\r\n')
    putBoth(crlf)
    const before = sha(crlf)
    settingsConf(['set.psp_frame_skip=2', 'set.psp_auto_frame_skip=true'])
    expect(boot('before').status).toBe(0)
    const text = read(INI)
    expect(text.startsWith('\ufeff[General]\r\n')).toBe(true)
    expect(text).toContain('\r\nFrameSkip = 2\r\n')
    expect(text).toContain('\r\nAutoFrameSkip = True\r\n')
    expect(text.split('\n').every((line, i, all) => i === all.length - 1 || line.endsWith('\r'))).toBe(true)
    expect(boot('undo').status).toBe(0)
    expect(sha(read(INI))).toBe(before)
  })

  it('keeps a file that has no final newline without one', () => {
    const bare = SAMPLE.replace(/\n$/, '')
    putBoth(bare)
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toBe(bare.replace('FrameSkip = 0\n', 'FrameSkip = 2\n'))
    expect(read(INI).endsWith('\n')).toBe(false)
    expect(boot('undo').status).toBe(0)
    expect(read(INI)).toBe(bare)
  })

  it('does nothing to PPSSPP files while PPSSPP runs, and says so', () => {
    putBoth(SAMPLE)
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before', { FAKE_PPSSPP: '1' }).status).toBe(0)
    expect(read(INI)).toBe(SAMPLE)
    expect(read(SDL)).toBe(SAMPLE)
    expect(notes()).toMatch(/PPSSPP is running/)
  })

  it('Remove while PPSSPP runs leaves its files as they are; the next Remove with PPSSPP closed puts them back', () => {
    putBoth(SAMPLE)
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    expect(boot('undo', { FAKE_PPSSPP: '1' }).status).toBe(0)
    expect(read(INI)).toContain('FrameSkip = 2\n')
    expect(boot('undo').status).toBe(0)
    expect(read(INI)).toBe(SAMPLE)
    expect(read(SDL)).toBe(SAMPLE)
  })

  it('a file too big for the app is left alone', () => {
    put(INI, SAMPLE)
    put(SDL, 'x'.repeat(300000))
    settingsConf(['set.psp_frame_skip=2'])
    expect(boot('before').status).toBe(0)
    expect(read(INI)).toContain('FrameSkip = 2\n')
    expect(read(SDL).length).toBe(300000)
  })
})
