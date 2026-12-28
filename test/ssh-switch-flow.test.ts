import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CHANGE_LINE, fingerprintMatch, makeFlow, type CardPort, type SshDeps, type SshSession } from '../src/core/ssh-switch-flow'
import { fingerprintOf, shortCodeOf, type Run, type RunResult } from '../src/core/ssh-switch'

const PRIVATE_MARK = 'PRIVATE-TEST-BYTES-DO-NOT-LEAK'

/** A real ed25519 public key, made now. Never written into the repo. */
function makeKey(): { line: string; base64: string } {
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

interface Fake {
  run: Run
  calls: { file: string; args: string[] }[]
  set(file: string, result: RunResult): void
}

/** Fake commands. ssh-keygen writes a real-shaped pair with a private marker that must never leak. */
function fakeRun(): Fake {
  const calls: { file: string; args: string[] }[] = []
  const answers = new Map<string, RunResult>()
  const run: Run = async (file, args) => {
    calls.push({ file, args })
    if (file === 'ssh-keygen') {
      const f = args[args.indexOf('-f') + 1]!
      writeFileSync(f, `${PRIVATE_MARK}\n`)
      writeFileSync(`${f}.pub`, `${makeKey().line} \n`)
      return { code: 'ok', stdout: '' }
    }
    return answers.get(file) ?? { code: 'failed' }
  }
  return { run, calls, set: (file, result) => answers.set(file, result) }
}

function cardWith(files: Record<string, string>) {
  const written: string[] = []
  const card: CardPort = {
    read: async (name) => (name in files ? files[name]! : null),
    write: async (text) => {
      written.push(text)
      return { ok: true }
    }
  }
  return { card, written }
}

let dir: string
let session: SshSession
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ssh-flow-'))
  session = { pending: null, connected: null }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function depsFor(fake: Fake, files: Record<string, string>, extra: Partial<SshDeps> = {}) {
  const { card, written } = cardWith(files)
  const deps: SshDeps = {
    session,
    dataDir: dir,
    platform: 'linux',
    run: fake.run,
    card,
    wifi: async () => 'built-in',
    helper: async () => 'ready',
    now: () => new Date('2027-01-05T10:00:00Z'),
    ...extra
  }
  return { deps, written }
}

describe('the view and the needs', () => {
  it('shows off when nothing is asked', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {})
    const s = await makeFlow(deps).status()
    expect(s.view).toEqual({ kind: 'off' })
  })

  it('lists the needs in plain lines, with the Wi-Fi "none" explanation', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {}, { helper: async () => 'not-installed', wifi: async () => 'none' })
    const s = await makeFlow(deps).status()
    expect(s.needs.find((n) => n.id === 'app')).toMatchObject({ ok: false })
    expect(s.needs.find((n) => n.id === 'wifi')?.text).toMatch(/USB Wi-Fi adapter/)
  })

  it('does not block on Wi-Fi that was not checked', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {}, { wifi: async () => 'not-checked' })
    const s = await makeFlow(deps).status()
    expect(s.needs.find((n) => n.id === 'wifi')?.ok).toBeNull()
  })

  it('says probably for the parts line, and only when newer than the request', async () => {
    const fake = fakeRun()
    const stale = depsFor(fake, { 'handheld-changes.txt': `${CHANGE_LINE}\n`, 'helper.json': '{"time": "2026-01-01T00:00:00Z"}' }).deps
    expect((await makeFlow(stale).status()).needs.find((n) => n.id === 'parts')?.ok).toBe(true)
    writeFileSync(join(dir, 'ssh-state.json'), JSON.stringify({ requestAt: '2026-06-01T00:00:00.000Z' }))
    const newer = depsFor(fake, { 'handheld-changes.txt': `${CHANGE_LINE}\n`, 'helper.json': '{"time": "2027-01-01T00:00:00Z"}' }).deps
    const parts = (await makeFlow(newer).status()).needs.find((n) => n.id === 'parts')
    expect(parts?.ok).toBe(false)
    expect(parts?.text).toMatch(/probably/)
    expect(parts?.text).toMatch(/Neither is confirmed/)
  })
})

describe('turning on and off', () => {
  it('needs the box ticked before on', async () => {
    const fake = fakeRun()
    const { deps, written } = depsFor(fake, {})
    expect((await makeFlow(deps).setWish({ kind: 'on' }, false)).ok).toBe(false)
    expect(written).toEqual([])
  })

  it('writes the exact request bytes with the public key only', async () => {
    const fake = fakeRun()
    const { deps, written } = depsFor(fake, {})
    expect(await makeFlow(deps).setWish({ kind: 'on' }, true)).toEqual({ ok: true })
    expect(written).toHaveLength(1)
    expect(written[0]).toMatch(/^format=1\nwish=on\nkey=ssh-ed25519 [A-Za-z0-9+/]{68}\n$/)
    expect(written[0]).not.toContain(PRIVATE_MARK)
  })

  it('writes an off request', async () => {
    const fake = fakeRun()
    const { deps, written } = depsFor(fake, {})
    await makeFlow(deps).setWish({ kind: 'off' }, true)
    expect(written[0]).toMatch(/^format=1\nwish=off\nkey=/)
  })

  it('says so when the card is pulled during the write, and saves no state', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {})
    deps.card = { read: async () => null, write: async () => ({ ok: false, reason: 'The file could not be written.' }) }
    const result = await makeFlow(deps).setWish({ kind: 'on' }, true)
    expect(result).toEqual({ ok: false, reason: 'The file could not be written.' })
    expect(existsSync(join(dir, 'ssh-state.json'))).toBe(false)
  })

  it('says ssh-keygen is missing in plain words and writes nothing', async () => {
    const fake = fakeRun()
    fake.run = async () => ({ code: 'missing' })
    const { deps, written } = depsFor(fake, {})
    const result = await makeFlow(deps).setWish({ kind: 'on' }, true)
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/ssh-keygen is not on this computer/) })
    expect(written).toEqual([])
  })
})

describe('checking the connection', () => {
  it('refuses a public, odd or option-like address before anything runs', async () => {
    for (const address of ['8.8.8.8', '-oProxyCommand=x', '192.168.1.1 x', 'fe80::1']) {
      const fake = fakeRun()
      const { deps } = depsFor(fake, {})
      const result = await makeFlow(deps).check(address)
      expect(result.stage).toBe('stop')
      expect(fake.calls.some((c) => c.file === 'ssh-keyscan')).toBe(false)
    }
  })

  it('reports a missing or timed-out keyscan plainly', async () => {
    const fake = fakeRun()
    fake.set('ssh-keyscan', { code: 'missing' })
    const { deps } = depsFor(fake, {})
    expect((await makeFlow(deps).check('192.168.1.20')).stage).toBe('stop')
    fake.set('ssh-keyscan', { code: 'timeout' })
    const second = await makeFlow(deps).check('192.168.1.20')
    expect(second).toMatchObject({ stage: 'stop' })
  })

  it('refuses odd keyscan output', async () => {
    const fake = fakeRun()
    fake.set('ssh-keyscan', { code: 'ok', stdout: 'garbage\n' })
    const { deps } = depsFor(fake, {})
    expect(await makeFlow(deps).check('192.168.1.20')).toMatchObject({ stage: 'stop' })
  })

  it('without a card answer, shows a short code to compare and asks for the accept', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    const { deps } = depsFor(fake, {})
    const result = await makeFlow(deps).check('192.168.1.20')
    expect(result).toEqual({
      stage: 'compare',
      address: '192.168.1.20',
      shortCode: shortCodeOf(fingerprintOf(k.base64)),
      matched: false
    })
    expect(fake.calls.some((c) => c.file === 'ssh')).toBe(false)
  })

  it('with a card answer, stops with a warning when the fingerprint does not match', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    const answer = `format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=${fingerprintOf(makeKey().base64)}\nday=2027-01-05\n`
    const { deps } = depsFor(fake, { 'ssh-answer.txt': answer })
    const result = await makeFlow(deps).check(null)
    expect(result).toMatchObject({ stage: 'stop' })
    expect(JSON.stringify(result)).toMatch(/does not match/)
  })

  it('with a matching card answer, compares as matched', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    const answer = `format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=${fingerprintOf(k.base64)}\nday=2027-01-05\n`
    const { deps } = depsFor(fake, { 'ssh-answer.txt': answer })
    expect(await makeFlow(deps).check(null)).toMatchObject({ stage: 'compare', matched: true })
  })

  it('stops on a changed host key that we already saved for this address', async () => {
    const fake = fakeRun()
    const saved = makeKey()
    const other = makeKey()
    writeFileSync(join(dir, 'known_hosts'), `192.168.1.20 ssh-ed25519 ${saved.base64}\n`)
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${other.line}\n` })
    const { deps } = depsFor(fake, {})
    const result = await makeFlow(deps).check('192.168.1.20')
    expect(result).toMatchObject({ stage: 'stop' })
    expect(JSON.stringify(result)).toMatch(/has changed/)
  })
})

describe('the accept step and the fixed ssh call', () => {
  it('saves the key line, then runs ssh with the exact argument list', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'ok', stdout: '' })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    await flow.check('192.168.1.20')
    const result = await flow.accept()
    expect(result).toEqual({ stage: 'connected', address: '192.168.1.20' })
    expect(readFileSync(join(dir, 'known_hosts'), 'utf8')).toBe(`192.168.1.20 ssh-ed25519 ${k.base64}\n`)
    const sshCall = fake.calls.find((c) => c.file === 'ssh')!
    expect(sshCall.args).toEqual([
      '-i', join(dir, 'id_ed25519'),
      '-o', 'IdentitiesOnly=yes',
      '-o', `UserKnownHostsFile=${join(dir, 'known_hosts')}`,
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

  it('says connected only after the check passed in this session', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'failed' })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.check('192.168.1.20')
    const result = await flow.accept()
    expect(result).toMatchObject({ stage: 'stop' })
    expect((await flow.status()).view.kind).not.toBe('connected')
  })

  it('refuses to accept with nothing waiting', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {})
    expect(await makeFlow(deps).accept()).toMatchObject({ stage: 'stop' })
  })

  it('shows the command with the key path and no key text, once connected', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'ok', stdout: '' })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    await flow.check('192.168.1.20')
    await flow.accept()
    const s = await flow.status()
    expect(s.command).toContain('ark@192.168.1.20')
    expect(s.command).not.toContain(PRIVATE_MARK)
  })
})

describe('forgetting this computer', () => {
  it('removes only our own key files and known hosts, and keeps other files', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    writeFileSync(join(dir, 'known_hosts'), 'x')
    writeFileSync(join(dir, 'keep-me.txt'), 'y')
    await flow.forget()
    expect(existsSync(join(dir, 'id_ed25519'))).toBe(false)
    expect(existsSync(join(dir, 'id_ed25519.pub'))).toBe(false)
    expect(existsSync(join(dir, 'known_hosts'))).toBe(false)
    expect(readFileSync(join(dir, 'keep-me.txt'), 'utf8')).toBe('y')
  })
})

describe('the private key never reaches an answer', () => {
  it('keeps the private marker out of status, check and accept results', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'ok', stdout: '' })
    const { deps, written } = depsFor(fake, {})
    const flow = makeFlow(deps)
    const seen: string[] = []
    seen.push(JSON.stringify(await flow.setWish({ kind: 'on' }, true)))
    seen.push(JSON.stringify(await flow.status()))
    seen.push(JSON.stringify(await flow.check('192.168.1.20')))
    seen.push(JSON.stringify(await flow.accept()))
    seen.push(...written)
    for (const text of seen) expect(text).not.toContain(PRIVATE_MARK)
  })
})

describe('fingerprint comparison', () => {
  it('matches only an exact fingerprint text', () => {
    const fp = fingerprintOf(makeKey().base64)
    expect(fingerprintMatch(fp, fp)).toBe(true)
    expect(fingerprintMatch(fp, `${fp}x`)).toBe(false)
    expect(fingerprintMatch(fp, null)).toBe(false)
  })
})
