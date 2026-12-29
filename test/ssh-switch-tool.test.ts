import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'
import type { Run, RunResult } from '../src/core/ssh-switch'
import { fingerprintOf } from '../src/core/ssh-switch'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))

// The handheld's app state is set by each test: the real readHandheld needs a real start. Everything else is real.
const helperState = vi.hoisted(() => ({ value: 'ready' as 'not-installed' | 'waiting' | 'ready' | 'outdated' }))
vi.mock('../src/core/handheld', async (original) => {
  const real = await original<typeof import('../src/core/handheld')>()
  return {
    ...real,
    readHandheld: async () => ({ helper: helperState.value }),
    installHelper: async () => ({ status: 'done' as const })
  }
})

const { sshActions } = await import('../src/main/tools/ssh-switch')

const PRIVATE_MARK = 'PRIVATE-TOOL-BYTES-DO-NOT-LEAK'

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

let root: string
let games: string
let dataDir: string
let answers: Map<string, RunResult>
let calls: { file: string; args: string[] }[]

function run(): Run {
  return async (file, args) => {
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
}

function drive(id = 'card-1'): Drive {
  return {
    id,
    name: 'Test card',
    size: 16_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 16_000_000_000, mountPath: games }]
  }
}

function contextFor(d: Drive) {
  const records: Record<string, unknown>[] = []
  const context: ToolContext = {
    drive: d,
    vault: root,
    signal: new AbortController().signal,
    progress: () => {},
    change: async (task) => task(),
    record: async (entry) => {
      records.push(entry as unknown as Record<string, unknown>)
    },
    askSave: async () => null,
    askOpen: async () => []
  }
  return { context, records }
}

function env() {
  return { dataDir, platform: process.platform, run: run(), now: () => new Date('2027-01-05T10:00:00Z') }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ssh-tool-'))
  games = join(root, 'games')
  dataDir = join(root, 'app-data')
  mkdirSync(join(games, 'rk3326-studio'), { recursive: true })
  answers = new Map()
  calls = []
  helperState.value = 'ready'
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const studio = () => join(games, 'rk3326-studio')

describe('the window actions', () => {
  it('status reads the card and reports the switch blocked when the app is not on the card', async () => {
    helperState.value = 'not-installed'
    const actions = sshActions(env())
    const { context } = contextFor(drive())
    const result = (await actions.status!(context, undefined)) as { switchBlocked: boolean; view: { kind: string } }
    expect(result.switchBlocked).toBe(true)
    expect(result.view.kind).toBe('off')
  })

  it('on needs the box ticked, writes the request, and records one ledger line with no key text', async () => {
    const actions = sshActions(env())
    const { context, records } = contextFor(drive())
    expect(await actions.on!(context, { confirmed: false })).toEqual({ ok: false, reason: 'Tick the box first.' })
    expect(existsSync(join(studio(), 'ssh-request.txt'))).toBe(false)
    expect(await actions.on!(context, { confirmed: true })).toEqual({ ok: true })
    const text = readFileSync(join(studio(), 'ssh-request.txt'), 'utf8')
    expect(text).toMatch(/^format=1\nwish=on\nkey=ssh-ed25519 [A-Za-z0-9+/]{68}\n$/)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ action: 'add', result: 'done' })
    expect(JSON.stringify(records)).not.toContain(PRIVATE_MARK)
  })

  it('on is refused, and nothing is written, while the handheld app is not on the card', async () => {
    helperState.value = 'not-installed'
    const actions = sshActions(env())
    const { context, records } = contextFor(drive())
    expect(await actions.on!(context, { confirmed: true })).toEqual({ ok: false, reason: 'Add the handheld app to the card first.' })
    expect(existsSync(join(studio(), 'ssh-request.txt'))).toBe(false)
    expect(records).toEqual([])
  })

  it('every request removes the old answer, in the same write', async () => {
    const actions = sshActions(env())
    const { context } = contextFor(drive())
    writeFileSync(join(studio(), 'ssh-answer.txt'), 'format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=SHA256:x\nday=2027-01-05\n')
    await actions.off!(context, undefined)
    expect(existsSync(join(studio(), 'ssh-answer.txt'))).toBe(false)
    expect(readFileSync(join(studio(), 'ssh-request.txt'), 'utf8')).toMatch(/^format=1\nwish=off\n/)
  })

  it('an answer that is a link is never followed or removed (the write is refused)', async () => {
    const actions = sshActions(env())
    const { context, records } = contextFor(drive())
    const target = join(root, 'elsewhere.txt')
    writeFileSync(target, 'keep')
    const { symlinkSync } = await import('node:fs')
    symlinkSync(target, join(studio(), 'ssh-answer.txt'))
    const result = await actions.off!(context, undefined)
    expect(result).toEqual({ ok: false, reason: 'The file could not be written.' })
    expect(readFileSync(target, 'utf8')).toBe('keep')
    expect(records[0]).toMatchObject({ result: 'failed' })
  })

  it('a card pulled during the write is reported as failed, with a ledger line, and nothing is kept', async () => {
    const actions = sshActions(env())
    const d = drive()
    const { context, records } = contextFor(d)
    context.change = async (task) => {
      rmSync(games, { recursive: true, force: true })
      return task()
    }
    const result = await actions.on!(context, { confirmed: true })
    expect(result).toMatchObject({ ok: false })
    expect(records[0]).toMatchObject({ result: 'failed' })
    expect(JSON.stringify(result) + JSON.stringify(records)).not.toContain(PRIVATE_MARK)
  })

  it('check and accept connect through the fixed call and set connected only then', async () => {
    const actions = sshActions(env())
    const { context } = contextFor(drive())
    const k = makeKey()
    answers.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    answers.set('ssh', { code: 'ok', stdout: '' })
    await actions.on!(context, { confirmed: true })
    const compare = (await actions.check!(context, { address: '192.168.1.20' })) as { stage: string; shortCode: string }
    expect(compare.stage).toBe('compare')
    expect(compare.shortCode).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/)
    expect(await actions.accept!(context, undefined)).toEqual({ stage: 'connected', address: '192.168.1.20' })
    const status = (await actions.status!(context, undefined)) as { view: { kind: string }; command: string }
    expect(status.view).toEqual({ kind: 'connected', address: '192.168.1.20' })
    expect(status.command).toBe(`ssh -F '${join(dataDir, 'ssh-config')}' handheld`)
  })

  it('the connection is per card: a check on one card does not show on another', async () => {
    const actions = sshActions(env())
    const a = contextFor(drive('card-a')).context
    const b = contextFor(drive('card-b')).context
    const k = makeKey()
    answers.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    answers.set('ssh', { code: 'ok', stdout: '' })
    await actions.on!(a, { confirmed: true })
    await actions.check!(a, { address: '192.168.1.20' })
    await actions.accept!(a, undefined)
    expect(((await actions.status!(a, undefined)) as { view: { kind: string } }).view.kind).toBe('connected')
    expect(((await actions.status!(b, undefined)) as { view: { kind: string } }).view.kind).not.toBe('connected')
  })

  it('a card answer with another key stops the check, and nothing is connected', async () => {
    const actions = sshActions(env())
    const { context } = contextFor(drive())
    const k = makeKey()
    answers.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    writeFileSync(join(studio(), 'ssh-answer.txt'), `format=1\nstate=on\naddress=192.168.1.20\nport=22\nfingerprint=${fingerprintOf(makeKey().base64)}\nday=2027-01-05\n`)
    const result = (await actions.check!(context, { address: null })) as { stage: string; message: string }
    expect(result.stage).toBe('stop')
    expect(result.message).toMatch(/does not match/)
  })

  it('off works with ssh-keygen missing, by reusing the card request key', async () => {
    const actions = sshActions(env())
    const { context } = contextFor(drive())
    await actions.on!(context, { confirmed: true })
    answers.clear()
    const missing: Run = async (file, args) => {
      calls.push({ file, args })
      return file === 'ssh-keygen' ? { code: 'missing' } : { code: 'failed' }
    }
    const offEnv = { ...env(), run: missing }
    expect(await sshActions(offEnv).off!(context, undefined)).toEqual({ ok: true })
    expect(readFileSync(join(studio(), 'ssh-request.txt'), 'utf8')).toMatch(/^format=1\nwish=off\nkey=ssh-ed25519 /)
  })

  it('forget needs a confirm, removes only our files, and clears the connection', async () => {
    const actions = sshActions(env())
    const { context } = contextFor(drive())
    await actions.on!(context, { confirmed: true })
    expect(await actions.forget!(context, { confirmed: false })).toEqual({ ok: false, message: 'Confirm first.' })
    expect(existsSync(join(dataDir, 'id_ed25519'))).toBe(true)
    writeFileSync(join(dataDir, 'keep.txt'), 'k')
    expect(await actions.forget!(context, { confirmed: true })).toEqual({ ok: true })
    expect(existsSync(join(dataDir, 'id_ed25519'))).toBe(false)
    expect(readFileSync(join(dataDir, 'keep.txt'), 'utf8')).toBe('k')
  })

  it('adding or updating the handheld app needs a yes, and only then writes', async () => {
    const actions = sshActions(env())
    const { context, records } = contextFor(drive())
    expect(await actions.addHelper!(context, { confirmed: false })).toEqual({ status: 'refused', problems: ['Say yes first.'] })
    expect(await actions.addHelper!(context, { confirmed: true })).toEqual({ status: 'done' })
    expect(records[0]).toMatchObject({ action: 'helper', result: 'done' })
  })

  it('the private key text is absent from every answer, ledger line and error', async () => {
    const actions = sshActions(env())
    const { context, records } = contextFor(drive())
    const seen: string[] = []
    const k = makeKey()
    answers.set('ssh-keyscan', { code: 'ok', stdout: `192.168.1.20 ${k.line}\n` })
    answers.set('ssh', { code: 'failed' })
    seen.push(JSON.stringify(await actions.on!(context, { confirmed: true })))
    seen.push(JSON.stringify(await actions.status!(context, undefined)))
    seen.push(JSON.stringify(await actions.check!(context, { address: '192.168.1.20' })))
    seen.push(JSON.stringify(await actions.accept!(context, undefined)))
    seen.push(JSON.stringify(await actions.check!(context, { address: '8.8.8.8' })))
    seen.push(JSON.stringify(records))
    for (const text of seen) expect(text).not.toContain(PRIVATE_MARK)
  })
})
