import { createHash } from 'node:crypto'
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HELPER_VERSION } from '../src/core/handheld'
import { buildHelper, installHelper, requestRemoval, saveSettings, readHandheld } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

// The handheld scripts run with bash 5 on the handheld's Linux, against a fake root. They are tested only on Linux:
// macOS ships bash 3.2 with different awk, sed and stat, and the scripts are not written for those.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

// Stands in for dialog: logs every call, and answers from FAKE_DIALOG_ANSWERS, one answer per call, in order.
// With no answers left: yes or OK, and Cancel for a menu. Answers: menu:<item>, cancel, esc, yes, no, ok, back.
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
{ printf '%s' "$kind"; for a in "$@"; do printf '\t%s' "$a"; done; printf '\n'; } >> "$FAKE_DIALOG_LOG"
echo "dialog $kind" >> "$FAKE_LOG"
prev=""
if [ "$kind" = textbox ]; then
  for a in "$@"; do
    if [ "$prev" = --textbox ]; then { cat -- "$a"; printf '\n'; } >> "$FAKE_DIALOG_LOG"; fi
    prev=$a
  done
fi
ans=""
if [ -s "$FAKE_DIALOG_ANSWERS" ]; then
  ans=$(head -n 1 "$FAKE_DIALOG_ANSWERS")
  tail -n +2 "$FAKE_DIALOG_ANSWERS" > "$FAKE_DIALOG_ANSWERS.next" && mv -f "$FAKE_DIALOG_ANSWERS.next" "$FAKE_DIALOG_ANSWERS"
fi
[ "$ans" = crash ] && exit 5
if [ "$ans" = hang ]; then sleep 60 & wait $!; exit 1; fi
case "$kind" in
  menu)
    case "$ans" in
      ''|cancel) exit 1 ;;
      esc) exit 255 ;;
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
  msgbox) [ "$ans" = back ] && exit 3; [ "$ans" = esc ] && exit 255; exit 0 ;;
  *) exit 0 ;;
esac
`

const FAKE_BIN = `#!/bin/bash
echo "$(basename "$0") $*" >> "$FAKE_LOG"
if [ -n "$FAKE_KILL_ON" ] && [ "$(basename "$0")" = systemctl ] && [ "$1" = "$FAKE_KILL_ON" ]; then kill -KILL "$PPID"; fi
case "$(basename "$0")" in
  systemctl) case "$1" in is-enabled) echo "\${FAKE_BOOTVOL:-disabled}"; [ "\${FAKE_BOOTVOL:-disabled}" = enabled ];; *) exit 0;; esac ;;
  aplay) echo "card 0: rk817 [rk817-codec]" ;;
esac
exit 0
`

// A copy of cp that fails like a full card when FAKE_FULL is set.
function shim(real: string): string {
  return `#!/bin/bash
if [ -n "$FAKE_FULL" ] && [ "$(basename "$0")" = cp ]; then echo "cp: write error: No space left on device" >&2; exit 1; fi
if [ -n "$FAKE_CLOCK" ] && [ "$1" = "+%s" ]; then echo "$FAKE_CLOCK"; exit 0; fi
exec "${real}" "$@"
`
}

function realCommand(name: string): string {
  return spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim()
}

let base: string
let fs: string
let bin: string
let log: string

function drive(): Drive {
  return {
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(fs, 'roms') }]
  }
}

function put(rel: string, text: string | Buffer): void {
  const path = join(fs, rel)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

function read(rel: string): string {
  return readFileSync(join(fs, rel), 'utf8')
}

function exists(rel: string): boolean {
  return existsSync(join(fs, rel))
}

function png(tag: string, size = 64): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tag), Buffer.alloc(size, 7)])
}

/** Hash of every file and folder under the fake root, except the device and log folders. */
function treeHash(): string {
  const hash = createHash('sha256')
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const rel = `${prefix}/${name}`
      if (rel.startsWith('/dev')) continue
      const info = statSync(path)
      if (info.isDirectory()) {
        hash.update(`D ${rel}\n`)
        walk(path, rel)
      } else {
        hash.update(`F ${rel} ${createHash('sha256').update(readFileSync(path)).digest('hex')}\n`)
      }
    }
  }
  walk(fs, '')
  return hash.digest('hex')
}

// Stands in for gptokeyb: logs its start, the key file it was given, and its stop; runs until it is stopped.
const FAKE_GPTOKEYB = `#!/bin/bash
keys=""; prev=""
for a in "$@"; do [ "$prev" = -c ] && keys=$a; prev=$a; done
echo "gptokeyb start" >> "$FAKE_LOG"
if [ -n "$keys" ]; then { echo "gptokeyb keys"; cat -- "$keys"; echo "gptokeyb keys end"; } >> "$FAKE_LOG"; fi
trap 'echo "gptokeyb stop" >> "$FAKE_LOG"; exit 0' TERM INT
while :; do sleep 1 & wait $!; done
`
// Stands in for setfont: logs each call (the query for the current font is not a change, so it is not logged).
const FAKE_SETFONT = `#!/bin/bash
case "$1" in -v) exit 0 ;; esac
echo "setfont $*" >> "$FAKE_LOG"
`
// Stands in for stty: reports the screen size the test sets, as stty size does.
const FAKE_STTY = `#!/bin/bash
echo "\${FAKE_STTY_SIZE:-24 64}"
`

/** Puts the screen, the uinput device, gptokeyb and the font and size tools in the fake root and on the path. */
function writeFakeInput(): void {
  mkdirSync(join(fs, 'dev'), { recursive: true })
  writeFileSync(join(fs, 'dev', 'tty1'), '')
  writeFileSync(join(fs, 'dev', 'uinput'), '')
  mkdirSync(join(fs, 'opt', 'inttools'), { recursive: true })
  writeFileSync(join(fs, 'opt', 'inttools', 'gptokeyb'), FAKE_GPTOKEYB)
  chmodSync(join(fs, 'opt', 'inttools', 'gptokeyb'), 0o755)
  for (const [name, text] of [['setfont', FAKE_SETFONT], ['stty', FAKE_STTY]] as const) {
    writeFileSync(join(bin, name), text)
    chmodSync(join(bin, name), 0o755)
  }
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    RK3326_STUDIO_TEST_ROOT: fs,
    FAKE_LOG: log,
    FAKE_DIALOG_LOG: join(base, 'dialog.log'),
    FAKE_DIALOG_ANSWERS: join(base, 'answers'),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: join(fs, 'home', 'ark'),
    ...extra
  }
}

function run(file: string, args: string[], extra: Record<string, string> = {}) {
  return spawnSync('bash', [file, ...args], { env: env(extra), encoding: 'utf8', timeout: 120_000 })
}

/** Runs the app with these dialog answers, in order. Returns the exit status and everything the fake dialog logged. */
function runApp(answers: string[], rel = 'roms/tools/RK3326 Studio.sh', extra: Record<string, string> = {}) {
  writeFileSync(join(base, 'answers'), answers.join('\n') + (answers.length ? '\n' : ''))
  writeFileSync(join(base, 'dialog.log'), '')
  const r = run(join(fs, rel), [], extra)
  return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(join(base, 'dialog.log'), 'utf8') }
}

function helperPath(): string {
  return join(fs, 'roms', 'tools', 'RK3326 Studio.sh')
}

function boot(stage: string, extra: Record<string, string> = {}) {
  return run(join(fs, 'usr', 'local', 'bin', 'rk3326-studio-boot'), [stage], extra)
}

function calls(): string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []
}

function baseCard(): void {
  put('roms/themes/es-theme-test/theme.xml',
    '<theme>\n  <view name="system">\n    <image name="background"><path>./art/bg.png</path><pos>0 0</pos><size>1 1</size></image>\n  </view>\n</theme>\n')
  put('roms/themes/es-theme-test/art/bg.png', png('ORIGINAL'))
  put('home/ark/.emulationstation/es_settings.cfg',
    '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n<string name="ThemeSet" value="es-theme-test" />\n<string name="ScreenSaverBehavior" value="random video" />\n')
  put('home/ark/.config/retroarch/retroarch.cfg', 'log_to_file = "false"\nlog_dir = "~/.config/retroarch/logs"\n')
  put('home/ark/.asoundrc', 'pcm.!default { type plug }\n')
  put('etc/os-release', 'PRETTY_NAME="dArkOS test"\n')
  put('sys/class/graphics/fb0/virtual_size', '640,480\n')
  mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
  mkdirSync(join(fs, 'etc', 'systemd', 'system'), { recursive: true })
  mkdirSync(join(fs, 'dev', 'shm'), { recursive: true })
  mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
}

async function installed(settings = 'volume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n'): Promise<void> {
  const outcome = await installHelper(drive(), 'technical')
  expect(outcome).toEqual({ status: 'done' })
  put('roms/rk3326-studio/settings.conf', `# RK3326 Studio settings.\nformat=1\nhelp=technical\n${settings}`)
  put('roms/rk3326-studio/backgrounds/one pic.png', png('PIC-ONE'))
  put('roms/rk3326-studio/backgrounds/two\'q "x".png', png('PIC-TWO'))
  // The installed helper must have been written from the bundle.
  const r = run(helperPath(), [])
  expect(r.status).toBe(0)
}

d('start-up helper scripts', () => {
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-helper-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    log = join(base, 'calls.log')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'dialog'), FAKE_DIALOG)
    chmodSync(join(bin, 'dialog'), 0o755)
    writeFakeInput()
    for (const name of ['systemctl', 'amixer', 'aplay']) {
      writeFileSync(join(bin, name), FAKE_BIN)
      chmodSync(join(bin, name), 0o755)
    }
    for (const name of ['cp', 'date']) {
      writeFileSync(join(bin, name), shim(realCommand(name)))
      chmodSync(join(bin, name), 0o755)
    }
    mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
    baseCard()
  })

  afterEach(() => {
    // A script stopped on purpose can leave a helper running that still writes its log. It is ended without a last
    // word, and waited for, so nothing writes into the folder while it is being removed.
    for (let i = 0; i < 50; i++) {
      spawnSync('pkill', ['-KILL', '-f', base])
      if (spawnSync('pgrep', ['-f', base]).status !== 0) break
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('installs on first start, and running it again changes nothing', async () => {
    await installed()
    const before = treeHash()
    const r = run(helperPath(), [])
    expect(r.status).toBe(0)
    expect(treeHash()).toBe(before)
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
    expect(exists('home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh')).toBe(true)
    expect(calls()).toContain('systemctl enable rk3326-studio-before.service rk3326-studio-volume.service')
  })

  it('applies the settings at boot: volume, picture, screensaver, recording', async () => {
    await installed()
    expect(boot('before').status).toBe(0)
    expect(boot('after').status).toBe(0)
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png'))).toEqual(
      readFileSync(join(fs, 'roms/rk3326-studio/backgrounds/one pic.png')))
    expect(exists('roms/themes/es-theme-test/art/bg.rk3326-original.png')).toBe(true)
    expect(read('home/ark/.emulationstation/es_settings.cfg')).toContain('<string name="ScreenSaverBehavior" value="slideshow" />')
    expect(read('home/ark/.emulationstation/es_settings.cfg')).toContain('SlideshowScreenSaverImageDir" value="/roms/rk3326-studio/backgrounds"')
    expect(read('home/ark/.config/retroarch/retroarch.cfg')).toContain('log_to_file = "true"')
    expect(calls()).toContain('amixer -c 0 -q sset Playback 40%')
    expect(JSON.parse(read('roms/rk3326-studio/helper.json')).theme).toBe('es-theme-test')
  })

  it.skipIf(process.getuid?.() !== 0)('keeps the owner of the settings files it edits, so the menu and RetroArch can still save them', async () => {
    const files = ['home/ark/.emulationstation/es_settings.cfg', 'home/ark/.config/retroarch/retroarch.cfg'].map((f) => join(fs, f))
    for (const file of files) chownSync(file, 1002, 1002)
    await installed()
    boot('before')
    for (const file of files) expect([statSync(file).uid, statSync(file).gid]).toEqual([1002, 1002])
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
    boot('before')
    expect(read('home/ark/.config/retroarch/retroarch.cfg')).toContain('log_to_file = "false"')
    for (const file of files) expect([statSync(file).uid, statSync(file).gid]).toEqual([1002, 1002])
  })

  it('never replaces a kept original, even after the system card was set up again', async () => {
    await installed()
    boot('before')
    const kept = join(fs, 'roms/themes/es-theme-test/art/bg.rk3326-original.png')
    expect(readFileSync(kept)).toEqual(png('ORIGINAL'))
    rmSync(join(fs, 'var/lib/rk3326-studio'), { recursive: true })
    boot('before')
    expect(readFileSync(kept)).toEqual(png('ORIGINAL'))
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
    boot('before')
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png'))).toEqual(png('ORIGINAL'))
  })

  it('takes the next picture each start, and keeps picking in order', async () => {
    await installed()
    boot('before')
    const first = readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png'))
    boot('before')
    const second = readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png'))
    expect(first.equals(second)).toBe(false)
    boot('before')
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(first)).toBe(true)
  })

  it('does not run settings that contain shell commands', async () => {
    await installed('volume=$(touch PWNED)\nbackgrounds=every-start; touch PWNED\nscreensaver=1 `touch PWNED`\nrecordGames=1\n')
    expect(boot('before').status).toBe(0)
    expect(boot('after').status).toBe(0)
    expect(exists('PWNED')).toBe(false)
    expect(exists('roms/PWNED')).toBe(false)
    expect(calls().some((c) => c.startsWith('amixer'))).toBe(false)
  })

  it('ignores bad values and keeps the defaults for them', async () => {
    await installed('volume=150\nbackgrounds=sometimes\nscreensaver=yes\nrecordGames=1\n')
    boot('before')
    boot('after')
    expect(calls().some((c) => c.startsWith('amixer'))).toBe(false)
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(png('ORIGINAL'))).toBe(true)
  })

  it('does nothing when the settings file is huge', async () => {
    await installed('volume=40\nbackgrounds=every-start\n' + '# filler\n'.repeat(1000))
    boot('before')
    boot('after')
    expect(calls().some((c) => c.startsWith('amixer'))).toBe(false)
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(png('ORIGINAL'))).toBe(true)
  })

  it('does nothing when the theme is missing, and still starts', async () => {
    await installed()
    put('home/ark/.emulationstation/es_settings.cfg', '<string name="ThemeSet" value="no-such-theme" />\n')
    expect(boot('before').status).toBe(0)
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(png('ORIGINAL'))).toBe(true)
  })

  it('leaves Bluetooth audio and dArkOSen boot-volume alone, and switches dArkOSen off only while we set the volume', async () => {
    await installed()
    put('home/ark/.asoundrc', 'pcm.!default { type bluealsa }\n')
    boot('after')
    expect(calls().some((c) => c.startsWith('amixer'))).toBe(false)
    put('home/ark/.asoundrc', 'pcm.!default { type softvol }\nctl.!default { type softvol }\n')
    boot('before', { FAKE_BOOTVOL: 'enabled' })
    expect(calls()).toContain('systemctl disable boot_volume.service')
    boot('after')
    expect(calls()).toContain('amixer -q sset Master 40%')
  })

  it('removal gives back the exact original tree', async () => {
    const before = treeHash()
    await installed()
    boot('before')
    boot('after')
    rmSync(join(fs, 'roms/rk3326-studio/backgrounds'), { recursive: true, force: true })
    expect(await requestRemoval(drive())).toEqual({ status: 'done' })
    const r = run(helperPath(), [])
    expect(r.status).toBe(0)
    expect(treeHash()).toBe(before)
    expect(exists('roms/tools/RK3326 Studio.sh')).toBe(false)
  })

  it('removal restores a changed theme file and the settings, then removes the helper', async () => {
    await installed()
    boot('before')
    await requestRemoval(drive())
    run(helperPath(), [])
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(png('ORIGINAL'))).toBe(true)
    expect(read('home/ark/.emulationstation/es_settings.cfg')).toContain('value="random video"')
    expect(exists('roms/rk3326-studio/state')).toBe(false)
  })

  it('keeps going after being stopped half-way through an install, and finishes on the next run', async () => {
    await installed()
    await requestRemoval(drive())
    rmSync(join(fs, 'roms/rk3326-studio/backgrounds'), { recursive: true, force: true })
    run(helperPath(), [])
    const before = treeHash()
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    const r1 = run(helperPath(), [], { FAKE_KILL_ON: 'enable' })
    expect(r1.status).not.toBe(0)
    const r2 = run(helperPath(), [])
    expect(r2.status).toBe(0)
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
    expect(exists('home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh')).toBe(true)
    expect(before).not.toBe('')
  })

  it('a removal stopped half-way leaves the helper in place, and running it again finishes', async () => {
    await installed()
    boot('before')
    await requestRemoval(drive())
    const r1 = run(helperPath(), [], { FAKE_KILL_ON: 'disable' })
    expect(r1.status).not.toBe(0)
    expect(exists('roms/tools/RK3326 Studio.sh')).toBe(true)
    const r2 = run(helperPath(), [])
    expect(r2.status).toBe(0)
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(png('ORIGINAL'))).toBe(true)
  })

  it('a full card while copying a picture leaves the theme file as it was, and no temporary file', async () => {
    await installed()
    const r = boot('before', { FAKE_FULL: '1' })
    expect(r.status).toBe(0)
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(png('ORIGINAL'))).toBe(true)
    expect(readdirSync(join(fs, 'roms/themes/es-theme-test/art')).some((n) => n.includes('tmp'))).toBe(false)
  })

  it('a boot run with 200 pictures finishes in under 2 seconds', async () => {
    await installed()
    for (let i = 0; i < 200; i++) put(`roms/rk3326-studio/backgrounds/pic-${String(i).padStart(3, '0')}.png`, png(`P${i}`, 2000))
    // The after stage waits 2 seconds on purpose, like dArkOSen's; only the before stage must be quick. The best of
    // three runs counts: a busy test machine can slow one of them, a slow script slows them all.
    let best = Infinity
    for (let run = 0; run < 3 && best >= 2000; run++) {
      const started = Date.now()
      expect(boot('before').status).toBe(0)
      best = Math.min(best, Date.now() - started)
    }
    expect(best).toBeLessThan(2000)
  })

  it('with a clock that is clearly wrong, every-day pictures change at every start', async () => {
    await installed('volume=\nbackgrounds=every-day\nscreensaver=0\nrecordGames=0\n')
    boot('before', { FAKE_CLOCK: '0' })
    const first = readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png'))
    expect(read('roms/rk3326-studio/state/last-picture.txt')).toMatch(/^-\t/)
    boot('before', { FAKE_CLOCK: '0' })
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(first)).toBe(false)
  })

  it('with a good clock, every-day keeps the same picture within the day', async () => {
    await installed('volume=\nbackgrounds=every-day\nscreensaver=0\nrecordGames=0\n')
    boot('before')
    const first = readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png'))
    boot('before')
    expect(readFileSync(join(fs, 'roms/themes/es-theme-test/art/bg.png')).equals(first)).toBe(true)
  })

  it('game start does nothing when recording is off', async () => {
    await installed('volume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
    const hookStart = join(fs, 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh')
    run(hookStart, [join(fs, 'roms/nes/x.nes'), 'x'])
    expect(exists('dev/shm/rk3326-studio/current')).toBe(false)
  })

  it('a removal stopped after the undo finishes on the next run', async () => {
    const before = treeHash()
    await installed()
    rmSync(join(fs, 'roms/rk3326-studio/backgrounds'), { recursive: true, force: true })
    boot('before')
    await requestRemoval(drive())
    const r1 = run(helperPath(), [], { FAKE_KILL_ON: 'daemon-reload' })
    expect(r1.status).not.toBe(0)
    expect(exists('roms/tools/RK3326 Studio.sh')).toBe(true)
    expect(run(helperPath(), []).status).toBe(0)
    expect(treeHash()).toBe(before)
  })

  it('finds the games folder when the tools folder is reached by another path, as a Tools-menu bind mount does', async () => {
    await installed()
    // A symlink stands in for the bind mount: /opt/system/Tools is the same folder as /roms/tools.
    mkdirSync(join(fs, 'opt', 'system'), { recursive: true })
    symlinkSync(join(fs, 'roms', 'tools'), join(fs, 'opt', 'system', 'Tools'))
    const r = run(join(fs, 'opt', 'system', 'Tools', 'RK3326 Studio.sh'), [])
    expect(r.status).toBe(0)
    expect(r.stdout + r.stderr).not.toContain('must be run from')
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
    // The app's own screens find the card the same way.
    put('roms/rk3326-studio/plays.jsonl', '{"v":1,"game":"snes/A.sfc","t":null,"s":30}\n')
    const board = runApp(['menu:Leaderboard', 'cancel'], 'opt/system/Tools/RK3326 Studio.sh')
    expect(board.log).toContain('snes/A.sfc')
  })

  it('refuses to run from a tools folder that is not on the games card', async () => {
    mkdirSync(join(fs, 'elsewhere', 'tools'), { recursive: true })
    writeFileSync(join(fs, 'elsewhere', 'tools', 'RK3326 Studio.sh'), buildHelper())
    const r = run(join(fs, 'elsewhere', 'tools', 'RK3326 Studio.sh'), [])
    expect(r.status).not.toBe(0)
    expect(r.stdout + r.stderr).toContain('games card')
  })

  it.each([
    ['Super Game (USA).sfc'],
    ["Zelda's Quest & Friends!.sfc"],
    ['Pokémon $ ^ Café [v1.1].gba'],
    ['Sonic {Hack} ? ; <x> * .bin'],
    ['Plain.nes']
  ])('menu-built path for "%s" resolves to the real file, run through sh -c as Scripting.cpp builds it', async (name) => {
    await installed()
    const real = join(fs, 'roms', 'snes', name)
    put(`roms/snes/${name}`, 'rom')
    // Scripting.cpp: the command is the script, then the escaped path and the basename, each in double quotes.
    const escaped = [...real].map((c) => (`\\ '"!$^&*(){}[]?;<>`.includes(c) ? `\\${c}` : c)).join('')
    const command = `"${join(fs, 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh')}" "${escaped}" "${name}"`
    const r = spawnSync('sh', ['-c', command], { env: env(), encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = readFileSync(join(fs, 'dev/shm/rk3326-studio/current'), 'utf8').split('\n')
    expect(lines[3]).toBe(real)
  })

  it('stores the unescaped form when neither the literal nor the unescaped file exists', async () => {
    await installed()
    const command = `"${join(fs, 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh')}" "${join(fs, 'roms', 'snes', 'Missing \\(x\\).sfc')}" "x"`
    spawnSync('sh', ['-c', command], { env: env(), encoding: 'utf8' })
    const lines = readFileSync(join(fs, 'dev/shm/rk3326-studio/current'), 'utf8').split('\n')
    expect(lines[3]).toBe(join(fs, 'roms', 'snes', 'Missing (x).sfc'))
  })

  it('the undo list refuses anything outside the fixed places, and keeps those entries', async () => {
    await installed()
    const victims = { passwd: join(fs, 'etc/passwd'), hosts: join(fs, 'etc/hosts'), shadow: join(fs, 'etc/shadow') }
    for (const [, path] of Object.entries(victims)) put(path.slice(fs.length + 1), 'original\n')
    const manifest = join(fs, 'var/lib/rk3326-studio/changes.tsv')
    writeFileSync(manifest, [
      ['added', 'system', victims.passwd].join('\t'),
      ['added', 'system', join(fs, 'usr/local/bin/../../../etc/passwd')].join('\t'),
      ['mkdir', 'system', join(fs, 'etc')].join('\t'),
      ['replaced', 'theme:x', victims.shadow, join(fs, 'etc/shadow.bak')].join('\t'),
      ['key', 'screensaver', victims.hosts, 'ScreenSaverBehavior', 'es', '-'].join('\t'),
      ['service', 'volume', 'sshd.service', 'enabled'].join('\t')
    ].join('\n') + '\n')
    const r = run(join(fs, 'usr/local/bin/rk3326-studio-boot'), ['undo'])
    expect(r.status).toBe(0)
    expect(r.stdout + r.stderr).toContain('may not change')
    for (const path of Object.values(victims)) expect(readFileSync(path, 'utf8')).toBe('original\n')
    expect(readFileSync(manifest, 'utf8').trim().split('\n')).toHaveLength(6)
    expect(calls().some((c) => c.includes('sshd.service'))).toBe(false)
  })

  it('a link where a system file should be is never followed or removed', async () => {
    await installed()
    put('etc/hostname', 'host\n')
    rmSync(join(fs, 'usr/local/bin/rk3326-studio-boot'))
    symlinkSync(join(fs, 'etc/hostname'), join(fs, 'usr/local/bin/rk3326-studio-boot'))
    writeFileSync(join(fs, 'var/lib/rk3326-studio/changes.tsv'), ['added', 'system', join(fs, 'usr/local/bin/rk3326-studio-boot')].join('\t') + '\n')
    run(join(fs, 'usr/local/bin/rk3326-studio-boot'), ['undo'])
    expect(readFileSync(join(fs, 'etc/hostname'), 'utf8')).toBe('host\n')
    expect(lstatSync(join(fs, 'usr/local/bin/rk3326-studio-boot')).isSymbolicLink()).toBe(true)
  })

  it('the start-up units wait for the games card to be mounted', async () => {
    await installed()
    expect(read('etc/systemd/system/rk3326-studio-before.service')).toContain(`RequiresMountsFor=${join('/roms')}`)
    expect(read('etc/systemd/system/rk3326-studio-volume.service')).toContain('RequiresMountsFor=/roms')
  })

  it('with no games card the start-up stages do nothing and exit cleanly', async () => {
    await installed()
    rmSync(join(fs, 'roms', 'rk3326-studio'), { recursive: true, force: true })
    const started = Date.now()
    expect(boot('before').status).toBe(0)
    expect(boot('after').status).toBe(0)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('the scripts carry the same version as the app', async () => {
    await installed()
    const { HELPER_VERSION } = await import('../src/core/handheld')
    for (const rel of ['usr/local/bin/rk3326-studio-boot', 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh', 'home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh', 'roms/tools/RK3326 Studio.sh']) {
      expect(read(rel)).toContain(`# Version: ${HELPER_VERSION}\n`)
    }
  })

  it('leaves exactly one entry in the Tools menu after install', async () => {
    await installed()
    expect(readdirSync(join(fs, 'roms', 'tools'))).toEqual(['RK3326 Studio.sh'])
  })

  it('first run explains in one screen, asks yes or no, and says it takes effect at the next start', async () => {
    // The desktop app puts the one entry in the Tools menu first; the handheld then runs it.
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    const r = runApp([])
    expect(r.status).toBe(0)
    expect(r.log).toContain('Install RK3326 Studio now?')
    expect(r.log).toContain('take effect at the next start')
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
  })

  it('a first run that cannot write the card says why on screen, and keeps a note that survives a power-off', async () => {
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    // The handheld switched the games card to read-only after an error; the state folder cannot be made.
    writeFileSync(join(fs, 'roms', 'rk3326-studio', 'state'), 'not a folder')
    mkdirSync(join(fs, 'proc'), { recursive: true })
    writeFileSync(join(fs, 'proc', 'mounts'), '/dev/mmcblk0p3 /roms exfat ro,noatime,uid=1002 0 0\n')
    const r = runApp(['ok', 'yes'])
    expect(r.status).toBe(0)
    expect(r.log).toContain('The install did not finish.')
    expect(r.log).toContain('The games card is read-only right now.')
    const note = readFileSync(join(fs, 'var', 'lib', 'rk3326-studio', 'install-problem.txt'), 'utf8')
    expect(note).toContain('install did not finish: The card could not be written.')
    expect(note).toContain('games card mount options: ro,noatime,uid=1002')
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(false)
  })

  it('first run with no is left alone: nothing is installed', async () => {
    // The desktop app puts the one entry in the Tools menu first; the handheld then runs it.
    expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
    const before = treeHash()
    // The explanation is an OK screen; then the question is answered No.
    const r = runApp(['ok', 'no'])
    expect(r.status).toBe(0)
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(false)
    expect(readdirSync(join(fs, 'roms', 'tools'))).toEqual(['RK3326 Studio.sh'])
    expect(treeHash()).toBe(before)
  })

  it('later runs open the main menu, with the screens, Status, and Remove', async () => {
    await installed()
    const r = runApp(['cancel'])
    expect(r.status).toBe(0)
    for (const item of ['Leaderboard', 'Badges', 'What next?', 'Clean up Last Played', 'Status', 'Remove']) {
      expect(r.log).toContain(item)
    }
    expect(r.log).not.toContain('Update')
    expect(r.log).not.toContain('Install RK3326 Studio now?')
  })

  it('Update is offered only when this copy is newer than the installed one', async () => {
    await installed()
    expect(runApp(['cancel']).log).not.toContain('\tUpdate\t')
    // The installed start-up script is older than this copy.
    put('usr/local/bin/rk3326-studio-boot', read('usr/local/bin/rk3326-studio-boot').replace(`# Version: ${HELPER_VERSION}`, '# Version: 0.0.1'))
    expect(runApp(['cancel']).log).toContain('\tUpdate\t')
    // Taking it brings the installed parts up to date, and the item goes away again.
    expect(runApp(['menu:Update', 'yes', 'ok', 'cancel']).status).toBe(0)
    expect(read('usr/local/bin/rk3326-studio-boot')).toContain(`# Version: ${HELPER_VERSION}`)
    expect(runApp(['cancel']).log).not.toContain('\tUpdate\t')
  })

  it('each menu item is reached through the fake dialog and shows what it should', async () => {
    await installed()
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=0\n')
    const r = runApp([
      'menu:Leaderboard', 'ok',
      'menu:Badges', 'ok',
      'menu:What next?', 'back',
      'menu:Status', 'ok',
      'menu:Clean up Last Played', 'ok',
      'cancel'
    ])
    expect(r.status).toBe(0)
    expect(r.log).toContain('Play something first.')
    expect(r.log).toContain('No badges yet.')
    expect(r.log).toContain('Open the desktop app once')
    expect(r.log).toContain('Start-up volume: 40')
    expect(r.log).toContain('Backgrounds: change at every start')
    expect(r.log).toContain('Change these in the desktop app.')
    expect(r.log).toContain('Nothing to clear')
  })

  it('Remove asks first and defaults to No; No keeps everything', async () => {
    await installed()
    const r = runApp(['menu:Remove', 'no', 'cancel'])
    expect(r.status).toBe(0)
    expect(r.log).toContain('--defaultno')
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
    expect(exists('roms/tools/RK3326 Studio.sh')).toBe(true)
  })

  it('Clean up Last Played asks, writes the request, and offers a restart', async () => {
    await installed()
    put('roms/snes/gamelist.xml', '<gameList>\n  <game>\n    <path>./A.sfc</path>\n    <name>A</name>\n    <playcount>3</playcount>\n    <lastplayed>20250101T000000</lastplayed>\n  </game>\n</gameList>\n')
    // list, confirm yes, decline restart
    const r = runApp(['menu:Clean up Last Played', 'ok', 'yes', 'no', 'ok', 'cancel'])
    expect(r.status).toBe(0)
    expect(r.log).toContain('Clear last played for 1 games?')
    expect(read('roms/rk3326-studio/last-played-request')).toBe('clear\n')
  })

  it('Use the computer\'s internet is reached from the menu, lists what is missing, and changes nothing (issue 334)', async () => {
    await installed()
    const r = runApp(["menu:Use the computer's internet", 'yes', 'menu:Mac or Linux', 'ok', 'cancel'])
    expect(r.status).toBe(0)
    expect(r.log).toContain("Use the computer's internet for this start?")
    expect(r.log).toContain('These parts are missing:')
    expect(r.log).toContain('not in device mode')
    expect(r.log).toContain('Nothing was changed.')
    expect(exists('run/rk3326-studio-usb-net')).toBe(false)
  })

  it('old names are removed only when they carry our marker', async () => {
    writeFileSync(join(fs, 'roms', 'tools', 'RK3326 Studio Helper.sh'), '#!/bin/bash\n# RK3326 Studio Helper\n# Version: 0.0.9\n')
    writeFileSync(join(fs, 'roms', 'tools', 'RK3326 Studio Leaderboard.sh'), '#!/bin/bash\necho my own script\n')
    await installed()
    expect(exists('roms/tools/RK3326 Studio Helper.sh')).toBe(false)
    expect(read('roms/tools/RK3326 Studio Leaderboard.sh')).toContain('my own script')
  })

  it('every route starts the buttons before the first dialog, and stops them at the end', async () => {
    await installHelper(drive(), 'technical')
    const routes = [['ok', 'yes', 'ok', 'cancel'], ['menu:Leaderboard', 'ok', 'cancel'], ['menu:Status', 'ok', 'cancel'], ['menu:Remove', 'no', 'cancel']]
    for (const answers of routes) {
      const before = existsSync(log) ? readFileSync(log, 'utf8').length : 0
      runApp(answers)
      const events = readFileSync(log, 'utf8').slice(before).split('\n').filter(Boolean)
      const start = events.indexOf('gptokeyb start')
      const firstDialog = events.findIndex((e) => e.startsWith('dialog '))
      const lastDialog = events.map((e) => e.startsWith('dialog ')).lastIndexOf(true)
      expect(start, answers.join(',')).toBeGreaterThanOrEqual(0)
      expect(firstDialog, answers.join(',')).toBeGreaterThan(start)
      expect(events.lastIndexOf('gptokeyb stop'), answers.join(',')).toBeGreaterThan(lastDialog)
    }
  })

  it('a missing gptokeyb never leaves a dialog open for a person to answer', async () => {
    await installHelper(drive(), 'technical')
    rmSync(join(fs, 'opt', 'inttools', 'gptokeyb'))
    const r = runApp(['cancel', 'cancel'])
    expect(r.status).toBe(1)
    expect(r.log).toContain("can't be read")
    expect(r.log).toMatch(/\t--timeout\t8\t/)
    expect(r.log).not.toContain('--yesno')
    expect(r.log).not.toContain('--menu')
  })

  it('the key file maps B and Back to Escape, and never the system map', async () => {
    await installHelper(drive(), 'technical')
    runApp(['ok', 'no', 'ok'])
    const lines = readFileSync(log, 'utf8').split('\n')
    const keys = lines.slice(lines.indexOf('gptokeyb keys') + 1, lines.indexOf('gptokeyb keys end'))
    expect(keys).toContain('b = esc')
    expect(keys).toContain('back = esc')
    expect(keys).toContain('a = enter')
    expect(keys).toContain('start = enter')
    expect(keys).toContain('up = up')
    expect(keys).not.toContain('b = backspace')
  })

  it('a held d-pad direction repeats, and a held A, B or Start does not repeat', async () => {
    await installHelper(drive(), 'technical')
    runApp(['ok', 'no', 'ok'])
    const lines = readFileSync(log, 'utf8').split('\n')
    const keys = lines.slice(lines.indexOf('gptokeyb keys') + 1, lines.indexOf('gptokeyb keys end'))
    for (const dir of ['up', 'down', 'left', 'right']) {
      expect(keys).toContain(`${dir} = repeat`)
    }
    expect(keys).not.toContain('a = repeat')
    expect(keys).not.toContain('b = repeat')
    expect(keys).not.toContain('start = repeat')
  })

  it('box sizes follow the measured screen: 45 by 17 gives 41 by 15, and 64 by 24 gives 60 by 16', async () => {
    await installHelper(drive(), 'technical')
    const small = runApp(['ok', 'no', 'ok'], 'roms/tools/RK3326 Studio.sh', { FAKE_STTY_SIZE: '17 45' })
    expect(small.log).toMatch(/\t15\t41\n/)
    const big = runApp(['ok', 'no', 'ok'], 'roms/tools/RK3326 Studio.sh', { FAKE_STTY_SIZE: '24 64' })
    expect(big.log).toMatch(/\t16\t60\n/)
  })

  it('the font is set for the screen, and the 20 by 10 font is put back when it stops', async () => {
    await installHelper(drive(), 'technical')
    runApp(['ok', 'no', 'ok'])
    const fonts = readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('setfont '))
    expect(fonts[0]).toContain('Lat7-Terminus20x10.psf.gz')
    expect(fonts.length).toBeGreaterThanOrEqual(2)
    expect(fonts[fonts.length - 1]).toContain('Lat7-Terminus20x10.psf.gz')
  })

  it('a dialog that exits with an unexpected code leaves cleanly, with the buttons stopped', async () => {
    await installHelper(drive(), 'technical')
    const r = runApp(['crash'])
    expect(r.status).toBe(1)
    expect(r.out).toContain('could not be shown')
    expect(r.log.split('\n').filter((l) => l.startsWith('msgbox')).length).toBe(1)
    expect(readFileSync(log, 'utf8')).toContain('gptokeyb stop')
  })

  it('a run that is killed stops its own buttons process, and removes its key file', async () => {
    await installHelper(drive(), 'technical')
    writeFileSync(join(base, 'answers'), 'hang\n')
    writeFileSync(join(base, 'dialog.log'), '')
    const child = spawn('bash', [join(fs, 'roms/tools/RK3326 Studio.sh')], { env: env(), detached: true, stdio: 'ignore' })
    const started = Date.now()
    while (!(existsSync(log) && readFileSync(log, 'utf8').includes('dialog msgbox')) && Date.now() - started < 10000) {
      await new Promise((r) => setTimeout(r, 50))
    }
    process.kill(-child.pid!, 'SIGTERM')
    await new Promise((resolve) => child.on('exit', resolve))
    expect(readFileSync(log, 'utf8')).toContain('gptokeyb stop')
    expect(existsSync(join(fs, 'dev', 'shm', 'rk3326-studio-keys.gptk'))).toBe(false)
  })

  // ---- Time zone (the zone the app asks for is a link to /usr/share/zoneinfo, as dArkOS sets it) ----

  const localtime = () => join(fs, 'etc', 'localtime')
  const zoneinfo = (name: string) => put(`usr/share/zoneinfo/${name}`, `TZif ${name}`)
  const isLink = (path: string) => existsSync(path) || lstatExists(path) ? lstatSync(path).isSymbolicLink() : false
  const lstatExists = (path: string) => { try { lstatSync(path); return true } catch { return false } }
  const zoneLink = () => (isLink(localtime()) ? readlinkSync(localtime()) : null)
  // The zone's own lines of the undo list (the install writes its own lines too).
  const journal = () => (existsSync(join(fs, 'var/lib/rk3326-studio/changes.tsv')) ? read('var/lib/rk3326-studio/changes.tsv').split('\n').filter((l) => l.includes('\ttimezone\t') || l.startsWith('replaced\ttimezone')).join('\n') + '' : '')
  const setZone = (zone: string) =>
    put('roms/rk3326-studio/settings.conf', `format=1\nhelp=technical\nvolume=\ntimezone=${zone}\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n`)
  const zoneNote = () => (exists('roms/rk3326-studio/handheld-changes.txt') ? read('roms/rk3326-studio/handheld-changes.txt') : '')

  it('sets the zone as a link to the zone file, and a second start changes nothing', async () => {
    zoneinfo('Europe/London')
    await installed()
    setZone('Europe/London')
    expect(boot('before').status).toBe(0)
    expect(zoneLink()).toBe('/usr/share/zoneinfo/Europe/London')
    expect(journal()).toBe(`link\ttimezone\t${localtime()}\t-\t/usr/share/zoneinfo/Europe/London`)
    expect(boot('before').status).toBe(0)
    expect(zoneLink()).toBe('/usr/share/zoneinfo/Europe/London')
    expect(journal()).toBe(`link\ttimezone\t${localtime()}\t-\t/usr/share/zoneinfo/Europe/London`)
    expect(zoneNote()).toBe('')
  })

  it('a zone that is not a plain file under zoneinfo leaves the old setting, and writes a note', async () => {
    zoneinfo('Europe/London')
    mkdirSync(join(fs, 'usr/share/zoneinfo/US'), { recursive: true })
    // A link that leaves the zone folder.
    symlinkSync('../../../etc/other', join(fs, 'usr/share/zoneinfo/US/Pacific'))
    mkdirSync(join(fs, 'etc'), { recursive: true })
    symlinkSync('/usr/share/zoneinfo/UTC', localtime())
    // A plain file that "../../etc/other" would reach from the zone folder, so only the name check stops it.
    put('usr/etc/other', 'not a zone\n')
    await installed()
    for (const zone of ['Mars/Olympus', '../../etc/other', 'Europe', 'US/Pacific', 'Europe/London/', '-x', 'Europe//London']) {
      rmSync(join(fs, 'roms/rk3326-studio/handheld-changes.txt'), { force: true })
      setZone(zone)
      boot('before')
      expect(zoneLink(), zone).toBe('/usr/share/zoneinfo/UTC')
      expect(zoneNote(), zone).toContain('was left as it was')
    }
    expect(journal()).toBe('')
  })

  it('accepts a zone that is a link to its newer name inside the zone folder', async () => {
    zoneinfo('Asia/Kolkata')
    symlinkSync('Kolkata', join(fs, 'usr/share/zoneinfo/Asia/Calcutta'))
    mkdirSync(join(fs, 'etc'), { recursive: true })
    symlinkSync('/usr/share/zoneinfo/UTC', localtime())
    await installed()
    setZone('Asia/Calcutta')
    boot('before')
    expect(zoneLink()).toBe('/usr/share/zoneinfo/Asia/Calcutta')
  })

  it('with no zoneinfo folder at all, the zone is left alone and the note says so', async () => {
    await installed()
    symlinkSync('/usr/share/zoneinfo/UTC', localtime())
    setZone('Europe/London')
    expect(boot('before').status).toBe(0)
    expect(zoneLink()).toBe('/usr/share/zoneinfo/UTC')
    expect(zoneNote()).toContain('was left as it was')
  })

  it('a plain file where the link should be is kept once, and undo gives the file back exactly', async () => {
    zoneinfo('Europe/London')
    put('etc/localtime', 'OLD ZONE FILE')
    await installed()
    setZone('Europe/London')
    boot('before')
    expect(zoneLink()).toBe('/usr/share/zoneinfo/Europe/London')
    expect(readFileSync(join(fs, 'var/lib/rk3326-studio/originals/localtime.rk3326-original'), 'utf8')).toBe('OLD ZONE FILE')
    boot('before')
    expect(readFileSync(join(fs, 'var/lib/rk3326-studio/originals/localtime.rk3326-original'), 'utf8')).toBe('OLD ZONE FILE')
    expect(boot('undo').status).toBe(0)
    expect(isLink(localtime())).toBe(false)
    expect(read('etc/localtime')).toBe('OLD ZONE FILE')
    expect(journal()).toBe('')
  })

  it('undo puts back a link that was there, with its own target, and removes a link made where there was none', async () => {
    zoneinfo('Europe/London')
    zoneinfo('UTC')
    mkdirSync(join(fs, 'etc'), { recursive: true })
    symlinkSync('/usr/share/zoneinfo/UTC', localtime())
    await installed()
    setZone('Europe/London')
    boot('before')
    expect(zoneLink()).toBe('/usr/share/zoneinfo/Europe/London')
    boot('undo')
    expect(zoneLink()).toBe('/usr/share/zoneinfo/UTC')
    rmSync(localtime())
    setZone('Europe/London')
    boot('before')
    boot('undo')
    expect(lstatExists(localtime())).toBe(false)
  })

  it('a zone that someone changed by hand comes back at the next start, and "leave as it is" gives back the original', async () => {
    zoneinfo('Europe/London')
    zoneinfo('Asia/Tokyo')
    zoneinfo('UTC')
    mkdirSync(join(fs, 'etc'), { recursive: true })
    symlinkSync('/usr/share/zoneinfo/UTC', localtime())
    await installed()
    setZone('Europe/London')
    boot('before')
    rmSync(localtime())
    symlinkSync('/usr/share/zoneinfo/Asia/Tokyo', localtime())
    boot('before')
    expect(zoneLink()).toBe('/usr/share/zoneinfo/Europe/London')
    setZone('')
    boot('before')
    expect(zoneLink()).toBe('/usr/share/zoneinfo/UTC')
    expect(journal()).toBe('')
  })

  it('the engine save refuses a stale version', async () => {
    await installed()
    const status = await readHandheld(drive())
    expect(status.helper).toBe('ready')
    const save = await saveSettings(drive(), status.settings, 'a'.repeat(64))
    expect(save.status).toBe('changed')
    const fine = await saveSettings(drive(), { ...status.settings, startupVolume: 30 }, status.version)
    expect(fine).toEqual({ status: 'done' })
    expect(read('roms/rk3326-studio/settings.conf')).toContain('volume=30')
  })
})

// The console list: the menu's hidden list and sort order, written before EmulationStation starts.
d('console list in the start-up script', () => {
  const es = 'home/ark/.emulationstation/es_settings.cfg'
  const esLists = '<?xml version="1.0"?>\n<string name="HiddenSystems" value="gba;mystery-box;wolf" />\n' +
    '<string name="SortSystems" value="manufacturer" />\n<string name="ThemeSet" value="es-theme-test" />\n'

  function esValue(name: string): string | undefined {
    return new RegExp(`name="${name}" value="([^"]*)"`).exec(read(es))?.[1]
  }

  // A console folder with one game in it. An empty folder has no games, so the menu would not show it anyway.
  function folders(...names: string[]): void {
    for (const name of names) {
      mkdirSync(join(fs, 'roms', name), { recursive: true })
      writeFileSync(join(fs, 'roms', name, 'Game.bin'), 'game')
    }
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-consoles-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    log = join(base, 'calls.log')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'dialog'), FAKE_DIALOG)
    chmodSync(join(bin, 'dialog'), 0o755)
    writeFakeInput()
    for (const name of ['systemctl', 'amixer', 'aplay']) {
      writeFileSync(join(bin, name), FAKE_BIN)
      chmodSync(join(bin, name), 0o755)
    }
    for (const name of ['cp', 'date']) {
      writeFileSync(join(bin, name), shim(realCommand(name)))
      chmodSync(join(bin, name), 0o755)
    }
    mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
    baseCard()
    put(es, esLists)
  })

  afterEach(() => {
    for (let i = 0; i < 50; i++) {
      spawnSync('pkill', ['-KILL', '-f', base])
      if (spawnSync('pgrep', ['-f', base]).status !== 0) break
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('sets the hidden list and sort order, keeps a name the app does not know, and undo gives the file back exactly', async () => {
    folders('snes', 'gba', 'alg', 'wolf')
    await installed('hidden=alg;wolf\nsort=alpha\n')
    const original = readFileSync(join(fs, es), 'utf8')
    expect(boot('before').status).toBe(0)
    // The unknown name stays first, then the app's known names in order. gba is shown again.
    expect(esValue('HiddenSystems')).toBe('mystery-box;alg;wolf')
    expect(esValue('SortSystems')).toBe('alpha')
    expect(read(es)).toContain('<string name="ThemeSet" value="es-theme-test" />')
    expect(boot('undo').status).toBe(0)
    expect(readFileSync(join(fs, es), 'utf8')).toBe(original)
  })

  it('sort "none" writes an empty sort value, the menu\'s own order', async () => {
    folders('snes', 'gba')
    await installed('sort=none\n')
    expect(boot('before').status).toBe(0)
    expect(esValue('SortSystems')).toBe('')
  })

  it('a missing HiddenSystems key is not added; a note says why', async () => {
    folders('snes', 'gba')
    put(es, '<?xml version="1.0"?>\n<string name="ThemeSet" value="es-theme-test" />\n')
    await installed('hidden=snes\n')
    const before = read(es)
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(before)
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('HiddenSystems is not in es_settings.cfg, so it was not added')
  })

  it('refuses to hide every console on the card, and says so', async () => {
    folders('snes', 'gba')
    await installed('hidden=gba;snes\n')
    const before = read(es)
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(before)
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('every console with games on the card would be hidden')
  })

  it('ignores a hidden list with names that are not plain folder names', async () => {
    folders('snes', 'gba')
    await installed('hidden=../x;Bad;snes\n')
    const before = read(es)
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(before)
  })

  // The second games card (roms2) is counted too. Games can be on either card; the Tools card is roms.
  function secondCard(...names: string[]): void {
    for (const name of names) {
      mkdirSync(join(fs, 'roms2', name), { recursive: true })
      writeFileSync(join(fs, 'roms2', name, 'Game.bin'), 'game')
    }
  }

  it('games only on the second card count: the menu keeps a console shown there', async () => {
    secondCard('snes', 'gba')
    await installed('hidden=snes\n')
    expect(boot('before').status).toBe(0)
    expect(esValue('HiddenSystems')).toBe('mystery-box;snes')
  })

  it('games on the Tools card only still work when the second card is there but empty', async () => {
    folders('gba')
    mkdirSync(join(fs, 'roms2', 'tools'), { recursive: true })
    await installed('hidden=snes\n')
    expect(boot('before').status).toBe(0)
    expect(esValue('HiddenSystems')).toBe('mystery-box;snes')
  })

  it('every console with games hidden across both cards is refused', async () => {
    folders('snes')
    secondCard('gba')
    await installed('hidden=gba;snes\n')
    const before = read(es)
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(before)
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('every console with games on the card would be hidden')
  })

  it('leaves the list alone when there is no console folder on the card', async () => {
    await installed('hidden=snes\n')
    const before = read(es)
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(before)
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('no console with games was found')
  })
})

d('theme in the start-up script', () => {
  const es = 'home/ark/.emulationstation/es_settings.cfg'
  const esText = '<?xml version="1.0"?>\n<bool name="DrawClock" value="false" />\n<string name="ThemeSet" value="es-theme-test" />\n'

  function esValue(): string | undefined {
    return new RegExp('name="ThemeSet" value="([^"]*)"').exec(read(es))?.[1]
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-theme-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    log = join(base, 'calls.log')
    mkdirSync(fs, { recursive: true })
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'dialog'), FAKE_DIALOG)
    chmodSync(join(bin, 'dialog'), 0o755)
    writeFakeInput()
    for (const name of ['systemctl', 'amixer', 'aplay']) {
      writeFileSync(join(bin, name), FAKE_BIN)
      chmodSync(join(bin, name), 0o755)
    }
    for (const name of ['cp', 'date']) {
      writeFileSync(join(bin, name), shim(realCommand(name)))
      chmodSync(join(bin, name), 0o755)
    }
    mkdirSync(join(fs, 'roms', 'tools'), { recursive: true })
    baseCard()
    put(es, esText)
    // A second theme, with a real theme.xml the handheld can read.
    put('roms/themes/es-theme-two/theme.xml', '<theme>\n  <view name="system"></view>\n</theme>\n')
  })

  afterEach(() => {
    for (let i = 0; i < 50; i++) {
      spawnSync('pkill', ['-KILL', '-f', base])
      if (spawnSync('pgrep', ['-f', base]).status !== 0) break
    }
    rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('uses the chosen theme at the next start, and undo gives back the menu\'s own line exactly', async () => {
    await installed('theme=es-theme-two\n')
    expect(boot('before').status).toBe(0)
    expect(esValue()).toBe('es-theme-two')
    expect(JSON.parse(read('roms/rk3326-studio/helper.json')).theme).toBe('es-theme-two')
    expect(boot('undo').status).toBe(0)
    expect(read(es)).toBe(esText)
  })

  it('takes the chosen theme off again when the line is removed, and the menu\'s own theme comes back exactly', async () => {
    await installed('theme=es-theme-two\n')
    expect(boot('before').status).toBe(0)
    expect(esValue()).toBe('es-theme-two')
    put('roms/rk3326-studio/settings.conf', 'format=1\nhelp=technical\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(esText)
  })

  it('without a theme line the menu keeps its own theme', async () => {
    await installed('volume=40\n')
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(esText)
  })

  it('a theme that is gone at start leaves the menu on its own theme, and says so', async () => {
    await installed('theme=es-theme-two\n')
    rmSync(join(fs, 'roms', 'themes', 'es-theme-two'), { recursive: true, force: true })
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(esText)
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('es-theme-two is not on the card with a readable theme.xml')
  })

  it('a theme with no theme.xml is not used', async () => {
    rmSync(join(fs, 'roms', 'themes', 'es-theme-two', 'theme.xml'))
    await installed('theme=es-theme-two\n')
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(esText)
    expect(read('roms/rk3326-studio/handheld-changes.txt')).toContain('es-theme-two is not on the card')
  })

  it('a theme line that is not a plain folder name is ignored, and nothing is written into the menu file', async () => {
    await installed('theme=x" /><string name="Evil" value="1\ntheme=../es-theme-two\ntheme=.hidden\n')
    expect(boot('before').status).toBe(0)
    expect(read(es)).toBe(esText)
    expect(exists('roms/rk3326-studio/handheld-changes.txt')).toBe(false)
  })

  describe('how much the app does for you', () => {
    const SETTINGS_REL = 'roms/rk3326-studio/settings.conf'
    const ANSWER_REL = 'roms/rk3326-studio/help-level.txt'
    const QUESTION = 'How much should the app do for you?'

    /** Every path under the fake root (not the device folder), so two runs can be compared by name. */
    function names(): string[] {
      const out: string[] = []
      const walk = (dir: string, prefix: string) => {
        for (const name of readdirSync(dir).sort()) {
          const rel = `${prefix}/${name}`
          if (rel.startsWith('/dev')) continue
          out.push(rel)
          if (statSync(join(dir, name)).isDirectory()) walk(join(dir, name), rel)
        }
      }
      walk(fs, '')
      return out
    }

    it('a computer answer of Do it for me is carried on install: no question, and No is marked first (adding software is always asked)', async () => {
      expect(await installHelper(drive(), 'auto')).toEqual({ status: 'done' })
      expect(read(SETTINGS_REL)).toContain('help=auto\n')
      const r = runApp(['yes'])
      expect(r.status).toBe(0)
      expect(r.log).not.toContain(QUESTION)
      expect(r.log).toContain('Install?')
      expect(r.log).toContain('--defaultno')
      expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
    })

    it('a computer answer of Let me decide is carried on install: the explanation screen comes first', async () => {
      expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
      const r = runApp(['ok', 'yes', 'ok'])
      expect(r.status).toBe(0)
      expect(r.log).not.toContain(QUESTION)
      expect(r.log).toContain('Install RK3326 Studio now?')
      expect(r.log).toContain('--defaultno')
    })

    it('not answered: asked once with the buttons, and Not now changes nothing', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      const before = treeHash()
      const r = runApp(['cancel'])
      expect(r.status).toBe(0)
      expect(r.log).toContain(QUESTION)
      expect(r.log.indexOf('Do it for me')).toBeLessThan(r.log.indexOf('Let me decide'))
      expect(r.log).toContain('Nothing was changed')
      expect(exists(ANSWER_REL)).toBe(false)
      expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(false)
      expect(treeHash()).toBe(before)
    })

    it('B or Escape on the question is the same as Not now', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      const before = treeHash()
      const r = runApp(['esc'])
      expect(r.status).toBe(0)
      expect(r.log).toContain(QUESTION)
      expect(treeHash()).toBe(before)
    })

    it('the answer is saved on the card, and the question is not asked again', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      const first = runApp(['menu:Do it for me', 'no'])
      expect(first.log).toContain(QUESTION)
      expect(read(ANSWER_REL)).toBe('help=auto\n')
      const second = runApp(['no'])
      expect(second.status).toBe(0)
      expect(second.log).not.toContain(QUESTION)
      expect(second.log).toContain('Install?')
    })

    it('Let me decide is saved as technical and shows the two screens', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      const r = runApp(['menu:Let me decide', 'ok', 'no', 'ok'])
      expect(r.status).toBe(0)
      expect(read(ANSWER_REL)).toBe('help=technical\n')
      expect(r.log).toContain('--defaultno')
    })

    it('a settings file with a damaged help line counts as not answered, and the saved answer is not used', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      put(ANSWER_REL, 'help=auto\n')
      for (const text of ['format=1\nhelp=maybe\n', 'format=1\nhelp=auto\nhelp=technical\n', 'format=1\nhelp=\n']) {
        put(SETTINGS_REL, text)
        const before = treeHash()
        const r = runApp(['cancel'])
        expect(r.log).toContain(QUESTION)
        expect(treeHash()).toBe(before)
      }
    })

    it('a damaged saved answer is not an answer', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      put(ANSWER_REL, 'help=yes please\n')
      const r = runApp(['cancel'])
      expect(r.log).toContain(QUESTION)
      expect(read(ANSWER_REL)).toBe('help=yes please\n')
    })

    it('a link where the settings file should be is not followed, and counts as not answered', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      put('elsewhere.conf', 'help=auto\n')
      rmSync(join(fs, SETTINGS_REL))
      symlinkSync(join(fs, 'elsewhere.conf'), join(fs, SETTINGS_REL))
      const r = runApp(['cancel'])
      expect(r.log).toContain(QUESTION)
    })

    it('a power cut half way through saving the answer leaves the old answer and no answer change', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      // What a cut leaves: a temporary file from the write, and no answer file yet.
      put(`${ANSWER_REL}.tmp`, 'help=au')
      const r = runApp(['cancel'])
      expect(r.log).toContain(QUESTION)
      expect(exists(ANSWER_REL)).toBe(false)
      // The next run asks again, and the answer then replaces the leftover copy.
      const again = runApp(['menu:Do it for me', 'no'])
      expect(again.log).toContain(QUESTION)
      expect(read(ANSWER_REL)).toBe('help=auto\n')
      expect(exists(`${ANSWER_REL}.tmp`)).toBe(false)
    })

    it('removal leaves no answer file behind', async () => {
      expect(await installHelper(drive())).toEqual({ status: 'done' })
      expect(runApp(['menu:Do it for me', 'yes']).status).toBe(0)
      expect(exists(ANSWER_REL)).toBe(true)
      expect(runApp(['menu:Remove', 'yes']).status).toBe(0)
      expect(exists(ANSWER_REL)).toBe(false)
      expect(exists(`${ANSWER_REL}.tmp`)).toBe(false)
      expect(exists(SETTINGS_REL)).toBe(false)
    })

    it('both ways install the same files', async () => {
      const install = async (how: 'auto' | 'technical') => {
        rmSync(join(fs, 'usr'), { recursive: true, force: true })
        rmSync(join(fs, 'roms', 'rk3326-studio'), { recursive: true, force: true })
        rmSync(join(fs, 'roms', 'tools', 'RK3326 Studio.sh'), { force: true })
        rmSync(join(fs, 'home', 'ark', '.emulationstation'), { recursive: true, force: true })
        expect(await installHelper(drive(), how)).toEqual({ status: 'done' })
        const r = how === 'auto' ? runApp(['yes']) : runApp(['ok', 'yes', 'ok'])
        expect(r.status).toBe(0)
        return names()
      }
      const auto = await install('auto')
      const technical = await install('technical')
      expect(auto.length).toBeGreaterThan(0)
      expect(auto).toEqual(technical)
    })

    it('Status says which way is chosen and where it came from; a computer answer is not changed here', async () => {
      await installed()
      const r = runApp(['menu:Status', 'ok', 'cancel'])
      expect(r.status).toBe(0)
      expect(r.log).toContain('How much it does: Let me decide')
      expect(r.log).toContain('(set on the computer)')
      expect(r.log).not.toContain('Change how much it does?')
    })

    it('Status offers a change for an answer made here; Not now changes nothing', async () => {
      await installed()
      put(SETTINGS_REL, 'format=1\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      put(ANSWER_REL, 'help=auto\n')
      const before = treeHash()
      const r = runApp(['menu:Status', 'ok', 'menu:Not now', 'cancel'])
      expect(r.status).toBe(0)
      expect(r.log).toContain('How much it does: Do it for me')
      expect(r.log).toContain('(chosen on this handheld)')
      expect(r.log).toContain('Change how much it does?')
      expect(read(ANSWER_REL)).toBe('help=auto\n')
      expect(treeHash()).toBe(before)
    })

    it('Status changes an answer made here to Let me decide, and says when it takes effect', async () => {
      await installed()
      put(SETTINGS_REL, 'format=1\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      put(ANSWER_REL, 'help=auto\n')
      const r = runApp(['menu:Status', 'ok', 'menu:Let me decide', 'ok', 'cancel'])
      expect(r.status).toBe(0)
      expect(read(ANSWER_REL)).toBe('help=technical\n')
      expect(r.log).toContain('takes effect at the next start')
    })

    it('the change-of-way menu selects the way already chosen, with one short reason line (40 to 45 characters)', async () => {
      await installed()
      // The answer made on this handheld (not on the computer), so the change menu is offered.
      put(SETTINGS_REL, 'format=1\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      put(ANSWER_REL, 'help=technical\n')
      const r = runApp(['menu:Status', 'ok', 'cancel', 'cancel'])
      const menu = r.log.split('\n').find((l) => l.includes('Change how much it does?'))!
      expect(menu).toBeDefined()
      expect(menu).toContain('--default-item\t2')
      // The reason sits under the question, on the next line of the log.
      const reason = 'The way you chose is already selected here.'
      expect(r.log).toContain(reason)
      expect(reason.length).toBeGreaterThanOrEqual(40)
      expect(reason.length).toBeLessThanOrEqual(45)
    })

    it('with no safe source the first entry is selected and there is no reason line', async () => {
      // No answer yet: the question comes first. Nothing was chosen, so no entry is marked as the likely one.
      await installed()
      put(SETTINGS_REL, 'format=1\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      rmSync(join(fs, ANSWER_REL), { force: true })
      const r = runApp(['cancel'])
      const question = r.log.split('\n').find((l) => l.includes('How much should the app do for you?'))!
      expect(question).toBeDefined()
      expect(question).not.toContain('--default-item')
      expect(r.log).not.toContain('The way you chose is already selected here.')
    })

    it('Do it for me lists the usual jobs first; Let me decide keeps the order it had', async () => {
      await installed()
      put(SETTINGS_REL, 'format=1\nhelp=auto\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      const auto = runApp(['cancel'])
      expect(auto.log.indexOf('Find a game')).toBeLessThan(auto.log.indexOf('Leaderboard'))
      expect(auto.log.indexOf('Bring back a save')).toBeLessThan(auto.log.indexOf('Leaderboard'))
      put(SETTINGS_REL, 'format=1\nhelp=technical\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      const technical = runApp(['cancel'])
      expect(technical.log.indexOf('Leaderboard')).toBeLessThan(technical.log.indexOf('Find a game'))
    })

    it('a card that cannot take a write gets one screen before anything else, and no install is tried', async () => {
      expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
      // The studio folder is a plain file: the app cannot write its files there.
      rmSync(join(fs, 'roms', 'rk3326-studio'), { recursive: true, force: true })
      put('roms/rk3326-studio', 'not a folder\n')
      const before = treeHash()
      const r = runApp(['ok'])
      expect(r.status).toBe(1)
      expect(r.log).toContain("This handheld can't write to its card right now. Games can't save either.")
      expect(r.log).toContain('Take the card to your computer and open RK3326 Studio.')
      expect(r.log).not.toContain('Install')
      expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(false)
      // The one change allowed is the note on the Linux side, which says why.
      expect(read('var/lib/rk3326-studio/install-problem.txt')).toContain('The card could not be written')
      rmSync(join(fs, 'var', 'lib', 'rk3326-studio'), { recursive: true, force: true })
      expect(treeHash()).toBe(before)
    })

    it('a failed install names the part that failed and never says installed', async () => {
      expect(await installHelper(drive(), 'technical')).toEqual({ status: 'done' })
      // The start-up script's place is taken by a folder: it cannot be replaced, so the first part fails.
      mkdirSync(join(fs, 'usr', 'local', 'bin', 'rk3326-studio-boot'), { recursive: true })
      const r = runApp(['ok', 'yes', 'ok'])
      expect(r.log).toContain('The start-up script could not be written.')
      expect(read('roms/rk3326-studio/helper.json')).toContain('"installed": false')
      expect(read('roms/rk3326-studio/helper.json')).not.toContain('"installed": true')
    })

    it('the answer is ignored by the start-up script, which still runs', async () => {
      await installed('volume=40\n')
      put(SETTINGS_REL, 'format=1\nhelp=auto\nvolume=40\nbackgrounds=every-start\nscreensaver=1\nrecordGames=1\n')
      expect(boot('before').status).toBe(0)
      expect(boot('after').status).toBe(0)
      expect(read(SETTINGS_REL)).toContain('help=auto')
    })
  })
})
