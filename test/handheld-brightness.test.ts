import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, formatSettings, handheldTable, parseFull, BUILD_EPOCH } from '../src/core/handheld'
import bootSource from '../handheld/payload/boot.sh?raw'
import gameEndSource from '../handheld/payload/game-end.sh?raw'

// The starting brightness (issue #40): the card's line, and the handheld's start stage on a fake root. The screen's
// brightness files are plain files here, so the values can be read back. Nothing on this machine's screen is changed.
const SETTINGS = 'roms/rk3326-studio/settings.conf'
const BACKLIGHT = 'sys/class/backlight/backlight'
const NOTES = 'roms/rk3326-studio/handheld-changes.txt'
const JOURNAL = 'var/lib/rk3326-studio/changes.tsv'

describe('the starting brightness line on the card', () => {
  it('reads 20 to 100, and ignores anything lower, higher or not a number', () => {
    expect(parseFull('brightness=20\n').settings.startupBrightness).toBe(20)
    expect(parseFull('brightness=100\n').settings.startupBrightness).toBe(100)
    expect(parseFull('brightness=19\n').settings.startupBrightness ?? null).toBeNull()
    expect(parseFull('brightness=101\n').settings.startupBrightness ?? null).toBeNull()
    expect(parseFull('brightness=0\n').settings.startupBrightness ?? null).toBeNull()
    expect(parseFull('brightness=abc\n').settings.startupBrightness ?? null).toBeNull()
  })

  it('writes the line only when a brightness is chosen', () => {
    const none = formatSettings({ ...DEFAULT_SETTINGS }, false)
    expect(none).not.toContain('brightness=')
    const set = formatSettings({ ...DEFAULT_SETTINGS, startupBrightness: 35 }, false)
    expect(set).toContain('\nbrightness=35\n')
    expect(parseFull(set).settings.startupBrightness).toBe(35)
  })
})

const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

let base: string
let fs: string
let bin: string

function materialise(text: string): string {
  return text
    .split('@@ROMS_ROOT@@').join('/roms')
    .split('@@HELPER_VERSION@@').join('0.0.0')
    .split('@@BUILD_EPOCH@@').join(String(BUILD_EPOCH))
    .split('#@@HANDHELD_TABLE@@').join(handheldTable())
}

function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function read(rel: string): string | null {
  const path = join(fs, rel)
  return existsSync(path) ? readFileSync(path, 'utf8') : null
}

// The value as sysfs gives it: no trailing newline.
function value(rel: string): string | null {
  return read(rel)?.trim() ?? null
}

function boot(stage: string): ReturnType<typeof spawnSync> {
  return spawnSync('bash', [join(fs, 'usr', 'local', 'bin', 'boot.sh'), stage], {
    env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: join(fs, 'home', 'ark') },
    encoding: 'utf8',
    timeout: 120_000
  })
}

d('the starting brightness stage of the handheld boot script', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-bright-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
    mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
    mkdirSync(join(fs, 'home', 'ark'), { recursive: true })
    mkdirSync(join(fs, 'roms'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    for (const name of ['ip', 'systemctl']) {
      writeFileSync(join(bin, name), '#!/bin/bash\nexit 1\n')
      chmodSync(join(bin, name), 0o755)
    }
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'boot.sh'), materialise(bootSource))
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'game-end.sh'), materialise(gameEndSource))
    put(`${BACKLIGHT}/brightness`, '200\n')
    put(`${BACKLIGHT}/max_brightness`, '255\n')
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('sets 20 percent of the maximum, rounding up, and journals the old value first', () => {
    put(SETTINGS, 'format=1\nbrightness=20\n')
    expect(boot('after').status).toBe(0)
    expect(value(`${BACKLIGHT}/brightness`)).toBe('51')
    expect(read(JOURNAL) ?? '').toContain('bright\tbrightness\t')
    expect(read(JOURNAL) ?? '').toContain('\t200\t-')
  })

  it('100 percent is the maximum', () => {
    put(SETTINGS, 'format=1\nbrightness=100\n')
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('255')
  })

  it('a value under 20 is never used: the screen is left as it is', () => {
    put(SETTINGS, 'format=1\nbrightness=10\n')
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('200')
    expect(read(JOURNAL)).toBeNull()
  })

  it('taking the line away puts the old value back and drops the journal entry', () => {
    put(SETTINGS, 'format=1\nbrightness=20\n')
    boot('after')
    put(SETTINGS, 'format=1\n')
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('200')
    expect(read(JOURNAL) ?? '').not.toContain('bright\tbrightness')
  })

  it('undo (removing the app) puts the old value back', () => {
    put(SETTINGS, 'format=1\nbrightness=40\n')
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('102')
    boot('undo')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('200')
  })

  it('an unreadable card (no settings file) changes nothing, and does not put the value back either', () => {
    put(SETTINGS, 'format=1\nbrightness=20\n')
    boot('after')
    rmSync(join(fs, SETTINGS))
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('51')
  })

  it('two backlight folders: nothing is set, and the card is told', () => {
    put('sys/class/backlight/other/brightness', '10\n')
    put('sys/class/backlight/other/max_brightness', '100\n')
    put(SETTINGS, 'format=1\nbrightness=20\n')
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('200')
    expect(read(NOTES) ?? '').toContain('no single backlight folder')
  })

  it('a missing maximum is not guessed: nothing is set, and the card is told', () => {
    rmSync(join(fs, BACKLIGHT, 'max_brightness'))
    put(SETTINGS, 'format=1\nbrightness=20\n')
    boot('after')
    expect(value(`${BACKLIGHT}/brightness`)).toBe('200')
    expect(read(NOTES) ?? '').toContain('no single backlight folder')
  })

  it('a damaged current value is not overwritten', () => {
    put(`${BACKLIGHT}/brightness`, 'not a number\n')
    put(SETTINGS, 'format=1\nbrightness=20\n')
    boot('after')
    expect(read(`${BACKLIGHT}/brightness`)).toBe('not a number\n')
    expect(read(NOTES) ?? '').toContain('could not be read')
  })
})
