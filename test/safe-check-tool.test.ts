import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

// Made-up files on a made-up card. A local test server answers; the real VirusTotal is never reached.
const hoisted = vi.hoisted(() => ({ userData: '', opened: [] as string[] }))
vi.mock('electron', () => ({
  app: { getPath: () => hoisted.userData, isPackaged: false, getVersion: () => '0.0.0-test', on: () => undefined },
  shell: { openExternal: async (url: string) => void hoisted.opened.push(url) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s: string) => Buffer.from(`enc:${s}`, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8').replace(/^enc:/, ''),
  },
  ipcMain: { handle: () => undefined },
  net: { fetch: () => Promise.reject(new Error('not used in tests')) },
}))

const { tool } = await import('../src/main/tools/safe-check')

let dir = ''
let card = ''
let server: Server
let mode: (sha: string, req: IncomingMessage, res: ServerResponse) => void = () => {}
const KEY = 'a1b2c3d4'.repeat(8) // shaped like a real key; made up, only ever sent to the local server

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const files = {
  'gba/made-up-one.gba': 'made-up game one',
  'gba/made-up-two.gba': 'made-up game two',
  'ports/made-up-tool.sh': 'echo made-up port',
}
const BAD = sha(files['gba/made-up-two.gba'])
const CLEAN = sha(files['gba/made-up-one.gba'])

const answer = (malicious: number) =>
  JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious, suspicious: 0, harmless: 60, undetected: 10 } } } })

function ctx(): ToolContext {
  const drive = {
    id: 'card-test-1',
    removable: true,
    bus: 'usb',
    system: false,
    size: 4_000_000_000,
    partitions: [{ label: 'EASYROMS', mountPath: card, size: 3_900_000_000, filesystem: 'exfat' }],
  } as unknown as Drive
  const signal = new AbortController().signal
  return {
    drive,
    vault: join(dir, 'vault'),
    signal,
    progress: () => undefined,
    change: async (task: () => Promise<unknown>) => task(),
    record: async () => undefined,
    askSave: async () => null,
    askOpen: async () => [],
  } as unknown as ToolContext
}

async function call(action: string, args?: unknown) {
  const run = tool.actions[action]!
  return (await run(ctx(), args)) as Record<string, any>
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'safe-check-tool-'))
  hoisted.userData = join(dir, 'user-data')
  card = join(dir, 'card')
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(card, rel.slice(0, rel.lastIndexOf('/'))), { recursive: true })
    await writeFile(join(card, rel), text)
  }
  server = createServer((req, res) => {
    const hash = (req.url ?? '').split('/').pop() ?? ''
    mode(hash, req, res)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  process.env['RK3326_SAFE_FILES_TEST_BASE'] = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(async () => {
  delete process.env['RK3326_SAFE_FILES_TEST_BASE']
  await new Promise<void>((r) => server.close(() => r()))
  if (dir) await rm(dir, { recursive: true, force: true })
})

beforeEach(() => {
  hoisted.opened = []
  mode = (hash, _req, res) => {
    if (hash === BAD) return void res.writeHead(200, { 'content-type': 'application/json' }).end(answer(4))
    if (hash === CLEAN) return void res.writeHead(200, { 'content-type': 'application/json' }).end(answer(0))
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"code":"NotFoundError"}}')
  }
})

describe('Check this card, the tool', () => {
  it('lists programs first, reads checksums here, and sends nothing before a yes', async () => {
    const before = await readFile(join(card, 'gba/made-up-one.gba'), 'utf8')
    const started = await call('start')
    expect(started.status).toBe('ready')
    const order = started.run.items.map((i: { name: string }) => i.name)
    expect(order).toEqual(['made-up-tool.sh', 'made-up-one.gba', 'made-up-two.gba'])
    expect(started.run.items[0].words).toBe('Not checked yet')
    const refused = await call('continue')
    expect(refused.status).toBe('refused')
    expect(refused.reason).toMatch(/Say yes first/)
    // The card is not changed by looking: same file, same content.
    expect(await readFile(join(card, 'gba/made-up-one.gba'), 'utf8')).toBe(before)
  })

  it('with a yes and a key, asks in order and says each answer in the words of safe-files.ts', async () => {
    const { safeFilesService } = await import('../src/main/safe-files-ipc')
    await safeFilesService().giveConsent()
    expect((await safeFilesService().saveKey(KEY)).ok).toBe(true)
    const done = await call('continue', { kinds: ['program', 'archive', 'game'] })
    expect(done.status).toBe('done')
    const words = Object.fromEntries(done.run.items.map((i: { name: string; words: string }) => [i.name, i.words]))
    expect(words['made-up-tool.sh']).toBe('Not known there. That is not the same as safe.')
    expect(words['made-up-one.gba']).toBe('Nobody reported a problem')
    expect(words['made-up-two.gba']).toBe("4 of 74 scanners warn: don't use it")
    expect(done.run.items.find((i: { name: string }) => i.name === 'made-up-two.gba').warned).toBe(true)
  })

  it('the key is never in the window\'s view, the saved run, or the queue text', async () => {
    const view = JSON.stringify(await call('status'))
    expect(view).not.toContain(KEY)
    const runText = await readFile(join(dir, 'user-data', 'safe-check-run.json'), 'utf8')
    expect(runText).not.toContain(KEY)
    expect(await readFile(join(dir, 'user-data', 'safe-files.json'), 'utf8')).not.toContain(KEY)
  })

  it('a reached limit pauses and gives the time it goes on', async () => {
    // A file not answered yet, so the next question goes to the server, which now says the limit is reached.
    await writeFile(join(card, 'gba/made-up-three.gba'), 'made-up game three')
    await call('start')
    mode = (_hash, _req, res) => void res.writeHead(429, { 'content-type': 'application/json' }).end('{"error":{"code":"QuotaExceededError"}}')
    const out = await call('continue', { kinds: ['program', 'archive', 'game'] })
    expect(out.status).toBe('paused')
    expect(typeof out.resumeAt).toBe('number')
    expect(out.resumeAt).toBeGreaterThan(Date.now() - 1000)
    expect(out.run.counts.left).toBeGreaterThan(0)
  })

  it('a stop before any answer keeps the rest for later', async () => {
    const ac = new AbortController()
    const run = tool.actions['continue']!
    ac.abort()
    const drive = ctx().drive
    const out = (await run({ ...ctx(), signal: ac.signal, drive } as ToolContext, { kinds: ['game'] })) as Record<string, any>
    expect(out.status).toBe('stopped')
  })

  it('without a key, nothing is asked and a file can be looked up in the browser', async () => {
    const { safeFilesService } = await import('../src/main/safe-files-ipc')
    await safeFilesService().removeKey()
    const s = await call('status')
    expect(s.hasKey).toBe(false)
    const row = s.run.items.find((i: { name: string }) => i.name === 'made-up-one.gba')
    expect(row.lookUp).toBe(true)
    const index = row.index
    const r = await call('lookUp', { index })
    expect(r.status).toBe('opened')
    expect(hoisted.opened).toEqual([`https://www.virustotal.com/gui/file/${CLEAN}`])
    expect((await call('lookUp', { index: 'x' })).status).toBe('refused')
    expect((await call('lookUp', { index: 999 })).status).toBe('refused')
    // Without a key, a continue says why and asks nothing.
    const refused = await call('continue')
    expect(refused.status).toBe('refused')
    expect(refused.reason).toMatch(/free key/)
  })

  it('an odd kind from the window is refused, and the card is still the same', async () => {
    const r = await call('continue', { kinds: ['games; rm -rf /'] })
    expect(r.status).toBe('refused')
    expect(await readFile(join(card, 'ports/made-up-tool.sh'), 'utf8')).toBe(files['ports/made-up-tool.sh'])
  })
})
