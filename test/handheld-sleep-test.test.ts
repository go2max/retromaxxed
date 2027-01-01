import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import factsScript from '../handheld/screens/55-facts.sh?raw'
import sleepScript from '../handheld/screens/56-sleep-test.sh?raw'

// The Sleep and battery test screen in bash, on a made-up handheld. Linux only: it is written for the handheld's tools.
// python3 is a stand-in that prints the clock that stops during sleep; the answers stand in for the buttons.
const linux = process.platform === 'linux'

let dir: string
let fs: string
let card: string
let bin: string

function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

/** Sets what the handheld reads now: seconds since the start, the awake part of them, and the charge. */
function now(up: number, awake: number | null, level: number | null, status = 'Discharging', boot = 'aaaa-1111'): void {
  put('proc/uptime', `${up}.40 1.00\n`)
  put('proc/sys/kernel/random/boot_id', `${boot}\n`)
  writeFileSync(join(bin, 'python3'), awake === null ? '#!/bin/sh\nexit 1\n' : `#!/bin/sh\necho ${awake}\n`)
  chmodSync(join(bin, 'python3'), 0o755)
  rmSync(join(fs, 'sys/class/power_supply'), { recursive: true, force: true })
  if (level !== null) {
    put('sys/class/power_supply/battery/type', 'Battery\n')
    put('sys/class/power_supply/battery/capacity', `${level}\n`)
    put('sys/class/power_supply/battery/status', `${status}\n`)
  }
}

/** Opens the screen once. Each ui_menu takes the next answer; an empty one is the B button. Returns what was shown. */
function open(answers: string[] = [], yes = true): string {
  const script = join(dir, 'screen.sh')
  writeFileSync(join(dir, 'answers'), answers.map((a) => `${a}\n`).join(''))
  writeFileSync(script, `
FS='${fs}'; CARD='${card}'; STATE="$CARD/state"
screen_entry() { :; }
ui_textbox() { :; }
ui_msg() { printf 'MSG %s\\n' "$1"; }
ui_yesno() { printf 'ASK %s\\n' "$1"; ${yes ? 'return 0' : 'return 1'}; }
ui_menu() {
  local a
  a=$(head -n 1 '${join(dir, 'answers')}'); sed -i 1d '${join(dir, 'answers')}'
  [ -n "$a" ] || return 1
  shift
  for n in "$@"; do [ "$n" = "$a" ] && { printf '%s' "$a"; return 0; }; done
  echo "no item $a" >&2; return 1
}
${factsScript}
${sleepScript}
screen_sleep_test
`)
  const r = spawnSync('bash', [script], { encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` } })
  expect(r.stderr).toBe('')
  expect(r.status).toBe(0)
  return r.stdout
}

const started = () => join(card, 'state/sleep-test.txt')
const results = () => readFileSync(join(card, 'sleep-tests.txt'), 'utf8')
const SEE = ['See the result', 'Yes, it went on', 'Yes, it loads']

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sleep-test-'))
  fs = join(dir, 'root')
  card = join(dir, 'card')
  bin = join(dir, 'bin')
  mkdirSync(card)
  mkdirSync(bin)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe.skipIf(!linux)('Sleep and battery test', () => {
  it('a night asleep gives the time, the charge lost and the loss an hour', () => {
    now(1000, 1000, 83)
    expect(open()).toContain('Started. Battery: 83 percent.')
    now(1000 + 8 * 3600, 1000 + 120, 79)
    const shown = open(SEE)
    expect(shown).toContain('Time: 480 min, asleep 478 min. Battery 83 to 79 percent. About 0.5 percent an hour.')
    expect(results()).toMatch(/^\d{4}-\d\d-\d\d: 480 min, asleep 478 min, battery 83 to 79 percent, about 0\.5 percent an hour, game went on, save loads\n$/)
    expect(existsSync(started())).toBe(false)
  })

  it('a handheld that stayed awake is not called asleep', () => {
    now(1000, 1000, 83)
    open()
    now(8200, 8200, 60)
    expect(open(SEE)).toContain('120 min, asleep 0 min')
  })

  it('a restart gives no time, even when the new uptime is longer', () => {
    now(1000, 1000, 83)
    open()
    now(5000, 5000, 20, 'Discharging', 'bbbb-2222')
    const shown = open(['See the result', 'No, it was gone', "I haven't checked"])
    expect(shown).toContain('switched off or restarted')
    expect(shown).not.toMatch(/\d+ min/)
    expect(results()).toContain('restarted or switched off during the test, battery 83 to 20 percent, game was gone, save not checked')
  })

  it('gives no rate for a short test or with the charger in', () => {
    now(1000, 1000, 83)
    open()
    now(1000 + 600, 1000, 82)
    expect(open(SEE)).toContain('Too short')
    now(1000, 1000, 83)
    open()
    now(1000 + 7200, 1000, 90, 'Charging')
    expect(open(SEE)).toContain("the battery numbers don't count")
    expect(results()).not.toContain('an hour')
  })

  it('without python3 it uses the suspend counter, and without both it says it does not know', () => {
    now(1000, null, 83)
    open()
    now(8200, null, 82)
    expect(open(SEE)).toContain('time asleep not known')
    put('sys/power/suspend_stats/success', '3\n')
    now(1000, null, 83)
    open()
    put('sys/power/suspend_stats/success', '4\n')
    now(8200, null, 82)
    expect(open(SEE)).toContain('slept for an unknown time')
  })

  it('a handheld with no readable battery can still do the test', () => {
    now(1000, 1000, null)
    expect(open()).toContain('Started. Battery: not known.')
    now(8200, 1060, null)
    expect(open(SEE)).toContain('Battery not known to not known percent')
  })

  it('B keeps the test running, and No starts nothing', () => {
    now(1000, 1000, 83)
    open([], false)
    expect(existsSync(started())).toBe(false)
    open()
    open([])
    open(['See the result'])
    expect(existsSync(started())).toBe(true)
    expect(existsSync(join(card, 'sleep-tests.txt'))).toBe(false)
  })

  it('"Start again" writes down the charge of now', () => {
    now(1000, 1000, 83)
    open()
    now(2000, 2000, 70)
    open(['Start again'])
    expect(readFileSync(started(), 'utf8')).toContain('up=2000\nawake=2000\nsuspends=\nlevel=70\nplugged=no\n')
  })

  it('keeps the newest 20 results', () => {
    writeFileSync(join(card, 'sleep-tests.txt'), Array.from({ length: 25 }, (_, i) => `old ${i}\n`).join(''))
    now(1000, 1000, 83)
    open()
    now(8200, 1060, 82)
    open(SEE)
    const lines = results().trimEnd().split('\n')
    expect(lines).toHaveLength(20)
    expect(lines[0]).toBe('old 6')
    expect(lines[19]).toContain('save loads')
  })

  it('never writes through a link, and keeps the test open when the result cannot be saved', () => {
    const outside = join(dir, 'outside.txt')
    writeFileSync(outside, 'mine\n')
    symlinkSync(outside, join(card, 'sleep-tests.txt'))
    now(1000, 1000, 83)
    open()
    now(8200, 1060, 82)
    expect(open(SEE)).toContain("couldn't be written")
    expect(readFileSync(outside, 'utf8')).toBe('mine\n')
    expect(existsSync(started())).toBe(true)
  })

  it('a damaged start file is taken as no test', () => {
    mkdirSync(join(card, 'state'))
    writeFileSync(started(), 'format=1; rm -rf /\nup=$(reboot)\n')
    now(1000, 1000, 83)
    expect(open([], false)).toContain('Start?')
  })
})
