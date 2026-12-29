import { chmodSync, closeSync, openSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installHelper } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

// The "Test this handheld" screen, run as the installed app with a fake root. Its button reader (evtest) and tone
// (speaker-test) are fakes on a PATH of their own, so this machine's real input, sound and screen are never touched.
// Linux only, like the other script tests.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const FAKE_DIALOG = `#!/bin/bash
kind=""
for a in "$@"; do
  case "$a" in
    --menu) kind=menu; break ;;
    --yesno) kind=yesno; break ;;
    --msgbox) kind=msgbox; break ;;
    --textbox) kind=textbox; break ;;
  esac
done
{ printf '%s' "$kind"; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$FAKE_DIALOG_LOG"
ans=""
if [ -s "$FAKE_DIALOG_ANSWERS" ]; then
  ans=$(head -n 1 "$FAKE_DIALOG_ANSWERS")
  tail -n +2 "$FAKE_DIALOG_ANSWERS" > "$FAKE_DIALOG_ANSWERS.next" && mv -f "$FAKE_DIALOG_ANSWERS.next" "$FAKE_DIALOG_ANSWERS"
fi
case "$kind" in
  menu)
    case "$ans" in
      ''|cancel) exit 1 ;;
    esac
    want=\${ans#menu:}
    args=("$@"); n=\${#args[@]}
    for (( j = 0; j < n; j++ )); do [ "\${args[j]}" = --menu ] && break; done
    k=$((j + 5))
    while [ $((k + 1)) -lt "$n" ]; do
      if [ "\${args[k+1]}" = "$want" ]; then printf '%s' "\${args[k]}" >&2; exit 0; fi
      k=$((k + 2))
    done
    exit 1 ;;
  yesno) [ "$ans" = no ] && exit 1; exit 0 ;;
  *) exit 0 ;;
esac
`

// Stands in for gptokeyb, setfont, stty and the system commands the install runs.
const FAKE_GPTOKEYB = `#!/bin/bash
trap 'exit 0' TERM INT
while :; do sleep 1 & wait $!; done
`
const FAKE_SETFONT = `#!/bin/bash
exit 0
`
const FAKE_STTY = `#!/bin/bash
case "$1" in -g) echo saved-state ;; size) echo "\${FAKE_STTY_SIZE:-24 64}" ;; esac
exit 0
`
const FAKE_BIN = `#!/bin/bash
exit 0
`

// Stands in for evtest: prints the device's axis ranges as evtest does, then the lines of FAKE_EVENTS. A line
// SLEEP:<seconds> waits. A line SYNCPAGE:<text> waits until the app has drawn that text on the screen file: the
// first frame ("Press each button") comes only after the start-up drain, and "Did you hear" only after the tone and
// its queued presses are dropped. Presses after it are read as normal, so the test does not depend on how fast this
// computer is. Waiting for the app, not a time, keeps the test the same
// on a slow computer. After the list it stays silent until it is stopped. Its pid goes to FAKE_EVTEST_PID.
const FAKE_EVTEST = `#!/bin/bash
echo "evtest $*" >> "$FAKE_LOG"
echo "$$" > "$FAKE_EVTEST_PID"
run() {
cat <<'INFO'
Input driver version is 1.0.1
Input device name: "Fake pad"
Event code 0 (ABS_X)
  Value      0
  Min   -32768
  Max    32767
Event code 1 (ABS_Y)
  Value      0
  Min   -32768
  Max    32767
Event code 3 (ABS_RX)
  Value      0
  Min   -32768
  Max    32767
Event code 4 (ABS_RY)
  Value      0
  Min   -32768
  Max    32767
Event code 304 (BTN_SOUTH)
INFO
while IFS= read -r l; do
  case "$l" in
    SLEEP:*) sleep "\${l#SLEEP:}" ;;
    SYNCPAGE:*) for i in $(seq 1 300); do grep -qF "\${l#SYNCPAGE:}" "$FAKE_SCREEN" 2>/dev/null && break; sleep 0.1; done ;;
    *) printf '%s\\n' "$l" ;;
  esac
done < "\${FAKE_EVENTS:-/dev/null}"
for i in $(seq 1 150); do sleep 0.2; done
}
# FAKE_BLOCK: the output is held until 4 KB, as a block-buffered pipe would hold it. stdbuf sets FAKE_LINEBUF.
if [ -n "$FAKE_BLOCK" ] && [ -z "$FAKE_LINEBUF" ]; then run | dd bs=4096 iflag=fullblock 2>/dev/null; else run; fi
`
const FAKE_STDBUF = `#!/bin/bash
echo "stdbuf $*" >> "$FAKE_LOG"
shift
export FAKE_LINEBUF=1
exec "$@"
`
const FAKE_SPEAKER = `#!/bin/bash
echo "speaker-test $*" >> "$FAKE_LOG"
sleep "\${FAKE_TONE_SECONDS:-0}"
exit 0
`

let base: string
let fs: string
let bin: string
let evbin: string
let tools: string
let log: string
let children: ChildProcess[]

function drive(): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
  }
}

function put(rel: string, text: string): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function exists(rel: string): boolean {
  return existsSync(join(fs, rel))
}

function write(dir: string, name: string, text: string): void {
  writeFileSync(join(dir, name), text)
  chmodSync(join(dir, name), 0o755)
}

/**
 * The commands the scripts use, each linked by name into the test's own folder. Only these are linked (never a whole
 * system folder: some folders hold broken links). The fake tools are first on the PATH. evtest, speaker-test and
 * stdbuf are never linked: their absence is what some tests check. A missing command fails the run with its name.
 */
const NEEDED_COMMANDS = ['bash', 'sed', 'grep', 'tr', 'cat', 'mkdir', 'rm', 'mv', 'cmp', 'install', 'dirname', 'date',
  'sleep', 'head', 'tail', 'wc', 'cut', 'basename', 'timeout', 'sort', 'seq', 'dd', 'chmod', 'ln', 'cp', 'stat',
  'readlink', 'touch', 'id', 'tee', 'xargs', 'mktemp']

function linkTools(): void {
  for (const name of NEEDED_COMMANDS) {
    const found = spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
    if (!found) throw new Error(`The handheld tests need ${name}, which this machine does not have.`)
    symlinkSync(found, join(tools, name))
  }
}

function baseCard(): void {
  put('roms/themes/es-theme-test/theme.xml', '<theme />\n')
  put('home/ark/.emulationstation/es_settings.cfg', '<?xml version="1.0"?>\n')
  put('home/ark/.config/retroarch/retroarch.cfg', 'log_to_file = "false"\n')
  put('etc/os-release', 'PRETTY_NAME="dArkOS test"\n')
  put('sys/class/graphics/fb0/virtual_size', '640,480\n')
  mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
  mkdirSync(join(fs, 'etc', 'systemd', 'system'), { recursive: true })
  mkdirSync(join(fs, 'dev', 'shm'), { recursive: true })
  mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
  mkdirSync(join(fs, 'opt', 'inttools'), { recursive: true })
  mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
  write(join(fs, 'opt', 'inttools'), 'gptokeyb', FAKE_GPTOKEYB)
  writeFileSync(join(fs, 'dev', 'tty1'), '')
  writeFileSync(join(fs, 'dev', 'uinput'), '')
}

/** A joystick device in the fake root, named the way dArkOS names it. */
function addPad(): void {
  mkdirSync(join(fs, 'dev', 'input', 'by-path'), { recursive: true })
  writeFileSync(join(fs, 'dev', 'input', 'by-path', 'platform-odroidgo2-joypad-event-joystick'), '')
}

function env(extra: Record<string, string>, path: string): NodeJS.ProcessEnv {
  return {
    PATH: path,
    RK3326_STUDIO_TEST_ROOT: fs,
    FAKE_LOG: log,
    FAKE_DIALOG_LOG: join(base, 'dialog.log'),
    FAKE_DIALOG_ANSWERS: join(base, 'answers'),
    FAKE_EVTEST_PID: join(base, 'evtest.pid'),
    FAKE_EVENTS: join(base, 'events'),
    FAKE_SCREEN: join(base, 'screen.out'),
    RK3326_STUDIO_TEST_SCREEN: join(base, 'screen.out'),
    HOME: join(fs, 'home', 'ark'),
    ...extra
  }
}

function fullPath(withEvtest = true): string {
  return [bin, withEvtest ? evbin : '', tools].filter(Boolean).join(':')
}

/** Runs the installed app with these dialog answers. Returns the status and what the fake dialog logged. */
function runApp(answers: string[], extra: Record<string, string> = {}, withEvtest = true) {
  writeFileSync(join(base, 'answers'), answers.join('\n') + (answers.length ? '\n' : ''))
  writeFileSync(join(base, 'dialog.log'), '')
  writeFileSync(join(base, 'screen.out'), '')
  // The app's output goes to a file: a reader left running must not hold a pipe that the test waits on.
  const out = join(base, 'app.out')
  writeFileSync(out, '')
  const fd = openSync(out, 'w')
  const r = spawnSync('bash', [join(fs, 'roms', 'tools', 'RK3326 Studio.sh')], {
    env: env(extra, fullPath(withEvtest)), stdio: ['ignore', fd, fd], timeout: 30000
  })
  closeSync(fd)
  return { status: r.status, out: readFileSync(out, 'utf8'), log: readFileSync(join(base, 'dialog.log'), 'utf8') }
}

/** The events the fake evtest sends. By default they wait for the app's first frame, which comes after its start-up drain. */
function events(lines: string[], lead = true): void {
  writeFileSync(join(base, 'events'), (lead ? ['SYNCPAGE:Press each button'] : []).concat(lines).join('\n') + '\n')
}

function tty(): string {
  return existsSync(join(base, 'screen.out')) ? readFileSync(join(base, 'screen.out'), 'utf8') : ''
}

function resultFile(): string {
  return readFileSync(join(fs, 'roms', 'rk3326-studio', 'handheld-test.txt'), 'utf8')
}

/** Strips terminal escape codes and splits what was drawn into lines. */
function screenLines(text: string): string[] {
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1bc/g, '').split(/\r?\n/)
}

const press = (code: string, value = 1) => `Event: time 1.0, type 1 (EV_KEY), code ${code}, value ${value}`
const OTHER = '705 (BTN_TRIGGER_HAPPY2)'
const axis = (code: string, value: number) => `Event: time 1.0, type 3 (EV_ABS), code ${code}, value ${value}`

// Button codes as evtest names them.
const A = '304 (BTN_SOUTH)'
const B = '305 (BTN_EAST)'
const SELECT = '314 (BTN_SELECT)'
const START = '315 (BTN_START)'

/** Installs the app and leaves it at its main menu, ready to pick the test. */
async function installed(): Promise<void> {
  expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
  // The first run: explain (OK), ask (yes), installed (OK).
  const first = runApp(['ok', 'yes', 'ok'], {}, false)
  expect(first.status, first.out).toBe(0)
  expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
}

d('Test this handheld screen', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-tester-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    evbin = join(base, 'evbin')
    tools = join(base, 'tools')
    log = join(base, 'calls.log')
    children = []
    for (const dir of [fs, bin, evbin, tools]) mkdirSync(dir, { recursive: true })
    write(bin, 'dialog', FAKE_DIALOG)
    write(bin, 'stty', FAKE_STTY)
    write(bin, 'setfont', FAKE_SETFONT)
    for (const name of ['systemctl', 'amixer', 'aplay', 'sudo']) write(bin, name, FAKE_BIN)
    write(evbin, 'evtest', FAKE_EVTEST)
    write(evbin, 'speaker-test', FAKE_SPEAKER)
    linkTools()
    baseCard()
    addPad()
    events([])
  })

  afterEach(() => {
    for (const c of children) if (c.exitCode === null) c.kill('SIGKILL')
    rmSync(base, { recursive: true, force: true })
  })

  it('without evtest: one sentence, the test does not start, and nothing on the card or system changes', async () => {
    await installed()
    const before = readdirSync(join(fs, 'roms', 'rk3326-studio')).sort()
    const r = runApp(['menu:Test this handheld', 'ok', 'cancel'], {}, false)
    expect(r.status).toBe(0)
    expect(r.log).toContain('This test needs evtest, which this system does not have. Nothing was changed.')
    expect(existsSync(join(base, 'evtest.pid'))).toBe(false)
    expect(readdirSync(join(fs, 'roms', 'rk3326-studio')).sort()).toEqual(before)
  })

  it('no button device: one sentence and nothing changes', async () => {
    await installed()
    rmSync(join(fs, 'dev', 'input'), { recursive: true, force: true })
    const r = runApp(['menu:Test this handheld', 'ok', 'cancel'])
    expect(r.log).toContain('No button device was found on this system, so this test can\'t run here. Nothing was changed.')
    expect(exists('roms/rk3326-studio/handheld-test.txt')).toBe(false)
  })

  it('a full run: buttons, the colours in order, the tone heard, and a result file with what was seen', async () => {
    await installed()
    events([
      press(A), press(A, 0),
      press(START), press(START, 0),       // buttons page -> colours
      press(A), press(A, 0),               // red -> green
      press(A), press(A, 0),               // green -> blue
      press(A), press(A, 0),               // blue -> white
      press(A), press(A, 0),               // white -> black
      press(A), press(A, 0),               // black -> the tone page
      'SYNCPAGE:Did you hear',             // the tone is played and the sound page is drawn; the answer comes after
      press(A), press(A, 0)                // heard
    ])
    const r = runApp(['menu:Test this handheld', 'ok', 'cancel'])
    expect(r.status).toBe(0)
    expect(r.log).toContain('The test is finished.')
    const text = resultFile()
    expect(text).toContain('Ended: finished')
    expect(text).toContain('Buttons pressed: A, Start')
    expect(text).toContain('Colours shown: red green blue white black')
    expect(text).toContain('Sound: heard')
    expect(text).toContain('Skipped: nothing')
    expect(readFileSync(log, 'utf8')).toContain('speaker-test -t sine -f 440 -l 1')
    // The colours were drawn as full-screen backgrounds, and the console was put back at the end.
    expect(tty()).toContain('\x1b[48;5;196m')
    expect(tty()).toContain('\x1b[48;5;16m')
    expect(tty()).toMatch(/\x1bc\x1b\[\?25h$/)
    // Nothing else was written: no temporary file is left.
    expect(readdirSync(join(fs, 'roms', 'rk3326-studio')).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('Select and Start together end the test at once, and the result says so', async () => {
    await installed()
    events([press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'])
    const text = resultFile()
    expect(text).toContain('Ended: Select and Start together')
    expect(text).toContain('Colours shown: none')
    expect(text).toContain('Skipped: colours, sound')
    expect(text).toContain('Sound: not reached')
  })

  it('no press for the time limit ends the test, so a broken button cannot trap anyone', async () => {
    await installed()
    const started = Date.now()
    const r = runApp(['menu:Test this handheld', 'ok', 'cancel'], { RK3326_STUDIO_TEST_IDLE_SECONDS: '2' })
    expect(r.status).toBe(0)
    expect(Date.now() - started).toBeLessThan(15000)
    expect(resultFile()).toContain('Ended: no press for 2 seconds')
  })

  it('sticks: a push counts as moved, and a stick that moves while untouched is reported', async () => {
    await installed()
    events([
      axis('0 (ABS_X)', 32767),
      axis('0 (ABS_X)', 0),
      axis('1 (ABS_Y)', 0),
      'SLEEP:4',
      axis('1 (ABS_Y)', 100),
      'SLEEP:0.5',
      press(SELECT), press(START)
    ])
    runApp(['menu:Test this handheld', 'ok', 'cancel'])
    const text = resultFile()
    expect(text).toContain('Left stick: last position centre; moved: yes; moves while untouched: yes')
    expect(text).toContain('Right stick: not checked (not seen)')
  })

  it('the screen is 64 by 24 characters and nothing is cut off', async () => {
    await installed()
    events([press(A), 'SLEEP:0.2', press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'], { FAKE_STTY_SIZE: '24 64' })
    const frames = tty().split('\x1b[H').filter((f) => f.includes('Test this handheld: buttons'))
    expect(frames.length).toBeGreaterThan(0)
    for (const frame of frames) {
      const rows = screenLines(frame)
      while (rows.length && rows[rows.length - 1] === '') rows.pop()
      expect(rows.length).toBeLessThanOrEqual(24)
      expect(Math.max(...rows.map((l) => l.length))).toBeLessThanOrEqual(64)
      expect(rows.join('\n')).toContain('Start goes on to the colours. Select and Start together quit.')
      expect(rows.join('\n')).toContain('Ends by itself after 30 s with no press')
    }
  })

  it('a 45 by 17 screen still fits its text', async () => {
    await installed()
    events([press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'], { FAKE_STTY_SIZE: '17 45' })
    for (const frame of tty().split('\x1b[H').filter((f) => f.includes('Test this handheld'))) {
      const rows = screenLines(frame)
      while (rows.length && rows[rows.length - 1] === '') rows.pop()
      expect(rows.length).toBeLessThanOrEqual(17)
      expect(Math.max(...rows.map((l) => l.length))).toBeLessThanOrEqual(45)
    }
  })

  it('a kill half way (TERM) stops the reader, puts the console back, and writes no result', async () => {
    await installed()
    const child = spawn('bash', [join(fs, 'roms', 'tools', 'RK3326 Studio.sh')], {
      env: env({ RK3326_STUDIO_TEST_IDLE_SECONDS: '60' }, fullPath()), stdio: 'ignore'
    })
    children.push(child)
    writeFileSync(join(base, 'answers'), 'menu:Test this handheld\n')
    writeFileSync(join(base, 'dialog.log'), '')
    writeFileSync(join(base, 'screen.out'), '')
    await new Promise((r) => setTimeout(r, 1500))
    const pid = Number(readFileSync(join(base, 'evtest.pid'), 'utf8'))
    child.kill('SIGTERM')
    const code = await new Promise((r) => child.on('exit', (c, s) => r(c ?? (s === 'SIGTERM' ? 143 : 1))))
    await new Promise((r) => setTimeout(r, 800))
    expect(code).toBe(143)
    expect(() => process.kill(pid, 0)).toThrow()
    expect(tty()).toMatch(/\x1bc\x1b\[\?25h$/)
    expect(exists('roms/rk3326-studio/handheld-test.txt')).toBe(false)
  })

  it('a button with no name we know is shown as Other, counts as a press, and is written in the result', async () => {
    await installed()
    events([press(OTHER), press(OTHER, 0), press(START), press(START, 0), press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'])
    const text = resultFile()
    expect(text).toContain('Other buttons pressed: BTN_TRIGGER_HAPPY2')
    expect(text).toContain('Buttons pressed: Select, Start')
    // The Other press is a press: the Start after it moves on to the colours.
    expect(text).toContain('Colours shown: red')
    expect(tty()).toContain('Other button: BTN_TRIGGER_HAPPY2')
  })

  it('a button held for 2 seconds goes on, with no button named', async () => {
    await installed()
    events([press(A), 'SLEEP:2.6', press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'])
    const text = resultFile()
    expect(text).toContain('Colours shown: red')
    expect(text).toContain('Ended: Select and Start together')
  })

  it('presses that arrive during the tone are dropped, not counted', async () => {
    await installed()
    events([
      press(START), press(START, 0),
      press(A), press(A, 0), press(A), press(A, 0), press(A), press(A, 0), press(A), press(A, 0), press(A), press(A, 0),
      press(B), press(B, 0),           // queued while the tone plays (the fifth press started it): dropped
      'SYNCPAGE:Did you hear',         // the sound page is drawn, so the tone and its queued presses are over
      press(A), press(A, 0)            // the answer: heard
    ])
    runApp(['menu:Test this handheld', 'ok', 'cancel'], { FAKE_TONE_SECONDS: '1' })
    const text = resultFile()
    expect(text).toContain('Buttons pressed: A, Start')
    expect(text).toContain('Sound: heard')
  })

  it('presses sent before evtest is up (start-up) are dropped', async () => {
    await installed()
    events([press(START), press(START, 0), 'SYNCPAGE:Press each button', press(SELECT), press(START)], false)
    runApp(['menu:Test this handheld', 'ok', 'cancel'])
    const text = resultFile()
    expect(text).toContain('Buttons pressed: Select, Start')
    expect(text).toContain('Colours shown: none')
  })

  it('a block-buffered evtest without stdbuf is reported: presses show late, and the result says so', async () => {
    await installed()
    events([press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'], { FAKE_BLOCK: '1', RK3326_STUDIO_TEST_IDLE_SECONDS: '3' })
    const text = resultFile()
    expect(text).toContain('Buttons pressed: none')
    expect(text).toContain('Button reader: stdbuf missing, so evtest was not set to line mode; presses may show late')
  })

  it('with stdbuf -oL present, the same block-buffered evtest is read in line mode', async () => {
    await installed()
    write(evbin, 'stdbuf', FAKE_STDBUF)
    events([press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'], { FAKE_BLOCK: '1' })
    const text = resultFile()
    expect(text).toContain('Buttons pressed: Select, Start')
    expect(text).toContain('Button reader: evtest in line mode (stdbuf)')
    expect(readFileSync(log, 'utf8')).toContain('stdbuf -oL evtest')
  })

  it('the whole card and system tree is the same after a run, except the one result file', async () => {
    await installed()
    const snapshot = (): string[] => {
      const out: string[] = []
      const walk = (dir: string, rel: string) => {
        for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const next = `${rel}/${entry.name}`
          if (next === '/dev') continue
          out.push(next)
          if (entry.isDirectory()) walk(join(dir, entry.name), next)
        }
      }
      walk(fs, '')
      return out
    }
    const before = snapshot()
    events([press(SELECT), press(START)])
    runApp(['menu:Test this handheld', 'ok', 'cancel'])
    const added = snapshot().filter((p) => !before.includes(p))
    expect(added).toEqual(['/roms/rk3326-studio/handheld-test.txt'])
  })
})

// A real terminal pair, because the point is what the console keeps. python3 is on GitHub's Linux machines.
const PTY = `import os, pty, subprocess, sys, termios, time
src = open(sys.argv[1]).read()
part = src[src.index('TESTER_STTY=""\\n'):src.index('tester_stop() {')]
master, slave = pty.openpty()
name = os.ttyname(slave)
before = termios.tcgetattr(slave)
end = 'tester_keys_drop' if sys.argv[2] == 'drop' else ':'
body = part + '\\nUI_IN=' + name + '\\ntester_keys_hide\\necho ready\\nread -r go\\n' + end + \\
  '\\nif IFS= read -r -t 0.5 -n 1 k < "$UI_IN"; then echo left; else echo clean; fi\\n'
p = subprocess.Popen(['bash', '-c', body], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
p.stdout.readline()
os.write(master, b'\\n\\x1b[A\\x1b' * 20)
time.sleep(0.2)
out = p.communicate('go\\n')[0].strip()
print(out, 'same' if termios.tcgetattr(slave) == before else 'changed')
`

d('presses typed into the console during the test', () => {
  const run = (mode: string): string => {
    const r = spawnSync('python3', ['-I', '-c', PTY, join(__dirname, '..', 'handheld', 'screens', '60-tester.sh'), mode], { encoding: 'utf8' })
    return (r.stdout + r.stderr).trim()
  }
  it('are thrown away, and the console is set back, so they never reach the menu', () => {
    expect(run('drop')).toBe('clean same')
  })
  it('would be left over without that step', () => {
    expect(run('keep')).toBe('left changed')
  })
})
