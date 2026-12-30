import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'

// The menu mode (EmulationStation's UIMode in es_settings.cfg, set from the app). Runs the boot script against a fake
// root, as the other boot tests do. Nothing here was tried on a handheld: the fake root only stands in for it.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const ES = 'home/ark/.emulationstation/es_settings.cfg'
const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'
const SETTINGS = 'roms/rk3326-studio/settings.conf'
const REQUEST = 'roms/rk3326-studio/menu-full-request'
const KID_STARTS = 'roms/rk3326-studio/state/menu-kid-starts.txt'
const SAFETY = 'roms/rk3326-studio/state/menu-safety.txt'
const NOTES = 'roms/rk3326-studio/handheld-changes.txt'
const DRAWN = '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n'
const KIOSK_LINE = '<string name="UIMode" value="Kiosk" />'
const FULL_LINE = '<string name="UIMode" value="Full" />'
const KID_LINE = '<string name="UIMode" value="Kid" />'

d('menu mode (boot script, fake root)', () => {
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
  function sha(rel: string): string | null {
    return exists(rel) ? createHash('sha256').update(readFileSync(join(fs, rel))).digest('hex') : null
  }
  function settingsConf(choice: string | null): void {
    const lines = ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0']
    if (choice !== null) lines.push(`set.ui_mode=${choice}`)
    put(SETTINGS, lines.join('\n') + '\n')
  }
  function boot(stage: string): ReturnType<typeof spawnSync> {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
      timeout: 120_000
    })
  }
  function journalLines(): string[] {
    return exists(JOURNAL) ? read(JOURNAL).split('\n').filter((line) => line !== '') : []
  }
  function notes(): string {
    return exists(NOTES) ? read(NOTES) : ''
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-kid-boot-'))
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
    put(ES, DRAWN)
    settingsConf(null)
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('Kid: adds the line at the end, journals it, and undo gives back the exact file', () => {
    settingsConf('Kid')
    const original = sha(ES)
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toBe(DRAWN + KID_LINE + '\n')
    expect(journalLines().filter((l) => l.includes('handheld:ui_mode:Kid'))).toHaveLength(1)
    expect(boot('undo').status).toBe(0)
    expect(sha(ES)).toBe(original)
    expect(read(ES)).toBe(DRAWN)
  })

  it('Kid on a file with no final newline: undo gives back the same bytes', () => {
    put(ES, DRAWN.slice(0, -1))
    settingsConf('Kid')
    const original = sha(ES)
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toContain(KID_LINE)
    expect(boot('undo').status).toBe(0)
    expect(sha(ES)).toBe(original)
  })

  it('Kiosk over a Full line: writes Kiosk, and undo puts the Full line back', () => {
    put(ES, DRAWN + FULL_LINE + '\n')
    settingsConf('Kiosk')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toBe(DRAWN + KIOSK_LINE + '\n')
    expect(boot('undo').status).toBe(0)
    expect(read(ES)).toBe(DRAWN + FULL_LINE + '\n')
  })

  it('Full with no line: nothing is written, because a missing line already means Full', () => {
    settingsConf('Full')
    const before = sha(ES)
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(before)
    expect(journalLines().filter((l) => l.includes('ui_mode'))).toHaveLength(0)
  })

  it('Full after Kid: the Kid line the app added is taken back, and Full adds no line', () => {
    put(ES, DRAWN)
    settingsConf('Kid')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toContain(KID_LINE)
    settingsConf('Full')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toBe(DRAWN)
    expect(boot('undo').status).toBe(0)
    expect(read(ES)).toBe(DRAWN)
  })

  it('a choice taken off the card gives back what was there before the app changed it', () => {
    settingsConf('Kid')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toContain(KID_LINE)
    settingsConf(null)
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toBe(DRAWN)
  })

  it('no settings file: nothing is written', () => {
    rmSync(join(fs, SETTINGS))
    const before = sha(ES)
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(before)
    expect(exists(JOURNAL)).toBe(false)
  })

  it('a damaged settings file with Kid in it: nothing is written', () => {
    put(SETTINGS, 'format=1\nset.ui_mode=Kid\n' + 'x'.repeat(5000) + '\n')
    const before = sha(ES)
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(before)
  })

  it('a missing es_settings.cfg: nothing is written, and the card says so', () => {
    rmSync(join(fs, ES))
    settingsConf('Kid')
    expect(boot('before').status).toBe(0)
    expect(exists(ES)).toBe(false)
    expect(notes()).toContain('Menu mode: es_settings.cfg is missing')
  })

  it('an es_settings.cfg that is not in the expected form: nothing is written, and the card says so', () => {
    put(ES, DRAWN + 'this is not a setting line\n')
    settingsConf('Kid')
    const before = sha(ES)
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(before)
    expect(notes()).toContain('Menu mode: es_settings.cfg is missing')
  })

  it('the person changed UIMode after the app set it: it is left alone, and undo leaves it', () => {
    settingsConf('Kid')
    expect(boot('before').status).toBe(0)
    put(ES, DRAWN + KIOSK_LINE + '\n')
    settingsConf('Kid')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toBe(DRAWN + KIOSK_LINE + '\n')
    expect(notes()).toContain('UIMode was changed in es_settings.cfg after the app set it')
    expect(boot('undo').status).toBe(0)
    expect(read(ES)).toBe(DRAWN + KIOSK_LINE + '\n')
  })

  it('undo twice gives the same file', () => {
    settingsConf('Kid')
    boot('before')
    boot('undo')
    const once = sha(ES)
    boot('undo')
    expect(sha(ES)).toBe(once)
    expect(read(ES)).toBe(DRAWN)
  })

  describe('power cut at each step', () => {
    it('after the journal line, before the file is changed: the next start finishes it, once', () => {
      settingsConf('Kid')
      boot('before')
      boot('undo')
      // The journal entry was written, the file was not changed yet.
      put(JOURNAL, `key\thandheld:ui_mode:Kid\t${join(fs, ES)}\tUIMode\tes\t-\n`)
      expect(read(ES)).toBe(DRAWN)
      expect(boot('before').status).toBe(0)
      expect(read(ES)).toBe(DRAWN + KID_LINE + '\n')
      expect(journalLines().filter((l) => l.includes('handheld:ui_mode:Kid'))).toHaveLength(1)
      expect(boot('undo').status).toBe(0)
      expect(read(ES)).toBe(DRAWN)
    })

    it('during the write: a left-over copy is replaced and the file is right', () => {
      settingsConf('Kid')
      put(`${ES}.rk3326-tmp`, 'half written')
      expect(boot('before').status).toBe(0)
      expect(read(ES)).toBe(DRAWN + KID_LINE + '\n')
      expect(exists(`${ES}.rk3326-tmp`)).toBe(false)
      expect(boot('undo').status).toBe(0)
      expect(read(ES)).toBe(DRAWN)
    })

    it('after the file is changed, before the notes are written: a second start changes nothing', () => {
      settingsConf('Kid')
      boot('before')
      const applied = sha(ES)
      const lines = journalLines().length
      expect(boot('before').status).toBe(0)
      expect(sha(ES)).toBe(applied)
      expect(journalLines()).toHaveLength(lines)
      expect(boot('undo').status).toBe(0)
      expect(read(ES)).toBe(DRAWN)
    })
  })

  describe('safety net', () => {
    it('after five starts in Kid, with the request file on the card, Kid goes off and Full is set', () => {
      settingsConf('Kid')
      put(REQUEST, '')
      for (let i = 0; i < 4; i += 1) expect(boot('before').status).toBe(0)
      expect(read(ES)).toContain(KID_LINE)
      expect(exists(REQUEST)).toBe(true)
      expect(boot('before').status).toBe(0)
      expect(exists(REQUEST)).toBe(false)
      // Full: the Kid line the app added is taken back, and with no UIMode line the menu is Full.
      expect(read(ES)).toBe(DRAWN)
      expect(exists(SAFETY)).toBe(true)
      expect(notes()).toContain('Kid was turned off after 5 starts')
    })

    it('after the net fired, the next starts stay on Full while the card still says Kid', () => {
      settingsConf('Kid')
      put(REQUEST, '')
      for (let i = 0; i < 5; i += 1) boot('before')
      expect(boot('before').status).toBe(0)
      expect(read(ES)).not.toContain(KID_LINE)
      expect(read(ES)).toBe(DRAWN)
      expect(notes()).toContain('Kid is off, because the safety net turned it off')
    })

    it('choosing Full on the card clears the net, and Kid can be chosen again', () => {
      settingsConf('Kid')
      put(REQUEST, '')
      for (let i = 0; i < 5; i += 1) boot('before')
      settingsConf('Full')
      expect(boot('before').status).toBe(0)
      expect(exists(SAFETY)).toBe(false)
      settingsConf('Kid')
      expect(boot('before').status).toBe(0)
      expect(read(ES)).toContain(KID_LINE)
    })

    it('four starts with the request file do not fire it', () => {
      settingsConf('Kid')
      put(REQUEST, '')
      for (let i = 0; i < 4; i += 1) boot('before')
      expect(read(ES)).toContain(KID_LINE)
      expect(exists(REQUEST)).toBe(true)
      expect(exists(SAFETY)).toBe(false)
    })

    it('five starts without the request file do not fire it', () => {
      settingsConf('Kid')
      for (let i = 0; i < 6; i += 1) boot('before')
      expect(read(ES)).toContain(KID_LINE)
      expect(exists(SAFETY)).toBe(false)
    })

    it('undo clears the net and the count, and gives back the file', () => {
      settingsConf('Kid')
      put(REQUEST, '')
      for (let i = 0; i < 5; i += 1) boot('before')
      expect(boot('undo').status).toBe(0)
      expect(exists(SAFETY)).toBe(false)
      expect(exists(KID_STARTS)).toBe(false)
      expect(read(ES)).toBe(DRAWN)
    })
  })
})
