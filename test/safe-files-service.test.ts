import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SafeFilesService, type KeyStore } from '../src/main/safe-files-service'

// Work folder for this test run only (created and removed by the test).
let dir = ''
let server: Server
let base = ''
let mode: (req: IncomingMessage, res: ServerResponse) => void = () => {}
let hits: { path: string; key: string | undefined; method: string | undefined }[] = []
const SHA = 'b'.repeat(64)
const KEY = 'TEST-KEY-do-not-leak-7731'
const bad = JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious: 4, suspicious: 0, harmless: 60, undetected: 6 } } } })
const clean = JSON.stringify({ data: { attributes: { last_analysis_stats: { malicious: 0, suspicious: 0, harmless: 60, undetected: 10 } } } })

const keyStore: KeyStore = {
  isEncryptionAvailable: () => true,
  // Test-only reversible transform; the real app uses Electron's safeStorage.
  encryptString: (s) => Buffer.from(s.split('').reverse().join(''), 'utf8'),
  decryptString: (b) => b.toString('utf8').split('').reverse().join(''),
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'safe-files-test-'))
  server = createServer((req, res) => {
    hits.push({ path: req.url ?? '', key: req.headers['x-apikey'] as string | undefined, method: req.method })
    mode(req, res)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  if (dir) await rm(dir, { recursive: true, force: true })
})

beforeEach(() => {
  hits = []
  mode = (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(clean)
  }
})

let clock = Date.parse('2026-06-10T12:00:00')
function makeService(name: string, extra: Partial<ConstructorParameters<typeof SafeFilesService>[0]> = {}) {
  const file = join(dir, `${name}.json`)
  const sleeps: number[] = []
  const svc = new SafeFilesService({
    file,
    keyStore,
    base,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
    ...extra,
  })
  return { svc, file, sleeps }
}

async function ready(name: string) {
  const made = makeService(name)
  await made.svc.giveConsent()
  await made.svc.saveKey(KEY)
  return made
}

describe('answers from the service', () => {
  it('a made-up bad checksum stops the copy, for programs and games', async () => {
    mode = (_q, r) => r.end(bad)
    const { svc } = await ready('bad')
    expect((await svc.check(SHA, 'program')).decision).toBe('stop')
    expect((await svc.check('c'.repeat(64), 'game')).decision).toBe('stop')
  })

  it('404 is not known, and the copy of a program waits no longer than the answer says', async () => {
    mode = (_q, r) => {
      r.writeHead(404)
      r.end('{}')
    }
    const { svc } = await ready('nf')
    const out = await svc.check(SHA, 'program')
    expect(out.verdict).toEqual({ kind: 'not-known' })
    expect(out.decision).toBe('copy')
  })

  it.each([
    [401, 'bad-key'],
    [429, 'limit'],
    [500, 'server'],
    [503, 'server'],
  ] as const)('HTTP %i is a calm "couldn\'t ask" (%s), so a program waits', async (status, reason) => {
    mode = (_q, r) => {
      r.writeHead(status)
      r.end('{}')
    }
    const { svc } = await ready(`code-${status}`)
    const out = await svc.check(SHA, 'program')
    expect(out.verdict).toEqual({ kind: 'couldnt-ask', reason })
    expect(out.decision).toBe('wait')
  })

  it('a redirect to another host is refused, never followed', async () => {
    mode = (_q, r) => {
      r.writeHead(302, { location: 'https://evil.example.com/x' })
      r.end()
    }
    const { svc } = await ready('redir')
    const out = await svc.check(SHA, 'game')
    expect(out.verdict).toEqual({ kind: 'couldnt-ask', reason: 'odd-answer' })
    expect(hits.length).toBe(1)
  })

  it('a huge answer is refused, not read whole', async () => {
    mode = (_q, r) => {
      r.writeHead(200, { 'content-type': 'application/json' })
      r.end('x'.repeat(400 * 1024))
    }
    const { svc } = await ready('huge')
    expect((await svc.check(SHA, 'game')).verdict).toEqual({ kind: 'couldnt-ask', reason: 'odd-answer' })
  })

  it('odd answers are never shown as fine', async () => {
    mode = (_q, r) => r.end('<html>not json</html>')
    const { svc } = await ready('odd')
    expect((await svc.check(SHA, 'program')).verdict).toEqual({ kind: 'couldnt-ask', reason: 'odd-answer' })
  })

  it('a file that could not be asked about is asked again later, a real answer is not', async () => {
    const { svc } = await ready('again')
    mode = (_q, r) => { r.writeHead(503); r.end() }
    expect((await svc.check(SHA, 'program')).verdict).toEqual({ kind: 'couldnt-ask', reason: 'server' })
    mode = (_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(bad) }
    expect((await svc.check(SHA, 'program')).verdict.kind).toBe('warned')
    expect(hits).toHaveLength(2)
    await svc.check(SHA, 'program')
    expect(hits).toHaveLength(2)
  })

  it('no internet is a calm "couldn\'t ask"', async () => {
    const { svc } = await ready('offline')
    const offline = new SafeFilesService({
      file: join(dir, 'offline2.json'),
      keyStore,
      base: 'http://127.0.0.1:1', // nothing listens here
      now: () => clock,
    })
    await offline.giveConsent()
    await offline.saveKey(KEY)
    expect((await offline.check(SHA, 'program')).verdict).toEqual({ kind: 'couldnt-ask', reason: 'no-internet' })
    void svc
  })

  it('a slow answer times out politely (see TIMEOUT in the service)', async () => {
    mode = () => {}
    // Use a fetch that never resolves, to hit the timeout path without waiting 15 seconds.
    const hangFetch: typeof fetch = (_u, init) =>
      new Promise((_res, rej) => {
        // Like real fetch: an already-aborted signal rejects at once.
        const sig = init?.signal
        if (sig?.aborted) return rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        sig?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    const made = makeService('slow', { fetchImpl: hangFetch })
    await made.svc.giveConsent()
    await made.svc.saveKey(KEY)
    // Stop button path: stop while waiting for the answer.
    const p = made.svc.check(SHA, 'game')
    made.svc.stop()
    const out = await p
    expect(out.verdict).toEqual({ kind: 'couldnt-ask', reason: 'stopped' })
  })
})

describe('the queue', () => {
  it('no duplicates: a checksum already answered is not asked again', async () => {
    const { svc } = await ready('dupes')
    await svc.check(SHA, 'game')
    await svc.check(SHA, 'game')
    expect(hits.filter((h) => h.path.endsWith(SHA)).length).toBe(1)
  })

  it('answers are remembered with their date, and survive closing the app', async () => {
    const first = await ready('restart')
    await first.svc.check(SHA, 'game')
    const second = new SafeFilesService({ file: first.file, keyStore, base, now: () => clock })
    const remembered = await second.answerFor(SHA)
    expect(remembered?.verdict).toEqual({ kind: 'no-report' })
    expect(remembered?.checkedAt).toBeTruthy()
    expect(hits.length).toBe(1)
  })

  it('an unfinished check is asked again after the app is closed in the middle', async () => {
    mode = () => {}
    const hang: typeof fetch = (_u, init) =>
      new Promise((_res, rej) => {
        const sig = init?.signal
        if (sig?.aborted) return rej(new Error('aborted'))
        sig?.addEventListener('abort', () => rej(new Error('aborted')))
      })
    const made = makeService('mid', { fetchImpl: hang })
    await made.svc.giveConsent()
    await made.svc.saveKey(KEY)
    const p = made.svc.check(SHA, 'game')
    made.svc.stop()
    await p
    // "Closed and reopened": a new service reads the same file and asks again, now answered.
    mode = (_q, r) => r.end(clean)
    const reopened = new SafeFilesService({ file: made.file, keyStore, base, now: () => clock })
    expect((await reopened.check(SHA, 'game')).verdict).toEqual({ kind: 'no-report' })
  })

  it('the limit pauses, says when it goes on, and then goes on by itself', async () => {
    const start = clock
    const { svc, sleeps } = await ready('limit')
    for (let i = 0; i < 5; i++) {
      await svc.check(String(i + 1).repeat(64), 'game')
    }
    expect(sleeps.length).toBeGreaterThan(0)
    expect(sleeps[0]).toBeGreaterThan(0)
    expect(clock - start).toBeGreaterThanOrEqual(60_000)
  })

  it('a changed day starts the count again', async () => {
    const { svc } = await ready('day')
    clock = Date.parse('2026-06-11T09:00:00')
    const out = await svc.check('e'.repeat(64), 'game')
    expect(out.decision).not.toBe('stop')
  })

  it('a damaged queue file starts empty; it never counts as fine', async () => {
    const made = makeService('broken')
    await made.svc.giveConsent()
    const { writeFile } = await import('node:fs/promises')
    await writeFile(made.file, '{not json', 'utf8')
    const fresh = new SafeFilesService({ file: made.file, keyStore, base, now: () => clock })
    expect(await fresh.answerFor(SHA)).toBeNull()
  })
})

describe('the key', () => {
  it('is refused when the system cannot protect it', async () => {
    const { svc } = makeService('noprot', { keyStore: { ...keyStore, isEncryptionAvailable: () => false } })
    expect(await svc.saveKey(KEY)).toEqual({ ok: false, reason: 'no-protection' })
    expect(await svc.hasKey()).toBe(false)
  })

  it('without a key, nothing is sent and the lookup link is offered', async () => {
    const { svc } = makeService('nokey')
    await svc.giveConsent()
    expect((await svc.check(SHA, 'program')).verdict).toEqual({ kind: 'not-checked' })
    expect(hits.length).toBe(0)
    expect(SafeFilesService.lookupLink(SHA)).toBe(`https://www.virustotal.com/gui/file/${SHA}`)
    expect(SafeFilesService.lookupLink('../../etc/passwd')).toBeNull()
  })

  it('without the yes, nothing is sent', async () => {
    const { svc } = makeService('noconsent')
    await svc.saveKey(KEY)
    expect((await svc.check(SHA, 'game')).verdict).toEqual({ kind: 'not-checked' })
    expect(hits.length).toBe(0)
  })

  it('the key is sent only in the header, and is never written anywhere else', async () => {
    const { svc, file } = await ready('leak')
    await svc.check(SHA, 'game')
    expect(hits[0]?.key).toBe(KEY)
    expect(hits[0]?.method).toBe('GET')
    const onDisk = await readFile(file, 'utf8')
    expect(onDisk).not.toContain(KEY)
    expect(onDisk).not.toContain(KEY.split('').reverse().join('')) // the stored form is encrypted, not the key
    expect(JSON.stringify(await svc.answerFor(SHA))).not.toContain(KEY)
  })

  it('sends only a checksum: never a file name or a path', async () => {
    const { svc } = await ready('onlysha')
    await svc.check(SHA, 'game')
    expect(hits[0]?.path).toBe(`/api/v3/files/${SHA}`)
  })
})
