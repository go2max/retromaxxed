import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkArgs,
  ensureKey,
  fingerprintOf,
  forgetKey,
  knownHostsLine,
  nullConfigPath,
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

/** A real ed25519 public key, made now, in the same wire format ssh-keygen writes. Never stored in the repo. */
function makeKeyBase64(): { line: string; base64: string; raw: Buffer } {
  const { publicKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ type: 'spki', format: 'der' })
  const raw = Buffer.from(der.subarray(der.length - 32))
  const name = Buffer.from('ssh-ed25519')
  const len = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const blob = Buffer.concat([len(name.length), name, len(raw.length), raw])
  const base64 = blob.toString('base64')
  return { line: `ssh-ed25519 ${base64}`, base64, raw }
}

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
    const k = makeKeyBase64()
    const fp = fingerprintOf(k.base64)
    expect(fp).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/)
    expect(fp.endsWith('=')).toBe(false)
  })
  it('gives the same short code for the same key, and a different one for another key', () => {
    const a = makeKeyBase64()
    const b = makeKeyBase64()
    expect(shortCodeOf(fingerprintOf(a.base64))).toBe(shortCodeOf(fingerprintOf(a.base64)))
    expect(shortCodeOf(fingerprintOf(a.base64))).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/)
    expect(fingerprintOf(a.base64)).not.toBe(fingerprintOf(b.base64))
  })
})

describe('reading ssh-keyscan output', () => {
  it('takes one ed25519 key line and skips comment lines', () => {
    const k = makeKeyBase64()
    const out = `# 192.168.1.20:22 SSH-2.0-OpenSSH_8.4\n192.168.1.20 ${k.line}\n`
    expect(parseKeyscan(out)).toEqual({ ok: true, keyBase64: k.base64 })
  })
  it('refuses empty output, two keys, other key types and junk', () => {
    const k = makeKeyBase64()
    expect(parseKeyscan('').ok).toBe(false)
    expect(parseKeyscan(`a ${k.line}\nb ${k.line}\n`).ok).toBe(false)
    expect(parseKeyscan(`a ssh-rsa ${k.base64}\n`).ok).toBe(false)
    expect(parseKeyscan('a ssh-ed25519 notakey\n').ok).toBe(false)
    expect(parseKeyscan('hello world\n').ok).toBe(false)
  })
})

describe('quoting for the command the person copies', () => {
  it('quotes POSIX paths with spaces and single quotes', () => {
    expect(quotePosix("/Users/Ann Lee/it's here/key")).toBe("'/Users/Ann Lee/it'\\''s here/key'")
  })
  it('quotes PowerShell paths by doubling single quotes', () => {
    expect(quotePowerShell("C:\\Ann Lee\\it's\\key")).toBe("'C:\\Ann Lee\\it''s\\key'")
  })
  it('builds the terminal command with the right quotes for each system', () => {
    const posix = terminalCommand('darwin', "/a b/id'x", '/a b/known_hosts', '192.168.1.20')
    expect(posix).toBe(
      "ssh -i '/a b/id'\\''x' -o IdentitiesOnly=yes -o UserKnownHostsFile='/a b/known_hosts' ark@192.168.1.20"
    )
    const win = terminalCommand('win32', 'C:\\a b\\id', 'C:\\a b\\known_hosts', '10.0.0.5')
    expect(win).toBe("ssh -i 'C:\\a b\\id' -o IdentitiesOnly=yes -o UserKnownHostsFile='C:\\a b\\known_hosts' ark@10.0.0.5")
  })
})

describe('the check call', () => {
  it('uses exactly this argument list, in this order', () => {
    expect(checkArgs('/k/id', '/k/known_hosts', '/dev/null', '192.168.1.20')).toEqual([
      '-i', '/k/id',
      '-o', 'IdentitiesOnly=yes',
      '-o', 'UserKnownHostsFile=/k/known_hosts',
      '-o', 'StrictHostKeyChecking=yes',
      '-o', 'BatchMode=yes',
      '-o', 'PasswordAuthentication=no',
      '-o', 'ForwardAgent=no',
      '-o', 'ClearAllForwardings=yes',
      '-o', 'ConnectTimeout=5',
      '-F', '/dev/null',
      'ark@192.168.1.20',
      'true'
    ])
  })
  it('uses NUL for the empty config on Windows and /dev/null elsewhere', () => {
    expect(nullConfigPath('win32')).toBe('NUL')
    expect(nullConfigPath('linux')).toBe('/dev/null')
    expect(nullConfigPath('darwin')).toBe('/dev/null')
  })
})

describe('making the key', () => {
  /** A fake ssh-keygen: writes a real-shaped key pair at the -f path. Keys are made at run time. */
  function fakeKeygen(): { run: Run; calls: string[][] } {
    const calls: string[][] = []
    const run: Run = async (file, args): Promise<RunResult> => {
      calls.push([file, ...args])
      if (file !== 'ssh-keygen') return { code: 'failed' }
      const f = args[args.indexOf('-f') + 1]!
      const k = makeKeyBase64()
      writeFileSync(f, 'PRIVATE-TEST-BYTES\n', { mode: 0o644 })
      writeFileSync(`${f}.pub`, `${k.line} \n`)
      return { code: 'ok', stdout: '' }
    }
    return { run, calls }
  }

  it('makes one key with ed25519, no passphrase and an empty comment', async () => {
    const { run, calls } = fakeKeygen()
    const result = await ensureKey(dir, 'linux', run)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.created).toBe(true)
    expect(result.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/]{68}$/)
    const args = calls[0]!
    expect(args.slice(0, 2)).toEqual(['ssh-keygen', '-q'])
    expect(args).toContain('-t')
    expect(args[args.indexOf('-t') + 1]).toBe('ed25519')
    expect(args[args.indexOf('-N') + 1]).toBe('')
    expect(args[args.indexOf('-C') + 1]).toBe('')
  })

  it('reuses the key on the next call and makes no second one', async () => {
    const { run, calls } = fakeKeygen()
    await ensureKey(dir, 'linux', run)
    const again = await ensureKey(dir, 'linux', run)
    expect(again.ok && again.created).toBe(false)
    expect(calls.length).toBe(1)
  })

  it('says ssh-keygen is missing, times out or fails, and makes nothing', async () => {
    const missing: Run = async () => ({ code: 'missing' })
    expect(await ensureKey(dir, 'linux', missing)).toEqual({ ok: false, reason: 'missing-tool' })
    const slow: Run = async () => ({ code: 'timeout' })
    expect(await ensureKey(dir, 'linux', slow)).toEqual({ ok: false, reason: 'timeout' })
    const bad: Run = async () => ({ code: 'failed' })
    expect(await ensureKey(dir, 'linux', bad)).toEqual({ ok: false, reason: 'failed' })
    expect(existsSync(join(dir, 'id_ed25519'))).toBe(false)
  })

  it('refuses a public key file that is not one plain ed25519 line', async () => {
    const run: Run = async (_f, args) => {
      const f = args[args.indexOf('-f') + 1]!
      writeFileSync(f, 'x')
      writeFileSync(`${f}.pub`, 'ssh-rsa AAAA user@host\n')
      return { code: 'ok', stdout: '' }
    }
    expect(await ensureKey(dir, 'linux', run)).toEqual({ ok: false, reason: 'bad-public-key' })
  })

  it('does not put the private key text in any answer', async () => {
    const { run } = fakeKeygen()
    const result = await ensureKey(dir, 'linux', run)
    expect(JSON.stringify(result)).not.toContain('PRIVATE-TEST-BYTES')
  })

  it('makes the private file readable by the owner only on POSIX', async () => {
    const { run } = fakeKeygen()
    await ensureKey(dir, 'linux', run)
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
    const run: Run = async () => ({ code: 'failed' })
    expect(await restrictPrivate(join(dir, 'id_ed25519'), 'win32', run)).toBe(false)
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
  it('forgets only our own files and leaves others alone', async () => {
    const k = makeKeyBase64()
    writeFileSync(join(dir, 'id_ed25519'), 'x')
    writeFileSync(join(dir, 'id_ed25519.pub'), `${k.line}\n`)
    await saveKnownHost(dir, '192.168.1.20', k.base64)
    writeFileSync(join(dir, 'keep-me.txt'), 'y')
    await forgetKey(dir)
    expect(existsSync(join(dir, 'id_ed25519'))).toBe(false)
    expect(existsSync(join(dir, 'id_ed25519.pub'))).toBe(false)
    expect(existsSync(join(dir, 'known_hosts'))).toBe(false)
    expect(existsSync(join(dir, 'keep-me.txt'))).toBe(true)
  })
})

describe('what the window is told', () => {
  const ANSWER_ON = `format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=${fingerprintOf(makeKeyBase64().base64)}\nday=2027-01-05\n`
  const base: ViewInput = {
    requestText: null,
    answerText: null,
    changeLine: false,
    connectedAddress: null,
    answerIsForRequest: false
  }
  it('is off when nothing is asked and nothing is on', () => {
    expect(viewFor(base)).toEqual({ kind: 'off' })
  })
  it('is asked while the request waits for the next start', () => {
    expect(viewFor({ ...base, requestText: 'format=1\nwish=on\nkey=x\n' })).toEqual({ kind: 'asked', wish: 'on' })
    expect(viewFor({ ...base, requestText: 'format=1\nwish=off\nkey=x\n' })).toEqual({ kind: 'asked', wish: 'off' })
  })
  it('says on only from an answer about the current request', () => {
    const v = viewFor({ ...base, answerText: ANSWER_ON, answerIsForRequest: true })
    expect(v.kind).toBe('on')
    if (v.kind === 'on') expect(v.day).toBe('2027-01-05')
    expect(viewFor({ ...base, answerText: ANSWER_ON, answerIsForRequest: false, requestText: 'format=1\nwish=on\nkey=x\n' })).toEqual({
      kind: 'asked',
      wish: 'on'
    })
  })
  it('shows unreadable answers as unreadable, never as off or on', () => {
    expect(viewFor({ ...base, answerText: 'bad' })).toEqual({ kind: 'unreadable' })
  })
  it('shows the could-not line only when it is newer than the request', () => {
    expect(viewFor({ ...base, changeLine: true }).kind).toBe('could-not')
  })
  it('says connected only after a successful check in this session', () => {
    expect(viewFor({ ...base, connectedAddress: '192.168.1.20' })).toEqual({ kind: 'connected', address: '192.168.1.20' })
  })
})
