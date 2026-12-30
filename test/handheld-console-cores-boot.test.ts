import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'
import { parseConsoleReport } from '../src/core/console-report'

// Emulator and core per console (es_settings.cfg "<system>.emulator" and "<system>.core"). Runs the boot script against
// a fake root, as the kid-mode test does. Nothing here was tried on a handheld: the fake root stands in for it.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const ES = 'home/ark/.emulationstation/es_settings.cfg'
const ES_SYSTEMS = 'home/ark/.emulationstation/es_systems.cfg'
const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'
const SETTINGS = 'roms/rk3326-studio/settings.conf'
const CHOICE = 'roms/rk3326-studio/console-cores.txt'
const REPORT = 'roms/rk3326-studio/console-report.txt'
const NOTES = 'roms/rk3326-studio/handheld-changes.txt'
const GAMELIST = 'roms/snes/gamelist.xml'
const DRAWN = '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n'
const SNES_ES = '<string name="snes.emulator" value="retroarch" />\n<string name="snes.core" value="snes9x" />\n'
const GAME = '<?xml version="1.0"?>\n<gameList>\n  <game>\n    <path>./Chrono.sfc</path>\n    <emulator>standalone</emulator>\n    <core>snes9x2010</core>\n  </game>\n</gameList>\n'
const SYSTEMS = `<?xml version="1.0"?>
<systemList>
  <system>
    <name>snes</name>
    <path>/roms/snes</path>
    <emulators>
      <emulator name="retroarch">
        <cores>
          <core default="true">snes9x</core>
          <core>snes9x2010</core>
        </cores>
      </emulator>
      <emulator name="standalone">
        <cores>
          <core>mednafen</core>
        </cores>
      </emulator>
    </emulators>
  </system>
  <system>
    <name>psx</name>
    <emulators><emulator name="retroarch"><cores><core>pcsx_rearmed</core></cores></emulator></emulators>
  </system>
</systemList>
`

d('emulator and core per console (boot script, fake root)', () => {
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
  function choose(text: string): void {
    put(CHOICE, text)
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-cores-boot-'))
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
    put(ES, DRAWN + SNES_ES)
    put(ES_SYSTEMS, SYSTEMS)
    put(GAMELIST, GAME)
    put(SETTINGS, ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0'].join('\n') + '\n')
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('the report lists the cores on the card and the current values, and says which system list it read', () => {
    expect(boot('before').status).toBe(0)
    const text = read(REPORT)
    expect(text).toContain('status=ok')
    expect(text).toContain('listed=snes\tretroarch\tsnes9x2010')
    expect(text).toContain('listed=snes\tstandalone\tmednafen')
    expect(text).toContain('listed=psx\tretroarch\tpcsx_rearmed')
    expect(text).toContain('current=snes\tretroarch\tsnes9x')
    expect(text).toContain('current=psx\t-\t-')
  })

  it('the desktop reads the report the handheld wrote', () => {
    expect(boot('before').status).toBe(0)
    const parsed = parseConsoleReport(read(REPORT))
    expect(parsed.status).toBe('ok')
    if (parsed.status !== 'ok') return
    expect(parsed.consoles.find((c) => c.system === 'snes')?.current).toEqual({ emulator: 'retroarch', core: 'snes9x' })
  })

  it('a choice writes both values together, journals them, and undo gives back the exact file', () => {
    const original = sha(ES)
    choose('snes\tretroarch\tsnes9x2010\n')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toContain('<string name="snes.core" value="snes9x2010" />')
    expect(read(ES)).toContain('<string name="snes.emulator" value="retroarch" />')
    expect(journalLines().filter((l) => l.includes('handheld:console_core:snes:core:snes9x2010'))).toHaveLength(1)
    expect(boot('undo').status).toBe(0)
    expect(sha(ES)).toBe(original)
  })

  it('missing values are added at the end, and undo gives back the same bytes with no final newline', () => {
    put(ES, DRAWN)
    const original = sha(ES)
    choose('snes\tstandalone\tmednafen\n')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toContain('<string name="snes.emulator" value="standalone" />')
    expect(read(ES)).toContain('<string name="snes.core" value="mednafen" />')
    expect(boot('undo').status).toBe(0)
    expect(sha(ES)).toBe(original)
  })

  it('a console the system list does not have: nothing is written, and the reason is shown', () => {
    const original = sha(ES)
    choose('nes\tretroarch\tfceumm\n')
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(original)
    expect(notes()).toContain('nes: retroarch with fceumm is not on this card')
  })

  it('a core the emulator does not list: nothing is written, and the reason is shown', () => {
    const original = sha(ES)
    choose('snes\tretroarch\tmednafen\n')
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(original)
    expect(notes()).toContain('snes: retroarch with mednafen is not on this card')
  })

  it('a damaged system list: nothing is written, and the report says it is unreadable', () => {
    put(ES_SYSTEMS, SYSTEMS.slice(0, SYSTEMS.indexOf('</systemList>')))
    const original = sha(ES)
    choose('snes\tretroarch\tsnes9x2010\n')
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(original)
    expect(read(REPORT)).toContain('status=unreadable')
    expect(notes()).toContain('system list (es_systems.cfg) is missing or damaged')
  })

  it('a damaged choice file: nothing is written, and the reason is shown', () => {
    const original = sha(ES)
    choose('snes\tretroarch\tsnes9x2010\nthis is not a choice\n')
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(original)
    expect(notes()).toContain('a line in console-cores.txt is not a valid choice')
  })

  it('a value the person changed on the handheld after the app set it is left alone', () => {
    choose('snes\tretroarch\tsnes9x2010\n')
    expect(boot('before').status).toBe(0)
    put(ES, DRAWN + '<string name="snes.emulator" value="retroarch" />\n<string name="snes.core" value="mednafen" />\n')
    const edited = sha(ES)
    choose('snes\tretroarch\tsnes9x\n')
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(edited)
    expect(notes()).toContain('snes core was changed in es_settings.cfg after the app set it')
  })

  it('removing the choice puts the old values back', () => {
    const original = sha(ES)
    choose('snes\tretroarch\tsnes9x2010\n')
    expect(boot('before').status).toBe(0)
    rmSync(join(fs, CHOICE))
    expect(boot('before').status).toBe(0)
    expect(sha(ES)).toBe(original)
  })

  it('a changed choice puts the first original back before the new value is written', () => {
    const original = sha(ES)
    choose('snes\tretroarch\tsnes9x2010\n')
    expect(boot('before').status).toBe(0)
    choose('snes\tstandalone\tmednafen\n')
    expect(boot('before').status).toBe(0)
    expect(read(ES)).toContain('<string name="snes.emulator" value="standalone" />')
    expect(boot('undo').status).toBe(0)
    expect(sha(ES)).toBe(original)
  })

  it("a game's own choice still wins: the app never changes its gamelist and writes no game line", () => {
    choose('snes\tretroarch\tsnes9x2010\n')
    const game = sha(GAMELIST)
    expect(boot('before').status).toBe(0)
    expect(sha(GAMELIST)).toBe(game)
    expect(read(ES)).not.toContain('Chrono')
  })
})
