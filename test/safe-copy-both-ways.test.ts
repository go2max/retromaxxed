import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'
import { planImport, type IncomingFile } from '../src/core/game-import'
import { SafeFilesService, type KeyStore } from '../src/main/safe-files-service'

// Made-up files, made-up checksums. A local test server answers; the real VirusTotal is never reached.
const hoisted = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => hoisted.userData, isPackaged: false, getVersion: () => '0.0.0-test', on: () => undefined },
  shell: { openExternal: async () => undefined },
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
const { gateFile } = await import('../src/main/safe-files-gate')
const { safeFilesService } = await import('../src/main/safe-files-ipc')

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const BAD_TEXT = 'made-up bad game'
const BAD = sha(BAD_TEXT)
const CLEAN = sha('made-up clean game')
const BAD2_TEXT = 'made-up second bad game'
const BAD2 = sha(BAD2_TEXT)
const KEY = 'a1b2c3d4'.repeat(8) // shaped like a key; made up, only sent to the local server

let dir = ''
let card = ''
let server: Server
let hits = 0
let mode: (hash: string, req: IncomingMessage, res: ServerResponse) => void = () => undefined

const answer = (malicious: number) =>
  JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious, suspicious: 0, harmless: 60, undetected: 10 } } } })

function ctx(): ToolContext {
  const drive = {
    id: 'card-test-both',
    removable: true,
    bus: 'usb',
    system: false,
    size: 4_000_000_000,
    partitions: [{ label: 'EASYROMS', mountPath: card, size: 3_900_000_000, filesystem: 'exfat' }],
  } as unknown as Drive
  return {
    drive,
    vault: join(dir, 'vault'),
    signal: new AbortController().signal,
    progress: () => undefined,
    change: async (task: () => Promise<unknown>) => task(),
    record: async () => undefined,
    askSave: async () => null,
    askOpen: async () => [],
  } as unknown as ToolContext
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'safe-both-ways-'))
  hoisted.userData = join(dir, 'user-data')
  card = join(dir, 'card')
  await mkdir(join(card, 'gba'), { recursive: true })
  await mkdir(join(card, 'ports'), { recursive: true })
  await writeFile(join(card, 'gba', 'made-up-bad.gba'), BAD_TEXT)
  await writeFile(join(card, 'gba', 'made-up-clean.gba'), 'made-up clean game')
  await writeFile(join(card, 'ports', 'made-up-tool.sh'), 'echo made-up port')
  server = createServer((req, res) => {
    hits++
    mode(req.url?.split('/').pop() ?? '', req, res)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  process.env['RK3326_SAFE_FILES_TEST_BASE'] = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  await safeFilesService().giveConsent()
  expect((await safeFilesService().saveKey(KEY)).ok).toBe(true)
})

afterAll(async () => {
  delete process.env['RK3326_SAFE_FILES_TEST_BASE']
  await new Promise<void>((r) => server.close(() => r()))
  if (dir) await rm(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  hits = 0
  // Each test starts with an empty per-minute count, so the free limit of this test server is not used up by the test before.
  ;(await safeFilesService().load()).rate = { minuteStamps: [], dayKey: '', dayCount: 0 }
  mode = (hash, _req, res) => {
    if (hash === BAD || hash === BAD2) return void res.writeHead(200, { 'content-type': 'application/json' }).end(answer(4))
    if (hash === CLEAN) return void res.writeHead(200, { 'content-type': 'application/json' }).end(answer(0))
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"code":"NotFoundError"}}')
  }
})

/** The copy decision for the bad game, as Add games makes it: gateFile, then planImport. Nothing is written here. */
async function copyDecisionFor(name: string, text: string) {
  const digest = sha(text)
  const safety = await gateFile(digest, 'game')
  const file: IncomingFile = { name, bytes: text.length, text: null, link: false, safety }
  return planImport({
    choices: { '.gba': 'gba' },
    existing: new Set<string>(),
    freeBytes: 10 ** 12,
    fat: false,
    files: [file],
  })
}

// The two ways (#348): "Do it for me" asks every kind in order; "Let me decide" asks only the kinds the person ticked.
// The copy itself is decided the same way in both: it asks Safe Files again, whatever the check page did before.
describe('a made-up bad checksum stops the copy in both ways', () => {
  it('"Do it for me": the check page asks all three kinds, flags the file, and the copy is refused', async () => {
    await tool.actions['start']!(ctx(), undefined)
    const run = await tool.actions['continue']!(ctx(), { kinds: ['program', 'archive', 'game'] })
    const bad = (run as any).run.items.find((i: { name: string }) => i.name === 'made-up-bad.gba')
    expect(bad.warned).toBe(true)
    const plan = await copyDecisionFor('made-up-bad.gba', BAD_TEXT)
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toBe("This file is flagged: 4 of 74 scanners warn: don't use it. It isn't copied.")
  })

  it('"Let me decide": the person ticked only programs, so the check page never asks about the second bad game; the copy still asks and is refused', async () => {
    // A second bad game, added after the first run, so the check page has not answered it yet.
    await writeFile(join(card, 'gba', 'made-up-bad-two.gba'), BAD2_TEXT)
    await tool.actions['start']!(ctx(), undefined)
    const run = await tool.actions['continue']!(ctx(), { kinds: ['program'] })
    expect((run as any).status).toBe('done')
    const bad2 = (run as any).run.items.find((i: { name: string }) => i.name === 'made-up-bad-two.gba')
    expect(bad2.warned).toBe(false)
    expect(hits).toBe(0) // the program was answered in the test before, so the check page asked nothing new
    const plan = await copyDecisionFor('made-up-bad-two.gba', BAD2_TEXT)
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toMatch(/It isn't copied\.$/)
    expect(hits).toBe(1) // the copy asked about this one file, and was refused
  })

  it('the clean game in the same card is still ready, so the refusal is about the file and not every file', async () => {
    const plan = await copyDecisionFor('made-up-clean.gba', 'made-up clean game')
    expect(plan.items[0]!.status).toBe('ready')
  })
})

describe('the copy check holds the limit when several checks run at once', () => {
  it('six checks at the same time reach the server at most four times in a minute', async () => {
    const service = new SafeFilesService({
      file: join(dir, 'burst', 'safe-files.json'),
      keyStore: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().replace(/^enc:/, '') } as KeyStore,
      base: process.env['RK3326_SAFE_FILES_TEST_BASE'],
    })
    await service.giveConsent()
    await service.saveKey(KEY)
    const texts = ['made-up one', 'made-up two', 'made-up three', 'made-up four', 'made-up five', 'made-up six']
    const outs = await Promise.all(texts.map((t) => service.check(sha(t), 'game', { waitAtLimit: false })))
    expect(hits).toBeLessThanOrEqual(4)
    expect(outs.filter((o) => o.verdict.kind === 'couldnt-ask' && o.verdict.reason === 'limit').length).toBeGreaterThanOrEqual(2)
  })

  it('a checksum asked twice at once is asked of the server once', async () => {
    const service = new SafeFilesService({
      file: join(dir, 'once', 'safe-files.json'),
      keyStore: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().replace(/^enc:/, '') } as KeyStore,
      base: process.env['RK3326_SAFE_FILES_TEST_BASE'],
    })
    await service.giveConsent()
    await service.saveKey(KEY)
    await Promise.all([service.check(CLEAN, 'game'), service.check(CLEAN, 'game')])
    expect(hits).toBe(1)
  })
})
