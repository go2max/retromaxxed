import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import factsScript from '../handheld/screens/55-facts.sh?raw'

// The collector is plain POSIX sh: it runs under bash, dash and BusyBox. Made-up /proc, /sys and /etc folders only.
const SHELLS: { name: string; cmd: string; args: string[] }[] = [
  { name: 'bash', cmd: 'bash', args: [] },
  { name: 'dash', cmd: 'dash', args: [] },
  { name: 'busybox sh', cmd: 'busybox', args: ['sh'] }
]
const available = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0
// The script only ever runs on the handheld's Linux. Windows has a bash too, but not these tools or paths.
const RUN_SHELLS = process.platform === 'win32' ? [] : SHELLS.filter((s) => available(s.cmd))

// Values that must never reach the file: a serial, MAC and IP addresses, Wi-Fi names and passwords, a host and user
// name, the whole kernel command line, and a home folder path.
const PRIVATE = [
  'SERIAL-7781-XQ',
  '02:4f:9a:11:c3:7e',
  '192.168.50.23',
  'HomeWifi-Kitchen',
  'wifipass-hunter2',
  'hostname-garage-pi',
  'ark@garage',
  '/home/ark/roms',
  'root=/dev/mmcblk1p2',
  'fe80::1:2:3'
]

let dir: string
let fs: string
let card: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'facts-'))
  fs = join(dir, 'root')
  card = join(dir, 'card')
  mkdirSync(card, { recursive: true })
  build(fs)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Writes a made-up handheld: kernel, controller, screen, system, SSH, and private values in files nobody should copy. */
function build(root: string) {
  const put = (rel: string, text: string | Buffer) => {
    const p = join(root, rel)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, text)
  }
  put('proc/sys/kernel/osrelease', '4.4.189\n')
  put('proc/version', `Linux version 4.4.189 (ark@garage) ${PRIVATE[6]} SMP\n`)
  put('proc/cmdline', `console=tty1 ${PRIVATE[8]} wifipass=${PRIVATE[4]} rootwait\n`)
  put('proc/cpuinfo', `Serial\t\t: ${PRIVATE[0]}\n`)
  put('proc/config.gz', gzipSync(configText()))
  put('proc/modules', 'dwc2 98304 0 - Live 0x0\nusb_f_rndis 20480 1 - Live 0x0\nsnd 1 0 - Live 0x0\n')
  put('proc/meminfo', 'MemTotal:         961020 kB\nMemAvailable:     524288 kB\n')
  put('proc/device-tree/usb@ff300000/dr_mode', 'otg\0')
  put('proc/device-tree/usb@ff350000/dr_mode', 'host\0')
  put('proc/device-tree/dsi@ff450000/panel@0/rotation', Buffer.from([0, 0, 0, 90]))
  put('proc/device-tree/model', `${PRIVATE[5]}\0`)
  put('sys/class/udc/ff300000.usb/state', 'not attached\n')
  put('sys/class/graphics/fb0/name', 'rockchip-drm\n')
  put('sys/class/graphics/fb0/virtual_size', '640,480\n')
  put('sys/class/graphics/fb0/bits_per_pixel', '32\n')
  put('sys/class/graphics/fb0/stride', '2560\n')
  put('dev/fb0', '')
  put('sys/class/drm/card0-DSI-1/status', 'connected\n')
  put('sys/class/drm/card0-DSI-1/modes', '640x480\n320x240\n')
  put('sys/class/net/wlan0/address', `${PRIVATE[1]}\n`)
  put('proc/uptime', '36000.52 1.00\n')
  put('sys/power/state', 'freeze mem\n')
  put('sys/power/mem_sleep', 's2idle [deep]\n')
  put('sys/class/power_supply/ac/type', 'Mains\n')
  put('sys/class/power_supply/battery/type', 'Battery\n')
  put('sys/class/power_supply/battery/capacity', '83\n')
  put('sys/class/power_supply/battery/status', 'Discharging\n')
  put('sys/class/power_supply/battery/voltage_now', '3912000\n')
  put('sys/class/power_supply/battery/serial_number', `${PRIVATE[0]}\n`)
  put('etc/os-release', 'NAME="ArkOS"\nVERSION_ID="4.0"\nVERSION="4.0 (Hadley)"\n')
  put('etc/hostname', `${PRIVATE[5]}\n`)
  put('etc/ssh/sshd_config', 'Port 22\nPasswordAuthentication no\nInclude /etc/ssh/sshd_config.d/*.conf\n')
  put('boot/boot.ini', 'odroidgoa-uboot-config\nsetenv bootargs "root=/dev/mmcblk1p2 ip=192.168.50.23"\nload mmc 1:1 ${loadaddr} Image\n')
}

function configText(): string {
  return [
    'CONFIG_LOCALVERSION="-ark-user@garage"',
    'CONFIG_USB_GADGET=y',
    'CONFIG_USB_OTG=y',
    'CONFIG_USB_DWC2=m',
    'CONFIG_USB_DWC2_DUAL_ROLE=y',
    '# CONFIG_USB_DWC2_HOST is not set',
    '# CONFIG_USB_DWC2_PERIPHERAL is not set',
    'CONFIG_CONFIGFS_FS=y',
    '# CONFIG_USB_CONFIGFS_MASS_STORAGE is not set',
    'CONFIG_USB_CONFIGFS_ECM=y',
    'CONFIG_USB_CONFIGFS_RNDIS=y',
    'CONFIG_USB_F_RNDIS=m',
    'CONFIG_USB_ETH=m',
    'CONFIG_USB_G_NCM=m'
  ].join('\n') + '\n'
}

/** Runs a shell function of the shipped file under one shell, with the made-up root and card. */
function run(shell: { cmd: string; args: string[] }, call: string, env: Record<string, string> = {}, path?: string) {
  const script = join(dir, `facts-${Math.random().toString(36).slice(2)}.sh`)
  writeFileSync(script, `screen_entry() { :; }\nui_textbox() { :; }\nui_msg() { :; }\n${factsScript}\nFS='${fs}'\nCARD='${card}'\nAPP_VERSION='0.3.0'\n${call}\n`)
  const out = spawnSync(shell.cmd, [...shell.args, script], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, ...env, ...(path ? { PATH: path } : {}) }
  })
  return { status: out.status, stdout: out.stdout ?? '', stderr: out.stderr ?? '' }
}

/** Every file under a folder with its content hash: used to show that looking changes nothing. */
function snapshot(root: string): string {
  const out: string[] = []
  const walk = (p: string) => {
    for (const name of readdirSync(p).sort()) {
      const full = join(p, name)
      const st = statSync(full)
      if (st.isDirectory()) {
        out.push(`d ${full.slice(root.length)}`)
        walk(full)
      } else out.push(`f ${full.slice(root.length)} ${st.size} ${createHash('sha256').update(readFileSync(full)).digest('hex')}`)
    }
  }
  walk(root)
  return out.join('\n')
}

describe.runIf(RUN_SHELLS.length > 0)('Facts for the project: the collector', () => {
  for (const shell of RUN_SHELLS) {
    describe(`under ${shell.name}`, () => {
      it('reads the made-up handheld and writes one file on the card', () => {
        const r = run(shell, 'facts_save 0.3.0')
        expect(r.status).toBe(0)
        const text = readFileSync(join(card, 'facts-for-project.txt'), 'utf8')
        expect(text).toContain('Kernel version: 4.4.189')
        expect(text).toContain('System name: ArkOS')
        expect(text).toContain('System version: 4.0')
        expect(text).toContain('  CONFIG_USB_GADGET: y')
        expect(text).toContain('  CONFIG_USB_DWC2: m')
        expect(text).toContain('  CONFIG_USB_DWC2_HOST: not set')
        expect(text).toContain('  CONFIG_USB_CONFIGFS_MASS_STORAGE: not set')
        expect(text).toContain('  CONFIG_USB_CONFIGFS_NCM: not found')
        expect(text).toContain('Device-mode controllers (/sys/class/udc): ff300000.usb')
        expect(text).toContain('  usb@ff300000: otg')
        expect(text).toContain('  usb@ff350000: host')
        expect(text).toContain('Gadget modules loaded: dwc2 usb_f_rndis')
        expect(text).toContain('boot.ini: found, 3 lines; first line is the U-Boot config marker: yes')
        expect(text).toContain('  virtual_size: 640,480')
        expect(text).toContain('  /dev/fb0: there')
        expect(text).toContain('  card0-DSI-1: connected; modes: 640x480 320x240')
        expect(text).toContain('device tree: dsi@ff450000/panel@0 turn 90 degrees')
        expect(text).toContain('  capacity: 83\n  status: Discharging\n  health: not found')
        expect(text).toContain('  voltage_now: 3912000')
        expect(text).toContain('  /sys/power/state: freeze mem')
        expect(text).toContain('  /sys/power/mem_sleep: s2idle [deep]')
        expect(text).toContain('  /sys/power/suspend_stats/success: not found')
        expect(text).toContain('Sleep and battery tests (newest last):\n  none yet')
        expect(text).toContain('Free memory (available): 512 MB')
        expect(text).toContain('sshd_config has an Include line: yes')
        expect(text).toContain('Lines left out to keep private things out: 0')
        // Nothing left behind: the temporary file is gone, and only the one file was written.
        expect(readdirSync(card)).toEqual(['facts-for-project.txt'])
      })

      it('never writes private values into the file', () => {
        run(shell, 'facts_save 0.3.0')
        const text = readFileSync(join(card, 'facts-for-project.txt'), 'utf8')
        for (const secret of PRIVATE) expect(text).not.toContain(secret)
        expect(text).not.toMatch(/user@|ark@/)
        expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/)
      })

      it('does not change anything it looks at', () => {
        const before = snapshot(fs)
        run(shell, 'facts_save 0.3.0')
        expect(snapshot(fs)).toBe(before)
      })

      it('says "not found" when the handheld has none of the files', () => {
        rmSync(fs, { recursive: true, force: true })
        mkdirSync(fs)
        const r = run(shell, 'facts_collect 0.3.0 | facts_filter')
        expect(r.status).toBe(0)
        expect(r.stdout).toContain('Kernel version: not found')
        expect(r.stdout).toContain('  file: not found')
        expect(r.stdout).toContain('  CONFIG_USB_GADGET: not found')
        expect(r.stdout).toContain('Device-mode controllers (/sys/class/udc): not found')
        expect(r.stdout).toContain('boot.ini: not found')
        expect(r.stdout).toContain('Frame buffer fb0 (/sys/class/graphics): not found')
        expect(r.stdout).toContain('sudo -n true:')
        expect(r.stdout).not.toMatch(/: (fine|ok|empty)$/m)
      })

      it('gives the time asleep since the start, and only the newest five sleep tests', () => {
        const stub = join(dir, 'py')
        mkdirSync(stub)
        writeFileSync(join(stub, 'python3'), '#!/bin/sh\necho 7200\n')
        chmodSync(join(stub, 'python3'), 0o755)
        writeFileSync(join(card, 'sleep-tests.txt'), [1, 2, 3, 4, 5, 6].map((n) => `2027-01-0${n}: 480 min, battery 83 to 80 percent\n`).join(''))
        const r = run(shell, 'facts_sleep | facts_filter', {}, `${stub}:${process.env.PATH ?? ''}`)
        expect(r.stdout).toContain('asleep since the last start: 480 of 600 minutes')
        expect(r.stdout).not.toContain('2027-01-01')
        expect(r.stdout).toContain('  2027-01-06: 480 min, battery 83 to 80 percent')
        expect(r.stdout).toContain('private things out: 0')
      })

      it('does not take a controller\'s battery for the handheld\'s', () => {
        writeFileSync(join(fs, 'sys/class/power_supply/battery/scope'), 'Device\n')
        expect(run(shell, 'facts_battery').stdout).toContain('  not found')
      })

      it('says "couldn\'t read" for a config that is there but is not readable data', () => {
        writeFileSync(join(fs, 'proc/config.gz'), 'this is not gzip')
        const r = run(shell, 'facts_config')
        expect(r.stdout).toContain('  file: couldn\'t read')
        expect(r.stdout).not.toContain('CONFIG_USB_GADGET')
      })

      it('gives the sudo answer without waiting for a password', () => {
        const stub = join(dir, 'bin')
        mkdirSync(stub)
        writeFileSync(join(stub, 'sudo'), '#!/bin/sh\nexit 1\n')
        chmodSync(join(stub, 'sudo'), 0o755)
        const r = run(shell, 'facts_sudo', {}, `${stub}:${process.env.PATH ?? ''}`)
        expect(r.stdout.trim()).toBe('sudo -n true: needs a password or is not allowed')
      })

      // The limit comes from the system's `timeout`, which every handheld system has and macOS doesn't.
      it.runIf(available('timeout'))('stops a read that hangs, and finishes in under 20 seconds', () => {
        const stub = join(dir, 'slow')
        mkdirSync(stub)
        writeFileSync(join(stub, 'sudo'), '#!/bin/sh\nsleep 30\n')
        chmodSync(join(stub, 'sudo'), 0o755)
        const started = Date.now()
        const r = run(shell, 'facts_collect 0.3.0 | facts_filter', {}, `${stub}:${process.env.PATH ?? ''}`)
        const took = Date.now() - started
        expect(r.status).toBe(0)
        expect(took).toBeLessThan(20000)
        expect(r.stdout).toContain('sudo -n true: did not answer in 2 seconds')
      }, 30000)

      it('shows the rest as "not checked" when the time is up', () => {
        const r = run(shell, 'FACTS_T0=$(( $(date +%s) - 100 )); facts_section facts_kernel')
        expect(r.stdout.trim()).toBe('facts_kernel: not checked (ran out of time)')
      })
    })
  }
})

describe.runIf(RUN_SHELLS.length > 0)('Facts for the project: the privacy filter', () => {
  const lines = [
    'Kernel version: 4.4.189',
    `Serial: ${PRIVATE[0]}`,
    `Wi-Fi name: ${PRIVATE[3]}`,
    `Wi-Fi password ${PRIVATE[4]}`,
    `Address ${PRIVATE[1]} on the bus`,
    `Reached ${PRIVATE[2]}`,
    `Host ${PRIVATE[5]}`,
    `Path ${PRIVATE[7]}`,
    `Command line ${PRIVATE[8]}`,
    `Link fe80::1:2:3 up`,
    'Time 10:22:33 seen',
    'Long number 0123456789abcdef',
    'Name with \u00e9 accent',
    'x'.repeat(201),
    'Device-mode controllers (/sys/class/udc): ff300000.usb',
    'usb@ff300000: otg',
    'Free memory (available): 512 MB',
    'sudo -n true: works'
  ]

  for (const shell of RUN_SHELLS) {
    it(`under ${shell.name} keeps plain facts and leaves out the private ones`, () => {
      const input = lines.join('\n') + '\n'
      writeFileSync(join(dir, 'in.txt'), input)
      const r = run(shell, `facts_filter < '${join(dir, 'in.txt')}'`)
      expect(r.status).toBe(0)
      const kept = r.stdout.split('\n').filter((l) => l !== '')
      expect(kept).toEqual([
        'Kernel version: 4.4.189',
        'Device-mode controllers (/sys/class/udc): ff300000.usb',
        'usb@ff300000: otg',
        'Free memory (available): 512 MB',
        'sudo -n true: works',
        'Lines left out to keep private things out: 13'
      ])
    })
  }

  it('prints plain text, no escape codes', () => {
    const r = run(RUN_SHELLS[0] ?? SHELLS[0]!, `printf 'a\\n' | facts_filter`)
    expect(r.stdout).not.toMatch(/\x1b/)
  })
})

describe('the patterns of the privacy filter', () => {
  it('uses no {n} counts, which older mawk takes as plain text without a word', () => {
    const screen = readFileSync(join(__dirname, '../handheld/screens/55-facts.sh'), 'utf8')
    const filter = screen.slice(screen.indexOf('facts_filter() {'), screen.indexOf('facts_save() {'))
    expect(filter.length).toBeGreaterThan(300)
    const code = filter.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
    expect(code).not.toMatch(/\{\d+(,\d*)?\}/)
  })
})

describe.runIf(RUN_SHELLS.length > 0)('Facts for the project: the screen and the card file', () => {
  it('the screen is a plain entry in the Tools menu, under its own name', () => {
    expect(factsScript).toContain('screen_entry "Facts for the project" screen_facts')
    expect(factsScript).not.toMatch(/\b(modprobe|insmod|rmmod|wget|curl|nc |ssh )/)
    // Only code lines may mention sudo, and each one only asks ("sudo -n true") or checks that it exists.
    const code = factsScript.split('\n').filter((l) => !l.trim().startsWith('#'))
    for (const l of code.filter((x) => /\bsudo\b/.test(x))) expect(l).toMatch(/sudo -n true|command -v sudo|no sudo/)
  })

  it('a failed write says so and leaves no temporary file', () => {
    chmodSync(card, 0o555)
    const r = run(SHELLS[0]!, 'facts_save 0.3.0 || echo failed')
    chmodSync(card, 0o755)
    // Running as root can still write to a read-only folder: then the file is simply written, which is fine too.
    if (r.stdout.includes('failed')) {
      expect(readdirSync(card)).toEqual([])
    } else {
      expect(existsSync(join(card, 'facts-for-project.txt'))).toBe(true)
    }
  })
})
