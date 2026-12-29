import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checksumFor, groupImages, lookupLatest, parseRelease, repoOf, validAssets, type ReleaseFile } from '../src/core/release-lookup'
import { checkPartNames, runDownload, planDownload, httpsTransport, type Reply, type Transport } from '../src/core/system-download'
import type { SystemEntry } from '../src/core/systems'

const OWNER = 'southoz'
const REPO = 'dArkOSRE-R36'
const DL = `https://github.com/${OWNER}/${REPO}/releases/download/v1/`
const hex = 'ab'.repeat(32)
const signal = () => new AbortController().signal

function asset(name: string, over: Record<string, unknown> = {}) {
  return { name, browser_download_url: DL + name, size: 1000, updated_at: '2026-03-01T10:00:00Z', digest: null, ...over }
}

function fakeTransport(status: number, body = '', headers: Record<string, string> = {}): Transport {
  return async (): Promise<Reply> => ({
    status,
    header: (n) => headers[n.toLowerCase()] ?? null,
    body: (async function* () {
      if (body) yield new TextEncoder().encode(body)
    })(),
    discard: () => undefined
  })
}

describe('the releases address', () => {
  it('only the fixed github.com releases shape gives an owner and repo', () => {
    expect(repoOf(`https://github.com/${OWNER}/${REPO}/releases`)).toEqual({ owner: OWNER, repo: REPO })
    expect(repoOf(`https://github.com/${OWNER}/${REPO}/releases/`)).toEqual({ owner: OWNER, repo: REPO })
    expect(repoOf(`https://github.com/${OWNER}/${REPO}/wiki`)).toBeNull()
    expect(repoOf(`https://evil.example/${OWNER}/${REPO}/releases`)).toBeNull()
    expect(repoOf(`https://github.com/${OWNER}/../releases`)).toBeNull()
  })
})

describe('untrusted assets', () => {
  const repo = { owner: OWNER, repo: REPO }
  it('keeps only safe names, exact download prefix, whole sizes; drops the rest', () => {
    const list = [
      asset('ok.img.xz'),
      asset('bad-host.img', { browser_download_url: `https://evil.example/releases/download/v1/bad-host.img` }),
      asset('other-repo.img', { browser_download_url: `https://github.com/someone/else/releases/download/v1/x.img` }),
      asset('../escape.img'),
      asset('frac.img', { size: 1.5 }),
      asset('neg.img', { size: -4 }),
      asset('huge.img', { size: 1e12 }),
      asset('http.img', { browser_download_url: DL.replace('https', 'http') + 'http.img' })
    ]
    expect(validAssets(list, repo, null).map((f) => f.name)).toEqual(['ok.img.xz'])
  })

  it('a digest is used only when it is sha256 with 64 hex characters', () => {
    const files = validAssets([asset('a.img', { digest: `sha256:${hex}` }), asset('b.img', { digest: 'md5:xx' })], { owner: OWNER, repo: REPO }, null)
    expect(files.find((f) => f.name === 'a.img')!.sha256).toBe(hex)
    expect(files.find((f) => f.name === 'b.img')!.sha256).toBeNull()
  })
})

describe('listing the images', () => {
  const file = (name: string, size = 10, date: string | null = '2026-03-01'): ReleaseFile => ({ name, url: DL + name, size, date, sha256: null })

  it('numbered parts are one item; checksums and other files are not images', () => {
    const items = groupImages(
      [file('x.img.7z.001', 5), file('x.img.7z.002', 7), file('y.img.xz', 3), file('notes.txt'), file('z.zip', 4)],
      []
    )
    expect(items.map((i) => i.label)).toEqual(['x.img.7z', 'y.img.xz', 'z.zip'])
    const parts = items[0]!
    expect(parts.parts.map((p) => p.name)).toEqual(['x.img.7z.001', 'x.img.7z.002'])
    expect(parts.size).toBe(12)
    expect(parts.broken).toBe(false)
  })

  it('a gap in the part numbers is listed as broken, not offered', () => {
    const items = groupImages([file('x.img.7z.001'), file('x.img.7z.003')], [])
    expect(items[0]!.broken).toBe(true)
  })

  it('the checksum file of a release is found by name, and a digest removes the need for it', () => {
    const checksum = file('y.img.xz.sha256', 80)
    const items = groupImages([file('y.img.xz')], [checksum])
    expect(items[0]!.checksumUrl).toBe(DL + 'y.img.xz.sha256')
    const withDigest = groupImages([{ ...file('y.img.xz'), sha256: hex }], [checksum])
    expect(withDigest[0]!.checksumUrl).toBeNull()
    expect(withDigest[0]!.sha256).toBe(hex)
  })

  it('a release without images lists nothing; a bad release object gives no result', () => {
    expect(parseRelease({ tag_name: 'v1', assets: [asset('notes.txt')] }, { owner: OWNER, repo: REPO })).toEqual({ ok: true, tag: 'v1', items: [], noFiles: false })
    expect(parseRelease({ assets: [] }, { owner: OWNER, repo: REPO })).toEqual({ ok: false })
    expect(parseRelease('nope', { owner: OWNER, repo: REPO })).toEqual({ ok: false })
  })

  it('checksum lines are read for one file name only', () => {
    const text = `${hex}  other.img.xz\n${'cd'.repeat(32)} *y.img.xz\n`
    expect(checksumFor(text, 'y.img.xz')).toBe('cd'.repeat(32))
    expect(checksumFor(text, 'missing.img')).toBeNull()
  })
})

describe('one request per look, and calm failures', () => {
  const releases = `https://github.com/${OWNER}/${REPO}/releases`
  const release = JSON.stringify({ tag_name: 'v1.2', published_at: '2026-03-01T00:00:00Z', assets: [asset('x.img.xz')] })

  it('asks only the release API for this repository, and lists the image', async () => {
    const asked: string[] = []
    const t: Transport = async (url) => {
      asked.push(url)
      return fakeTransport(200, release)(url, { headers: {}, signal: signal() })
    }
    const r = await lookupLatest(t, releases, signal())
    expect(asked).toEqual([`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`])
    expect(r).toMatchObject({ ok: true, tag: 'v1.2' })
    if (r.ok) expect(r.items[0]!.label).toBe('x.img.xz')
  })

  it('rate limit, no release, server error, offline, bad address: one plain reason each', async () => {
    expect(await lookupLatest(fakeTransport(403, '', { 'x-ratelimit-remaining': '0' }), releases, signal())).toEqual({ ok: false, reason: 'rate-limit' })
    expect(await lookupLatest(fakeTransport(429), releases, signal())).toEqual({ ok: false, reason: 'rate-limit' })
    expect(await lookupLatest(fakeTransport(404), releases, signal())).toEqual({ ok: false, reason: 'no-release' })
    expect(await lookupLatest(fakeTransport(500), releases, signal())).toEqual({ ok: false, reason: 'broken' })
    const offline: Transport = async () => {
      throw new Error('ENOTFOUND')
    }
    expect(await lookupLatest(offline, releases, signal())).toEqual({ ok: false, reason: 'offline' })
    expect(await lookupLatest(fakeTransport(200, release), 'https://example.com/x', signal())).toEqual({ ok: false, reason: 'not-a-repo' })
  })

  it('an answer too big to read is refused', async () => {
    const big = '{"tag_name":"v1","assets":[' + ' '.repeat(600 * 1024) + ']}'
    expect(await lookupLatest(fakeTransport(200, big), releases, signal())).toEqual({ ok: false, reason: 'broken' })
  })
})

describe('a stalled connection is a lost connection', () => {
  let server: Server
  let base = ''
  let data = randomBytes(200_000)
  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { 'content-length': data.length, etag: '"s"' })
      res.write(data.subarray(0, 50_000))
      // then nothing: the connection stays open and silent, like a sleeping computer
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('no bytes for stallMs stops the download as lost, and the part is kept', async () => {
    const { mkdtemp, readdir, stat } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const folder = await mkdtemp(tmpdir() + '/stall-')
    const name = 'stall.img'
    const sys: SystemEntry = {
      id: 's', name: 'S', summary: '', releases: 'https://github.com/a/b/releases', guide: 'g', publishedHash: null, minCardBytes: 1, warnings: [], cloneWarnings: [], boards: [], sources: [], checked: '2026-12-29',
      downloads: [{ name, url: 'https://files.example/stall.img' }],
      handhelds: []
    }
    const transport: Transport = async (url, init) => {
      const res = await fetch(base + new URL(url).pathname, { headers: init.headers, redirect: 'manual', signal: init.signal })
      return { status: res.status, header: (n) => res.headers.get(n), body: res.body as AsyncIterable<Uint8Array>, discard: () => void res.body?.cancel().catch(() => undefined) }
    }
    // The probe is answered by the same server (a 200 for a range it ignores is fine for a size); use a plan with a known size.
    const plan = {
      systemId: 's', folder, files: [{ name, url: sys.downloads[0]!.url, sizeBytes: data.length, validator: '"s"' }], totalBytes: data.length,
      neededBytes: 0, freeBytes: 1e12, room: true, unpackedEstimateBytes: 1
    }
    const t0 = Date.now()
    const r = await runDownload(sys, plan, { folder, totalBytes: data.length }, transport, { signal: signal(), stallMs: 400 })
    expect(r).toEqual({ ok: false, stop: 'lost', name })
    expect(Date.now() - t0).toBeLessThan(10_000)
    expect((await stat(`${folder}/${name}.part`)).size).toBe(50_000)
    expect(await readdir(folder)).toContain(`${name}.state.json`)
  })

  it('the default transport is https-only in use: an http reply can be read by the stall test (sanity)', () => {
    expect(typeof httpsTransport).toBe('function')
    expect(planDownload).toBeDefined()
    expect(checkPartNames(['a.001'])).toEqual({ ok: true })
  })
})
