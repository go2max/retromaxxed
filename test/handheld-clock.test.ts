import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILD_EPOCH, formatSettings, handheldTable, parseFull } from '../src/core/handheld'
import bootSource from '../handheld/payload/boot.sh?raw'
import gameEndSource from '../handheld/payload/game-end.sh?raw'

// The clock choice: the boot script sets the clock only forward, and only from a sound saved time. The real clock of this
// machine is never changed: every call to date goes through a fake that keeps the time in a file, so nothing else runs.
// The scripts run bash 5 against a fake root, so they run only on Linux, as the other script tests do.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const YEAR = 365 * 86400
const SAVED = 1_800_000_000 // a sound saved time: 2027
const EARLIER = SAVED - 3600
const LATER = SAVED + 3600

// date: +%s reads the fake time from a file, "-u -s @N" writes N to it and logs the call. FAKE_NO_SET makes setting fail.
const REAL_DATE = spawnSync('bash', ['-c', 'command -v date'], { encoding: 'utf8' }).stdout.trim()
const FAKE_DATE = `#!/bin/bash
if [ "$1" = "+%s" ]; then cat "$FAKE_NOW_FILE"; exit 0; fi
if [ "$1" = "-u" ] && [ "$2" = "-s" ]; then
  echo "set $3" >> "$FAKE_LOG"
  if [ -n "$FAKE_NO_SET" ]; then echo "date: cannot set date: Operation not permitted" >&2; exit 1; fi
  printf '%s\\n' "\${3#@}" > "$FAKE_NOW_FILE"
  exit 0
fi
exec "${REAL_DATE}" "$@"
`

let base: string
let fs: string
let bin: string
let log: string
let nowFile: string

function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function materialise(text: string): string {
  return text
    .split('@@ROMS_ROOT@@').join('/roms')
    .split('@@HELPER_VERSION@@').join('0.0.0')
    .split('@@BUILD_EPOCH@@').join(String(BUILD_EPOCH))
    .split('#@@HANDHELD_TABLE@@').join(handheldTable())
}

function env(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    RK3326_STUDIO_TEST_ROOT: fs,
    FAKE_LOG: log,
    FAKE_NOW_FILE: nowFile,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: join(fs, 'home', 'ark')
  }
}

function setNow(epoch: number): void {
  writeFileSync(nowFile, `${epoch}\n`)
}

function now(): number {
  return Number(readFileSync(nowFile, 'utf8').trim())
}

function setCalls(): string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('set ')) : []
}

function settings(clock: string | null, extra = ''): void {
  const lines = ['format=1', 'volume=', 'timezone=', 'backgrounds=off', 'screensaver=0', 'recordGames=0']
  if (clock !== null) lines.push(`clock=${clock}`)
  put('roms/rk3326-studio/settings.conf', `${lines.join('\n')}\n${extra}`)
}

function boot(stage: string) {
  return spawnSync('bash', [join(fs, 'usr', 'local', 'bin', 'boot.sh'), stage], { env: env(), encoding: 'utf8', timeout: 120_000 })
}

function gameEnd() {
  return spawnSync('bash', [join(fs, 'usr', 'local', 'bin', 'game-end.sh')], { env: env(), encoding: 'utf8', timeout: 120_000 })
}

function notes(): string {
  const file = join(fs, 'roms', 'rk3326-studio', 'handheld-changes.txt')
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

function seenFile(): string {
  return join(fs, 'roms', 'rk3326-studio', 'state', 'clock-seen.txt')
}

d('the clock choice in the handheld scripts', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-clock-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    log = join(base, 'calls.log')
    nowFile = join(base, 'now')
    mkdirSync(join(fs, 'roms'), { recursive: true })
    mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
    mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'date'), FAKE_DATE)
    chmodSync(join(bin, 'date'), 0o755)
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'boot.sh'), materialise(bootSource))
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'game-end.sh'), materialise(gameEndSource))
    setNow(EARLIER - 86400)
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('sets the clock forward when it is earlier than the saved time', () => {
    settings(String(SAVED))
    setNow(EARLIER)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(SAVED)
    expect(setCalls()).toEqual([`set @${SAVED}`])
    expect(notes()).toBe('')
  })

  it('leaves the clock alone when it is later than the saved time', () => {
    settings(String(SAVED))
    setNow(LATER)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(LATER)
    expect(setCalls()).toEqual([])
  })

  it('leaves the clock alone when it is exactly the saved time', () => {
    settings(String(SAVED))
    setNow(SAVED)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(SAVED)
    expect(setCalls()).toEqual([])
  })

  it('does nothing when the choice is off: no line, no clock change', () => {
    settings(null)
    setNow(EARLIER)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(EARLIER)
    expect(setCalls()).toEqual([])
  })

  it('refuses a damaged saved time with a note, and never reports success', () => {
    for (const bad of ['12abc', '-5', '1.5', ' 1800000000', String(2 * YEAR), String(BUILD_EPOCH + 6 * YEAR), '1234567890123456']) {
      rmSync(join(fs, 'roms', 'rk3326-studio', 'handheld-changes.txt'), { force: true })
      settings(bad)
      setNow(EARLIER)
      expect(boot('before').status).toBe(0)
      expect(now()).toBe(EARLIER)
      expect(setCalls()).toEqual([])
      expect(notes()).toContain('is not one this handheld can use')
    }
  })

  it('a far-future saved time, five years after the app started, is still accepted', () => {
    const edge = BUILD_EPOCH + 5 * YEAR - 86400
    settings(String(edge))
    setNow(EARLIER)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(edge)
  })

  it('a damaged last-seen file is ignored, and the saved time is used', () => {
    settings(String(SAVED))
    mkdirSync(join(fs, 'roms', 'rk3326-studio', 'state'), { recursive: true })
    writeFileSync(seenFile(), 'garbage\x00\xff')
    setNow(EARLIER)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(SAVED)
  })

  it('with no permission to set the clock, a note says so and the clock is not reported as set', () => {
    settings(String(SAVED))
    setNow(EARLIER)
    const r = spawnSync('bash', [join(fs, 'usr', 'local', 'bin', 'boot.sh'), 'before'], {
      env: { ...env(), FAKE_NO_SET: '1' }, encoding: 'utf8', timeout: 120_000
    })
    expect(r.status).toBe(0)
    expect(now()).toBe(EARLIER)
    expect(setCalls()).toEqual([`set @${SAVED}`])
    expect(notes()).toContain('could not be set from this card')
  })

  it('a second start with the clock already past the saved time sets nothing', () => {
    settings(String(SAVED))
    setNow(EARLIER)
    expect(boot('before').status).toBe(0)
    expect(setCalls()).toHaveLength(1)
    setNow(SAVED + 600)
    expect(boot('before').status).toBe(0)
    expect(setCalls()).toHaveLength(1)
    expect(now()).toBe(SAVED + 600)
  })

  it('after a power-off the clock goes back: the later last-seen time from a game end is used instead', () => {
    settings(String(SAVED))
    setNow(LATER + 5000)
    expect(gameEnd().status).toBe(0)
    expect(readFileSync(seenFile(), 'utf8').trim()).toBe(String(LATER + 5000))
    setNow(EARLIER)
    expect(boot('before').status).toBe(0)
    expect(now()).toBe(LATER + 5000)
    expect(setCalls()).toEqual([`set @${LATER + 5000}`])
  })

  it('a game end writes nothing when the choice is off', () => {
    settings(null)
    setNow(LATER)
    expect(gameEnd().status).toBe(0)
    expect(existsSync(seenFile())).toBe(false)
  })

  it('a game end never moves the last-seen time backwards', () => {
    settings(String(SAVED))
    mkdirSync(join(fs, 'roms', 'rk3326-studio', 'state'), { recursive: true })
    writeFileSync(seenFile(), `${LATER + 9000}\n`)
    setNow(LATER)
    expect(gameEnd().status).toBe(0)
    expect(readFileSync(seenFile(), 'utf8').trim()).toBe(String(LATER + 9000))
  })

  it('Undo takes the line and the last-seen time away, and leaves the clock as it is', () => {
    settings(String(SAVED), 'set.rewind=true\n')
    mkdirSync(join(fs, 'roms', 'rk3326-studio', 'state'), { recursive: true })
    writeFileSync(seenFile(), `${LATER}\n`)
    setNow(LATER + 100)
    expect(boot('undo').status).toBe(0)
    const text = readFileSync(join(fs, 'roms', 'rk3326-studio', 'settings.conf'), 'utf8')
    expect(text).not.toMatch(/^clock=/m)
    expect(text).toContain('set.rewind=true')
    expect(existsSync(seenFile())).toBe(false)
    expect(now()).toBe(LATER + 100)
    expect(setCalls()).toEqual([])
  })

  it('turning the choice off on the card removes the last-seen time at the next start', () => {
    settings(null)
    mkdirSync(join(fs, 'roms', 'rk3326-studio', 'state'), { recursive: true })
    writeFileSync(seenFile(), `${LATER}\n`)
    expect(boot('before').status).toBe(0)
    expect(existsSync(seenFile())).toBe(false)
  })
})

describe('the clock line in settings.conf', () => {
  it('is written as the computer time in seconds only when the choice is on', () => {
    const on = { startupVolume: null, timeZone: null, backgrounds: 'off' as const, screensaver: false, recordGames: false, saveCopies: false, setClock: true }
    const off = { ...on, setClock: false }
    expect(formatSettings(on, false, {}, [], undefined, 1_800_000_123)).toContain('\nclock=1800000123\n')
    expect(formatSettings(off, false, {}, [], undefined, 1_800_000_123)).not.toMatch(/^clock=/m)
  })

  it('is read back as the choice being on, and a damaged line does not turn it on', () => {
    expect(parseFull('clock=1800000123\n').settings.setClock).toBe(true)
    expect(parseFull('clock=18000abc\n').settings.setClock).toBe(false)
    expect(parseFull('clock=\n').settings.setClock).toBe(false)
  })
})
