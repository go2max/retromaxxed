import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanLines } from '../src/core/help-bundle'
import { redact } from '../src/core/logs'
import { SafeFilesService, type KeyStore } from '../src/main/safe-files-service'

// A key shaped like a real VirusTotal key (64 lower-case hex). It is made up and only used against the local server.
const KEY = 'f3a9c0de'.repeat(8)
const SHA = 'c'.repeat(64)

let dir = ''
let server: Server
let base = ''
let mode: (req: IncomingMessage, res: ServerResponse) => void = () => {}

// Every way a reply can go wrong. Each one echoes the request headers back, the worst case for a leak.
const echoing = (status: number, body: string) => (req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json', 'x-echo': String(req.headers['x-apikey'] ?? '') })
  res.end(body.replace('ECHO', String(req.headers['x-apikey'] ?? '')))
}

const keyStore: KeyStore = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
  decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'safe-files-nokey-'))
  server = createServer((req, res) => mode(req, res))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  if (dir) await rm(dir, { recursive: true, force: true })
})

beforeEach(() => {
  mode = echoing(200, '{"data":{"attributes":{"last_analysis_stats":{"malicious":0,"suspicious":0,"harmless":60,"undetected":10}}}}')
})

let n = 0
async function serviceWith(): Promise<SafeFilesService> {
  n++
  const svc = new SafeFilesService({ file: join(dir, `queue-${n}.json`), keyStore, base, now: () => Date.parse('2026-06-10T12:00:00') })
  await svc.giveConsent()
  expect(await svc.saveKey(KEY)).toEqual({ ok: true })
  return svc
}

describe('the key never reaches reports, logs, crash notes or help text', () => {
  const cases: [string, number, string][] = [
    ['server error that echoes the header', 500, '{"error":"ECHO"}'],
    ['refused key that echoes it back', 401, '{"error":{"code":"WrongCredentialsError","message":"bad key ECHO"}}'],
    ['limit reached', 429, '{"error":"QuotaExceededError ECHO"}'],
    ['odd answer, not JSON', 200, 'not json ECHO'],
    ['answer with no stats', 200, '{"data":{"attributes":{}}}'],
  ]

  for (const [name, status, body] of cases) {
    it(`${name}: the answer, the saved queue and the text we would keep hold no key`, async () => {
      mode = echoing(status, body)
      const svc = await serviceWith()
      const result = await svc.check(SHA, 'game')
      const queue = await readFile(join(dir, `queue-${n}.json`), 'utf8')
      const answer = await svc.answerFor(SHA)
      const texts = [JSON.stringify(result), JSON.stringify(answer), queue, cleanLines(JSON.stringify(result)).text, redact(JSON.stringify(answer))]
      for (const t of texts) expect(t).not.toContain(KEY)
      // The header is read from the answer only to check it; the window never gets it back.
      expect(JSON.stringify(result)).not.toMatch(/x-?apikey/i)
    })
  }

  it('a timeout or no-internet error keeps the key out of its reason', async () => {
    const svc = new SafeFilesService({ file: join(dir, 'down.json'), keyStore, base: 'http://127.0.0.1:9', now: () => Date.parse('2026-06-10T12:00:00') })
    await svc.giveConsent()
    await svc.saveKey(KEY)
    const result = await svc.check(SHA, 'game')
    expect(result.verdict).toEqual({ kind: 'couldnt-ask', reason: 'no-internet' })
    expect(JSON.stringify(result)).not.toContain(KEY)
  })

  it('the key is kept only in encrypted form in the queue file', async () => {
    const svc = await serviceWith()
    await svc.check(SHA, 'game')
    const queue = await readFile(join(dir, `queue-${n}.json`), 'utf8')
    expect(queue).not.toContain(KEY)
    expect(queue).toContain('keyBase64')
  })
})
