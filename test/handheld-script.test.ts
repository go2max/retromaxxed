import { createHash } from 'node:crypto'
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildHelper, installHelper, requestRemoval, saveSettings, readHandheld } from '../src/core/handheld'
import type { Drive } from '../src/core/types'

// The shell scripts run with bash against a fake root. Skipped on Windows, where bash is not the handheld's shell.
const unix = process.platform !== 'win32'
const d = unix ? describe : describe.skip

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

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    RK3326_STUDIO_TEST_ROOT: fs,
    FAKE_LOG: log,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: join(fs, 'home', 'ark'),
    ...extra
  }
}

function run(file: string, args: string[], extra: Record<string, string> = {}) {
  return spawnSync('bash', [file, ...args], { env: env(extra), encoding: 'utf8', timeout: 20000 })
}

function helperPath(): string {
  return join(fs, 'roms', 'tools', 'RK3326 Studio Helper.sh')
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
  const outcome = await installHelper(drive())
  expect(outcome).toEqual({ status: 'done' })
  put('roms/rk3326-studio/settings.conf', `# RK3326 Studio settings.\nformat=1\n${settings}`)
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
    rmSync(base, { recursive: true, force: true })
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
    put('roms/rk3326-studio/settings.conf', 'format=1\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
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
    put('roms/rk3326-studio/settings.conf', 'format=1\nvolume=\nbackgrounds=off\nscreensaver=0\nrecordGames=0\n')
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
    expect(exists('roms/tools/RK3326 Studio Helper.sh')).toBe(false)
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
    expect(await installHelper(drive())).toEqual({ status: 'done' })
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
    expect(exists('roms/tools/RK3326 Studio Helper.sh')).toBe(true)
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
    const started = Date.now()
    expect(boot('before').status).toBe(0)
    // The after stage waits 2 seconds on purpose, like dArkOSen's; only the before stage must be quick.
    expect(Date.now() - started).toBeLessThan(2000)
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
    expect(exists('roms/tools/RK3326 Studio Helper.sh')).toBe(true)
    expect(run(helperPath(), []).status).toBe(0)
    expect(treeHash()).toBe(before)
  })

  it('a card with a tools helper that is not ours is not overwritten', async () => {
    writeFileSync(helperPath(), '#!/bin/bash\necho mine\n')
    const outcome = await installHelper(drive())
    expect(outcome.status).toBe('failed')
    expect(read('roms/tools/RK3326 Studio Helper.sh')).toContain('echo mine')
  })

  it('finds the games folder when the tools folder is reached by another path, as a Tools-menu bind mount does', async () => {
    await installed()
    // A symlink stands in for the bind mount: /opt/system/Tools is the same folder as /roms/tools.
    mkdirSync(join(fs, 'opt', 'system'), { recursive: true })
    symlinkSync(join(fs, 'roms', 'tools'), join(fs, 'opt', 'system', 'Tools'))
    const r = run(join(fs, 'opt', 'system', 'Tools', 'RK3326 Studio Helper.sh'), [])
    expect(r.status).toBe(0)
    expect(r.stdout + r.stderr).not.toContain('must be run from')
    expect(exists('usr/local/bin/rk3326-studio-boot')).toBe(true)
    // Its tools find the card the same way.
    put('roms/rk3326-studio/plays.jsonl', '{"v":1,"game":"snes/A.sfc","t":null,"s":30}\n')
    const board = spawnSync('bash', [join(fs, 'opt', 'system', 'Tools', 'RK3326 Studio Leaderboard.sh')], { env: env(), input: '1\n4\n', encoding: 'utf8' })
    expect(board.stdout + board.stderr).toContain('snes/A.sfc')
  })

  it('refuses to run from a tools folder that is not on the games card', async () => {
    mkdirSync(join(fs, 'elsewhere', 'tools'), { recursive: true })
    writeFileSync(join(fs, 'elsewhere', 'tools', 'RK3326 Studio Helper.sh'), buildHelper())
    const r = run(join(fs, 'elsewhere', 'tools', 'RK3326 Studio Helper.sh'), [])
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
    for (const rel of ['usr/local/bin/rk3326-studio-boot', 'home/ark/.emulationstation/scripts/game-start/rk3326-studio.sh', 'home/ark/.emulationstation/scripts/game-end/rk3326-studio.sh', 'roms/tools/RK3326 Studio Leaderboard.sh', 'roms/tools/RK3326 Studio Clean Up Last Played.sh']) {
      expect(read(rel)).toContain(`# Version: ${HELPER_VERSION}\n`)
    }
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
