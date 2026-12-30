import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  bytesAlreadyHave,
  checkNewerRelease,
  checkPartNames,
  isHttpsAddress,
  keepFinishedParts,
  planDownload,
  removeKeptParts,
  probeFile,
  runDownload,
  unfinishedDownloads,
  type DownloadPlan,
  type Reply,
  type Transport
} from '../src/core/system-download'
import { defaultSevenZipPath } from '../src/core/os-image'
import type { SystemEntry } from '../src/core/systems'

const IS_WINDOWS = process.platform === 'win32'
const SECTOR = 512
const LAYOUT = [
  { type: 0x0c, start: 64, sectors: 512 },
  { type: 0x83, start: 1024, sectors: 512 }
]
const FILE_HOST = 'https://files.example'
const NAME = 'dArkOS-test.img'
const URL_1 = `${FILE_HOST}/${NAME}`

let root: string
let packer: string
let counter = 0

async function newDir(): Promise<string> {
  const dir = join(root, `case-${counter++}`)
  await mkdir(dir, { recursive: true })
  return dir
}

function sevenZip(args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(packer, args, { cwd, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new Error(`7za failed: ${stderr || error.message}`))
      else resolve()
    })
  })
}

/** A valid image with two small partitions. Its bytes are random, so no two test images match. */
function buildImage(): Buffer {
  const body = randomBytes(2048 * SECTOR)
  body.fill(0, 446, 510)
  LAYOUT.forEach((p, i) => {
    const at = 446 + i * 16
    body[at + 4] = p.type
    body.writeUInt32LE(p.start, at + 8)
    body.writeUInt32LE(p.sectors, at + 12)
  })
  body[510] = 0x55
  body[511] = 0xaa
  return body
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** A small local server that serves files like a release host: ETag, Range, If-Range, and a few faults on request. */
class LocalHost {
  readonly files = new Map<string, { data: Buffer; etag: string }>()
  readonly log: { path: string; range: string | null; ifRange: string | null }[] = []
  /** Path -> bytes to send before the connection is cut, for the next request on that path only. */
  readonly cutNext = new Map<string, number>()
  readonly redirects = new Map<string, string>()
  readonly missing = new Set<string>()
  private server: Server = createServer((req, res) => this.handle(req, res))
  base = ''

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', () => resolve()))
    const { port } = this.server.address() as AddressInfo
    this.base = `http://127.0.0.1:${port}`
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  put(path: string, data: Buffer, etag = `"v-${sha256(data).slice(0, 12)}"`): void {
    this.files.set(path, { data, etag })
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const path = (req.url ?? '/').split('?')[0]!
    this.log.push({ path, range: req.headers.range ?? null, ifRange: (req.headers['if-range'] as string | undefined) ?? null })
    const redirect = this.redirects.get(path)
    if (redirect) {
      res.writeHead(302, { location: redirect })
      res.end()
      return
    }
    const file = this.files.get(path)
    if (!file || this.missing.has(path)) {
      res.writeHead(404)
      res.end()
      return
    }
    const total = file.data.length
    let start = 0
    let end = total - 1
    let status = 200
    const range = /^bytes=(\d+)-(\d*)$/.exec((req.headers.range as string | undefined) ?? '')
    const ifRange = req.headers['if-range'] as string | undefined
    if (range && (ifRange === undefined || ifRange === file.etag)) {
      start = Number(range[1])
      if (range[2]) end = Number(range[2])
      if (start >= total) {
        res.writeHead(416, { 'content-range': `bytes */${total}` })
        res.end()
        return
      }
      status = 206
    }
    const body = file.data.subarray(start, end + 1)
    const headers: Record<string, string | number> = { etag: file.etag, 'content-length': body.length, 'accept-ranges': 'bytes' }
    if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${total}`
    res.writeHead(status, headers)
    const cut = this.cutNext.get(path)
    if (cut !== undefined) {
      this.cutNext.delete(path)
      res.write(body.subarray(0, cut))
      setTimeout(() => res.destroy(), 5)
      return
    }
    res.end(body)
  }
}

/** Sends each https address to the local host (keeping the path), and records every address it was asked for. */
function transportTo(host: LocalHost, asked: string[] = []): Transport {
  return async (url, init) => {
    asked.push(url)
    const res = await fetch(host.base + new URL(url).pathname, { headers: init.headers, redirect: 'manual', signal: init.signal })
    const reply: Reply = {
      status: res.status,
      header: (name) => res.headers.get(name),
      body: (res.body ?? (async function* () {})()) as AsyncIterable<Uint8Array>,
      discard: () => {
        void res.body?.cancel().catch(() => undefined)
      }
    }
    return reply
  }
}

function system(over: Partial<SystemEntry> = {}): SystemEntry {
  return {
    id: 'test',
    name: 'Test system',
    summary: 'For tests.',
    releases: 'https://github.com/example/test/releases',
    guide: 'https://github.com/example/test/wiki',
    publishedHash: null,
    minCardBytes: 1024,
    warnings: [],
    cloneWarnings: [],
    boards: [],
    sources: [],
    checked: '2026-12-29',
    downloads: [{ name: NAME, url: URL_1 }],
    handhelds: [],
    ...over
  }
}

const signal = () => new AbortController().signal

async function planFor(sys: SystemEntry, folder: string, transport: Transport, freeBytes = 10 * 1024 ** 3): Promise<DownloadPlan> {
  const r = await planDownload(sys, folder, transport, { signal: signal(), freeBytes })
  if (!r.ok) throw new Error(`plan failed: ${r.stop}`)
  return r.plan
}

let host: LocalHost

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'system-download-test-'))
  // The bundled 7za may not keep its executable bit after install. Tests use an executable copy.
  const dir = join(root, 'tool')
  await mkdir(dir, { recursive: true })
  packer = join(dir, basename(defaultSevenZipPath()))
  await copyFile(defaultSevenZipPath(), packer)
  if (!IS_WINDOWS) await chmod(packer, 0o755)
}, 60000)

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

beforeEach(async () => {
  host = new LocalHost()
  await host.start()
})

describe('addresses and part names', () => {
  it('refuses http, credentials and odd ports: only https is used', () => {
    expect(isHttpsAddress('https://files.example/a.img')).toBe(true)
    expect(isHttpsAddress('http://files.example/a.img')).toBe(false)
    expect(isHttpsAddress('https://user:pw@files.example/a.img')).toBe(false)
    expect(isHttpsAddress('https://files.example:8443/a.img')).toBe(false)
  })

  it('http refused: a plain-http address is never requested', async () => {
    const asked: string[] = []
    const r = await probeFile(transportTo(host, asked), { name: 'a.img', url: 'http://files.example/a.img' }, signal())
    expect(r).toEqual({ ok: false, stop: 'not-https', name: 'a.img' })
    expect(asked).toEqual([])
  })

  it('numbered parts must run 001, 002 ... with no gap', () => {
    expect(checkPartNames(['x.img.7z.001', 'x.img.7z.002'])).toEqual({ ok: true })
    expect(checkPartNames(['x.img.7z.001', 'x.img.7z.003'])).toEqual({ ok: false, name: 'x.img.7z.002' })
    expect(checkPartNames(['x.img.7z.002'])).toEqual({ ok: false, name: 'x.img.7z.001' })
  })

  it('the schema keeps only https addresses with safe names', async () => {
    const { readSystems } = await import('../src/core/systems')
    const raw = (downloads: unknown) => ({
      systems: [
        {
          id: 'a', name: 'A', summary: 's', releases: 'r', guide: 'g', publishedHash: null, minCardBytes: 1, warnings: [], boards: [], sources: [], checked: '2026-12-29',
          downloads
        }
      ]
    })
    expect(readSystems(raw([{ name: 'a.img', url: 'https://files.example/a.img' }]))[0]!.downloads).toHaveLength(1)
    expect(readSystems(raw([{ name: 'a.img', url: 'http://files.example/a.img' }]))[0]!.downloads).toEqual([])
    expect(readSystems(raw([{ name: '../a.img', url: 'https://files.example/a.img' }]))[0]!.downloads).toEqual([])
  })
})

describe('plan and press', () => {
  it('shows size, folder and room before anything is downloaded', async () => {
    host.put('/' + NAME, randomBytes(300_000))
    const folder = await newDir()
    const plan = await planFor(system(), folder, transportTo(host))
    expect(plan.totalBytes).toBe(300_000)
    expect(plan.folder).toBe(folder)
    expect(plan.room).toBe(true)
    expect((await readdir(folder))).toEqual([])
  })

  it('refuses the plan when there is no room for the archive plus the unpacked image', async () => {
    host.put('/' + NAME, randomBytes(300_000))
    const folder = await newDir()
    const r = await planDownload(system({ minCardBytes: 5_000_000 }), folder, transportTo(host), { signal: signal(), freeBytes: 1_000_000 })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.room).toBe(false)
    const run = await runDownload(system({ minCardBytes: 5_000_000 }), (r as { plan: DownloadPlan }).plan, { folder, totalBytes: 300_000 }, transportTo(host), { signal: signal(), freeBytes: 1_000_000 })
    expect(run).toEqual({ ok: false, stop: 'no-room' })
    expect(await readdir(folder)).toEqual([])
  })

  it('downloads nothing when the press does not match the size or the folder shown', async () => {
    host.put('/' + NAME, randomBytes(300_000))
    const folder = await newDir()
    const asked: string[] = []
    const plan = await planFor(system(), folder, transportTo(host, asked))
    const before = asked.length
    const wrongSize = await runDownload(system(), plan, { folder, totalBytes: 1 }, transportTo(host, asked), { signal: signal() })
    const wrongFolder = await runDownload(system(), plan, { folder: folder + '-other', totalBytes: 300_000 }, transportTo(host, asked), { signal: signal() })
    expect(wrongSize).toEqual({ ok: false, stop: 'press-mismatch' })
    expect(wrongFolder).toEqual({ ok: false, stop: 'press-mismatch' })
    expect(asked.length).toBe(before)
  })

  it('a system with no direct address is not offered a download', async () => {
    const r = await planDownload(system({ downloads: [] }), await newDir(), transportTo(host), { signal: signal(), freeBytes: 1 })
    expect(r).toEqual({ ok: false, stop: 'not-listed' })
  })

  it('an address that is not listed is never requested', async () => {
    const asked: string[] = []
    host.put('/other.img', randomBytes(1000))
    const r = await planDownload(system({ downloads: [{ name: NAME, url: `${FILE_HOST}/other.img` }] }), await newDir(), transportTo(host, asked), { signal: signal(), freeBytes: 1e12 })
    expect(r.ok).toBe(true)
    expect(asked).toContain(`${FILE_HOST}/other.img`)
    const listedOnly = system({ downloads: [{ name: NAME, url: URL_1 }] })
    const plan = { ...(r as { plan: DownloadPlan }).plan, totalBytes: 1, files: [{ name: NAME, url: `${FILE_HOST}/not-listed.img`, sizeBytes: 1, validator: null }] }
    const run = await runDownload(listedOnly, plan, { folder: plan.folder, totalBytes: 1 }, transportTo(host, asked), { signal: signal() })
    expect(run).toEqual({ ok: false, stop: 'not-listed', name: NAME })
  })
})

describe('pause, lost connection, restart', () => {
  it('pause keeps the part; resume asks only for the rest and finishes the file', async () => {
    const data = randomBytes(400_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    const ctl = new AbortController()
    const run1 = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), {
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.done >= 100_000) ctl.abort()
      }
    })
    expect(run1).toEqual({ ok: false, stop: 'paused', name: NAME })
    const partSize = (await stat(`${folder}/${NAME}.part`)).size
    expect(partSize).toBeGreaterThanOrEqual(100_000)
    expect(partSize).toBeLessThan(data.length)

    host.log.length = 0
    const run2 = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    // The bytes are random, so the unpack step refuses them after the download completed.
    expect(run2).toMatchObject({ ok: false, stop: 'unpack-failed' })
    const ranged = host.log.filter((l) => l.path === '/' + NAME && l.range)
    expect(ranged[0]!.range).toBe(`bytes=${partSize}-`)
    expect(ranged[0]!.ifRange).toBe(plan.files[0]!.validator)
    expect(await readFile(`${folder}/${NAME}`)).toEqual(data)
  })

  it('a lost connection keeps what arrived; Press again continues where it stopped', async () => {
    const data = randomBytes(300_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    host.cutNext.set('/' + NAME, 120_000)
    const lost = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    expect(lost).toEqual({ ok: false, stop: 'lost', name: NAME })
    expect((await stat(`${folder}/${NAME}.part`)).size).toBeLessThan(data.length)
    expect(await unfinishedDownloads(folder, sys)).toEqual([{ name: NAME, bytes: (await stat(`${folder}/${NAME}.part`)).size, size: data.length }])
    const done = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    // The download itself completed; the random bytes are not an image, so the unpack step refuses them afterwards.
    expect(done).toMatchObject({ ok: false, stop: 'unpack-failed' })
    expect(await readFile(`${folder}/${NAME}`)).toEqual(data)
  })

  it('restart of the app: a new run with nothing in memory continues the same part', async () => {
    const data = randomBytes(300_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    const ctl = new AbortController()
    await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), {
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.done >= 50_000) ctl.abort()
      }
    })
    // A "restart": a fresh plan from the same folder, as a new app session would make.
    const again = await planFor(sys, folder, transportTo(host))
    expect(again.neededBytes).toBeLessThan(plan.neededBytes)
    host.log.length = 0
    await runDownload(sys, again, { folder, totalBytes: again.totalBytes }, transportTo(host), { signal: signal() })
    expect(host.log.some((l) => l.range?.startsWith('bytes=') && l.range !== 'bytes=0-0')).toBe(true)
    expect(await readFile(`${folder}/${NAME}`)).toEqual(data)
  })

  it('a file that changed on the server is not joined to the old part: it is removed and the person is told', async () => {
    const data = randomBytes(300_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    const ctl = new AbortController()
    await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), {
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.done >= 50_000) ctl.abort()
      }
    })
    const changed = randomBytes(300_000)
    host.put('/' + NAME, changed, '"v-new"')
    const plan2 = await planFor(sys, folder, transportTo(host))
    const stop = await runDownload(sys, plan2, { folder, totalBytes: plan2.totalBytes }, transportTo(host), { signal: signal() })
    expect(stop).toMatchObject({ ok: false, stop: 'changed' })
    expect(await readdir(folder)).toEqual([])
    const fresh = await planFor(sys, folder, transportTo(host))
    await runDownload(sys, fresh, { folder, totalBytes: fresh.totalBytes }, transportTo(host), { signal: signal() })
    expect(await readFile(`${folder}/${NAME}`)).toEqual(changed)
  })

  it('a server that ignores Range and sends the whole file starts again and says so', async () => {
    const data = randomBytes(200_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    const ctl = new AbortController()
    await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), {
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.done >= 50_000) ctl.abort()
      }
    })
    // Same size and mark in the plan, but the server answers a Range with 200: the old part can't be trusted.
    const sameMark = host.files.get('/' + NAME)!.etag
    host.files.set('/' + NAME, { data, etag: sameMark + 'x' })
    const plan2 = { ...(await planFor(sys, folder, transportTo(host))), files: [{ ...plan.files[0]!, validator: sameMark }] }
    const stop = await runDownload(sys, plan2, { folder, totalBytes: plan2.totalBytes }, transportTo(host), { signal: signal() })
    expect(stop).toMatchObject({ ok: false, stop: 'changed' })
    expect(await readdir(folder)).toEqual([])
  })
})

describe('parts, hash and handover', () => {
  it('a two-part release downloads, is put in order and unpacks into one .img', async () => {
    const image = buildImage()
    const src = await newDir()
    await writeFile(join(src, 'dArkOS-test.img'), image)
    await sevenZip(['a', '-t7z', '-v200k', join(src, 'release.img.7z'), join(src, 'dArkOS-test.img')], src)
    const names = (await readdir(src)).filter((n) => /\.7z\.\d{3}$/.test(n)).sort()
    expect(names.length).toBeGreaterThanOrEqual(2)
    for (const n of names) host.put('/' + n, await readFile(join(src, n)))
    const sys = system({ downloads: names.map((n) => ({ name: n, url: `${FILE_HOST}/${n}` })) })
    const folder = await newDir()
    const plan = await planFor(sys, folder, transportTo(host))
    const result = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    if (!('check' in result)) throw new Error(`expected an image, got ${JSON.stringify(result)}`)
    expect(result.check.size).toBe(image.length)
    expect(result.check.sha256).toBe(sha256(image))
    expect(result.hashNote).toMatch(/Nothing was checked against a digest|Not checked/)
  })

  it('a missing part (server answers 404 for it after the plan) gives a clear stop and no image', async () => {
    const src = await newDir()
    const image = buildImage()
    await writeFile(join(src, 'dArkOS-test.img'), image)
    await sevenZip(['a', '-t7z', '-v200k', join(src, 'release.img.7z'), join(src, 'dArkOS-test.img')], src)
    const names = (await readdir(src)).filter((n) => /\.7z\.\d{3}$/.test(n)).sort()
    for (const n of names) host.put('/' + n, await readFile(join(src, n)))
    const sys = system({ downloads: names.map((n) => ({ name: n, url: `${FILE_HOST}/${n}` })) })
    const folder = await newDir()
    const plan = await planFor(sys, folder, transportTo(host))
    host.missing.add('/' + names[1]!)
    const stop = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    expect(stop).toEqual({ ok: false, stop: 'not-found', name: names[1] })
    expect((await readdir(folder)).filter((n) => n.endsWith('.img'))).toEqual([])
  })

  it('a wrong typed hash stops before unpacking: nothing is unpacked', async () => {
    const data = randomBytes(300_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system({ publishedHash: { kind: 'sha256', of: 'download' } })
    const plan = await planFor(sys, folder, transportTo(host))
    const stop = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), {
      signal: signal(),
      typedHash: 'a'.repeat(64)
    })
    expect(stop).toMatchObject({ ok: false, stop: 'wrong-hash' })
    // Only the download itself is there: no unpack folder, no unpacked image.
    expect((await readdir(folder)).filter((n) => n !== NAME && !n.endsWith('.state.json'))).toEqual([])
  })

  it('a wrong hash on a whole file removes that file, so the next press fetches it again (no stuck loop)', async () => {
    const data = randomBytes(300_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system({ publishedHash: { kind: 'sha256', of: 'download' } })
    const plan = await planFor(sys, folder, transportTo(host))
    const press = { folder, totalBytes: plan.totalBytes }
    const first = await runDownload(sys, plan, press, transportTo(host), { signal: signal(), typedHash: 'a'.repeat(64) })
    expect(first).toMatchObject({ ok: false, stop: 'wrong-hash' })
    // A second press must not find the bad file complete and check it again: it has to be gone.
    expect(await bytesAlreadyHave(folder, [{ name: NAME, url: URL_1 }])).toBe(0)
  })

  it('a Stop keeps finished parts and removes only the part in progress', async () => {
    const folder = await newDir()
    await writeFile(join(folder, 'a.7z.001'), Buffer.alloc(100, 1))
    await writeFile(join(folder, 'a.7z.002.part'), Buffer.alloc(10, 2))
    await writeFile(join(folder, 'a.7z.002.state.json'), '{}')
    const kept = await keepFinishedParts(folder, [
      { name: 'a.7z.001', size: 100 },
      { name: 'a.7z.002', size: 80 }
    ])
    expect(kept).toEqual(['a.7z.001'])
    expect((await readdir(folder)).sort()).toEqual(['a.7z.001'])
  })

  it('removing kept parts deletes only listed names, never another file in the folder', async () => {
    const folder = await newDir()
    await writeFile(join(folder, 'a.7z.001'), Buffer.alloc(5, 1))
    await writeFile(join(folder, 'notes.txt'), 'keep me')
    const removed = await removeKeptParts(folder, ['a.7z.001'], ['a.7z.001', '../notes.txt', 'notes.txt'])
    expect(removed).toBe(1)
    expect((await readdir(folder)).sort()).toEqual(['notes.txt'])
  })

  it('a full disk while writing stops clearly and keeps what arrived', async () => {
    const data = randomBytes(300_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    const stop = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal(), failWriteAfterBytes: 100_000 })
    expect(stop).toEqual({ ok: false, stop: 'no-space', name: NAME })
    expect((await stat(`${folder}/${NAME}.part`)).size).toBeGreaterThan(0)
    expect(await bytesAlreadyHave(folder, [{ name: NAME, url: URL_1 }])).toBeGreaterThan(0)
  })

  it('a part whose size changed after the plan is a changed file, never a usable part', async () => {
    host.put('/' + NAME, randomBytes(300_000))
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    host.put('/' + NAME, randomBytes(123_456))
    const stop = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    expect(stop).toMatchObject({ ok: false, stop: 'changed' })
  })
})

describe('redirects', () => {
  it('a redirect to another host is refused before that host is asked', async () => {
    host.put('/' + NAME, randomBytes(1000))
    host.redirects.set('/' + NAME, 'https://evil.example/' + NAME)
    const asked: string[] = []
    const r = await probeFile(transportTo(host, asked), { name: NAME, url: URL_1 }, signal())
    expect(r).toEqual({ ok: false, stop: 'redirect-refused', name: NAME })
    expect(asked.some((u) => u.includes('evil.example'))).toBe(false)
  })

  it('a redirect to GitHub file hosts is followed', async () => {
    const data = randomBytes(5000)
    host.put('/objects/' + NAME, data)
    host.redirects.set('/' + NAME, 'https://objects.githubusercontent.com/objects/' + NAME)
    const asked: string[] = []
    const folder = await newDir()
    const sys = system()
    const r = await planDownload(sys, folder, transportTo(host, asked), { signal: signal(), freeBytes: 1e12 })
    expect(r.ok).toBe(true)
    expect(asked).toContain('https://objects.githubusercontent.com/objects/' + NAME)
  })
})

describe('the newer-version note', () => {
  it('is asked once while the page is open, and only says so when the tag is newer', async () => {
    let calls = 0
    const transport: Transport = async () => {
      calls++
      const text = JSON.stringify({ tag_name: 'v2.1' })
      return { status: 200, header: () => null, body: (async function* () { yield new TextEncoder().encode(text) })(), discard: () => undefined }
    }
    const got = await checkNewerRelease(transport, 'https://github.com/example/test/releases', 'v2.0', true, signal())
    expect(got).toBe('v2.1')
    expect(calls).toBe(1)
    expect(await checkNewerRelease(transport, 'https://github.com/example/test/releases', 'v2.1', true, signal())).toBeNull()
  })

  it('stays silent when the page is not open, when the request fails, or with no known version', async () => {
    let calls = 0
    const failing: Transport = async () => {
      calls++
      throw new Error('offline')
    }
    expect(await checkNewerRelease(failing, 'https://github.com/example/test/releases', 'v1', false, signal())).toBeNull()
    expect(calls).toBe(0)
    expect(await checkNewerRelease(failing, 'https://github.com/example/test/releases', 'v1', true, signal())).toBeNull()
    expect(await checkNewerRelease(failing, 'https://github.com/example/test/releases', null, true, signal())).toBeNull()
    expect(calls).toBe(1)
  })
})

describe('a card and the disk are not touched by looking', () => {
  it('planning writes no file', async () => {
    host.put('/' + NAME, randomBytes(1000))
    const folder = await newDir()
    await planFor(system(), folder, transportTo(host))
    expect(await readdir(folder)).toEqual([])
    const s = await stat(folder)
    expect(s.isDirectory()).toBe(true)
  })
})

describe('two parts, each with its own digest', () => {
  async function splitSource(): Promise<{ names: string[]; parts: Buffer[]; image: Buffer }> {
    const src = await newDir()
    const image = buildImage()
    await writeFile(join(src, 'dArkOS-test.img'), image)
    await sevenZip(['a', '-t7z', '-v200k', join(src, 'release.img.7z'), join(src, 'dArkOS-test.img')], src)
    const names = (await readdir(src)).filter((n) => /\.7z\.\d{3}$/.test(n)).sort()
    const parts = await Promise.all(names.map((n) => readFile(join(src, n))))
    return { names, parts, image }
  }

  it('every part matches its own digest: checked, and each part is named as matched', async () => {
    const { names, parts, image } = await splitSource()
    names.forEach((n, i) => host.put('/' + n, parts[i]!))
    const sys = system({ downloads: names.map((n, i) => ({ name: n, url: `${FILE_HOST}/${n}`, sha256: sha256(parts[i]!) })) })
    const folder = await newDir()
    const plan = await planFor(sys, folder, transportTo(host))
    const result = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    if (!('check' in result)) throw new Error(`expected an image, got ${JSON.stringify(result)}`)
    expect(result.checked).toBe(true)
    expect(result.partChecks.map((c) => c.status)).toEqual(names.map(() => 'matched'))
    expect(result.check.sha256).toBe(sha256(image))
    expect(result.hashNote).toMatch(/every part matches its SHA-256 from GitHub/)
    expect(result.hashNote).toMatch(/not a hash the project published/)
  })

  it('a wrong second part is removed and named; the good first part stays; nothing is unpacked', async () => {
    const { names, parts } = await splitSource()
    names.forEach((n, i) => host.put('/' + n, parts[i]!))
    const corrupt = Buffer.from(parts[1]!)
    corrupt.writeUInt8(corrupt[1000]! ^ 0xff, 1000)
    host.put('/' + names[1], corrupt)
    const sys = system({ downloads: names.map((n, i) => ({ name: n, url: `${FILE_HOST}/${n}`, sha256: sha256(parts[i]!) })) })
    const folder = await newDir()
    const plan = await planFor(sys, folder, transportTo(host))
    const stop = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    expect(stop).toMatchObject({ ok: false, stop: 'wrong-hash', name: names[1] })
    const left = await readdir(folder)
    expect(left).toContain(names[0])
    expect(left).not.toContain(names[1])
    expect(left.some((n) => n.endsWith('.img'))).toBe(false)
  })

  it('a part with no digest is not checked, and the result never says checked', async () => {
    const { names, parts } = await splitSource()
    names.forEach((n, i) => host.put('/' + n, parts[i]!))
    const sys = system({ downloads: names.map((n, i) => ({ name: n, url: `${FILE_HOST}/${n}`, sha256: i === 0 ? sha256(parts[0]!) : null })) })
    const folder = await newDir()
    const plan = await planFor(sys, folder, transportTo(host))
    const result = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    if (!('check' in result)) throw new Error(`expected an image, got ${JSON.stringify(result)}`)
    expect(result.checked).toBe(false)
    expect(result.hashNote).toMatch(new RegExp(`^Checked: 1 of ${names.length} parts match`))
    expect(result.hashNote).toContain(names[1]!)
  })
})

describe('a body that never ends after a pause', () => {
  it('Pause stops the download at once, keeps the part, and the next start finishes the file', async () => {
    const data = randomBytes(120_000)
    host.put('/' + NAME, data)
    const folder = await newDir()
    const sys = system()
    const plan = await planFor(sys, folder, transportTo(host))
    // A body that gives one piece and then waits forever, as a stalled connection or a body that ignores the abort can.
    const stuck: Transport = async () => ({
      status: 200,
      header: (name) => (name.toLowerCase() === 'content-length' ? String(data.length) : null),
      body: (async function* () {
        yield data.subarray(0, 40_000)
        await new Promise(() => {})
      })(),
      discard: () => {}
    })
    const ctl = new AbortController()
    const stop = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, stuck, {
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.done >= 40_000) setTimeout(() => ctl.abort(), 20)
      }
    })
    expect(stop).toEqual({ ok: false, stop: 'paused', name: NAME })
    expect((await stat(`${folder}/${NAME}.part`)).size).toBe(40_000)
    const done = await runDownload(sys, plan, { folder, totalBytes: plan.totalBytes }, transportTo(host), { signal: signal() })
    // The download completed; the random bytes are not an image, so the unpack step refuses them afterwards.
    expect(done).toMatchObject({ ok: false, stop: 'unpack-failed' })
    expect(await readFile(`${folder}/${NAME}`)).toEqual(data)
  }, 15_000)
})
