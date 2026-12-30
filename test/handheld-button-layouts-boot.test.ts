import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'
import { REMAP_BUTTONS, remapFileText, swapButtons, defaultValues } from '../src/core/button-layouts'

// Button layouts (RetroArch remap files) run through the boot script against a fake root. Nothing was tried on a
// handheld: the fake root stands in for it. A remap file is written only where RetroArch reads it: config/remaps/<core>/.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const CHOICE = 'roms/rk3326-studio/button-layouts.txt'
const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'
const NOTES = 'roms/rk3326-studio/handheld-changes.txt'
const CFG = 'home/ark/.config/retroarch/retroarch.cfg'
const CFG32 = 'home/ark/.config/retroarch32/retroarch.cfg'
const SETTINGS = 'roms/rk3326-studio/settings.conf'
const CORE = 'Snes9x'
const REMAPS = 'home/ark/.config/retroarch/config/remaps'
const REMAPS32 = 'home/ark/.config/retroarch32/config/remaps'
const SWAP_AB = swapButtons(defaultValues(), 'a', 'b')

d('button layouts (boot script, fake root)', () => {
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
  function boot(stage: string, env: Record<string, string> = {}): ReturnType<typeof spawnSync> {
    return spawnSync('bash', [join(fs, 'usr/local/bin/rk3326-studio-boot'), stage], {
      env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, ...env },
      encoding: 'utf8',
      timeout: 120_000
    })
  }
  function notes(): string {
    return exists(NOTES) ? read(NOTES) : ''
  }
  function choose(text: string): void {
    put(CHOICE, text)
  }
  function line(scope: string, core: string, target: string, values: number[]): string {
    return [scope, core, target, values.join(',')].join('\t') + '\n'
  }
  function remapDirFiles(root: string): string[] {
    const dir = join(fs, root)
    return existsSync(dir) ? readdirSync(dir) : []
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-layouts-boot-'))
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
    put('home/ark/.emulationstation/es_settings.cfg', '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n')
    put(CFG, 'rgui_config_directory = ""\n')
    put(CFG32, 'rgui_config_directory = ""\n')
    put(SETTINGS, ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0'].join('\n') + '\n')
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('a swap for one game writes that game only, in both RetroArch folders, and the file says what RetroArch reads', () => {
    choose(line('game', CORE, 'Chrono Trigger (USA)', SWAP_AB))
    expect(boot('before').status).toBe(0)
    const game = `${REMAPS}/${CORE}/Chrono Trigger (USA).rmp`
    expect(read(game)).toBe(remapFileText(SWAP_AB))
    expect(read(game)).toContain('input_player1_btn_a = "0"')
    expect(read(game)).toContain('input_player1_btn_b = "8"')
    expect(exists(`${REMAPS32}/${CORE}/Chrono Trigger (USA).rmp`)).toBe(true)
    expect(remapDirFiles(REMAPS)).toEqual([CORE])
    expect(remapDirFiles(`${REMAPS}/${CORE}`)).toEqual(['Chrono Trigger (USA).rmp'])
  })

  it('a console layout is the core file, and undo removes exactly what was added, byte for byte', () => {
    const before = sha(CFG)
    choose(line('core', CORE, '-', SWAP_AB))
    expect(boot('before').status).toBe(0)
    expect(read(`${REMAPS}/${CORE}/${CORE}.rmp`)).toBe(remapFileText(SWAP_AB))
    expect(boot('undo').status).toBe(0)
    expect(exists(REMAPS)).toBe(false)
    expect(exists(REMAPS32)).toBe(false)
    expect(sha(CFG)).toBe(before)
  })

  it('a folder layout is named after the folder', () => {
    choose(line('folder', CORE, 'snes', SWAP_AB))
    expect(boot('before').status).toBe(0)
    expect(remapDirFiles(`${REMAPS}/${CORE}`)).toEqual(['snes.rmp'])
  })

  it('removing the layout from the card removes only the files the app wrote', () => {
    put(`${REMAPS}/${CORE}/Other.rmp`, remapFileText(defaultValues()))
    choose(line('game', CORE, 'Chrono', SWAP_AB))
    expect(boot('before').status).toBe(0)
    expect(exists(`${REMAPS}/${CORE}/Chrono.rmp`)).toBe(true)
    rmSync(join(fs, CHOICE))
    expect(boot('before').status).toBe(0)
    expect(exists(`${REMAPS}/${CORE}/Chrono.rmp`)).toBe(false)
    expect(exists(`${REMAPS}/${CORE}/Other.rmp`)).toBe(true)
  })

  it('a remap file the person already has is never replaced, and the handheld says so', () => {
    const own = 'input_player1_btn_x = "9"\n'
    put(`${REMAPS}/${CORE}/Chrono.rmp`, own)
    choose(line('game', CORE, 'Chrono', SWAP_AB))
    expect(boot('before').status).toBe(0)
    expect(read(`${REMAPS}/${CORE}/Chrono.rmp`)).toBe(own)
    expect(notes()).toContain('already has a remap file')
    expect(boot('undo').status).toBe(0)
    expect(read(`${REMAPS}/${CORE}/Chrono.rmp`)).toBe(own)
  })

  it('a file the person changed after the app wrote it is kept on undo, and the handheld says so', () => {
    choose(line('game', CORE, 'Chrono', SWAP_AB))
    expect(boot('before').status).toBe(0)
    const edited = 'input_player1_btn_y = "2"\n'
    put(`${REMAPS}/${CORE}/Chrono.rmp`, edited)
    const undo = boot('undo')
    expect(undo.status).toBe(0)
    expect(read(`${REMAPS}/${CORE}/Chrono.rmp`)).toBe(edited)
    expect(undo.stdout).toContain('changed after the app made it')
  })

  it('a layout that leaves Start without a button is refused, and nothing is written', () => {
    const bad = swapButtons(defaultValues(), 'start', 'a').map((v, i) => (REMAP_BUTTONS[i] === 'start' ? -1 : v))
    choose(line('game', CORE, 'Chrono', bad))
    expect(boot('before').status).toBe(0)
    expect(exists(REMAPS)).toBe(false)
    expect(notes()).toContain('leaves Select (the menu shortcut) or Start without a button')
  })

  it('a layout that leaves Select without a button is refused too', () => {
    const bad = defaultValues().map((v, i) => (REMAP_BUTTONS[i] === 'select' ? -1 : v))
    choose(line('core', CORE, '-', bad))
    expect(boot('before').status).toBe(0)
    expect(exists(REMAPS)).toBe(false)
  })

  it('a damaged line changes nothing, even when the other lines are fine', () => {
    choose(line('game', CORE, 'Good', SWAP_AB) + 'game\tSnes9x\tBad\t0,0,2,3,4,5,6,7,8,9,10,11,12,13,14,15\n')
    expect(boot('before').status).toBe(0)
    expect(exists(REMAPS)).toBe(false)
    expect(notes()).toContain('not allowed')
  })

  it('names that could leave the folder are refused: no slash, no "..", no core that is not a name', () => {
    for (const bad of [line('game', CORE, '../evil', SWAP_AB), line('game', '../x', 'Chrono', SWAP_AB), line('folder', CORE, 'a/b', SWAP_AB)]) {
      choose(bad)
      expect(boot('before').status).toBe(0)
      expect(exists('home/ark/.config/retroarch/evil.rmp')).toBe(false)
      expect(exists(REMAPS)).toBe(false)
    }
  })

  it('a link where the remap folder should be is never followed', () => {
    mkdirSync(join(fs, 'elsewhere'), { recursive: true })
    mkdirSync(join(fs, REMAPS, '..'), { recursive: true })
    symlinkSync(join(fs, 'elsewhere'), join(fs, REMAPS))
    choose(line('game', CORE, 'Chrono', SWAP_AB))
    boot('before')
    expect(readdirSync(join(fs, 'elsewhere'))).toEqual([])
  })

  it('a choice file that is a link is not read', () => {
    put('elsewhere.txt', line('game', CORE, 'Chrono', SWAP_AB))
    symlinkSync(join(fs, 'elsewhere.txt'), join(fs, CHOICE))
    expect(boot('before').status).toBe(0)
    expect(exists(REMAPS)).toBe(false)
    expect(notes()).toContain('not a plain file')
  })

  it('a crash after any journal line still undoes to the original state', () => {
    choose(line('game', CORE, 'Chrono', SWAP_AB) + line('core', CORE, '-', SWAP_AB))
    const cfgBefore = sha(CFG)
    let crashed = 0
    for (let n = 1; n <= 12; n++) {
      rmSync(join(fs, REMAPS), { recursive: true, force: true })
      rmSync(join(fs, REMAPS32), { recursive: true, force: true })
      rmSync(join(fs, JOURNAL), { force: true })
      const run = boot('before', { RK3326_STUDIO_TEST_CRASH_LINE: String(n) })
      if (run.status === 0) break
      expect(run.status).toBe(137)
      crashed++
      expect(boot('undo').status).toBe(0)
      expect(exists(REMAPS)).toBe(false)
      expect(exists(REMAPS32)).toBe(false)
      expect(sha(CFG)).toBe(cfgBefore)
    }
    expect(crashed).toBeGreaterThan(2)
  })

  it('a damaged remap file is not the only problem: the other folder still gets its layout', () => {
    put(`${REMAPS}/${CORE}/Chrono.rmp`, 'mine\n')
    choose(line('game', CORE, 'Chrono', SWAP_AB))
    expect(boot('before').status).toBe(0)
    expect(read(`${REMAPS}/${CORE}/Chrono.rmp`)).toBe('mine\n')
    expect(read(`${REMAPS32}/${CORE}/Chrono.rmp`)).toBe(remapFileText(SWAP_AB))
  })
})
