import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { catalogueProblems, SETTINGS_CATALOGUE } from '../src/core/handheld-catalogue'
import { buildHelper, formatSettings, handheldTable, parseFull, readHandheld, saveSettings } from '../src/core/handheld'
import type { Drive } from '../src/core/types'
import catalogueJson from '../data/handheld-settings.json'

// The emulator settings: the catalogue, the desktop side (set. lines in settings.conf) and the boot script that applies
// them. The boot part runs bash 5 against a fake root, so it runs only on Linux, as the other script tests do.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

function drive(mountPath: string): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath }]
  }
}

describe('emulator settings catalogue', () => {
  it('the bundled catalogue is well formed', () => {
    expect(catalogueProblems(catalogueJson)).toEqual([])
  })

  it('starts with the saving settings, then the four playing settings: rewind, run-ahead, screen effects and fast-forward speed', () => {
    expect(SETTINGS_CATALOGUE.map((entry) => entry.id)).toEqual([
      'auto_save', 'auto_load', 'autosave_interval', 'rewind', 'run_ahead', 'shaders', 'fast_forward', 'rewind_cores', 'rewind_buffer'
    ])
  })

  it('the saving settings use RetroArch keys, and their groups are Saving then Playing, one after the other', () => {
    const byId = Object.fromEntries(SETTINGS_CATALOGUE.map((entry) => [entry.id, entry]))
    expect(byId.auto_save).toMatchObject({ key: 'savestate_auto_save', file: 'retroarch', style: 'ra' })
    expect(byId.auto_load).toMatchObject({ key: 'savestate_auto_load', file: 'retroarch', style: 'ra' })
    expect(byId.autosave_interval).toMatchObject({ key: 'autosave_interval', file: 'retroarch', style: 'ra' })
    expect(byId.autosave_interval!.values.map((choice) => choice.value)).toEqual(['0', '60', '300', '600'])
    const groups = SETTINGS_CATALOGUE.map((entry) => entry.group)
    expect(groups).toEqual(['Saving', 'Saving', 'Saving', 'Playing', 'Playing', 'Playing', 'Playing', 'Playing', 'Playing'])
  })

  it('each saving help text is one line and says the three things it must say', () => {
    for (const id of ['auto_save', 'auto_load', 'autosave_interval']) {
      const help = SETTINGS_CATALOGUE.find((entry) => entry.id === id)!.help
      expect(help).not.toMatch(/[\r\n]/)
      expect(help.match(/[.!?]/g)?.length).toBe(1)
      expect(help).toMatch(/not a replacement for saving in the game/)
    }
    expect(SETTINGS_CATALOGUE.find((entry) => entry.id === 'auto_load')!.help).toMatch(/older moment/)
    expect(SETTINGS_CATALOGUE.find((entry) => entry.id === 'autosave_interval')!.help).toMatch(/short interval writes to the card more often/)
  })

  it('every entry has a plain name, one-line help, a listed file, a plain key and two or more values', () => {
    for (const entry of SETTINGS_CATALOGUE) {
      expect(entry.name.trim()).not.toBe('')
      expect(entry.help).not.toMatch(/[\r\n]/)
      expect(['retroarch', 'es_settings', 'rewind_core']).toContain(entry.file)
      expect(entry.key).toMatch(/^[A-Za-z0-9_]+$/)
      expect(['ra', 'es']).toContain(entry.style)
      expect(entry.values.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('reports each kind of broken entry, in words', () => {
    const good = catalogueJson.settings[0]!
    const broken = {
      format: 1,
      settings: [
        { ...good, id: 'Bad Id' },
        { ...good, id: 'rewind', file: '/etc/passwd' },
        { ...good, id: 'two', key: 'a key with spaces' },
        { ...good, id: 'three', style: 'es', tag: undefined },
        { ...good, id: 'four', values: [{ value: 'x', label: 'X' }] },
        { ...good, id: 'five', values: [{ value: 'a/b', label: 'A' }, { value: 'a/b', label: 'A' }] }
      ]
    }
    const problems = catalogueProblems(broken).join('\n')
    expect(problems).toMatch(/id must be/)
    expect(problems).toMatch(/file must be one of/)
    expect(problems).toMatch(/key must be a plain word/)
    expect(problems).toMatch(/needs a tag/)
    expect(problems).toMatch(/at least two values/)
    expect(problems).toMatch(/not a plain word/)
    expect(catalogueProblems({ format: 2, settings: [] }).length).toBe(1)
  })
})

describe('settings.conf lines for the emulator settings', () => {
  it('reads set. lines for listed values only, and keeps lines it does not know', () => {
    const text = [
      '# a comment with key=value in it',
      'format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0',
      'set.rewind=true', 'set.rewind_x=true', 'set.shaders=maybe', 'set.nope=1', 'set.fast_forward=4.00',
      'something.else=yes', 'plain line'
    ].join('\n')
    const parsed = parseFull(text)
    expect(parsed.choices).toEqual({ rewind: 'true', fast_forward: '4.00' })
    expect(parsed.kept).toEqual(['set.rewind_x=true', 'set.shaders=maybe', 'set.nope=1', 'something.else=yes', 'plain line'])
  })

  it('writes set. lines for chosen values, then the kept lines, and nothing for "leave as it is"', () => {
    const settings = { startupVolume: null, timeZone: null, backgrounds: 'off' as const, screensaver: false, recordGames: false, saveCopies: false, setClock: false }
    const text = formatSettings(settings, false, { rewind: 'false', shaders: 'true' }, ['set.nope=1'])
    expect(text).toContain('set.rewind=false\nset.shaders=true\nset.nope=1\n')
    expect(text).not.toContain('run_ahead')
    expect(text).not.toContain('fast_forward')
  })

  it('saving keeps lines it does not know, and replaces only the choices it was given', async () => {
    const mount = mkdtempSync(join(tmpdir(), 'rk3326-settings-desk-'))
    try {
      mkdirSync(join(mount, 'rk3326-studio'), { recursive: true })
      writeFileSync(join(mount, 'rk3326-studio', 'settings.conf'), 'format=1\nvolume=\nset.rewind=true\nmystery=1\n')
      const first = await readHandheld(drive(mount))
      expect(first.choices).toEqual({ rewind: 'true' })
      expect(await saveSettings(drive(mount), first.settings, first.version, { run_ahead: 'true' })).toEqual({ status: 'done' })
      const text = readFileSync(join(mount, 'rk3326-studio', 'settings.conf'), 'utf8')
      expect(text).toContain('set.run_ahead=true')
      expect(text).not.toContain('set.rewind')
      expect(text).toContain('mystery=1')
      // Saving with no choices given keeps the card's own choices.
      const again = await readHandheld(drive(mount))
      expect(await saveSettings(drive(mount), again.settings, again.version)).toEqual({ status: 'done' })
      expect(parseFull(readFileSync(join(mount, 'rk3326-studio', 'settings.conf'), 'utf8')).choices).toEqual({ run_ahead: 'true' })
    } finally {
      rmSync(mount, { recursive: true, force: true })
    }
  })

  it('refuses an unknown id, a value not in the list, and a choice that names a file or key', async () => {
    const mount = mkdtempSync(join(tmpdir(), 'rk3326-settings-bad-'))
    try {
      mkdirSync(join(mount, 'rk3326-studio'), { recursive: true })
      const s = { startupVolume: null, timeZone: null, backgrounds: 'off' as const, screensaver: false, recordGames: false, saveCopies: false, setClock: false }
      const card = drive(mount)
      expect(await saveSettings(card, s, null, { nope: 'true' })).toEqual({ status: 'failed', reason: 'invalid' })
      expect(await saveSettings(card, s, null, { rewind: 'maybe' })).toEqual({ status: 'failed', reason: 'invalid' })
      expect(await saveSettings(card, s, null, { rewind: '../../x' })).toEqual({ status: 'failed', reason: 'invalid' })
      expect(await saveSettings(card, { ...s, timeZone: '../../etc/passwd' }, null)).toEqual({ status: 'failed', reason: 'invalid' })
      expect(await saveSettings(card, { ...s, timeZone: 'Europe/London/..' }, null)).toEqual({ status: 'failed', reason: 'invalid' })
      expect(existsSync(join(mount, 'rk3326-studio', 'settings.conf'))).toBe(false)
    } finally {
      rmSync(mount, { recursive: true, force: true })
    }
  })
})

d('the boot script with emulator settings', () => {
  let base: string
  let fs: string
  let bin: string
  const RA = 'home/ark/.config/retroarch/retroarch.cfg'
  const RA32 = 'home/ark/.config/retroarch32/retroarch.cfg'
  const ORIGINAL = 'rewind_enable = "false"\nrun_ahead_enabled = "false"\nfastforward_ratio = "0.00"\nlog_to_file = "false"\n'

  function put(rel: string, text: string): void {
    mkdirSync(join(fs, rel, '..'), { recursive: true })
    writeFileSync(join(fs, rel), text)
  }
  function read(rel: string): string {
    return readFileSync(join(fs, rel), 'utf8')
  }
  function hash(rel: string): string {
    return createHash('sha256').update(readFileSync(join(fs, rel))).digest('hex')
  }
  function settingsConf(lines: string[]): void {
    put('roms/rk3326-studio/settings.conf', ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0', ...lines].join('\n') + '\n')
  }
  function boot(stage: string, extra: Record<string, string> = {}) {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, ...extra },
      encoding: 'utf8',
      timeout: 20000
    })
  }
  function notes(): string | null {
    return existsSync(join(fs, 'roms/rk3326-studio/handheld-changes.txt')) ? read('roms/rk3326-studio/handheld-changes.txt') : null
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-settings-boot-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    // pgrep answers "running" only when FAKE_RETROARCH is set. systemctl does nothing.
    writeFileSync(join(bin, 'pgrep'), '#!/bin/bash\n[ -n "$FAKE_RETROARCH" ] && exit 0\nexit 1\n')
    writeFileSync(join(bin, 'systemctl'), '#!/bin/bash\nexit 0\n')
    // cp fails like a full card when FAKE_FULL is set.
    writeFileSync(join(bin, 'cp'), `#!/bin/bash\nif [ -n "$FAKE_FULL" ]; then echo "cp: No space left on device" >&2; exit 1; fi\nexec ${spawnSync('bash', ['-c', 'command -v cp'], { encoding: 'utf8' }).stdout.trim()} "$@"\n`)
    for (const name of ['pgrep', 'systemctl', 'cp']) chmodSync(join(bin, name), 0o755)
    // The boot script exactly as the app bundles it, with the games folder name filled in as the app does.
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

  it('applies a chosen setting to both RetroArch folders, and puts the original back when it is taken away', () => {
    settingsConf(['set.rewind=true'])
    expect(boot('before').status).toBe(0)
    expect(read(RA)).toContain('rewind_enable = "true"')
    expect(read(RA32)).toContain('rewind_enable = "true"')
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(RA)).toBe(ORIGINAL)
    expect(read(RA32)).toBe(ORIGINAL)
  })

  it('a change of value puts back the first original, then sets the new value, and the file ends as if only the new one was chosen', () => {
    settingsConf(['set.fast_forward=2.00'])
    boot('before')
    settingsConf(['set.fast_forward=4.00'])
    boot('before')
    expect(read(RA)).toContain('fastforward_ratio = "4.00"')
    expect(read(RA)).not.toContain('2.00')
    boot('undo')
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('removal (undo) gives back the exact original files, and the same files on a second run', () => {
    settingsConf(['set.rewind=true', 'set.run_ahead=true'])
    boot('before')
    expect(read(RA)).toContain('run_ahead_enabled = "true"')
    expect(boot('undo').status).toBe(0)
    expect(read(RA)).toBe(ORIGINAL)
    expect(read(RA32)).toBe(ORIGINAL)
    expect(boot('undo').status).toBe(0)
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('an unknown id and a value not in the list change nothing, and are written in handheld-changes.txt', () => {
    settingsConf(['set.made_up=1', 'set.rewind=maybe'])
    const before = hash(RA)
    expect(boot('before').status).toBe(0)
    expect(hash(RA)).toBe(before)
    expect(notes()).toMatch(/made_up is not in the list/)
    expect(notes()).toMatch(/rewind: maybe is not one of its values/)
  })

  it('a key missing from the file is not added; a line is written in handheld-changes.txt instead', () => {
    put(RA, 'log_to_file = "false"\n')
    settingsConf(['set.rewind=true'])
    boot('before')
    expect(read(RA)).toBe('log_to_file = "false"\n')
    expect(notes()).toMatch(/rewind_enable is not in/)
    settingsConf([])
    boot('before')
    expect(existsSync(join(fs, 'roms/rk3326-studio/handheld-changes.txt'))).toBe(false)
  })

  it('a RetroArch config that is missing is named, nothing is written to it, and the other install is still set', () => {
    rmSync(join(fs, RA32))
    put(RA, `${ORIGINAL}savestate_auto_save = "false"\n`)
    settingsConf(['set.auto_save=true'])
    boot('before')
    expect(existsSync(join(fs, RA32))).toBe(false)
    expect(read(RA)).toContain('savestate_auto_save = "true"')
    expect(notes()).toMatch(/retroarch32\/retroarch\.cfg/)
  })

  it('a RetroArch config that can not be read as settings is named, and left exactly as it was', () => {
    put(RA, Buffer.from([0x00, 0xff, 0x10, 0x80, 0x0a, 0x00, 0x7f]).toString('latin1'))
    const before = hash(RA)
    settingsConf(['set.auto_save=true'])
    boot('before')
    expect(hash(RA)).toBe(before)
    expect(notes()).toMatch(/retroarch\/retroarch\.cfg/)
  })

  it('a setting the person changed after the app set it is left alone, at removal too', () => {
    settingsConf(['set.rewind=true'])
    boot('before')
    // A value the person typed (not the original, which a stopped run cannot be told apart from).
    put(RA, read(RA).replace('rewind_enable = "true"', 'rewind_enable = "1"'))
    const changedBy = read(RA)
    boot('before')
    expect(read(RA)).toBe(changedBy)
    settingsConf([])
    boot('before')
    expect(read(RA)).toBe(changedBy)
    boot('undo')
    expect(read(RA)).toBe(changedBy)
    expect(read(RA32)).toBe(ORIGINAL)
  })

  it('does nothing while RetroArch is running, and says so', () => {
    settingsConf(['set.rewind=true'])
    const before = hash(RA)
    expect(boot('before', { FAKE_RETROARCH: '1' }).status).toBe(0)
    expect(hash(RA)).toBe(before)
    expect(notes()).toMatch(/RetroArch is running/)
  })

  it('stopped half-way (card full while writing), the file stays whole; the next run finishes and removal restores', () => {
    settingsConf(['set.rewind=true'])
    boot('before', { FAKE_FULL: '1' })
    expect(read(RA)).toBe(ORIGINAL)
    expect(boot('before').status).toBe(0)
    expect(read(RA)).toContain('rewind_enable = "true"')
    boot('undo')
    expect(read(RA)).toBe(ORIGINAL)
  })

  it('the bundled table is the catalogue, and the bundled boot script passes bash -n', () => {
    const bundle = buildHelper()
    expect(bundle).toContain(handheldTable())
    const script = read('usr/local/bin/rk3326-studio-boot')
    expect(spawnSync('bash', ['-n', join(fs, 'usr/local/bin/rk3326-studio-boot')]).status).toBe(0)
    expect(script).toContain("'rewind|retroarch|rewind_enable|ra|-|true false'")
    expect(script).toContain("'auto_save|retroarch|savestate_auto_save|ra|-|true false'")
    expect(script).toContain("'autosave_interval|retroarch|autosave_interval|ra|-|0 60 300 600'")
  })

  it('save on quit, start at the saved moment and write-to-card interval are applied, changed and taken away, in both RetroArch folders', () => {
    const SAVE = 'savestate_auto_save = "false"\nsavestate_auto_load = "true"\nautosave_interval = "0"\n'
    put(RA, SAVE)
    put(RA32, SAVE)
    settingsConf(['set.auto_save=true', 'set.auto_load=false', 'set.autosave_interval=300'])
    expect(boot('before').status).toBe(0)
    for (const rel of [RA, RA32]) {
      expect(read(rel)).toContain('savestate_auto_save = "true"')
      expect(read(rel)).toContain('savestate_auto_load = "false"')
      expect(read(rel)).toContain('autosave_interval = "300"')
    }
    // Changed: the first original is kept, and the new value is what stays.
    settingsConf(['set.autosave_interval=60'])
    expect(boot('before').status).toBe(0)
    expect(read(RA)).toContain('autosave_interval = "60"')
    expect(read(RA)).toContain('savestate_auto_save = "false"')
    // Taken away: back to the exact original file.
    settingsConf([])
    expect(boot('before').status).toBe(0)
    expect(read(RA)).toBe(SAVE)
    expect(read(RA32)).toBe(SAVE)
  })

  it('a card with no saving lines leaves the save files and the saving keys alone', () => {
    put(RA, 'savestate_auto_load = "true"\n')
    const before = hash(RA)
    settingsConf([])
    boot('before')
    expect(hash(RA)).toBe(before)
  })

  it('a saving key missing from the file is not added, and the note says which key', () => {
    put(RA, 'log_to_file = "false"\n')
    settingsConf(['set.autosave_interval=60'])
    boot('before')
    expect(read(RA)).toBe('log_to_file = "false"\n')
    expect(notes()).toMatch(/autosave_interval is not in/)
  })
})
