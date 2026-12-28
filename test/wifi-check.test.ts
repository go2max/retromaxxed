import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILD_EPOCH, handheldTable, readWifiCheck } from '../src/core/handheld'
import { parseWifiCheck, wifiView, type WifiCheckFile } from '../src/core/wifi-check'
import { wifiLines } from '../src/renderer/src/handheld/WifiBadge'
import bootSource from '../handheld/payload/boot.sh?raw'
import type { Drive } from '../src/core/types'

// Fake words only. The answer comes from the card: parsed as untrusted text, never trusted as it is.
const GOOD = 'format=1\nstate=built-in\ntime=2026-12-28T10:00:00Z\nmodel=Fake Handheld\n'

describe('reading the check file', () => {
  it('reads a sound file', () => {
    expect(parseWifiCheck(GOOD)).toEqual({ state: 'built-in', time: '2026-12-28T10:00:00Z', model: 'Fake Handheld' })
  })
  it('reads each of the four words, and nothing else', () => {
    for (const state of ['built-in', 'adapter', 'none', 'unknown']) {
      expect(parseWifiCheck(GOOD.replace('built-in', state))?.state).toBe(state)
    }
    expect(parseWifiCheck(GOOD.replace('built-in', 'yes'))).toBeNull()
  })
  it('refuses damaged input instead of guessing', () => {
    expect(parseWifiCheck('')).toBeNull()
    expect(parseWifiCheck(GOOD.replace('format=1', 'format=2'))).toBeNull()
    expect(parseWifiCheck(GOOD.replace('time=2026-12-28T10:00:00Z', 'time=2026-02-31T10:00:00Z'))).toBeNull()
    expect(parseWifiCheck(GOOD.replace('model=Fake Handheld', 'model=<script>'))).toBeNull()
    expect(parseWifiCheck(GOOD + 'extra=1\n')).toBeNull()
    expect(parseWifiCheck(GOOD + 'state=none\n')).toBeNull()
    expect(parseWifiCheck('x'.repeat(600))).toBeNull()
    expect(parseWifiCheck('no equals sign\n')).toBeNull()
  })
})

describe('what to show', () => {
  const file: WifiCheckFile = { state: 'none', time: '2026-12-28T10:00:00Z', model: 'Fake Handheld' }
  it('says not checked when there is no file, never "none"', () => {
    expect(wifiView(null, '2026-12-28T10:00:00Z')).toEqual({ kind: 'not-checked' })
    expect(wifiLines({ kind: 'not-checked' }).word).toBe('Not checked yet')
  })
  it('says couldn\u2019t read it for a damaged file, never "none"', () => {
    expect(wifiLines(wifiView('bad', null)).word).toBe("Couldn't read the check")
  })
  it('is certain when the check is from the last start', () => {
    const view = wifiView(file, '2026-12-28T10:00:00Z')
    expect(view).toMatchObject({ kind: 'answer', certain: true, staleReason: null })
  })
  it('is not certain, and says the day, when the check is older than the last start', () => {
    const view = wifiView(file, '2027-01-03T08:00:00Z')
    expect(view).toMatchObject({ certain: false, staleReason: 'older-than-start' })
    const text = wifiLines(view).lines.join(' ')
    expect(text).toContain('28 Dec 2026')
    expect(text).toContain('before this card')
  })
  it('is not certain when the card has no start time', () => {
    expect(wifiView(file, null)).toMatchObject({ certain: false, staleReason: 'no-start-time' })
  })
  it('gives each word its own sentence, and "couldn\u2019t tell" is not "none"', () => {
    expect(wifiLines(wifiView({ ...file, state: 'none' }, file.time)).word).toBe('No Wi-Fi')
    expect(wifiLines(wifiView({ ...file, state: 'unknown' }, file.time)).word).toBe("Couldn't tell")
    expect(wifiLines(wifiView({ ...file, state: 'built-in' }, file.time)).word).toBe('Wi-Fi ready')
    expect(wifiLines(wifiView({ ...file, state: 'adapter' }, file.time)).word).toBe('Wi-Fi ready (USB adapter)')
  })
})

const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

// The start script's probe, run against a fake root with fake /sys folders. Nothing real is read or changed.
function materialise(text: string): string {
  return text
    .split('@@ROMS_ROOT@@').join('/roms')
    .split('@@HELPER_VERSION@@').join('0.0.0')
    .split('@@BUILD_EPOCH@@').join(String(BUILD_EPOCH))
    .split('#@@HANDHELD_TABLE@@').join(handheldTable())
}

d('Wi-Fi probe in the start script', () => {
  let fs: string
  let script: string
  let whole: string
  beforeEach(() => {
    fs = mkdtempSync(join(tmpdir(), 'rk3326-wifi-probe-'))
    mkdirSync(join(fs, 'roms', 'rk3326-studio'), { recursive: true })
    // Everything before the stage runner: the functions and settings, without running a stage.
    const head = materialise(bootSource).split('\ncase "${1:-}" in')[0]!
    script = join(fs, 'probe.sh')
    writeFileSync(script, head + '\nWIFI_LOOKS=${LOOKS:-1}\nprobe_wifi\n')
    whole = join(fs, 'boot.sh')
    writeFileSync(whole, materialise(bootSource))
  })
  afterEach(() => rmSync(fs, { recursive: true, force: true }))

  function run(): string {
    const r = spawnSync('bash', [script], { env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs }, encoding: 'utf8', timeout: 20000 })
    expect(r.status).toBe(0)
    return readFileSync(join(fs, 'roms', 'rk3326-studio', 'wifi-check.txt'), 'utf8')
  }
  function net(name: string, device: string | null, wireless = true): void {
    const dir = join(fs, 'sys', 'class', 'net', name)
    mkdirSync(dir, { recursive: true })
    if (wireless) writeFileSync(join(dir, 'wireless'), '')
    if (device) {
      const real = join(fs, device)
      mkdirSync(real, { recursive: true })
      symlinkSync(real, join(dir, 'device'))
    }
  }

  it('says built in for a wireless device on the board', () => {
    net('wlan0', 'sys/devices/platform/fake-sdio.0')
    net('lo', null, false)
    expect(run()).toContain('state=built-in')
  })
  it('says adapter for a wireless device on a USB path', () => {
    net('wlan1', 'sys/devices/platform/fake-usb.host/usb1/1-1/1-1:1.0')
    expect(run()).toContain('state=adapter')
  })
  it('says none when the network devices are there and none are wireless', () => {
    net('eth0', 'sys/devices/platform/fake-eth', false)
    expect(run()).toContain('state=none')
  })
  it('says unknown when the device list cannot be read, never none', () => {
    expect(run()).toContain('state=unknown')
  })
  it('writes a file the desktop app reads back', () => {
    net('wlan0', 'sys/devices/platform/fake-sdio.0')
    const text = run()
    const file = parseWifiCheck(text)
    expect(file).toMatchObject({ state: 'built-in', model: '' })
    expect(Math.abs(Date.now() - Date.parse(file!.time))).toBeLessThan(60_000)
  })
  it('looks again before saying none: a driver that loads a moment later is found', async () => {
    net('eth0', 'sys/devices/platform/fake-eth', false)
    const done = new Promise<number | null>((resolve) => {
      spawn('bash', [script], { env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs, LOOKS: '6' }, stdio: 'ignore' }).on('exit', resolve)
    })
    await new Promise((resolve) => setTimeout(resolve, 700))
    net('wlan0', 'sys/devices/platform/fake-sdio.0')
    expect(await done).toBe(0)
    expect(readFileSync(join(fs, 'roms', 'rk3326-studio', 'wifi-check.txt'), 'utf8')).toContain('state=built-in')
  }, 20_000)
  it('runs in the stage after the menu is up, with no volume set, and never before it', () => {
    net('wlan0', 'sys/devices/platform/fake-sdio.0')
    writeFileSync(join(fs, 'roms', 'rk3326-studio', 'settings.conf'), 'format=1\nvolume=\n')
    const stage = (name: string) =>
      spawnSync('bash', [whole, name], { env: { ...process.env, RK3326_STUDIO_TEST_ROOT: fs }, encoding: 'utf8', timeout: 20_000 }).status
    const check = join(fs, 'roms', 'rk3326-studio', 'wifi-check.txt')
    expect(stage('before')).toBe(0)
    expect(existsSync(check)).toBe(false)
    expect(stage('after')).toBe(0)
    expect(readFileSync(check, 'utf8')).toContain('state=built-in')
  })
})

d('desktop reads the check beside the card', () => {
  let root: string
  const drive = (): Drive => ({
    id: 'card', name: 'Card', size: 16e9, bus: 'usb', removable: true, system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size: 15e9, mountPath: join(root, 'roms') }]
  })
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'rk3326-wifi-read-'))
    mkdirSync(join(root, 'roms', 'rk3326-studio'), { recursive: true })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('says not checked when the card has no check', async () => {
    expect(await readWifiCheck(drive())).toEqual({ kind: 'not-checked' })
  })
  it('is certain only when the check is from the last start', async () => {
    const studio = join(root, 'roms', 'rk3326-studio')
    writeFileSync(join(studio, 'wifi-check.txt'), GOOD)
    writeFileSync(join(studio, 'helper.json'), JSON.stringify({ format: 1, time: '2026-12-28T10:00:00Z' }))
    expect(await readWifiCheck(drive())).toMatchObject({ kind: 'answer', state: 'built-in', certain: true })
    writeFileSync(join(studio, 'helper.json'), JSON.stringify({ format: 1, time: '2027-01-05T10:00:00Z' }))
    expect(await readWifiCheck(drive())).toMatchObject({ kind: 'answer', certain: false })
  })
  it('reads a damaged file as unreadable, not as none', async () => {
    writeFileSync(join(root, 'roms', 'rk3326-studio', 'wifi-check.txt'), 'state=none\nbroken\n')
    expect(await readWifiCheck(drive())).toEqual({ kind: 'unreadable' })
  })
  it('does not follow a link', async () => {
    const studio = join(root, 'roms', 'rk3326-studio')
    writeFileSync(join(root, 'elsewhere.txt'), GOOD)
    symlinkSync(join(root, 'elsewhere.txt'), join(studio, 'wifi-check.txt'))
    expect((await readWifiCheck(drive())).kind).not.toBe('answer')
  })
})
