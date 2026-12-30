import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper } from '../src/core/handheld'
import { borderCfgText, gameArea, type BorderScreen } from '../src/core/border'
import { goodBorderPng, makePng } from './border-png'

// Borders run through the boot script against a fake root: the PNG and .cfg are copied to RetroArch's overlay folder
// and the console's override file gets the overlay keys. Nothing was tried on a handheld.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const LIST = 'roms/rk3326-studio/borders.txt'
const CARD_PNG = 'roms/rk3326-studio/border-snes9x.png'
const CARD_CFG = 'roms/rk3326-studio/border-snes9x.cfg'
const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'
const NOTES = 'roms/rk3326-studio/handheld-changes.txt'
const CFG = 'home/ark/.config/retroarch/retroarch.cfg'
const CFG32 = 'home/ark/.config/retroarch32/retroarch.cfg'
const OVERLAY = 'home/ark/.config/retroarch/overlay/rk3326-studio'
const OVERLAY32 = 'home/ark/.config/retroarch32/overlay/rk3326-studio'
const SNES_OVERRIDE = 'home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg'
const SNES_OVERRIDE32 = 'home/ark/.config/retroarch32/config/Snes9x/Snes9x.cfg'
const SETTINGS = 'roms/rk3326-studio/settings.conf'
const S640: BorderScreen = { width: 640, height: 480 }
const S480: BorderScreen = { width: 480, height: 320 }
const AREA = gameArea('Snes9x', S640, 'original')!

d('borders (boot script, fake root)', () => {
  let base: string
  let fs: string
  let bin: string

  function put(rel: string, text: string | Buffer): void {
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
  // The list row names the screen and the shape the picture was checked for: "Core<TAB>WxH<TAB>shape".
  function setBorder(png: Buffer = goodBorderPng(AREA), cfg: string = borderCfgText('Snes9x'), row = 'Snes9x\t640x480\toriginal\n'): void {
    put(CARD_PNG, png)
    put(CARD_CFG, cfg)
    put(LIST, row)
  }
  function dirFiles(rel: string): string[] {
    return existsSync(join(fs, rel)) ? readdirSync(join(fs, rel)).sort() : []
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-borders-boot-'))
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
    put('home/ark/.config/retroarch/config/Snes9x/Snes9x.cfg', 'video_scale_integer = "false"\n')
    put('home/ark/.config/retroarch32/config/Snes9x/Snes9x.cfg', 'video_scale_integer = "false"\n')
    put(SETTINGS, ['format=1', 'volume=', 'backgrounds=off', 'screensaver=0', 'recordGames=0'].join('\n') + '\n')
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('a border for one console is copied to both overlay folders, and only that console gets the overlay keys', () => {
    setBorder()
    expect(boot('before').status).toBe(0)
    expect(dirFiles(OVERLAY)).toEqual(['snes9x.cfg', 'snes9x.png'])
    expect(dirFiles(OVERLAY32)).toEqual(['snes9x.cfg', 'snes9x.png'])
    expect(read(`${OVERLAY}/snes9x.cfg`)).toBe(borderCfgText('Snes9x'))
    const override = read(SNES_OVERRIDE)
    expect(override).toContain('input_overlay_enable = "true"')
    expect(override).toContain('input_overlay = "/home/ark/.config/retroarch/overlay/rk3326-studio/snes9x.cfg"')
    expect(exists('home/ark/.config/retroarch/config/Gambatte/Gambatte.cfg')).toBe(false)
  })

  it('off (the console leaves the list) removes the copies and puts the override file back byte for byte', () => {
    const before = sha(SNES_OVERRIDE)
    setBorder()
    expect(boot('before').status).toBe(0)
    rmSync(join(fs, LIST))
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(exists(OVERLAY32)).toBe(false)
    expect(sha(SNES_OVERRIDE)).toBe(before)
  })

  it('undo gives back the same bytes as before the first start', () => {
    const before = sha(SNES_OVERRIDE)
    setBorder()
    expect(boot('before').status).toBe(0)
    expect(boot('undo').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(sha(SNES_OVERRIDE)).toBe(before)
  })

  it('a picture that is not the size its row names is refused on the handheld too: nothing is copied', () => {
    setBorder(makePng(320, 240, () => [0, 0, 0, 0]))
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(notes()).toContain('not the size its row names')
  })

  it('a border checked for 480 by 320 is copied when its picture is 480 by 320', () => {
    const area = gameArea('Snes9x', S480, 'original')!
    setBorder(goodBorderPng(area, S480), borderCfgText('Snes9x'), 'Snes9x\t480x320\toriginal\n')
    expect(boot('before').status).toBe(0)
    expect(exists(`${OVERLAY}/snes9x.png`)).toBe(true)
    expect(read(SNES_OVERRIDE)).toContain('input_overlay')
  })

  it('a row with a shape or a screen this app does not write is refused: nothing is copied', () => {
    setBorder(goodBorderPng(AREA), borderCfgText('Snes9x'), 'Snes9x\t640x480\tstretch\n')
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(notes()).toContain('not one this app writes')
    setBorder(goodBorderPng(AREA), borderCfgText('Snes9x'), 'Snes9x\t800x600\toriginal\n')
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(notes()).toContain('not one this app writes')
  })

  it('a .cfg that is not the one the app writes is refused: nothing is copied', () => {
    setBorder(goodBorderPng(AREA), 'overlays = 1\noverlay0_overlay = "../../etc/passwd"\n')
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(exists(SNES_OVERRIDE)).toBe(true)
    expect(read(SNES_OVERRIDE)).not.toContain('input_overlay')
  })

  it('a file that is not a PNG is refused', () => {
    setBorder(Buffer.from('not a picture'))
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
  })

  it('a file of the same name that the person already has is never replaced', () => {
    put(`${OVERLAY}/snes9x.png`, 'mine')
    setBorder()
    expect(boot('before').status).toBe(0)
    expect(read(`${OVERLAY}/snes9x.png`)).toBe('mine')
    expect(notes()).toContain('already in the overlay folder')
    expect(boot('undo').status).toBe(0)
    expect(read(`${OVERLAY}/snes9x.png`)).toBe('mine')
  })

  it('a list that is a link is not read', () => {
    put('elsewhere.txt', 'Snes9x\n')
    symlinkSync(join(fs, 'elsewhere.txt'), join(fs, LIST))
    setBorder()
    rmSync(join(fs, LIST), { force: true })
    symlinkSync(join(fs, 'elsewhere.txt'), join(fs, LIST))
    expect(boot('before').status).toBe(0)
    expect(exists(OVERLAY)).toBe(false)
    expect(notes()).toContain('not a plain file')
  })

  it('a crash after any journal line still undoes to the original state', () => {
    const before = sha(SNES_OVERRIDE)
    setBorder()
    let crashed = 0
    for (let n = 1; n <= 30; n++) {
      rmSync(join(fs, 'home/ark/.config/retroarch/overlay'), { recursive: true, force: true })
      rmSync(join(fs, 'home/ark/.config/retroarch32/overlay'), { recursive: true, force: true })
      put(SNES_OVERRIDE, 'video_scale_integer = "false"\n')
      put(SNES_OVERRIDE32, 'video_scale_integer = "false"\n')
      rmSync(join(fs, JOURNAL), { force: true })
      const run = boot('before', { RK3326_STUDIO_TEST_CRASH_LINE: String(n) })
      if (run.status === 0) break
      expect(run.status).toBe(137)
      crashed++
      expect(boot('undo').status).toBe(0)
      expect(exists(OVERLAY)).toBe(false)
      expect(exists(OVERLAY32)).toBe(false)
      expect(read(SNES_OVERRIDE)).toBe('video_scale_integer = "false"\n')
    }
    expect(crashed).toBeGreaterThan(4)
    expect(before).not.toBeNull()
  })
})
