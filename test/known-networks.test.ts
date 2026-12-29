import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KeptStore, KEPT_FILE, type KeyVault } from '../src/core/known-networks'
import { wifiActions } from '../src/main/tools/wifi-file'
import type { Drive } from '../src/core/types'
import type { ToolContext } from '../src/core/tool-types'

// Obviously fake words. They are not a real password or key, and never leave this file.
const FAKE_NAME = 'Fake Test Network'
const FAKE_PASS = 'FakeWordsOnly9'
const ODD_NAMES = ['Café Fake 🛜 #2', 'Fake & (odd) name: one', "Fake's Net", 'Fake  double  space', '日本 fake']

/** A fake key store: the bytes are XORed, so the text never shows in the file. Not real encryption. */
function fakeVault(options: { available?: boolean; open?: boolean } = {}): KeyVault & { calls: number } {
  const xor = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a))
  const vault = {
    calls: 0,
    problem: () => (options.available === false ? 'This computer has no secure key store for this app, so the password is not kept.' : null),
    seal(text: string) {
      vault.calls++
      return xor(Buffer.from(text, 'utf8'))
    },
    open(sealed: Buffer) {
      if (options.open === false) throw new Error('cannot open')
      return xor(sealed).toString('utf8')
    }
  }
  return vault
}

let root: string
let appDir: string
let file: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-known-'))
  appDir = join(root, 'app')
  await mkdir(appDir)
  file = join(appDir, KEPT_FILE)
  games = join(root, 'EASYROMS')
  await mkdir(join(games, 'tools'), { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('kept networks on disk', () => {
  it('keeps the password only as sealed bytes, never as text on disk', async () => {
    const store = new KeptStore(file, fakeVault(), () => 1000)
    const kept = await store.keep(FAKE_NAME, FAKE_PASS)
    expect(kept.status).toBe('kept')
    const bytes = await readFile(file)
    expect(bytes.includes(Buffer.from(FAKE_PASS))).toBe(false)
    expect(bytes.includes(Buffer.from(FAKE_NAME))).toBe(false)
    expect(await readdir(appDir)).toEqual([KEPT_FILE])
  })

  it('keeps nothing and writes no file when the key store is not available', async () => {
    const store = new KeptStore(file, fakeVault({ available: false }), () => 1000)
    expect(store.keepProblem()).toMatch(/secure key store/)
    const result = await store.keep(FAKE_NAME, FAKE_PASS)
    expect(result).toMatchObject({ status: 'not-kept' })
    expect(await readdir(appDir)).toEqual([])
    expect(await store.list()).toMatchObject({ status: 'none', networks: [] })
  })

  it('sets a damaged file aside and keeps its bytes under a dated name', async () => {
    const damaged = Buffer.from('not a sealed list at all')
    await writeFile(file, damaged)
    const store = new KeptStore(file, fakeVault(), () => 4242)
    expect(await store.list()).toMatchObject({ status: 'none', networks: [] })
    const names = await readdir(appDir)
    expect(names).toEqual([`${KEPT_FILE}.damaged-4242`])
    expect(await readFile(join(appDir, names[0]!))).toEqual(damaged)
  })

  it('sets aside a file whose sealed bytes open to something that is not a list', async () => {
    const vault = fakeVault()
    await writeFile(file, vault.seal('{"format":1,"networks":[{"id":"zz","name":"x","pass":"y","lastUsed":1}]}'))
    const store = new KeptStore(file, vault, () => 7)
    expect(await store.list()).toMatchObject({ status: 'none' })
    expect(await readdir(appDir)).toEqual([`${KEPT_FILE}.damaged-7`])
  })

  it('leaves the file alone when the key store cannot open it, and opens it again later', async () => {
    const good = new KeptStore(file, fakeVault(), () => 1)
    await good.keep(FAKE_NAME, FAKE_PASS)
    const store = new KeptStore(file, fakeVault({ open: false }), () => 9)
    expect(await store.list()).toMatchObject({ status: 'unreadable', networks: [] })
    expect(await store.keep('Another Fake Net', FAKE_PASS)).toMatchObject({ status: 'not-kept' })
    expect(await readdir(appDir)).toEqual([KEPT_FILE])
    expect((await good.list()).networks.map((n) => n.name)).toEqual([FAKE_NAME])
  })

  it('"Forget all" also removes a file that cannot be opened and the copies set aside, and nothing else', async () => {
    await writeFile(join(appDir, `${KEPT_FILE}.damaged-42`), 'x')
    await writeFile(join(appDir, 'theme.json'), '{}')
    await new KeptStore(file, fakeVault(), () => 1).keep(FAKE_NAME, FAKE_PASS)
    expect(await new KeptStore(file, fakeVault({ open: false }), () => 9).forgetAll()).toBe(0)
    expect(await readdir(appDir)).toEqual(['theme.json'])
  })

  it('never shows a file that cannot be read as an empty list', async () => {
    await mkdir(file) // a folder where the file should be: reading it fails
    const store = new KeptStore(file, fakeVault(), () => 1)
    const list = await store.list()
    expect(list.status).toBe('unreadable')
    expect(list.networks).toEqual([])
    expect(JSON.stringify(list)).not.toMatch(/none|empty/i)
    // Nothing was moved or deleted.
    expect(await readdir(appDir)).toEqual([KEPT_FILE])
  })

  it('lists names and dates only, newest used first, and never a password', async () => {
    let clock = 100
    const timed = new KeptStore(file, fakeVault(), () => clock)
    await timed.keep(FAKE_NAME, FAKE_PASS)
    clock = 300
    await timed.keep(ODD_NAMES[0]!, 'FakeOtherWords8')
    clock = 200
    const first = await timed.list()
    expect(first.status).toBe('ok')
    if (first.status !== 'ok') return
    expect(first.networks.map((n) => n.name)).toEqual([ODD_NAMES[0], FAKE_NAME])
    expect(JSON.stringify(first)).not.toContain(FAKE_PASS)
    expect(JSON.stringify(first)).not.toContain('FakeOtherWords8')
    expect(Object.keys(first.networks[0]!).sort()).toEqual(['id', 'lastUsed', 'name'])
  })

  it('keeps odd names exactly, and refuses a name the handheld cannot read', async () => {
    const store = new KeptStore(file, fakeVault(), () => 1)
    for (const name of ODD_NAMES) expect(await store.keep(name, FAKE_PASS)).toMatchObject({ status: 'kept' })
    const list = await store.list()
    expect(list.status === 'ok' && list.networks.map((n) => n.name).sort()).toEqual([...ODD_NAMES].sort())
    expect(await store.keep('Fake "quoted" name', FAKE_PASS)).toMatchObject({ status: 'not-kept' })
    expect(await store.keep(FAKE_NAME, 'short')).toMatchObject({ status: 'not-kept' })
  })

  it('replaces the password when the same name is kept again', async () => {
    const store = new KeptStore(file, fakeVault(), () => 1)
    const a = await store.keep(FAKE_NAME, FAKE_PASS)
    const b = await store.keep(FAKE_NAME, 'FakeWordsOnly10')
    expect(a.status === 'kept' && b.status === 'kept' && a.id === b.id).toBe(true)
    expect(await store.find(a.status === 'kept' ? a.id : '')).toMatchObject({ pass: 'FakeWordsOnly10' })
  })

  it('forget removes one network, and the file when none are left', async () => {
    const store = new KeptStore(file, fakeVault(), () => 1)
    const a = await store.keep(FAKE_NAME, FAKE_PASS)
    const b = await store.keep(ODD_NAMES[1]!, FAKE_PASS)
    if (a.status !== 'kept' || b.status !== 'kept') throw new Error('setup')
    expect(await store.forget(a.id)).toBe('forgotten')
    expect(await store.find(a.id)).toBeNull()
    expect(await store.find(b.id)).not.toBeNull()
    expect(await store.forget(a.id)).toBe('missing')
    expect(await store.forget(b.id)).toBe('forgotten')
    expect(await readdir(appDir)).toEqual([])
  })

  it('forget all removes every network', async () => {
    const store = new KeptStore(file, fakeVault(), () => 1)
    await store.keep(FAKE_NAME, FAKE_PASS)
    await store.keep(ODD_NAMES[2]!, FAKE_PASS)
    expect(await store.forgetAll()).toBe(2)
    expect(await store.list()).toMatchObject({ status: 'none' })
  })

  it('refuses an id that is not in the expected form', async () => {
    const store = new KeptStore(file, fakeVault(), () => 1)
    await store.keep(FAKE_NAME, FAKE_PASS)
    expect(await store.find('../../etc/passwd')).toBeNull()
    expect(await store.forget('nothing-here')).toBe('missing')
  })
})

/** A fake context: the card is real (a temp folder), the ledger is kept in a list for the checks. */
function contextWith(records: Array<Record<string, unknown>>): ToolContext {
  return {
    drive,
    vault: root,
    signal: new AbortController().signal,
    progress: () => undefined,
    change: async (task) => task(),
    record: async (entry) => {
      records.push({ ...entry })
    },
    askSave: async () => null,
    askOpen: async () => []
  }
}

describe('the window never gets a password', () => {
  it('writes a kept network from its id, and every answer and record is free of the password', async () => {
    const store = new KeptStore(file, fakeVault(), () => 5)
    const kept = await store.keep(FAKE_NAME, FAKE_PASS)
    if (kept.status !== 'kept') throw new Error('setup')
    const actions = wifiActions(async () => store)
    const records: Array<Record<string, unknown>> = []
    const context = contextWith(records)
    const answers: unknown[] = []

    answers.push(await actions.known!(context, {}))
    answers.push(await actions.check!(context, { knownId: kept.id }))
    answers.push(await actions.check!(context, { knownId: 'ffffffffffffffff' }))
    answers.push(await actions.write!(context, { knownId: kept.id }))
    answers.push(await actions.write!(context, { knownId: kept.id }))
    answers.push(await actions.write!(context, { ssid: FAKE_NAME, pass: 'short', keep: true }))

    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain(FAKE_PASS)
    expect(JSON.stringify(records)).not.toContain(FAKE_PASS)
    // The card did get the file the first time (the password is on the card, as the handheld needs it).
    expect(await readFile(join(games, 'tools', 'wifikeyfile.txt'), 'utf8')).toContain(FAKE_PASS)
  })

  it('a typed network with keep ticked is kept after the card is written, and the answer says so', async () => {
    const store = new KeptStore(file, fakeVault(), () => 5)
    const actions = wifiActions(async () => store)
    const records: Array<Record<string, unknown>> = []
    const context = contextWith(records)
    const answer = await actions.write!(context, { ssid: ODD_NAMES[0], pass: FAKE_PASS, keep: true })
    expect(answer).toMatchObject({ status: 'done', keep: 'kept' })
    expect(JSON.stringify(answer)).not.toContain(FAKE_PASS)
    const list = await store.list()
    expect(list.status === 'ok' && list.networks[0]?.name).toBe(ODD_NAMES[0])
  })

  it('writes the card and says why nothing was kept when the key store is off', async () => {
    const store = new KeptStore(file, fakeVault({ available: false }), () => 5)
    const actions = wifiActions(async () => store)
    const records: Array<Record<string, unknown>> = []
    const answer = await actions.write!(contextWith(records), { ssid: FAKE_NAME, pass: FAKE_PASS, keep: true })
    expect(answer).toMatchObject({ status: 'done', keep: 'not-kept' })
    expect(JSON.stringify(answer)).toMatch(/secure key store/)
    expect(JSON.stringify(answer)).not.toContain(FAKE_PASS)
    expect(await readdir(appDir)).not.toContain(KEPT_FILE)
    expect(await readFile(join(games, 'tools', 'wifikeyfile.txt'), 'utf8')).toContain(FAKE_PASS)
  })

  it('forget and forget all answer without any password', async () => {
    const store = new KeptStore(file, fakeVault(), () => 5)
    const kept = await store.keep(FAKE_NAME, FAKE_PASS)
    if (kept.status !== 'kept') throw new Error('setup')
    const actions = wifiActions(async () => store)
    const context = contextWith([])
    const answers = [
      await actions.forget!(context, { knownId: kept.id }),
      await actions.forget!(context, { knownId: kept.id }),
      await actions.forgetAll!(context, {})
    ]
    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain(FAKE_PASS)
    expect(answers[0]).toEqual({ status: 'forgotten' })
    expect(answers[1]).toEqual({ status: 'missing' })
  })
})
