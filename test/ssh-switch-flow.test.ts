import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CHANGE_LINE, fingerprintMatch, makeFlow, type CardPort, type HelperState, type SshDeps, type SshSession } from '../src/core/ssh-switch-flow'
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
    // Windows only: the command that makes the key file private.
    if (file === 'icacls' && !answers.has(file)) return { code: 'ok', stdout: '' }
    return answers.get(file) ?? { code: 'failed' }
  }
  return { run, calls, set: (file, result) => answers.set(file, result) }
}

/** A card port over a fake file set. A write replaces the request and removes the answer, as the real write does. */
function cardWith(files: Record<string, string>) {
  const store: Record<string, string> = { ...files }
  const written: string[] = []
  const card: CardPort = {
    read: async (name) => (name in store ? store[name]! : null),
    writeRequest: async (text) => {
      written.push(text)
      store['ssh-request.txt'] = text
      delete store['ssh-answer.txt']
      return { ok: true }
    }
  }
  return { card, written, store }
}

/** Windows paths are written with forward slashes in an ssh config. */
const asWritten = (path: string) => (process.platform === 'win32' ? path.replace(/\\/g, '/') : path)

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
  const { card, written, store } = cardWith(files)
  const deps: SshDeps = {
    session,
    cardKey: 'card-A',
    dataDir: dir,
    platform: process.platform,
    run: fake.run,
    card,
    wifi: async () => 'built-in',
    helper: async (): Promise<HelperState> => 'ready',
    now: () => new Date('2027-01-05T10:00:00Z'),
    ...extra
  }
  return { deps, written, store }
}

const ANSWER_FOR = (fp: string, address = '192.168.1.20') =>
  `format=1\nstate=on\naddress=${address}\nport=22\nfingerprint=${fp}\nday=2027-01-05\n`

describe('the view and the needs', () => {
  it('shows off when nothing is asked', async () => {
    const { deps } = depsFor(fakeRun(), {})
    expect((await makeFlow(deps).status()).view).toEqual({ kind: 'off' })
  })

  it('says the app is waiting to be opened, not missing, and offers no add for it', async () => {
    const { deps } = depsFor(fakeRun(), {}, { helper: async () => 'waiting' })
    const s = await makeFlow(deps).status()
    const app = s.needs.find((n) => n.id === 'app')!
    expect(app.text).toBe('Open RK3326 Studio once from Tools on the handheld.')
    expect(app.action).toBeUndefined()
    expect(s.switchBlocked).toBe(false)
  })

  it('offers to add the app when it is not on the card, and blocks the switch', async () => {
    const { deps } = depsFor(fakeRun(), {}, { helper: async () => 'not-installed' })
    const s = await makeFlow(deps).status()
    expect(s.needs.find((n) => n.id === 'app')).toMatchObject({ ok: false, action: 'add' })
    expect(s.switchBlocked).toBe(true)
  })

  it('offers to update an outdated app', async () => {
    const { deps } = depsFor(fakeRun(), {}, { helper: async () => 'outdated' })
    expect((await makeFlow(deps).status()).needs.find((n) => n.id === 'app')).toMatchObject({ action: 'update' })
  })

  it('explains Wi-Fi "none" and does not block on "not checked"', async () => {
    const none = depsFor(fakeRun(), {}, { wifi: async () => 'none' }).deps
    expect((await makeFlow(none).status()).needs.find((n) => n.id === 'wifi')?.text).toMatch(/USB Wi-Fi adapter/)
    const unchecked = depsFor(fakeRun(), {}, { wifi: async () => 'not-checked' }).deps
    expect((await makeFlow(unchecked).status()).needs.find((n) => n.id === 'wifi')?.ok).toBeNull()
  })

  it('says probably for the parts line only when the handheld started after the request (by value, not by date order)', async () => {
    const fake = fakeRun()
    // No saved request: the line is not shown as newer.
    const none = depsFor(fake, { 'handheld-changes.txt': `${CHANGE_LINE}\n`, 'helper.json': '{"time": "2026-01-01T00:00:00Z"}' }).deps
    expect((await makeFlow(none).status()).needs.find((n) => n.id === 'parts')?.ok).toBe(true)
    // A request saved when the handheld's start time was X. Now it is Y: different, so newer.
    const saved = { 'card-A': { requestAt: '2026-06-01T00:00:00.000Z', helperTime: '2026-01-01T00:00:00Z' } }
    writeFileSync(join(dir, 'ssh-state.json'), JSON.stringify({ cards: saved }))
    const newer = depsFor(fake, { 'handheld-changes.txt': `${CHANGE_LINE}\n`, 'helper.json': '{"time": "2027-01-01T00:00:00Z"}' }).deps
    const parts = (await makeFlow(newer).status()).needs.find((n) => n.id === 'parts')!
    expect(parts.ok).toBe(false)
    expect(parts.text).toMatch(/probably/)
    expect(parts.text).toMatch(/Neither is confirmed/)
    // The same start time as at the request: not newer, even if the clock says a later day.
    const same = depsFor(fake, { 'handheld-changes.txt': `${CHANGE_LINE}\n`, 'helper.json': '{"time": "2026-01-01T00:00:00Z"}' }).deps
    expect((await makeFlow(same).status()).needs.find((n) => n.id === 'parts')?.ok).toBe(true)
  })

  it('shows "started, no answer" with the Wi-Fi advice, when started since the request and nothing reported', async () => {
    const saved = { 'card-A': { requestAt: '2026-06-01T00:00:00.000Z', helperTime: '2026-01-01T00:00:00Z' } }
    writeFileSync(join(dir, 'ssh-state.json'), JSON.stringify({ cards: saved }))
    const { deps } = depsFor(fakeRun(), { 'ssh-request.txt': 'format=1\nwish=on\nkey=x\n', 'helper.json': '{"time": "2027-01-01T00:00:00Z"}' })
    expect((await makeFlow(deps).status()).view).toEqual({ kind: 'started-no-answer' })
  })

  it('keeps per-card state apart: another card with no saved state is not "started since"', async () => {
    writeFileSync(join(dir, 'ssh-state.json'), JSON.stringify({ cards: { 'card-A': { requestAt: '2026-06-01T00:00:00.000Z', helperTime: '2026-01-01T00:00:00Z' } } }))
    const { deps } = depsFor(fakeRun(), { 'ssh-request.txt': 'format=1\nwish=on\nkey=x\n', 'helper.json': '{"time": "2027-01-01T00:00:00Z"}' }, { cardKey: 'card-B' })
    expect((await makeFlow(deps).status()).view).toEqual({ kind: 'asked', wish: 'on' })
  })
})

describe('turning on and off', () => {
  it('needs the box ticked before on', async () => {
    const { deps, written } = depsFor(fakeRun(), {})
    expect((await makeFlow(deps).setWish({ kind: 'on' }, false)).ok).toBe(false)
    expect(written).toEqual([])
  })

  it('refuses on while the handheld app is not on the card', async () => {
    const { deps, written } = depsFor(fakeRun(), {}, { helper: async () => 'not-installed' })
    expect(await makeFlow(deps).setWish({ kind: 'on' }, true)).toEqual({ ok: false, reason: 'Add the handheld app to the card first.' })
    expect(written).toEqual([])
  })

  it('writes the exact request bytes with the public key only', async () => {
    const { deps, written } = depsFor(fakeRun(), {})
    expect(await makeFlow(deps).setWish({ kind: 'on' }, true)).toEqual({ ok: true })
    expect(written[0]).toMatch(/^format=1\nwish=on\nkey=ssh-ed25519 [A-Za-z0-9+/]{68}\n$/)
    expect(written[0]).not.toContain(PRIVATE_MARK)
  })

  it('turns off by reusing the key line already on the card, with no ssh-keygen at all', async () => {
    const key = makeKey().line
    const fake = fakeRun()
    fake.run = async (file) => {
      if (file === 'ssh-keygen') return { code: 'missing' }
      return { code: 'failed' }
    }
    const { deps, written } = depsFor(fake, { 'ssh-request.txt': `format=1\nwish=on\nkey=${key}\n` })
    expect(await makeFlow(deps).setWish({ kind: 'off' }, true)).toEqual({ ok: true })
    expect(written[0]).toBe(`format=1\nwish=off\nkey=${key}\n`)
  })

  it('says so when the card write fails, and saves no state', async () => {
    const { deps } = depsFor(fakeRun(), {})
    deps.card = { read: async () => null, writeRequest: async () => ({ ok: false, reason: 'The file could not be written.' }) }
    expect(await makeFlow(deps).setWish({ kind: 'on' }, true)).toEqual({ ok: false, reason: 'The file could not be written.' })
    expect(existsSync(join(dir, 'ssh-state.json'))).toBe(false)
  })

  it('says ssh-keygen is missing in plain words and writes nothing', async () => {
    const fake = fakeRun()
    fake.run = async () => ({ code: 'missing' })
    const { deps, written } = depsFor(fake, {})
    expect(await makeFlow(deps).setWish({ kind: 'on' }, true)).toEqual({ ok: false, reason: expect.stringMatching(/ssh-keygen is not on this computer/) })
    expect(written).toEqual([])
  })

  it('clears a connection and a waiting code on every on, off', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'ok', stdout: '' })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    await flow.check('192.168.1.20')
    await flow.accept()
    expect(session.connected).toBe('192.168.1.20')
    await flow.setWish({ kind: 'off' }, true)
    expect(session.connected).toBeNull()
    expect(session.pending).toBeNull()
  })
})

describe('checking the connection', () => {
  it('refuses a public, odd or option-like address before anything runs', async () => {
    for (const address of ['8.8.8.8', '-oProxyCommand=x', '192.168.1.1 x', 'fe80::1']) {
      const fake = fakeRun()
      const { deps } = depsFor(fake, {})
      expect((await makeFlow(deps).check(address)).stage).toBe('stop')
      expect(fake.calls.some((c) => c.file === 'ssh-keyscan')).toBe(false)
    }
  })

  it('reports a missing or timed-out keyscan plainly', async () => {
    const fake = fakeRun()
    fake.set('ssh-keyscan', { code: 'missing' })
    const { deps } = depsFor(fake, {})
    expect((await makeFlow(deps).check('192.168.1.20')).stage).toBe('stop')
    fake.set('ssh-keyscan', { code: 'timeout' })
    expect((await makeFlow(deps).check('192.168.1.20')).stage).toBe('stop')
  })

  it('refuses odd keyscan output', async () => {
    const fake = fakeRun()
    fake.set('ssh-keyscan', { code: 'ok', stdout: 'garbage\n' })
    const { deps } = depsFor(fake, {})
    expect((await makeFlow(deps).check('192.168.1.20')).stage).toBe('stop')
  })

  it('without a card answer, shows a 16-digit code to compare and does not run ssh', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    const { deps } = depsFor(fake, {})
    const result = await makeFlow(deps).check('192.168.1.20')
    expect(result).toMatchObject({ stage: 'compare', address: '192.168.1.20', matched: false, changed: false, shortCode: shortCodeOf(fingerprintOf(k.base64)) })
    expect(fake.calls.some((c) => c.file === 'ssh')).toBe(false)
  })

  it('compares with the card answer even when the address differs (addresses change)', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `10.0.0.9 ${k.line}\n` })
    const { deps } = depsFor(fake, { 'ssh-answer.txt': ANSWER_FOR(fingerprintOf(k.base64), '192.168.1.20') })
    expect(await makeFlow(deps).check('10.0.0.9')).toMatchObject({ stage: 'compare', matched: true })
  })

  it('stops with a warning when the card answer has a different key, whatever the address', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    const { deps } = depsFor(fake, { 'ssh-answer.txt': ANSWER_FOR(fingerprintOf(makeKey().base64)) })
    const result = await makeFlow(deps).check(null)
    expect(result).toMatchObject({ stage: 'stop' })
    expect(JSON.stringify(result)).toMatch(/does not match/)
  })

  it('a changed host key is shown as a warning, then compared, and not saved until accept', async () => {
    const fake = fakeRun()
    const saved = makeKey()
    const other = makeKey()
    writeFileSync(join(dir, 'known_hosts'), `192.168.1.20 ssh-ed25519 ${saved.base64}\n`)
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${other.line}\n` })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    const result = await flow.check('192.168.1.20')
    expect(result).toMatchObject({ stage: 'compare', changed: true, matched: false })
    expect(JSON.stringify(result)).toMatch(/has changed/)
    // Not yet replaced: the saved key is still the old one.
    expect(readFileSync(join(dir, 'known_hosts'), 'utf8')).toBe(`192.168.1.20 ssh-ed25519 ${saved.base64}\n`)
    fake.set('ssh', { code: 'ok', stdout: '' })
    await flow.accept()
    expect(readFileSync(join(dir, 'known_hosts'), 'utf8')).toBe(`192.168.1.20 ssh-ed25519 ${other.base64}\n`)
  })
})

describe('the accept step and the fixed ssh call', () => {
  it('saves the key, writes our config, then runs ssh with the exact argument list', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'ok', stdout: '' })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    await flow.check('192.168.1.20')
    expect(await flow.accept()).toEqual({ stage: 'connected', address: '192.168.1.20' })
    expect(readFileSync(join(dir, 'known_hosts'), 'utf8')).toBe(`192.168.1.20 ssh-ed25519 ${k.base64}\n`)
    const config = readFileSync(join(dir, 'ssh-config'), 'utf8')
    expect(config).toContain('HostName 192.168.1.20')
    expect(config).toContain(`IdentityFile "${asWritten(join(dir, 'id_ed25519'))}"`)
    const sshCall = fake.calls.find((c) => c.file === 'ssh')!
    expect(sshCall.args).toEqual(['-F', join(dir, 'ssh-config'), '-o', 'BatchMode=yes', 'handheld', 'true'])
  })

  it('says connected only after the check passed in this session', async () => {
    const fake = fakeRun()
    const k = makeKey()
    fake.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    fake.set('ssh', { code: 'failed' })
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.check('192.168.1.20')
    expect(await flow.accept()).toMatchObject({ stage: 'stop' })
    expect((await flow.status()).view.kind).not.toBe('connected')
  })

  it('refuses to accept with nothing waiting', async () => {
    expect(await makeFlow(depsFor(fakeRun(), {}).deps).accept()).toMatchObject({ stage: 'stop' })
  })

  it('shows the terminal command with the config path, and no key text, once connected', async () => {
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
    expect(s.command).toBe(`ssh -F '${join(dir, 'ssh-config')}' handheld`)
    expect(s.command).not.toContain(PRIVATE_MARK)
  })
})

describe('forgetting this computer', () => {
  it('removes only our own key files, known hosts and config, and keeps other files', async () => {
    const fake = fakeRun()
    const { deps } = depsFor(fake, {})
    const flow = makeFlow(deps)
    await flow.setWish({ kind: 'on' }, true)
    writeFileSync(join(dir, 'known_hosts'), 'x')
    writeFileSync(join(dir, 'ssh-config'), 'x')
    writeFileSync(join(dir, 'keep-me.txt'), 'y')
    await flow.forget()
    for (const name of ['id_ed25519', 'id_ed25519.pub', 'known_hosts', 'ssh-config']) expect(existsSync(join(dir, name))).toBe(false)
    expect(readFileSync(join(dir, 'keep-me.txt'), 'utf8')).toBe('y')
  })
})

describe('the private key never reaches an answer', () => {
  it('keeps the private marker out of every result and every write', async () => {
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
