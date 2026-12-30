import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import screenSource from '../handheld/screens/47-computer-internet.sh?raw'

// "Use the computer's internet" (issue #334). The shell code runs against a fake root (FS) with fake sysfs, configfs and
// fake programs (ip, ping, modprobe, rmmod, modinfo, udhcpc, dhclient, kill, rmdir, sleep) on a PATH of its own. Nothing
// on this machine is changed. The fake sleep plays the kernel: once the gadget is bound it creates usb0 and sets the
// carrier. The fake rmdir removes configfs folders as the kernel does (their attribute files go with them).

const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

// The real programs, looked up on this machine. The fakes call them by these paths.
const realPath = (name: string): string => spawnSync('which', [name], { encoding: 'utf8' }).stdout.trim()
const REAL = { kill: realPath('kill'), mkdir: realPath('mkdir'), rmdir: realPath('rmdir'), sleep: realPath('sleep') }

const GADGET = 'rk3326studio'
const UDC = 'fake.udc'
const SHELLS = [
  { name: 'bash', cmd: [realPath('bash')] },
  { name: 'dash', cmd: [realPath('dash')] },
  { name: 'busybox sh', cmd: [realPath('busybox'), 'sh'] }
]

let root: string
let bin: string
let log: string
let driverPath: string
let answers: string
let shell: string[] = [realPath('bash')]

// The tools the screen may call, found on this machine. Only these are on the test PATH, so a missing program stays missing.
const TOOLS = ['cat', 'chmod', 'cut', 'env', 'head', 'grep', 'ln', 'sed', 'test', 'true', 'touch', 'sh', 'timeout', 'dirname', 'basename', 'tr']

const FAKE_IP = `#!/bin/sh
echo "ip $*" >> "$LOG"
if [ -n "$FAKE_IP_FAIL" ]; then case "$*" in *"$FAKE_IP_FAIL"*) exit 1 ;; esac; fi
case "$*" in "route show default") printf '%s\\n' "$FAKE_DEFAULT" ;; esac
exit 0
`
const FAKE_PING = `#!/bin/sh
last=""; for a; do last="$a"; done
echo "ping $*" >> "$LOG"
for ok in $FAKE_PING_OK; do [ "$ok" = "$last" ] && exit 0; done
exit 1
`
const FAKE_MODPROBE = `#!/bin/sh
echo "modprobe $*" >> "$LOG"
[ "$FAKE_MODPROBE_FAIL" = "$1" ] && exit 1
mkdir -p "$FS/sys/module/$1"
exit 0
`
const FAKE_RMMOD = `#!/bin/sh
echo "rmmod $*" >> "$LOG"
rm -rf "$FS/sys/module/$1"
exit 0
`
const FAKE_MODINFO = `#!/bin/sh
[ "$FAKE_MODINFO" = 1 ] && exit 0
exit 1
`
// The lease script the start writes is run by the client with the lease values in its environment.
const FAKE_UDHCPC = `#!/bin/sh
echo "udhcpc $*" >> "$LOG"
script=""; while [ $# -gt 0 ]; do case "$1" in -s) script="$2"; shift ;; esac; shift; done
[ "$FAKE_DHCP" = none ] && exit 1
ip="\${FAKE_LEASE_IP:-192.168.7.20}" subnet="\${FAKE_LEASE_MASK:-255.255.255.0}" router="\${FAKE_LEASE_ROUTER-192.168.7.1}"
export ip subnet router
"$script" bound
exit 0
`
const FAKE_DHCLIENT = `#!/bin/sh
echo "dhclient $*" >> "$LOG"
script=""; pidf=""
while [ $# -gt 0 ]; do case "$1" in -sf) script="$2"; shift ;; -pf) pidf="$2"; shift ;; esac; shift; done
[ "$FAKE_DHCP" = none ] && exit 1
${REAL.sleep} 300 &
echo $! > "$pidf"
reason=BOUND new_ip_address="\${FAKE_LEASE_IP:-192.168.7.20}" new_subnet_mask="\${FAKE_LEASE_MASK:-255.255.255.0}" new_routers="\${FAKE_LEASE_ROUTER-192.168.7.1}"
export reason new_ip_address new_subnet_mask new_routers
"$script" BOUND
exit 0
`
// Plays the kernel: once the port is bound, the network device appears; its carrier is FAKE_CARRIER.
const FAKE_SLEEP = `#!/bin/sh
if [ -s "$FS/sys/kernel/config/usb_gadget/$GADGET/UDC" ]; then
  mkdir -p "$FS/sys/class/net/usb0"
  [ -f "$FS/sys/class/net/usb0/carrier" ] || printf '%s\\n' "\${FAKE_CARRIER:-1}" > "$FS/sys/class/net/usb0/carrier"
fi
exit 0
`
// configfs makes the default groups of a gadget itself (strings, configs, functions); the fake does the same.
const FAKE_MKDIR = `#!/bin/sh
${REAL.mkdir} "$@" || exit 1
for a; do
  case "$a" in
    */usb_gadget/*)
      rest="${'$'}{a#*/usb_gadget/}"
      case "$rest" in
        */*) ;;
        *) echo "mkdir $a" >> "$LOG"; ${REAL.mkdir} -p "$a/strings" "$a/functions" "$a/configs" ;;
      esac
      case "$rest" in
        */configs/*) case "$rest" in */configs/*/*) ;; *) ${REAL.mkdir} -p "$a/strings" ;; esac ;;
      esac ;;
  esac
done
exit 0
`
const FAKE_RMDIR = `#!/bin/sh
for a; do
  case "$a" in
    *usb_gadget*) echo "rmdir $a" >> "$LOG"; rm -rf -- "$a" ;;
    *) echo "rmdir $a" >> "$LOG"; ${REAL.rmdir} "$a" ;;
  esac
done
exit 0
`
const FAKE_KILL = `#!/bin/sh
echo "kill $*" >> "$LOG"
exec ${REAL.kill} "$@"
`

function fake(name: string, body: string): void {
  writeFileSync(join(bin, name), body)
  chmodSync(join(bin, name), 0o755)
}

function tool(name: string): void {
  const path = ['/usr/bin', '/bin'].map((p) => join(p, name)).find((p) => existsSync(p))
  if (path) symlinkSync(path, join(bin, name))
}

function gadgetDir(): string {
  return join(root, 'sys/kernel/config/usb_gadget', GADGET)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'usb-net-'))
  bin = join(root, 'bin')
  mkdirSync(bin)
  log = join(root, 'log.txt')
  answers = join(root, 'answers.txt')
  driverPath = join(root, 'driver.sh')
  writeFileSync(log, '')
  mkdirSync(join(root, 'sys/class/udc', UDC), { recursive: true })
  mkdirSync(join(root, 'sys/class/net'), { recursive: true })
  mkdirSync(join(root, 'sys/kernel/config/usb_gadget'), { recursive: true })
  for (const m of ['libcomposite', 'usb_f_ecm', 'usb_f_rndis']) mkdirSync(join(root, 'sys/module', m), { recursive: true })
  mkdirSync(join(root, 'run'))
  for (const t of TOOLS) tool(t)
  symlinkSync(existsSync('/usr/bin/rm') ? '/usr/bin/rm' : '/bin/rm', join(bin, 'rm'))
  fake('ip', FAKE_IP)
  fake('ping', FAKE_PING)
  fake('getent', '#!/bin/sh\n[ -z "$FAKE_NO_NAMES" ] || exit 2\necho 192.0.2.7 github.com\n')
  fake('modprobe', FAKE_MODPROBE)
  fake('rmmod', FAKE_RMMOD)
  fake('modinfo', FAKE_MODINFO)
  fake('udhcpc', FAKE_UDHCPC)
  fake('sleep', FAKE_SLEEP)
  fake('rmdir', FAKE_RMDIR)
  fake('mkdir', FAKE_MKDIR)
  fake('kill', FAKE_KILL)
  // The screen's own functions, with the dialog stubs. The driver runs one step and prints what the screen would show.
  writeFileSync(
    driverPath,
    `screen_entry() { :; }
ui_msg() { printf 'MSG: %s\\n' "$1"; }
ui_textbox() { printf 'BOX: %s\\n' "$1"; cat -- "$2"; }
as_root() { env "$@"; }
# BusyBox sh has sleep as a builtin, so PATH would not reach the fake. A function is looked up first in every shell.
sleep() { "$SIM_SLEEP" "$@"; }
# Some BusyBox builds take their own commands before the ones on the PATH, also below "timeout". Here the fakes count.
use_fake() { if [ -x "${bin}/$1" ]; then eval "$1() { '${bin}/$1' \\"\\$@\\"; }"; fi; }
if [ -n "$SIM_BUSYBOX" ]; then
  for c in ip ping modprobe rmmod modinfo mkdir rmdir rm kill udhcpc getent nmcli; do use_fake "$c"; done
  timeout() { shift; "$@"; }
  as_root() { "$@"; }
fi
ui_yesno() { a=$(head -n 1 "$ANSWERS"); sed -i 1d "$ANSWERS"; [ "$a" = yes ]; }
ui_menu() {
  while :; do
    a=$(head -n 1 "$ANSWERS"); sed -i 1d "$ANSWERS"
    case "$a" in run:*) sh -c "\${a#run:}" ;; *) break ;; esac
  done
  # An answer list that has run out reads as B, so a screen never loops for ever in a test.
  [ -z "$a" ] && return 1
  [ "$a" = B ] && return 1
  printf '%s' "$a"
}
. "$SCREEN"
case "$1" in
  check) uin_check "$2"; printf 'MISSING<%s>\\n' "$USB_NET_MISSING" ;;
  start) uin_start "$2"; echo "RC=$?"; printf 'WHY=%s\\n' "$USB_NET_WHY" ;;
  recheck) uin_recheck; echo "RC=$?"; printf 'WHY=%s\\n' "$USB_NET_WHY" ;;
  stop) uin_stop; echo "STOP=$?"; printf 'WHY=%s\\n' "$USB_NET_STOP_WHY" ;;
  screen) screen_use_computer_internet ;;
esac
`
  )
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

/** Runs one step of the screen code in a shell, with the given fake settings. Returns the printed lines. */
function run(step: string[], env: Record<string, string> = {}, sh = shell): string[] {
  const full = {
    PATH: bin,
    FS: root,
    LOG: log,
    SIM_SLEEP: join(bin, 'sleep'),
    SIM_BUSYBOX: (sh[0] ?? '').endsWith('busybox') ? '1' : '',
    ANSWERS: answers,
    SCREEN: join(root, 'screen.sh'),
    GADGET,
    RK3326_STUDIO_TEST_USB_WAIT: '1',
    FAKE_PING_OK: '1.1.1.1',
    FAKE_CARRIER: '1',
    FAKE_DHCP: 'ok',
    FAKE_DEFAULT: '',
    ...env
  }
  writeFileSync(join(root, 'screen.sh'), screenSource)
  const out = spawnSync(sh[0] ?? realPath('bash'), [...sh.slice(1), driverPath, ...step], { env: full, encoding: 'utf8', timeout: 60000 })
  if (out.status !== 0 && out.stdout === '') throw new Error(`${out.stderr}`)
  return out.stdout.split('\n').filter((l) => l !== '')
}

const logLines = (): string[] => readFileSync(log, 'utf8').split('\n').filter((l) => l !== '')
const gadgetGone = (): boolean => !existsSync(gadgetDir())
/** The kernel takes usb0 away when the port is unbound. The test does the same before a new start. */
const kernelDropsUsb0 = (): void => rmSync(join(root, 'sys/class/net/usb0'), { recursive: true, force: true })

d('use the computer\'s internet: check', () => {
  it('finds nothing missing when everything is there', () => {
    expect(run(['check', 'ecm'])).toEqual(['MISSING<>'])
  })

  it('names the port when no device controller is there', () => {
    rmSync(join(root, 'sys/class/udc', UDC), { recursive: true })
    const out = run(['check', 'ecm']).join('\n')
    expect(out).toContain('not in device mode')
    expect(out).toContain('does not change the port')
  })

  it('lists every missing part at once, not only the first', () => {
    rmSync(join(root, 'sys/class/udc', UDC), { recursive: true })
    rmSync(join(root, 'sys/module/libcomposite'), { recursive: true })
    rmSync(join(root, 'sys/kernel/config/usb_gadget'), { recursive: true })
    rmSync(join(bin, 'udhcpc'))
    const out = run(['check', 'ecm']).join('\n')
    expect(out).toContain('device mode')
    expect(out).toContain('libcomposite')
    expect(out).toContain('gadget settings (configfs)')
    expect(out).toContain('No DHCP program is installed')
  })

  it('names a missing network function module for the chosen computer', () => {
    rmSync(join(root, 'sys/module/usb_f_rndis'), { recursive: true })
    expect(run(['check', 'ecm']).join('\n')).not.toContain('usb_f_ecm')
    expect(run(['check', 'rndis']).join('\n')).toContain('usb_f_rndis is not there')
  })

  it('accepts a module that is not loaded yet but can be loaded', () => {
    rmSync(join(root, 'sys/module/usb_f_ecm'), { recursive: true })
    expect(run(['check', 'ecm'], { FAKE_MODINFO: '1' })).toEqual(['MISSING<>'])
    expect(run(['check', 'ecm'])).toEqual(expect.arrayContaining([expect.stringContaining('usb_f_ecm is not there')]))
  })

  it('without NetworkManager and without a DHCP program, says so and changes nothing', () => {
    rmSync(join(bin, 'udhcpc'), { force: true })
    expect(run(['check', 'ecm']).join('\n')).toContain('No DHCP program is installed (udhcpc or dhclient), and NetworkManager is not running.')
    expect(existsSync(join(root, 'run/rk3326-studio-usb-net'))).toBe(false)
    expect(logLines()).toEqual([])
  })
})

d('use the computer\'s internet: start, check again, stop', () => {
  it('connects through an ECM function when there is no Wi-Fi, and shows the test address answered', () => {
    const out = run(['start', 'ecm'])
    expect(out[0]).toBe('RC=0')
    expect(out[1]).toMatch(/^WHY=Connected\. An address on the internet answered through the computer\. The handheld uses this connection\./)
    const fn = join(gadgetDir(), 'functions/ecm.usb0')
    expect(readFileSync(join(fn, 'dev_addr'), 'utf8').trim()).toBe('02:4b:33:00:00:01')
    expect(readFileSync(join(fn, 'host_addr'), 'utf8').trim()).toBe('02:4b:33:00:00:02')
    expect(readFileSync(join(gadgetDir(), 'UDC'), 'utf8').trim()).toBe(UDC)
    expect(existsSync(join(gadgetDir(), 'configs/c.1/ecm.usb0'))).toBe(true)
    const lines = logLines()
    expect(lines).toContain('ip addr add 192.168.7.20/24 dev usb0')
    expect(lines).toContain('ip route add default via 192.168.7.1 dev usb0')
    expect(lines).toContain('ip route add 1.1.1.1/32 via 192.168.7.1 dev usb0')
    expect(lines).toContain('ping -c 1 -W 5 1.1.1.1')
    expect(lines).toContain('ip route del 1.1.1.1/32 dev usb0')
    expect(lines.some((l) => /wlan|ip link set dev wlan/.test(l))).toBe(false)
  })

  it('uses the RNDIS function for Windows', () => {
    expect(run(['start', 'rndis'])[0]).toBe('RC=0')
    expect(existsSync(join(gadgetDir(), 'functions/rndis.usb0'))).toBe(true)
    expect(existsSync(join(gadgetDir(), 'functions/ecm.usb0'))).toBe(false)
  })

  it('leaves Wi-Fi\'s default route alone when there is one', () => {
    const out = run(['start', 'ecm'], { FAKE_DEFAULT: 'default via 10.0.0.1 dev wlan0' })
    expect(out[1]).toContain('Wi-Fi keeps its own route.')
    const lines = logLines()
    expect(lines.some((l) => l.includes('route add default'))).toBe(false)
    expect(lines.some((l) => l.includes('route del default'))).toBe(false)
    expect(lines).toContain('ping -c 1 -W 5 1.1.1.1')
  })

  it('tries the second test address when the first one does not answer', () => {
    const out = run(['start', 'ecm'], { FAKE_PING_OK: '8.8.8.8' })
    expect(out[0]).toBe('RC=0')
    expect(logLines()).toEqual(expect.arrayContaining(['ping -c 1 -W 5 1.1.1.1', 'ping -c 1 -W 5 8.8.8.8']))
  })

  it('says it did not answer, and takes everything back, when no test address answers', () => {
    const out = run(['start', 'ecm'], { FAKE_PING_OK: '' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('The internet did not answer through the computer. Tried 1.1.1.1 8.8.8.8.')
    expect(out[1]).toContain('Everything started so far was taken back.')
    expect(gadgetGone()).toBe(true)
    const lines = logLines()
    expect(lines).toContain('ip route del default via 192.168.7.1 dev usb0')
    expect(lines).toContain('ip addr del 192.168.7.20/24 dev usb0')
    expect(existsSync(join(root, 'run/rk3326-studio-usb-net/state'))).toBe(false)
  })

  it('says the cable was not answered, and takes everything back, when no carrier comes up', () => {
    const out = run(['start', 'ecm'], { FAKE_CARRIER: '0' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('The computer did not answer over the cable.')
    expect(gadgetGone()).toBe(true)
  })

  it('says no address came by DHCP, and changes nothing else, when the client gets none', () => {
    const out = run(['start', 'ecm'], { FAKE_DHCP: 'none' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('gave no address by DHCP in time')
    expect(gadgetGone()).toBe(true)
    expect(logLines().some((l) => l.startsWith('ip addr'))).toBe(false)
  })

  it('refuses an address or mask that cannot be used', () => {
    expect(run(['start', 'ecm'], { FAKE_LEASE_IP: '999.1.1.1' })[1]).toContain('an address that cannot be used')
    kernelDropsUsb0()
    expect(run(['start', 'ecm'], { FAKE_LEASE_MASK: '255.0.255.0' })[1]).toContain('no usable mask')
    kernelDropsUsb0()
    expect(run(['start', 'ecm'], { FAKE_LEASE_ROUTER: '' })[1]).toContain('no router address')
    expect(gadgetGone()).toBe(true)
  })

  it('takes everything back when the default route cannot be added', () => {
    const out = run(['start', 'ecm'], { FAKE_IP_FAIL: 'route add default' })
    expect(out[1]).toContain('The default route could not be set.')
    expect(out[1]).toContain('Everything started so far was taken back.')
    expect(gadgetGone()).toBe(true)
    expect(logLines()).toContain('ip route del default via 192.168.7.1 dev usb0')
  })

  it('stops with the failed step when a module will not load, before any gadget is made', () => {
    rmSync(join(root, 'sys/module/usb_f_ecm'), { recursive: true })
    const out = run(['start', 'ecm'], { FAKE_MODINFO: '1', FAKE_MODPROBE_FAIL: 'usb_f_ecm' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('The kernel module usb_f_ecm would not load.')
    expect(existsSync(gadgetDir())).toBe(false)
  })

  it('loads the modules it needs, and unloads them at Stop', () => {
    rmSync(join(root, 'sys/module/libcomposite'), { recursive: true })
    rmSync(join(root, 'sys/module/usb_f_ecm'), { recursive: true })
    expect(run(['start', 'ecm'], { FAKE_MODINFO: '1' })[0]).toBe('RC=0')
    expect(run(['stop'])).toEqual(['STOP=0', 'WHY=Stopped. Everything was taken back.'])
    const lines = logLines()
    const at = (s: string): number => lines.findIndex((l) => l === s)
    expect(at('modprobe libcomposite')).toBeGreaterThanOrEqual(0)
    expect(at('rmmod usb_f_ecm')).toBeGreaterThan(at(`rmdir ${gadgetDir()}`))
    expect(at('rmmod libcomposite')).toBeGreaterThan(at('rmmod usb_f_ecm'))
  })

  it('takes Stop in the right order: route, address, gadget, then modules', () => {
    run(['start', 'ecm'])
    expect(run(['stop'])[0]).toBe('STOP=0')
    const lines = logLines()
    const idx = (pred: (l: string) => boolean): number => lines.findIndex(pred)
    const route = idx((l) => l === 'ip route del default via 192.168.7.1 dev usb0')
    const addr = idx((l) => l === 'ip addr del 192.168.7.20/24 dev usb0')
    const gadgetRm = idx((l) => l === `rmdir ${gadgetDir()}`)
    expect(route).toBeGreaterThanOrEqual(0)
    expect(route).toBeLessThan(addr)
    expect(addr).toBeLessThan(gadgetRm)
    expect(gadgetGone()).toBe(true)
    expect(existsSync(join(root, 'run/rk3326-studio-usb-net'))).toBe(false)
  })

  it('shows Connected again after a second start, once the kernel has dropped usb0', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    run(['stop'])
    kernelDropsUsb0()
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    expect(run(['stop'])[0]).toBe('STOP=0')
    expect(gadgetGone()).toBe(true)
  })

  it('takes back a leftover from an earlier start before it starts again', () => {
    const run0 = join(root, 'run/rk3326-studio-usb-net')
    mkdirSync(run0, { recursive: true })
    writeFileSync(join(run0, 'state'), 'gadget\nfunction ecm.usb0\nbound\nup\ndefaultroute 192.168.7.9\n')
    mkdirSync(join(gadgetDir(), 'functions/ecm.usb0'), { recursive: true })
    mkdirSync(join(gadgetDir(), 'configs/c.1/strings/0x409'), { recursive: true })
    mkdirSync(join(gadgetDir(), 'strings/0x409'), { recursive: true })
    writeFileSync(join(gadgetDir(), 'UDC'), `${UDC}\n`)
    const out = run(['start', 'ecm'])
    expect(logLines()).toContain('ip route del default via 192.168.7.9 dev usb0')
    expect(out[0]).toBe('RC=0')
    expect(out[1]).toContain('Connected.')
  })

  it('refuses to start over another USB network device, and changes nothing', () => {
    mkdirSync(join(root, 'sys/class/net/usb0'), { recursive: true })
    const out = run(['start', 'ecm'])
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('Another USB network device is already there (usb0).')
    expect(gadgetGone()).toBe(true)
  })

  it('says the cable came out at Check again, and takes everything back', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    writeFileSync(join(root, 'sys/class/net/usb0/carrier'), '0\n')
    const out = run(['recheck'])
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('The cable came out, or the computer stopped answering.')
    expect(gadgetGone()).toBe(true)
  })

  it('keeps the connection at Check again when the internet still answers', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    expect(run(['recheck'])[0]).toBe('RC=0')
    expect(gadgetGone()).toBe(false)
    run(['stop'])
    expect(gadgetGone()).toBe(true)
  })

  it('reports a Stop that could not take a part back, and keeps the record for the next start', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    // A gadget folder that holds something the kernel would not let go: the fake rmdir refuses it.
    writeFileSync(join(bin, 'rmdir'), '#!/bin/sh\nfor a; do case "$a" in *usb_gadget/rk3326studio) exit 1 ;; *) /bin/rmdir "$a" ;; esac; done\nexit 0\n')
    chmodSync(join(bin, 'rmdir'), 0o755)
    const out = run(['stop'])
    expect(out[0]).toBe('STOP=1')
    expect(out[1]).toContain('Some parts could not be taken back')
    expect(existsSync(join(root, 'run/rk3326-studio-usb-net/state'))).toBe(true)
  })

  it('uses dhclient when udhcpc is not there, and kills the client at Stop', () => {
    rmSync(join(bin, 'udhcpc'))
    fake('dhclient', FAKE_DHCLIENT)
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    expect(logLines().some((l) => l.startsWith('dhclient -1 -sf'))).toBe(true)
    run(['stop'])
    expect(logLines().some((l) => /^kill \d+$/.test(l))).toBe(true)
  })

  it('writes a lease script that sets no route and no DNS', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    const script = readFileSync(join(root, 'run/rk3326-studio-usb-net/lease.sh'), 'utf8')
    expect(script).not.toMatch(/\broute\b|resolv\.conf|nameserver/)
    expect(script).toContain(join(root, 'run/rk3326-studio-usb-net/lease'))
    run(['stop'])
  })
})

// A fake nmcli. Its state is in files under FS/nm: the connection, whether it is up, and the device's managed state.
// Only the connection named rk3326-studio-usb is ever used; the log lets the tests check that.
const FAKE_NMCLI = `#!/bin/sh
echo "nmcli $*" >> "$LOG"
D="$FS/nm"
mkdir -p "$D"
mode() {
  if [ -f "$D/usb0.managed" ]; then cat "$D/usb0.managed"
  elif [ "\${FAKE_NM_UNMANAGED:-0}" = 1 ]; then echo no
  else echo yes; fi
}
case "$*" in
  "-t -f RUNNING general") [ "\${FAKE_NM_RUNNING:-1}" = 1 ] || exit 1; echo running; exit 0 ;;
  "-t -f DEVICE,STATE device status")
    [ -e "$FS/sys/class/net/usb0" ] || exit 0
    if [ "$(mode)" = no ]; then echo "usb0:unmanaged"; elif [ -f "$D/up" ]; then echo "usb0:connected"; else echo "usb0:disconnected"; fi
    exit 0 ;;
  "device set usb0 managed yes") echo yes > "$D/usb0.managed"; exit 0 ;;
  "device set usb0 managed no") echo no > "$D/usb0.managed"; exit 0 ;;
  "connection add "*) [ "\${FAKE_NM_ADD_FAIL:-0}" = 1 ] && exit 1; echo rk3326-studio-usb > "$D/conn"; exit 0 ;;
  "connection up "*) [ -f "$D/conn" ] || exit 10; [ "\${FAKE_NM_UP_FAIL:-0}" = 1 ] && exit 4; touch "$D/up"; exit 0 ;;
  "connection down "*) rm -f "$D/up"; exit 0 ;;
  "connection delete "*) [ -f "$D/conn" ] || exit 10; rm -f "$D/conn" "$D/up"; exit 0 ;;
  "-t -f IP4.ADDRESS,IP4.GATEWAY device show usb0")
    [ -f "$D/up" ] || exit 0
    [ "\${FAKE_NM_NONE:-0}" = 1 ] && exit 0
    echo "IP4.ADDRESS[1]:\${FAKE_NM_ADDR-192.168.8.20/24}"; echo "IP4.GATEWAY:\${FAKE_NM_GW-192.168.8.1}"; exit 0 ;;
esac
exit 2
`

const NM_ADD = 'nmcli connection add type ethernet ifname usb0 con-name rk3326-studio-usb save no autoconnect no ipv4.method auto ipv4.route-metric 900 ipv4.dns-priority 200 ipv4.may-fail yes ipv4.dhcp-timeout 20 ipv6.method disabled'

d('use the computer\'s internet: with NetworkManager', () => {
  beforeEach(() => {
    fake('nmcli', FAKE_NMCLI)
  })

  it('makes one in-memory connection with a worse route metric, brings it up, and pings through usb0 (no address or route of ours)', () => {
    const out = run(['start', 'ecm'])
    expect(out[0]).toBe('RC=0')
    expect(out[1]).toMatch(/^WHY=Connected\. .*The handheld uses this connection\./)
    const lines = logLines()
    expect(lines).toContain(NM_ADD)
    expect(lines).toContain('nmcli connection up rk3326-studio-usb ifname usb0')
    expect(lines).toContain('ping -c 1 -W 5 -I usb0 1.1.1.1')
    expect(lines.some((l) => l.startsWith('ip addr add') || l.startsWith('ip route add') || l.startsWith('ip link set dev usb0 up'))).toBe(false)
    expect(readFileSync(join(root, 'run/rk3326-studio-usb-net/state'), 'utf8')).toContain('nm-connection rk3326-studio-usb')
  })

  it('makes a device that NetworkManager does not manage managed for this start, and unmanaged again at Stop', () => {
    expect(run(['start', 'ecm'], { FAKE_NM_UNMANAGED: '1' })[0]).toBe('RC=0')
    expect(logLines()).toContain('nmcli device set usb0 managed yes')
    expect(run(['stop'])[0]).toBe('STOP=0')
    const lines = logLines()
    const at = (x: string): number => lines.indexOf(x)
    expect(at('nmcli device set usb0 managed no')).toBeGreaterThan(at('nmcli connection delete rk3326-studio-usb'))
    expect(at('nmcli device set usb0 managed no')).toBeLessThan(at(`rmdir ${gadgetDir()}`))
  })

  it('uses the name service of the computer', () => {
    expect(run(['start', 'ecm'])[1]).not.toContain('could not be looked up')
    expect(logLines().join('\n')).not.toContain('ignore-auto-dns')
  })

  it('says so when names cannot be looked up', () => {
    const out = run(['start', 'ecm'], { FAKE_NO_NAMES: '1' })
    expect(out.join(' | ')).toContain('RC=0')
    expect(out[1]).toContain('Names such as github.com could not be looked up')
  })

  it('leaves a managed device alone', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    expect(logLines().some((l) => l.startsWith('nmcli device set'))).toBe(false)
    run(['stop'])
    expect(logLines().some((l) => l.startsWith('nmcli device set'))).toBe(false)
  })

  it('says no address came by DHCP, and removes exactly this connection', () => {
    const out = run(['start', 'ecm'], { FAKE_NM_NONE: '1' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('The computer gave no address by DHCP in time.')
    expect(out[1]).toContain('Everything started so far was taken back.')
    expect(existsSync(join(root, 'nm/conn'))).toBe(false)
    expect(gadgetGone()).toBe(true)
  })

  it('says NetworkManager refused the connection, and removes it', () => {
    const out = run(['start', 'ecm'], { FAKE_NM_UP_FAIL: '1' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('NetworkManager refused the connection.')
    expect(existsSync(join(root, 'nm/conn'))).toBe(false)
    expect(gadgetGone()).toBe(true)
  })

  it('says NetworkManager would not take the connection when the add is refused', () => {
    const out = run(['start', 'ecm'], { FAKE_NM_ADD_FAIL: '1' })
    expect(out[1]).toContain('NetworkManager would not take the connection.')
    expect(gadgetGone()).toBe(true)
  })

  it('keeps Wi-Fi\'s default route: it says so, and shows Connected only after a ping through usb0 answers', () => {
    const out = run(['start', 'ecm'], { FAKE_DEFAULT: 'default via 10.0.0.1 dev wlan0' })
    expect(out[1]).toContain('Wi-Fi keeps its own route.')
    expect(logLines().some((l) => l.includes('default via 192.168.8.1'))).toBe(false)
    run(['stop'])
    expect(existsSync(join(root, 'nm/conn'))).toBe(false)
  })

  it('shows not connected, and removes the connection, when no test address answers', () => {
    const out = run(['start', 'ecm'], { FAKE_PING_OK: '' })
    expect(out[0]).toBe('RC=1')
    expect(out[1]).toContain('The internet did not answer through the computer.')
    expect(existsSync(join(root, 'nm/conn'))).toBe(false)
    expect(gadgetGone()).toBe(true)
  })

  it('a leftover connection from before is removed by its name before the next start', () => {
    mkdirSync(join(root, 'nm'), { recursive: true })
    writeFileSync(join(root, 'nm/conn'), 'rk3326-studio-usb\n')
    writeFileSync(join(root, 'nm/up'), '')
    const run0 = join(root, 'run/rk3326-studio-usb-net')
    mkdirSync(run0, { recursive: true })
    writeFileSync(join(run0, 'state'), 'nm-connection rk3326-studio-usb\n')
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    const lines = logLines()
    expect(lines.indexOf('nmcli connection delete rk3326-studio-usb')).toBeLessThan(lines.indexOf(NM_ADD))
    expect(lines.filter((l) => l.startsWith('nmcli connection delete')).every((l) => l === 'nmcli connection delete rk3326-studio-usb')).toBe(true)
  })

  it('Stop takes down and deletes the connection before the gadget goes', () => {
    expect(run(['start', 'ecm'])[0]).toBe('RC=0')
    expect(run(['stop'])[0]).toBe('STOP=0')
    const lines = logLines()
    const at = (x: string): number => lines.indexOf(x)
    expect(at('nmcli connection down rk3326-studio-usb')).toBeGreaterThanOrEqual(0)
    expect(at('nmcli connection down rk3326-studio-usb')).toBeLessThan(at('nmcli connection delete rk3326-studio-usb'))
    expect(at('nmcli connection delete rk3326-studio-usb')).toBeLessThan(at(`rmdir ${gadgetDir()}`))
    expect(gadgetGone()).toBe(true)
  })

  it('touches no other connection and no NetworkManager file: every nmcli call names our connection or the device usb0', () => {
    run(['start', 'ecm'], { FAKE_NM_UNMANAGED: '1' })
    run(['stop'])
    const nm = logLines().filter((l) => l.startsWith('nmcli'))
    expect(nm.length).toBeGreaterThan(3)
    for (const l of nm) {
      expect(/connection/.test(l) ? l.includes('rk3326-studio-usb') : true, l).toBe(true)
      expect(l).not.toMatch(/conf|restart|reload|wlan|eth0/)
    }
  })

  it('check: NetworkManager running is enough, with no DHCP program', () => {
    rmSync(join(bin, 'udhcpc'), { force: true })
    expect(run(['check', 'ecm'])).toEqual(['MISSING<>'])
    expect(run(['check', 'ecm'], { FAKE_NM_RUNNING: '0' }).join('\\n')).toContain('No DHCP program is installed')
  })

  for (const sh of SHELLS) {
    it(`connects and stops under ${sh.name}`, () => {
      if (!sh.cmd[0]) return
      expect(run(['start', 'ecm'], {}, sh.cmd).join(' | ')).toMatch(/^RC=0/)
      expect(run(['stop'], {}, sh.cmd)[0]).toBe('STOP=0')
      expect(gadgetGone()).toBe(true)
    })
  }
})

d('use the computer\'s internet: the screen', () => {
  const screen = (ans: string[]): string[] => {
    writeFileSync(answers, `${ans.join('\n')}\n`)
    return run(['screen'])
  }

  it('does nothing when the question is answered No (the default)', () => {
    expect(screen(['no'])).toEqual([])
    expect(logLines()).toEqual([])
  })

  it('does nothing when B is pressed at the computer choice', () => {
    expect(screen(['yes', 'B'])).toEqual([])
    expect(logLines()).toEqual([])
  })

  it('says what is missing and changes nothing', () => {
    rmSync(join(root, 'sys/class/udc', UDC), { recursive: true })
    const out = screen(['yes', 'Windows']).join('\n')
    expect(out).toContain('BOX: Missing parts')
    expect(out).toContain('These parts are missing:')
    expect(out).toContain('not in device mode')
    expect(out).toContain('Nothing was changed.')
    expect(logLines()).toEqual([])
  })

  it('connects, then Stop takes everything back and says so', () => {
    const out = screen(['yes', 'Mac or Linux', 'Stop'])
    expect(out.join('\n')).toContain('Turn on the computer\'s sharing switch first.')
    expect(out.join('\n')).toContain('MSG: Stopped. Everything was taken back.')
    expect(gadgetGone()).toBe(true)
  })

  it('stops when B is pressed on the connected screen', () => {
    const out = screen(['yes', 'Windows', 'B'])
    expect(out.join('\n')).toContain('MSG: Stopped. Everything was taken back.')
    expect(gadgetGone()).toBe(true)
  })

  it('shows the failed step, not Connected, when the start fails', () => {
    writeFileSync(answers, 'yes\nMac or Linux\n')
    const shown = run(['screen'], { FAKE_PING_OK: '' })
    expect(shown.join('\n')).toContain('Not connected. The internet did not answer through the computer.')
    expect(shown.join('\n')).not.toContain('Connected.')
    expect(gadgetGone()).toBe(true)
  })

  it('a failed Check again says so, and takes everything back', () => {
    writeFileSync(answers, 'yes\nMac or Linux\nrun:printf 0 > ' + join(root, 'sys/class/net/usb0/carrier') + '\nCheck again\n')
    const shown = run(['screen'])
    expect(shown.join('\n')).toContain('Not connected. The cable came out, or the computer stopped answering.')
    expect(gadgetGone()).toBe(true)
  })
})

d('use the computer\'s internet: shells that run on the handheld', () => {
  for (const sh of SHELLS) {
    it(`connects and stops under ${sh.name}`, () => {
      const tryCmd = sh.cmd
      if (!tryCmd[0]) return
      const out = run(['start', 'ecm'], {}, tryCmd)
      expect(out.join(' | ')).toMatch(/^RC=0/)
      expect(run(['stop'], {}, tryCmd)[0]).toBe('STOP=0')
      expect(gadgetGone()).toBe(true)
    })
  }

  it('is plain POSIX sh: every shell that exists parses it', () => {
    for (const sh of ['dash', 'busybox']) {
      const path = realPath(sh)
      if (!path) continue
      writeFileSync(join(root, 'screen.sh'), screenSource)
      const args = sh === 'busybox' ? ['sh', '-n', join(root, 'screen.sh')] : ['-n', join(root, 'screen.sh')]
      expect(spawnSync(path, args, { encoding: 'utf8' }).status).toBe(0)
    }
  })

  it('has no awk, no arrays and no [[ ]]', () => {
    const code = screenSource.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')
    expect(code).not.toMatch(/\bawk\b/)
    expect(code).not.toMatch(/\[\[/)
    expect(code).not.toMatch(/\blocal -a\b/)
  })

  it('the screen is found by the app build, under its own file name', () => {
    const names = readdirSync(join(__dirname, '../handheld/screens'))
    expect(names).toContain('47-computer-internet.sh')
  })
})

