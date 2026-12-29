import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkArgs,
  configText,
  configValue,
  CONFIG_NAME,
  ensureKey,
  fingerprintOf,
  forgetKey,
  knownHostsLine,
  parseKeyscan,
  privateAddress,
  quotePosix,
  quotePowerShell,
  restrictPrivate,
  saveKnownHost,
  shortCodeOf,
  terminalCommand,
  viewFor,
  type Run,
  type RunResult,
  type ViewInput
} from '../src/core/ssh-switch'

/** A real ed25519 public key, made now, in the wire format ssh-keygen writes. Never stored in the repo. */
function makeKeyBase64(): { line: string; base64: string } {
  const { publicKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ type: 'spki', format: 'der' })
  const raw = Buffer.from(der.subarray(der.length - 32))
  const name = Buffer.from('ssh-ed25519')
  const len = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const base64 = Buffer.concat([len(name.length), name, len(raw.length), raw]).toString('base64')
  return { line: `ssh-ed25519 ${base64}`, base64 }
}

const HAS_SSH = spawnSync('ssh', ['-V']).error === undefined

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ssh-switch-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('typed addresses', () => {
  it('accepts private IPv4 addresses in the four private ranges', () => {
    for (const a of ['10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.7.9']) {
      expect(privateAddress(a)).toEqual({ ok: true, address: a })
    }
  })
  it('refuses public, loopback and odd addresses', () => {
    for (const a of ['8.8.8.8', '127.0.0.1', '172.15.0.1', '172.32.0.1', '0.0.0.0', '192.169.1.1']) {
      expect(privateAddress(a).ok).toBe(false)
    }
  })
  it('refuses option-like text, spaces, names and IPv6', () => {
    for (const a of ['-oProxyCommand=x', '192.168.1.1 -oX', 'handheld.local', 'fe80::1', '[192.168.1.1]', '', '192.168.1']) {
      expect(privateAddress(a).ok).toBe(false)
    }
  })
  it('refuses leading zeros and numbers over 255', () => {
    expect(privateAddress('192.168.01.1').ok).toBe(false)
    expect(privateAddress('192.168.1.256').ok).toBe(false)
  })
})

describe('fingerprints and the short code', () => {
  it('makes the SHA256 form ssh prints, with no padding', () => {
    const fp = fingerprintOf(makeKeyBase64().base64)
    expect(fp).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/)
  })
  it('makes a 16-digit code in four groups', () => {
    const code = shortCodeOf(fingerprintOf(makeKeyBase64().base64))
    expect(code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/)
  })
  it('gives a different code for another key', () => {
    const a = fingerprintOf(makeKeyBase64().base64)
    const b = fingerprintOf(makeKeyBase64().base64)
    expect(shortCodeOf(a)).not.toBe(shortCodeOf(b))
  })
})

describe('reading ssh-keyscan output', () => {
  it('takes one ed25519 key line and skips comment lines', () => {
    const k = makeKeyBase64()
    expect(parseKeyscan(`# 192.168.1.20:22 SSH-2.0-OpenSSH_8.4\n192.168.1.20 ${k.line}\n`)).toEqual({ ok: true, keyBase64: k.base64 })
  })
  it('refuses empty output, two keys, other key types and junk', () => {
    const k = makeKeyBase64()
    expect(parseKeyscan('').ok).toBe(false)
    expect(parseKeyscan(`a ${k.line}\nb ${k.line}\n`).ok).toBe(false)
    expect(parseKeyscan(`a ssh-rsa ${k.base64}\n`).ok).toBe(false)
    expect(parseKeyscan('a ssh-ed25519 notakey\n').ok).toBe(false)
  })
})

describe('quoting', () => {
  it('quotes POSIX paths with spaces and single quotes', () => {
    expect(quotePosix("/Users/Ann Lee/it's here/key")).toBe("'/Users/Ann Lee/it'\\''s here/key'")
  })
  it('quotes PowerShell paths by doubling single quotes', () => {
    expect(quotePowerShell("C:\\Ann Lee\\it's\\key")).toBe("'C:\\Ann Lee\\it''s\\key'")
  })
})

describe('the ssh config file', () => {
  it('writes double-quoted values, doubles a percent sign, and keeps spaces', () => {
    expect(configValue('/Users/Ann Lee/App Support 100%/id', 'darwin')).toEqual({
      ok: true,
      value: '"/Users/Ann Lee/App Support 100%%/id"'
    })
  })
  it('uses forward slashes for Windows paths', () => {
    expect(configValue('C:\\Ann Lee\\App\\id', 'win32')).toEqual({ ok: true, value: '"C:/Ann Lee/App/id"' })
  })
  it('refuses a double quote, a line break, or "${" with a plain sentence', () => {
    for (const bad of ['/a"b/id', '/a\nb/id', '/a/${HOME}/id', '/a\rb']) {
      const r = configValue(bad, 'linux')
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.reason).toMatch(/Move the app folder/)
    }
  })
  it('writes exactly the agreed lines for one host', () => {
    const r = configText({ keyPath: '/k/id', knownHostsPath: '/k/known_hosts', address: '192.168.1.20', platform: 'linux' })
    expect(r).toEqual({
      ok: true,
      text: [
        'Host handheld',
        '  HostName 192.168.1.20',
        '  User ark',
        '  IdentityFile "/k/id"',
        '  UserKnownHostsFile "/k/known_hosts"',
        '  GlobalKnownHostsFile none',
        '  IdentitiesOnly yes',
        '  StrictHostKeyChecking yes',
        '  PasswordAuthentication no',
        '  KbdInteractiveAuthentication no',
        '  ForwardAgent no',
        '  ClearAllForwardings yes',
        '  ConnectTimeout 5',
        ''
      ].join('\n')
    })
  })
  it('refuses a config whose key path cannot be written safely', () => {
    expect(configText({ keyPath: '/k"/id', knownHostsPath: '/k/known_hosts', address: '192.168.1.20', platform: 'linux' }).ok).toBe(false)
  })
})

describe('the check call and the terminal command', () => {
  it('uses exactly this argument list', () => {
    expect(checkArgs('/k/ssh-config')).toEqual(['-F', '/k/ssh-config', '-o', 'BatchMode=yes', 'handheld', 'true'])
  })
  it('makes the terminal command with the config path quoted for each system', () => {
    expect(terminalCommand('darwin', '/Users/Ann Lee/App Support/ssh-config')).toBe("ssh -F '/Users/Ann Lee/App Support/ssh-config' handheld")
    expect(terminalCommand('win32', 'C:\\Ann Lee\\ssh-config')).toBe("ssh -F 'C:\\Ann Lee\\ssh-config' handheld")
  })
  it.skipIf(!HAS_SSH)('reads back the paths with spaces and a percent sign through the real ssh -G (prints only)', () => {
    const folder = join(dir, 'App Support 100%')
    mkdirSync(folder)
    const key = join(folder, 'id_ed25519')
    const known = join(folder, 'known_hosts')
    writeFileSync(key, 'x')
    writeFileSync(known, '')
    const config = configText({ keyPath: key, knownHostsPath: known, address: '192.168.1.20', platform: process.platform })
    expect(config.ok).toBe(true)
    if (!config.ok) return
    const path = join(folder, CONFIG_NAME)
    writeFileSync(path, config.text)
    const out = spawnSync('ssh', ['-G', '-F', path, 'handheld'], { encoding: 'utf8', timeout: 10000 })
    expect(out.status).toBe(0)
    // ssh -G prints the known hosts path expanded (100%). It prints IdentityFile before its % tokens are expanded at
    // load time, so the identity line still shows 100%%; the load-time expansion is only checked by a real connection.
    const asRead = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p)
    expect(out.stdout).toContain(`identityfile ${asRead(key).replace(/%/g, '%%')}`)
    expect(out.stdout).toContain(`userknownhostsfile ${asRead(known)}`)
    expect(out.stdout).toMatch(/^user ark$/m)
    expect(out.stdout).toMatch(/^hostname 192\.168\.1\.20$/m)
    expect(out.stdout).toMatch(/^passwordauthentication no$/m)
    expect(out.stdout).toMatch(/^clearallforwardings yes$/m)
  })
})

describe('making the key', () => {
  /** A fake ssh-keygen: writes a key pair at the -f path. Keys are made at run time. */
  function fakeKeygen(): { run: Run; calls: string[][] } {
    const calls: string[][] = []
    const run: Run = async (file, args): Promise<RunResult> => {
      calls.push([file, ...args])
      if (file === 'icacls') return { code: 'ok', stdout: '' }
      if (file !== 'ssh-keygen') return { code: 'failed' }
      const f = args[args.indexOf('-f') + 1]!
      writeFileSync(f, 'PRIVATE-TEST-BYTES\n', { mode: 0o644 })
      writeFileSync(`${f}.pub`, `${makeKeyBase64().line} \n`)
      return { code: 'ok', stdout: '' }
    }
    return { run, calls }
  }

  it('makes one key with ed25519, no passphrase and an empty comment', async () => {
    const { run, calls } = fakeKeygen()
    const result = await ensureKey(dir, process.platform, run)
    expect(result.ok && result.created).toBe(true)
    const args = calls[0]!
    expect(args[args.indexOf('-t') + 1]).toBe('ed25519')
    expect(args[args.indexOf('-N') + 1]).toBe('')
    expect(args[args.indexOf('-C') + 1]).toBe('')
  })

  it('reuses the key and makes no second one', async () => {
    const { run, calls } = fakeKeygen()
    await ensureKey(dir, process.platform, run)
    const again = await ensureKey(dir, process.platform, run)
    expect(again.ok && again.created).toBe(false)
    expect(calls.filter((c) => c[0] === 'ssh-keygen').length).toBe(1)
  })

  it('says ssh-keygen is missing, times out or fails, and makes nothing', async () => {
    expect(await ensureKey(dir, process.platform, async () => ({ code: 'missing' }))).toEqual({ ok: false, reason: 'missing-tool' })
    expect(await ensureKey(dir, process.platform, async () => ({ code: 'timeout' }))).toEqual({ ok: false, reason: 'timeout' })
    expect(await ensureKey(dir, process.platform, async () => ({ code: 'failed' }))).toEqual({ ok: false, reason: 'failed' })
    expect(existsSync(join(dir, 'id_ed25519'))).toBe(false)
  })

  it('refuses a public key file that is not one plain ed25519 line', async () => {
    const run: Run = async (_f, args) => {
      const f = args[args.indexOf('-f') + 1]!
      writeFileSync(f, 'x')
      writeFileSync(`${f}.pub`, 'ssh-rsa AAAA user@host\n')
      return { code: 'ok', stdout: '' }
    }
    expect(await ensureKey(dir, process.platform, run)).toEqual({ ok: false, reason: 'bad-public-key' })
  })

  it('does not put the private key text in any answer', async () => {
    const { run } = fakeKeygen()
    expect(JSON.stringify(await ensureKey(dir, process.platform, run))).not.toContain('PRIVATE-TEST-BYTES')
  })

  it.runIf(process.platform === 'win32')('keeps the private file for this person only, with the real Windows command', async () => {
    const path = join(dir, 'private file')
    writeFileSync(path, 'x')
    expect(await restrictPrivate(path, 'win32')).toBe(true)
    const listed = spawnSync('icacls', [path], { encoding: 'utf8', timeout: 10000 }).stdout
    expect(listed).not.toMatch(/Everyone|BUILTIN\\Users|Authenticated Users/)
    expect(readFileSync(path, 'utf8')).toBe('x')
  })
  it.skipIf(process.platform === 'win32')('makes the private file readable by the owner only on POSIX', async () => {
    const { run } = fakeKeygen()
    await ensureKey(dir, process.platform, run)
    const priv = join(dir, 'id_ed25519')
    expect(await restrictPrivate(priv, 'linux', run)).toBe(true)
    expect(statSync(priv).mode & 0o777).toBe(0o600)
  })

  it('restricts the private file with icacls on Windows, through a fixed command', async () => {
    const seen: string[][] = []
    const run: Run = async (file, args) => {
      seen.push([file, ...args])
      return { code: 'ok', stdout: '' }
    }
    expect(await restrictPrivate(join(dir, 'id_ed25519'), 'win32', run)).toBe(true)
    expect(seen[0]![0]).toBe('icacls')
    expect(seen[0]!).toContain('/inheritance:r')
  })

  it('says so when icacls fails on Windows', async () => {
    expect(await restrictPrivate(join(dir, 'id_ed25519'), 'win32', async () => ({ code: 'failed' }))).toBe(false)
  })
})

describe('our own known hosts file', () => {
  it('writes one line for the address and key', () => {
    expect(knownHostsLine('192.168.1.20', 'AAAA')).toBe('192.168.1.20 ssh-ed25519 AAAA\n')
  })
  it('saves only that line, in our folder', async () => {
    await saveKnownHost(dir, '192.168.1.20', 'AAAA')
    expect(readFileSync(join(dir, 'known_hosts'), 'utf8')).toBe('192.168.1.20 ssh-ed25519 AAAA\n')
  })
  it('forgets only our own files (key, known hosts, config) and leaves others alone', async () => {
    writeFileSync(join(dir, 'id_ed25519'), 'x')
    writeFileSync(join(dir, 'id_ed25519.pub'), 'y')
    writeFileSync(join(dir, CONFIG_NAME), 'z')
    await saveKnownHost(dir, '192.168.1.20', 'AAAA')
    writeFileSync(join(dir, 'keep-me.txt'), 'k')
    await forgetKey(dir)
    for (const name of ['id_ed25519', 'id_ed25519.pub', 'known_hosts', CONFIG_NAME]) expect(existsSync(join(dir, name))).toBe(false)
    expect(readFileSync(join(dir, 'keep-me.txt'), 'utf8')).toBe('k')
  })
})

describe('what the window is told', () => {
  const FP = fingerprintOf(makeKeyBase64().base64)
  const base: ViewInput = {
    requestText: null,
    answerText: null,
    changeLine: false,
    startedSince: false,
    connectedAddress: null
  }
  const ON = `format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=${FP}\nday=2027-01-05\n`
  it('is off when nothing is asked', () => {
    expect(viewFor(base)).toEqual({ kind: 'off' })
  })
  it('is asked while the request waits', () => {
    expect(viewFor({ ...base, requestText: 'format=1\nwish=on\nkey=x\n' })).toEqual({ kind: 'asked', wish: 'on' })
  })
  it('is on from an answer that is present (every request removes the old one)', () => {
    const v = viewFor({ ...base, answerText: ON, requestText: 'format=1\nwish=on\nkey=x\n' })
    expect(v).toMatchObject({ kind: 'on', day: '2027-01-05', address: '192.168.1.20' })
  })
  it('says the handheld started but did not report, when started since the request and no answer', () => {
    expect(viewFor({ ...base, requestText: 'format=1\nwish=on\nkey=x\n', startedSince: true })).toEqual({ kind: 'started-no-answer' })
  })
  it('shows unreadable answers as unreadable', () => {
    expect(viewFor({ ...base, answerText: 'bad' })).toEqual({ kind: 'unreadable' })
  })
  it('shows the could-not line when it is newer', () => {
    expect(viewFor({ ...base, changeLine: true }).kind).toBe('could-not')
  })
  it('says connected only after a check in this session', () => {
    expect(viewFor({ ...base, connectedAddress: '192.168.1.20' })).toEqual({ kind: 'connected', address: '192.168.1.20' })
  })
})
