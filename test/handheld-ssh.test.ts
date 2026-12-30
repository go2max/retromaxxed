import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILD_EPOCH, handheldTable } from '../src/core/handheld'
import { parseAnswer } from '../src/core/ssh-access'
import bootSource from '../handheld/payload/boot.sh?raw'
import gameEndSource from '../handheld/payload/game-end.sh?raw'

// The SSH stage of the handheld's boot script (issue #32). It runs against a fake root. sshd, systemctl, ip and
// ssh-keygen are fakes on the PATH, so nothing on this machine is started or changed. The fake sshd reads our drop-in
// file to answer "sshd -T", so the "password login is off" check really reads what our file says.
const linux = process.platform === 'linux'
const d = linux ? describe : describe.skip

const HOST_FP = `SHA256:${'a'.repeat(43)}`
const HEADER = '# Written by RK3326 Studio for the desktop app. Removed when SSH is turned off.'
const DROPIN = 'etc/ssh/sshd_config.d/90-rk3326-studio.conf'
const AUTH = 'home/ark/.ssh/authorized_keys'
const MAIN_TEXT = '# Debian default layout, reduced\nInclude /etc/ssh/sshd_config.d/*.conf\nPort 22\n'

// Keys are made at run time, so no key text is kept in the repository.
function ed25519Line(): string {
  const { publicKey } = generateKeyPairSync('ed25519')
  const raw = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  const point = raw.subarray(raw.length - 32)
  const type = Buffer.from('ssh-ed25519')
  const u32 = (n: number): Buffer => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  return `ssh-ed25519 ${Buffer.concat([u32(type.length), type, u32(point.length), point]).toString('base64')}`
}

// The fake tools. sshd -t exits with FAKE_SSHD_T (default 0). sshd -T reads the settings file it is given (-f) and our
// drop-in, so the checks really read what the files say. sshd started with -f stays "running" as a sleep whose command
// line names the settings file, and its pid file is written as sshd writes it. FAKE_SSHD_START_FAIL=1 makes it fail.
const FAKE_SSHD = `#!/bin/bash
echo "sshd $*" >> "$FAKE_LOG"
mode=""; conf=""
while [ $# -gt 0 ]; do
  case "$1" in
    -t) mode=t ;;
    -T) mode=T ;;
    -f) conf="$2"; shift ;;
    -C) shift ;;
  esac
  shift
done
if [ "$mode" = t ]; then exit "\${FAKE_SSHD_T:-0}"; fi
if [ "$mode" = T ]; then
  opt() { # name, default
    local v
    v=$(cat "$conf" "$FAKE_DROPIN" 2>/dev/null | awk -v k="$1" 'tolower($1) == k { v = $2 } END { print v }')
    [ -n "$v" ] || v="$2"
    [ -n "$v" ] && echo "$1 $v"
    return 0
  }
  if [ -n "\${FAKE_SSHD_PASSWORD:-}" ]; then echo "passwordauthentication $FAKE_SSHD_PASSWORD"; else opt passwordauthentication yes; fi
  if [ -n "\${FAKE_SSHD_KBD:-}" ]; then echo "kbdinteractiveauthentication $FAKE_SSHD_KBD"; else opt kbdinteractiveauthentication; opt challengeresponseauthentication; fi
  opt permitrootlogin yes
  opt allowusers
  opt pubkeyauthentication yes
  opt allowtcpforwarding yes
  opt allowagentforwarding yes
  opt gatewayports no
  opt permittunnel no
  opt x11forwarding yes
  exit 0
fi
[ "\${FAKE_SSHD_START_FAIL:-0}" = 1 ] && exit 1
pf=$(awk 'tolower($1) == "pidfile" { print $2 }' "$conf")
bash -c 'exec -a "sshd -f $1" sleep 3600' _ "$conf" >/dev/null 2>&1 &
echo $! > "$pf"
exit 0
`
// The fake service manager keeps the service's state in a file next to the log: 1 while running.
const FAKE_SYSTEMCTL = `#!/bin/bash
echo "systemctl $*" >> "$FAKE_LOG"
st="$FAKE_LOG.active"
case "$1" in
  is-active) if [ -f "$st" ]; then [ "$(cat "$st")" = 1 ]; else [ "\${FAKE_ACTIVE:-0}" = 1 ]; fi; exit $? ;;
  stop) [ "\${FAKE_SYSTEMCTL_EXIT:-0}" = 0 ] && echo 0 > "$st"; exit "\${FAKE_SYSTEMCTL_EXIT:-0}" ;;
  restart|start) [ "\${FAKE_SYSTEMCTL_EXIT:-0}" = 0 ] && echo 1 > "$st"; exit "\${FAKE_SYSTEMCTL_EXIT:-0}" ;;
esac
exit "\${FAKE_SYSTEMCTL_EXIT:-0}"
`
const FAKE_IP = `#!/bin/bash
# Without an address for the first FAKE_IP_LATE looks, as when Wi-Fi is still connecting.
echo "ip" >> "$FAKE_LOG"
[ "$(grep -cx ip "$FAKE_LOG")" -gt "\${FAKE_IP_LATE:-0}" ] || exit 1
echo "1.1.1.1 via 192.168.1.1 dev wlan0 src 192.168.1.20 uid 0"
`
const FAKE_KEYGEN = `#!/bin/bash
echo "256 ${HOST_FP} root@handheld (ED25519)"
`

let base: string
let fs: string
let bin: string
let log: string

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

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    RK3326_STUDIO_TEST_ROOT: fs,
    FAKE_LOG: log,
    FAKE_DROPIN: join(fs, DROPIN),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: join(fs, 'home', 'ark'),
    ...extra
  }
}

function boot(stage: string, extra: Record<string, string> = {}) {
  return spawnSync('bash', [join(fs, 'usr', 'local', 'bin', 'boot.sh'), stage], { env: env(extra), encoding: 'utf8', timeout: 120_000 })
}

function calls(): string[] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
}

function request(wish: string, key: string, extraLine = ''): void {
  put('roms/rk3326-studio/ssh-request.txt', `format=1\nwish=${wish}\nkey=${key}\n${extraLine}`)
}

// Everything under the fake root, as name and bytes, so a before and after can be compared exactly.
function snapshot(): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else out[path.slice(fs.length + 1)] = readFileSync(path, 'utf8')
    }
  }
  walk(fs)
  return out
}

// Our own journal and our own card notes are not the system's files, so the before and after comparisons skip them.
function isOurs(name: string): boolean {
  return name.startsWith('roms/rk3326-studio/') || name.startsWith('var/lib/rk3326-studio/')
}

d('the SSH stage of the handheld boot script', () => {
  let key: string
  let other: string

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-ssh-'))
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    log = join(base, 'calls.log')
    mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
    mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
    mkdirSync(join(fs, 'home', 'ark'), { recursive: true })
    mkdirSync(join(fs, 'roms'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    put('lib/systemd/system/ssh.service', '[Unit]\nDescription=OpenSSH\n')
    put('etc/ssh/sshd_config', MAIN_TEXT)
    mkdirSync(join(fs, 'etc', 'ssh', 'sshd_config.d'), { recursive: true })
    put('etc/ssh/ssh_host_ed25519_key.pub', 'ssh-ed25519 AAAA host\n')
    const fakes: [string, string][] = [['sshd', FAKE_SSHD], ['systemctl', FAKE_SYSTEMCTL], ['ip', FAKE_IP], ['ssh-keygen', FAKE_KEYGEN]]
    for (const [name, text] of fakes) {
      writeFileSync(join(bin, name), text)
      chmodSync(join(bin, name), 0o755)
    }
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'boot.sh'), materialise(bootSource))
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'game-end.sh'), materialise(gameEndSource))
    key = ed25519Line()
    other = ed25519Line()
  })

  afterEach(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('turns SSH on for our key only, with password login off, and writes the answer', () => {
    request('on', key)
    const before = read('etc/ssh/sshd_config')
    expect(boot('after').status).toBe(0)
    expect(read(AUTH)).toBe(`ssh-ed25519 ${key.split(' ')[1]} rk3326-studio\n`)
    const conf = read(DROPIN) ?? ''
    expect(conf.split('\n')[0]).toBe(HEADER)
    expect(conf).toContain('PasswordAuthentication no')
    expect(conf).toContain('PermitRootLogin no')
    expect(conf).toContain('AllowUsers ark')
    // The system's own sshd_config is never edited.
    expect(read('etc/ssh/sshd_config')).toBe(before)
    expect(calls()).toContain('systemctl restart ssh.service')
    expect(calls().some((c) => /smbd|nmbd|filebrowser/.test(c))).toBe(false)
    const answer = read('roms/rk3326-studio/ssh-answer.txt') ?? ''
    const parsed = parseAnswer(answer)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value).toMatchObject({ state: 'on', address: '192.168.1.20', port: 22, fingerprint: HOST_FP })
    }
  })

  it('turns SSH off and gives back exactly our parts, and only the ssh service is stopped', () => {
    request('on', key)
    expect(boot('after').status).toBe(0)
    request('off', key)
    expect(boot('after').status).toBe(0)
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
    expect(existsSync(join(fs, 'home', 'ark', '.ssh'))).toBe(false)
    expect(calls()).toContain('systemctl stop ssh.service')
    const answer = read('roms/rk3326-studio/ssh-answer.txt') ?? ''
    expect(parseAnswer(answer)).toEqual({ ok: true, value: { state: 'off', address: null, port: null, fingerprint: null, day: expect.any(String) } })
  })

  it('keeps another computer\'s key exactly as it was, on and off', () => {
    put(AUTH, `ssh-ed25519 ${other.split(' ')[1]} laptop\n`)
    const original = read(AUTH)
    request('on', key)
    boot('after')
    expect(read(AUTH)).toBe(`${original}ssh-ed25519 ${key.split(' ')[1]} rk3326-studio\n`)
    request('off', key)
    boot('after')
    expect(read(AUTH)).toBe(original)
  })

  it('takes back a key whose base64 has "//" in it (a path check must not refuse it)', () => {
    // A blob whose base64 is all "/" in the middle: the old path check refused the journal line and left the key behind.
    const type = Buffer.from('ssh-ed25519')
    const u32 = (n: number): Buffer => {
      const b = Buffer.alloc(4)
      b.writeUInt32BE(n)
      return b
    }
    const slashy = `ssh-ed25519 ${Buffer.concat([u32(type.length), type, u32(32), Buffer.alloc(32, 0xff)]).toString('base64')}`
    expect(slashy).toContain('//')
    const original = read(AUTH)
    request('on', slashy)
    boot('after')
    expect(read(AUTH)).toContain(slashy.split(' ')[1])
    request('off', slashy)
    boot('after')
    expect(read(AUTH)).toBe(original)
  })

  it('gives back a key file with no final line break byte for byte', () => {
    const original = `ssh-ed25519 ${other.split(' ')[1]} laptop`
    put(AUTH, original)
    request('on', key)
    boot('after')
    request('off', key)
    boot('after')
    expect(read(AUTH)).toBe(original)
  })

  it('leaves SSH off and changes nothing for a broken request', () => {
    const cases: string[] = [
      `format=1\nwish=on\nkey=no-pty ${key}\n`,
      `format=1\nwish=on\nkey=${key}\nssh-ed25519 AAAA extra\n`,
      `format=1\nwish=on\nkey=${key} desk\n`,
      `format=1\nwish=maybe\nkey=${key}\n`,
      `format=2\nwish=on\nkey=${key}\n`,
      `format=1\r\nwish=on\r\nkey=${key}\r\n`,
      `format=1\nwish=until=2027-02-30\nkey=${key}\n`
    ]
    for (const text of cases) {
      put('roms/rk3326-studio/ssh-request.txt', text)
      expect(boot('after').status).toBe(0)
    }
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
    expect(calls().filter((c) => c.startsWith('systemctl'))).toEqual([])
  })

  it('does nothing when the card has no request at all', () => {
    expect(boot('after').status).toBe(0)
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
    expect(calls()).toEqual([])
  })

  it('treats an "until" date in the past as off, and a future one as on', () => {
    request('until=2000-01-01', key)
    boot('after')
    expect(read(AUTH)).toBeNull()
    request('until=2999-12-31', key)
    boot('after')
    expect(read(AUTH)).toContain('rk3326-studio')
    expect(read(DROPIN)).not.toBeNull()
  })

  it('takes SSH back when an "until" date has passed since it was turned on', () => {
    const original = read(AUTH)
    request('until=2999-12-31', key)
    boot('after')
    expect(read(AUTH)).not.toBe(original)
    request('until=2000-01-01', key)
    boot('after')
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
  })

  it('takes everything back and leaves SSH off when sshd\'s own test fails', () => {
    request('on', key)
    const { status } = boot('after', { FAKE_SSHD_T: '1' })
    expect(status).toBe(0)
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
    expect(calls().some((c) => c.startsWith('systemctl restart'))).toBe(false)
    expect(calls()).toContain('sshd -t -f ' + join(fs, 'etc', 'ssh', 'sshd_config'))
    expect(read('roms/rk3326-studio/handheld-changes.txt') ?? '').toContain('did not pass sshd')
    const answer = read('roms/rk3326-studio/ssh-answer.txt') ?? ''
    expect(parseAnswer(answer).ok).toBe(true)
    expect(answer).toContain('state=off')
  })

  it('takes everything back when the effective settings do not show password login off', () => {
    request('on', key)
    const { status } = boot('after', { FAKE_SSHD_PASSWORD: 'yes' })
    expect(status).toBe(0)
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
    expect(calls().some((c) => c.startsWith('systemctl restart'))).toBe(false)
  })

  it('takes everything back when a password could still be typed the second way', () => {
    request('on', key)
    boot('after', { FAKE_SSHD_KBD: 'yes' })
    expect(read(AUTH)).toBeNull()
    expect(calls().some((c) => c.startsWith('systemctl restart'))).toBe(false)
    expect(calls().find((c) => c.startsWith('sshd -T'))).toContain('-C user=ark')
  })

  it('drops the key of the computer before when the request has a new one', () => {
    put(AUTH, 'ssh-ed25519 mine-by-hand me\n')
    request('on', key)
    boot('after')
    request('on', other)
    boot('after')
    const text = read(AUTH) ?? ''
    expect(text).toContain('mine-by-hand')
    expect(text).toContain(other.split(' ')[1])
    expect(text).not.toContain(key.split(' ')[1])
    request('off', other)
    boot('after')
    expect(read(AUTH)).toBe('ssh-ed25519 mine-by-hand me\n')
  })

  it('waits for an address when Wi-Fi connects a little later', () => {
    request('on', key)
    boot('after', { FAKE_IP_LATE: '1', RK3326_SSH_TEST_LOOKS: '3' })
    expect(read('roms/rk3326-studio/ssh-answer.txt')).toContain('address=192.168.1.20')
  })

  it('writes "on" in the list of changes once, not at every start', () => {
    request('on', key)
    boot('after')
    boot('after')
    expect((read('roms/rk3326-studio/handheld-changes.txt') ?? '').split('SSH is on').length - 1).toBe(1)
  })

  it('puts back the state the service had: stopped when it was off, restarted when it was on', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1' })
    request('off', key)
    boot('after', { FAKE_ACTIVE: '1' })
    expect(calls()).toContain('systemctl restart ssh.service')
    expect(calls()).not.toContain('systemctl stop ssh.service')
  })

  it('does nothing when the system has no SSH host key, and writes no file', () => {
    put('etc/ssh/sshd_config', OWN_MAIN)
    rmSync(join(fs, 'etc', 'ssh', 'ssh_host_ed25519_key.pub'))
    request('on', key)
    boot('after')
    expect(read(AUTH)).toBeNull()
    expect(existsSync(join(fs, OWN_DIR))).toBe(false)
    expect(calls().filter((c) => c.startsWith('systemctl'))).toEqual([])
    boot('after')
    expect((read('roms/rk3326-studio/handheld-changes.txt') ?? '').split('no SSH host key').length - 1).toBe(1)
  })

  it('does nothing when the ssh service unit is not there', () => {
    rmSync(join(fs, 'lib', 'systemd', 'system', 'ssh.service'))
    request('on', key)
    boot('after')
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
  })

  it('takes everything back with the undo command, as removing the app does', () => {
    request('on', key)
    boot('after')
    expect(boot('undo').status).toBe(0)
    expect(read(AUTH)).toBeNull()
    expect(read(DROPIN)).toBeNull()
  })

  it('leaves the system\'s own files byte for byte after on and off', () => {
    const systemBefore = snapshot()
    request('on', key)
    boot('after')
    request('off', key)
    boot('after')
    const systemAfter = snapshot()
    for (const name of Object.keys(systemBefore)) {
      if (isOurs(name)) continue
      expect(systemAfter[name]).toBe(systemBefore[name])
    }
  })

  // Power lost at each step: the stage is stopped there, as a power cut would. Taking back, or starting again, must
  // always end in a sound state.
  const steps = ['key-journal', 'key-written', 'conf-journal', 'conf-written', 'test-passed', 'svc-journal', 'started']
  for (const step of steps) {
    it(`power lost at "${step}" is taken back cleanly by the undo`, () => {
      const pristine = snapshot()
      request('on', key)
      const cut = boot('after', { RK3326_SSH_TEST_CRASH: step })
      expect(cut.status).toBe(137)
      request('off', key)
      expect(boot('after').status).toBe(0)
      const after = snapshot()
      for (const name of Object.keys(pristine)) {
        if (isOurs(name)) continue
        expect(after[name]).toBe(pristine[name])
      }
      expect(read('var/lib/rk3326-studio/changes.tsv') ?? '').not.toMatch(/\tssh\t/)
      expect(read(AUTH)).toBeNull()
      expect(read(DROPIN)).toBeNull()
    })

    it(`power lost at "${step}" is finished cleanly by the next start`, () => {
      request('on', key)
      expect(boot('after', { RK3326_SSH_TEST_CRASH: step }).status).toBe(137)
      expect(boot('after').status).toBe(0)
      expect(read(AUTH)).toBe(`ssh-ed25519 ${key.split(' ')[1]} rk3326-studio\n`)
      expect(read(DROPIN)).toContain('PasswordAuthentication no')
      expect(calls()).toContain('systemctl restart ssh.service')
      expect(parseAnswer(read('roms/rk3326-studio/ssh-answer.txt') ?? '').ok).toBe(true)
    })
  }
})

function withoutOurs(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([name]) => !isOurs(name)))
}

// Original ArkOS (OpenSSH 8.0): no Include line, so the stage runs our own copy of the service (issue #335).
const OWN_MAIN = '# Original ArkOS, reduced: no Include line here\nPort 22\n'
const OWN_DIR = 'var/lib/rk3326-studio/sshd'

d('the own copy of sshd, on a system with no Include line', () => {
  let key: string
  let root: string
  let pristine: Record<string, string>

  // Everything under the fake root that is the system's, not our journal, card notes or own folder.
  const sysFiles = (): Record<string, string> => withoutOurs(snapshot())
  // The pid of our own copy, as its pid file says, or null when there is none.
  const ownPid = (): number | null => {
    const text = read(`${OWN_DIR}/sshd.pid`)
    return text === null ? null : Number(text.trim())
  }
  // A process that was stopped but not yet reaped (a zombie) counts as gone.
  const alive = (pid: number | null): boolean => {
    if (pid === null) return false
    try { process.kill(pid, 0) } catch { return false }
    const state = existsSync(`/proc/${pid}/stat`) ? readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] : undefined
    return state !== undefined && state !== 'Z'
  }
  // Stands in for a reboot: our copy is gone, as nothing survives a start.
  const reboot = (): void => {
    const pid = ownPid()
    if (pid !== null && alive(pid)) process.kill(pid, 'SIGKILL')
  }
  // Whether the system's service is running at the end: the state file when a stop or start wrote one, else FAKE_ACTIVE.
  const serviceUp = (initial: boolean): boolean =>
    existsSync(`${log}.active`) ? readFileSync(`${log}.active`, 'utf8').trim() === '1' : initial

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'rk3326-own-'))
    root = base
    fs = join(base, 'fs')
    bin = join(base, 'bin')
    log = join(base, 'calls.log')
    mkdirSync(join(fs, 'usr', 'local', 'bin'), { recursive: true })
    mkdirSync(join(fs, 'var', 'lib'), { recursive: true })
    mkdirSync(join(fs, 'home', 'ark'), { recursive: true })
    mkdirSync(join(fs, 'roms'), { recursive: true })
    mkdirSync(bin, { recursive: true })
    put('lib/systemd/system/ssh.service', '[Unit]\nDescription=OpenSSH\n')
    put('etc/ssh/sshd_config', OWN_MAIN)
    put('etc/ssh/ssh_host_ed25519_key', 'PRIVATE HOST KEY (test)\n')
    put('etc/ssh/ssh_host_ed25519_key.pub', 'ssh-ed25519 AAAA host\n')
    const fakes: [string, string][] = [['sshd', FAKE_SSHD], ['systemctl', FAKE_SYSTEMCTL], ['ip', FAKE_IP], ['ssh-keygen', FAKE_KEYGEN]]
    for (const [name, text] of fakes) {
      writeFileSync(join(bin, name), text)
      chmodSync(join(bin, name), 0o755)
    }
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'boot.sh'), materialise(bootSource))
    writeFileSync(join(fs, 'usr', 'local', 'bin', 'game-end.sh'), materialise(gameEndSource))
    key = ed25519Line()
    pristine = snapshot()
  })

  afterEach(() => {
    reboot()
    rmSync(root, { recursive: true, force: true })
  })

  it('starts our own copy for this start, with password login off, and leaves the system file alone', () => {
    request('on', key)
    expect(boot('after', { FAKE_ACTIVE: '1' }).status).toBe(0)
    const conf = read(`${OWN_DIR}/sshd_config`) ?? ''
    expect(conf).toContain('PasswordAuthentication no')
    expect(conf).toContain('ChallengeResponseAuthentication no')
    expect(conf).toContain('AllowUsers ark')
    expect(conf).toContain('PermitRootLogin no')
    expect(conf).toContain('AllowTcpForwarding no')
    expect(conf).toContain('PermitTunnel no')
    expect(conf).toContain(`PidFile ${join(fs, OWN_DIR, 'sshd.pid')}`)
    expect(conf).not.toContain('KbdInteractiveAuthentication')
    expect(calls()).toContain('sshd -t -f ' + join(fs, OWN_DIR, 'sshd_config.new'))
    expect(read(AUTH)).toBe(`ssh-ed25519 ${key.split(' ')[1]} rk3326-studio\n`)
    expect(read('etc/ssh/sshd_config')).toBe(OWN_MAIN)
    expect(read(DROPIN)).toBeNull()
    // The system's service is stopped while ours runs, and never restarted by the start.
    expect(calls()).toContain('systemctl stop ssh.service')
    expect(calls()).not.toContain('systemctl restart ssh.service')
    expect(serviceUp(false)).toBe(false)
    expect(alive(ownPid())).toBe(true)
    const answer = read('roms/rk3326-studio/ssh-answer.txt') ?? ''
    expect(answer).toContain('state=on')
    expect(answer).toContain('port=22')
    expect(answer).toContain('fingerprint=SHA256:')
  })

  it('takes our copy and key away when SSH is turned off, and starts the system service again when it was on', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1' })
    const pid = ownPid()
    request('off', key)
    expect(boot('after', { FAKE_ACTIVE: '1' }).status).toBe(0)
    expect(alive(pid)).toBe(false)
    expect(existsSync(join(fs, OWN_DIR))).toBe(false)
    expect(read(AUTH)).toBeNull()
    expect(calls()).toContain('systemctl restart ssh.service')
    expect(serviceUp(true)).toBe(true)
    expect(read('roms/rk3326-studio/ssh-answer.txt') ?? '').toContain('state=off')
    expect(read('etc/ssh/sshd_config')).toBe(OWN_MAIN)
  })

  it('leaves a system service that was off stopped, through on and off', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '0' })
    expect(calls()).not.toContain('systemctl stop ssh.service')
    expect(alive(ownPid())).toBe(true)
    request('off', key)
    boot('after', { FAKE_ACTIVE: '0' })
    expect(calls()).not.toContain('systemctl restart ssh.service')
    expect(serviceUp(false)).toBe(false)
    expect(alive(ownPid())).toBe(false)
  })

  it('uses the port the system file names, and says so in the answer', () => {
    put('etc/ssh/sshd_config', '# Port moved\nPort 2222\n')
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1' })
    expect(read(`${OWN_DIR}/sshd_config`)).toContain('Port 2222')
    expect(read('roms/rk3326-studio/ssh-answer.txt') ?? '').toContain('port=2222')
  })

  it('changes nothing when another program holds the port, and says why', () => {
    put('run/test-busy-22', '')
    pristine = snapshot()
    request('on', key)
    boot('after', { FAKE_ACTIVE: '0' })
    expect(sysFiles()).toEqual(withoutOurs(pristine))
    expect(calls()).not.toContain('systemctl stop ssh.service')
    expect(read('roms/rk3326-studio/handheld-changes.txt') ?? '').toContain('Port 22 is in use by another program')
  })

  it('changes nothing when the settings fail sshd\'s own test, and says why', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1', FAKE_SSHD_T: '1' })
    expect(sysFiles()).toEqual(withoutOurs(pristine))
    expect(calls()).not.toContain('systemctl stop ssh.service')
    expect(read('roms/rk3326-studio/handheld-changes.txt') ?? '').toContain('did not pass sshd\'s own test')
  })

  it('changes nothing when the effective settings still allow a password', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1', FAKE_SSHD_PASSWORD: 'yes' })
    expect(sysFiles()).toEqual(withoutOurs(pristine))
    expect(read('roms/rk3326-studio/handheld-changes.txt') ?? '').toContain('password login off')
  })

  it('takes everything back, and restarts the system service, when our copy does not start', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1', FAKE_SSHD_START_FAIL: '1' })
    expect(sysFiles()).toEqual(withoutOurs(pristine))
    expect(calls()).toContain('systemctl restart ssh.service')
    expect(serviceUp(true)).toBe(true)
    expect(read('roms/rk3326-studio/handheld-changes.txt') ?? '').toContain('did not start on port 22')
  })

  it('takes everything back with the undo command, as removing the app does', () => {
    request('on', key)
    boot('after', { FAKE_ACTIVE: '1' })
    const pid = ownPid()
    expect(boot('undo', { FAKE_ACTIVE: '1' }).status).toBe(0)
    expect(alive(pid)).toBe(false)
    expect(sysFiles()).toEqual(withoutOurs(pristine))
    expect(serviceUp(true)).toBe(true)
  })

  // A power cut at each step, then either the undo or the next start. Each must end in a sound state.
  const steps = ['own-folder', 'candidate-tested', 'key-journal', 'key-written', 'own-conf', 'svc-journal', 'svc-stopped', 'run-journal', 'started']
  for (const step of steps) {
    it(`power lost at "${step}" is taken back cleanly by the undo`, () => {
      request('on', key)
      expect(boot('after', { FAKE_ACTIVE: '1', RK3326_SSH_TEST_CRASH: step }).status).toBe(137)
      request('off', key)
      expect(boot('after', { FAKE_ACTIVE: '1' }).status).toBe(0)
      expect(alive(ownPid())).toBe(false)
      expect(sysFiles()).toEqual(withoutOurs(pristine))
      expect(read('var/lib/rk3326-studio/changes.tsv') ?? '').not.toMatch(/\tssh\t/)
      expect(serviceUp(true)).toBe(true)
    })

    it(`power lost at "${step}" is finished cleanly by the next start`, () => {
      request('on', key)
      expect(boot('after', { FAKE_ACTIVE: '1', RK3326_SSH_TEST_CRASH: step }).status).toBe(137)
      reboot()
      expect(boot('after', { FAKE_ACTIVE: '1' }).status).toBe(0)
      expect(read(AUTH)).toBe(`ssh-ed25519 ${key.split(' ')[1]} rk3326-studio\n`)
      expect(alive(ownPid())).toBe(true)
      expect(read('roms/rk3326-studio/ssh-answer.txt') ?? '').toContain('state=on')
      expect(read('etc/ssh/sshd_config')).toBe(OWN_MAIN)
    })
  }
})
