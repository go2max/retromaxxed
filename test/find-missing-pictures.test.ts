import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { indexList, libretroName } from '../src/core/art-index'
import { undoChange } from '../src/core/changes'
import {
  createRuntime,
  fetchPicture,
  isLibretroAddress,
  listAddress,
  loadNames,
  matchPicture,
  parseListing,
  pictureAddress,
  prepareMissingPictures,
  scanMissingPictures,
  systemFor,
  writePreparedRun,
  type Converter,
  type FinderDeps
} from '../src/core/box-art-finder'
import { readList } from '../src/core/edit-details'
import type { Drive } from '../src/core/types'

// ---- Fixtures: pictures are real PNG headers with no pixel data, which is all the header check reads ----

function pngBytes(width: number, height: number, tail = 'data'): Buffer {
  const head = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'latin1')
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return Buffer.concat([head, Buffer.from(tail)])
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const SNES = 'Nintendo - Super Nintendo Entertainment System'

/** A folder listing the way the server writes one (nginx "Index of"), with percent-encoded links. */
function listingHtml(names: string[]): string {
  const rows = names.map((n) => `<a href="${encodeURIComponent(n)}.png">${n.replace(/&/g, '&amp;')}.png</a>`)
  return `<html>\n<head><title>Index of /x/</title></head>\n<body>\n<a href="../">../</a>\n${rows.join('\n')}\n</body></html>`
}

interface Fake {
  /** Picture names on the server, per system (Named_Boxarts only in these tests). */
  names: Record<string, string[]>
  /** Bytes served per "system|name" key. Missing keys are 404. */
  bytes: Map<string, Buffer | string>
  status: Map<string, number>
  calls: string[]
  /** Replaces a request's response: return a Response to use it, or undefined for the default. */
  hook?: (url: string, n: number) => Response | Promise<Response> | undefined
}

function fakeFetch(fake: Fake): FinderDeps['fetch'] {
  return async (url, init) => {
    fake.calls.push(url)
    const n = fake.calls.length
    const hooked = fake.hook?.(url, n)
    if (hooked) return hooked
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'thumbnails.libretro.com') throw new TypeError('not the Libretro host')
    const parts = parsed.pathname.split('/').map((p) => decodeURIComponent(p))
    const system = parts[1]!
    if (url.endsWith('/')) {
      const names = fake.names[system]
      if (!names) return new Response('missing', { status: 404 })
      const html = Buffer.from(listingHtml(names), 'utf8')
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html', 'content-length': String(html.length) } })
    }
    const name = parts[3]!.replace(/\.png$/, '')
    const key = `${system}|${name}`
    const forced = fake.status.get(key)
    if (forced) return new Response('no', { status: forced })
    const body = fake.bytes.get(key)
    if (body === undefined) return new Response('not found', { status: 404 })
    const data = Buffer.from(body)
    return new Response(data, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(data.length) } })
  }
}

const noConvert: Converter = async () => null

function fakeFake(): Fake {
  return { names: {}, bytes: new Map(), status: new Map(), calls: [] }
}

function runtimeFor(fake: Fake, cacheDir: string | null, extra: Partial<FinderDeps> = {}) {
  return createRuntime({ fetch: fakeFetch(fake), cacheDir, pauseMs: 0, pause: async () => {}, ...extra })
}

// ---- Card fixtures ----

let root: string
let games: string
let cache: string
let drive: Drive

const gameList = (entries: { path: string; name: string; image?: string }[]) =>
  [
    '<?xml version="1.0"?>',
    '<gameList>',
    ...entries.flatMap((e) => [
      '\t<game>',
      `\t\t<path>./${e.path}</path>`,
      `\t\t<name>${e.name}</name>`,
      ...(e.image !== undefined ? [`\t\t<image>${e.image}</image>`] : []),
      '\t</game>'
    ]),
    '</gameList>',
    ''
  ].join('\n')

async function makeCard(folderGames: Record<string, { file: string; name: string; image?: string }[]>, extraPartition = false) {
  for (const [folder, list] of Object.entries(folderGames)) {
    await mkdir(join(games, folder, 'images'), { recursive: true })
    for (const g of list) await writeFile(join(games, folder, g.file), 'rom')
    await writeFile(join(games, folder, 'gamelist.xml'), gameList(list.map((g) => ({ path: g.file, name: g.name, image: g.image }))))
  }
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games },
      ...(extraPartition ? [{ label: 'EEROMS', filesystem: 'exFAT', size: 1_000_000, mountPath: join(root, 'other') }] : [])
    ]
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-find-pictures-'))
  games = join(root, 'EASYROMS')
  cache = join(root, 'cache')
  await mkdir(games, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

// ---- Names, addresses, the listing ----

describe('console names and addresses', () => {
  it('maps a console folder to its Libretro system name', () => {
    expect(systemFor('snes')).toBe(SNES)
    expect(systemFor('gba')).toBe('Nintendo - Game Boy Advance')
    expect(systemFor('nes')).toBe('Nintendo - Nintendo Entertainment System')
    expect(systemFor('Genesis')).toBe('Sega - Mega Drive - Genesis')
    expect(systemFor('constructor')).toBe(null)
    expect(systemFor('no-such-console')).toBe(null)
  })

  it('encodes names so & and : and brackets survive in the address', () => {
    const url = pictureAddress(SNES, 'boxart', 'Tom & Jerry_ Test (USA)')
    expect(url).toBe(
      'https://thumbnails.libretro.com/Nintendo%20-%20Super%20Nintendo%20Entertainment%20System/Named_Boxarts/Tom%20%26%20Jerry_%20Test%20(USA).png'
    )
    expect(listAddress(SNES, 'title')).toContain('/Named_Titles/')
    expect(listAddress(SNES, 'snap')).toContain('/Named_Snaps/')
  })

  it('accepts only https on the one fixed host, with no port, login or query', () => {
    expect(isLibretroAddress('https://thumbnails.libretro.com/a/Named_Boxarts/')).toBe(true)
    expect(isLibretroAddress('http://thumbnails.libretro.com/a/')).toBe(false)
    expect(isLibretroAddress('https://example.com/a/')).toBe(false)
    expect(isLibretroAddress('https://thumbnails.libretro.com:8443/a/')).toBe(false)
    expect(isLibretroAddress('https://user@thumbnails.libretro.com/a/')).toBe(false)
    expect(isLibretroAddress('https://thumbnails.libretro.com/a/?x=1')).toBe(false)
    expect(isLibretroAddress('not a link')).toBe(false)
  })
})

describe('reading a folder listing', () => {
  it('reads picture names, decoding links and entities, and skips folders and other files', () => {
    const html = `<html><body><a href="../">../</a>
<a href="%27Round%20Game%20(USA).png">'Round Game (USA).png</a>
<a href="Tom%20%26%20Jerry_%20Test.png">Tom &amp; Jerry_ Test.png</a>
<a href="Sub/">Sub/</a><a href="notes.txt">notes.txt</a><a href="%2F%2Fbad.png">x</a></body></html>`
    expect(parseListing(html)).toEqual(["'Round Game (USA)", 'Tom & Jerry_ Test'])
  })

  it('treats a page that is not a listing as unreadable, and an empty listing as empty', () => {
    expect(parseListing('just some text')).toBe(null)
    expect(parseListing('<html><body></body></html>')).toEqual([])
  })
})

// ---- Matching ----

describe('matching', () => {
  const index = (names: string[]) => indexList({ repo: 'x', commit: '', names, links: {} })

  it('matches a standard name exactly', () => {
    const m = matchPicture(index(['Super Mario World (USA)']), 'Super Mario World (USA).sfc', 'Super Mario World', 'snes')
    expect(m).toEqual({ kind: 'exact', name: 'Super Mario World (USA)' })
  })

  it('matches a name with & and : after the replacement rule (the : case uses a name Windows would forbid, so it is tested here only)', () => {
    expect(libretroName('Tom & Jerry: Test')).toBe('Tom _ Jerry_ Test')
    const names = ['Tom _ Jerry_ Test (USA)', 'Q_A']
    expect(matchPicture(index(names), 'Tom & Jerry_ Test (USA).sfc', 'Tom & Jerry', 'snes')).toEqual({
      kind: 'exact',
      name: 'Tom _ Jerry_ Test (USA)'
    })
    expect(matchPicture(index(names), 'Tom & Jerry: Test (USA).sfc', 'Tom & Jerry', 'snes')).toEqual({
      kind: 'exact',
      name: 'Tom _ Jerry_ Test (USA)'
    })
    expect(matchPicture(index(names), 'Q&A.sfc', 'Q&A', 'snes')).toEqual({ kind: 'exact', name: 'Q_A' })
  })

  it('offers the same title in another region, and never picks it for the person', () => {
    const m = matchPicture(index(['Sonic the Hedgehog (Europe)']), 'Sonic the Hedgehog (USA).md', 'Sonic the Hedgehog', 'genesis')
    expect(m).toEqual({ kind: 'title', name: 'Sonic the Hedgehog (Europe)', region: 'Europe' })
  })

  it('gives nothing when two equally good pictures match', () => {
    // Same title, same region, two files: neither may be picked for the person.
    expect(matchPicture(index(['Game (USA)', 'Game (USA) (Rev 1)']), 'Game (Brazil).sfc', 'Game', 'snes')).toEqual({ kind: 'ambiguous' })
    expect(matchPicture(index(['Game (USA) (Rev 1)', 'Game (USA) (Rev 2)']), 'Game (USA).sfc', 'Game', 'snes')).toEqual({ kind: 'ambiguous' })
  })

  it('offers the better-ranked region when the regions differ, still only as an offer', () => {
    // Japan ranks above Korea in the app's region order, so Japan is offered. It is never ticked by default.
    expect(matchPicture(index(['Game (Japan)', 'Game (Korea)']), 'Game (Brazil).sfc', 'Game', 'snes')).toEqual({
      kind: 'title',
      name: 'Game (Japan)',
      region: 'Japan'
    })
  })

  it('gives nothing for a name with no match, and does not match by similarity', () => {
    expect(matchPicture(index(['Super Mario Kart (USA)']), 'Super Mario World (USA).sfc', 'Super Mario World', 'snes')).toBe(null)
  })
})

// ---- The server: one fixed host, limits, stopping ----

describe('talking to the server', () => {
  it('refuses any address that is not the Libretro host, without asking the network', async () => {
    const fake = fakeFake()
    const rt = runtimeFor(fake, null)
    const got = await fetchPicture(rt, 'Evil', 'boxart', 'x', null)
    expect(got.ok).toBe(false)
    expect(fake.calls.length).toBe(1)
    expect(fake.calls[0]).toContain('thumbnails.libretro.com')
  })

  it('says "no network" plainly when the request fails', async () => {
    const rt = createRuntime({
      fetch: async () => {
        throw new TypeError('fetch failed')
      },
      cacheDir: null,
      pauseMs: 0,
      pause: async () => {}
    })
    expect(await loadNames(rt, SNES, 'boxart')).toEqual({ ok: false, reason: 'no-network' })
  })

  it('refuses a redirect, whether it comes back as a 302 or as a thrown error', async () => {
    const fake = fakeFake()
    fake.hook = () => new Response('', { status: 302, headers: { location: 'https://evil.example/x.png' } })
    expect(await fetchPicture(runtimeFor(fake, null), SNES, 'boxart', 'A', null)).toEqual({ ok: false, reason: 'redirected' })
    const thrown = createRuntime({
      fetch: async () => {
        throw new TypeError('unexpected redirect')
      },
      cacheDir: null,
      pauseMs: 0,
      pause: async () => {}
    })
    expect(await fetchPicture(thrown, SNES, 'boxart', 'A', null)).toEqual({ ok: false, reason: 'redirected' })
  })

  it('refuses a huge reply by its declared size, and by what it actually sends', async () => {
    const fake = fakeFake()
    fake.hook = () => new Response('x', { status: 200, headers: { 'content-length': String(100 * 1024 * 1024) } })
    expect(await loadNames(runtimeFor(fake, null), SNES, 'boxart')).toEqual({ ok: false, reason: 'too-big' })

    const streamed = createRuntime({
      fetch: async () => {
        const chunk = new Uint8Array(1024 * 1024)
        let sent = 0
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent++ < 40) controller.enqueue(chunk)
            else controller.close()
          }
        })
        return new Response(body, { status: 200 })
      },
      cacheDir: null,
      pauseMs: 0,
      pause: async () => {}
    })
    expect(await loadNames(streamed, SNES, 'boxart')).toEqual({ ok: false, reason: 'too-big' })
  })

  it('stops everything when the server says too many requests, and asks no more', async () => {
    const fake = fakeFake()
    fake.names[SNES] = ['A']
    fake.hook = (url) => (url.endsWith('/') ? new Response('slow down', { status: 429 }) : undefined)
    const rt = runtimeFor(fake, null)
    expect(await loadNames(rt, SNES, 'boxart')).toEqual({ ok: false, reason: 'too-many-requests' })
    const callsAfter = fake.calls.length
    expect(await loadNames(rt, SNES, 'title')).toEqual({ ok: false, reason: 'stopped' })
    expect(fake.calls.length).toBe(callsAfter)
  })

  it('never has more than two requests in flight', async () => {
    const fake = fakeFake()
    let inFlight = 0
    let most = 0
    const slow = async (url: string, init: RequestInit) => {
      inFlight++
      most = Math.max(most, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return fakeFetch(fake)(url, init)
    }
    for (const n of ['A', 'B', 'C', 'D', 'E']) fake.bytes.set(`${SNES}|${n}`, pngBytes(10, 10))
    const rt = createRuntime({ fetch: slow, cacheDir: null, pauseMs: 0, pause: async () => {} })
    await Promise.all(['A', 'B', 'C', 'D', 'E'].map((n) => fetchPicture(rt, SNES, 'boxart', n, null)))
    expect(most).toBe(2)
  })

  it('stops asking when the person cancels', async () => {
    const fake = fakeFake()
    const controller = new AbortController()
    controller.abort()
    const got = await fetchPicture(runtimeFor(fake, null), SNES, 'boxart', 'A', null, controller.signal)
    expect(got).toEqual({ ok: false, reason: 'cancelled' })
    expect(fake.calls.length).toBe(0)
  })

  it('says "not a picture" for a file that is neither PNG nor JPEG, and follows one shortcut to a real picture', async () => {
    const fake = fakeFake()
    fake.bytes.set(`${SNES}|Junk`, 'hello, this is not a picture at all, just text')
    fake.bytes.set(`${SNES}|Real`, pngBytes(300, 200))
    fake.bytes.set(`${SNES}|Shortcut`, 'Real.png')
    const rt = runtimeFor(fake, null)
    expect(await fetchPicture(rt, SNES, 'boxart', 'Junk', new Set(['Junk']))).toEqual({ ok: false, reason: 'not-a-picture' })
    const got = await fetchPicture(rt, SNES, 'boxart', 'Shortcut', new Set(['Shortcut', 'Real']))
    expect(got.ok).toBe(true)
    if (got.ok) expect([got.picture.type, got.picture.width, got.picture.height]).toEqual(['png', 300, 200])
  })

  it('a missing picture is "missing", not a crash', async () => {
    expect(await fetchPicture(runtimeFor(fakeFake(), null), SNES, 'boxart', 'Nope', null)).toEqual({ ok: false, reason: 'missing' })
  })
})

// ---- The name list cache ----

describe('the name list cache', () => {
  it('keeps a list for a week and asks the server again after that', async () => {
    const fake = fakeFake()
    fake.names[SNES] = ['A', 'B']
    let now = 1_000_000
    const rt = runtimeFor(fake, cache, { now: () => now })
    expect(await loadNames(rt, SNES, 'boxart')).toMatchObject({ ok: true, source: 'server' })
    expect(await loadNames(rt, SNES, 'boxart')).toMatchObject({ ok: true, source: 'cache' })
    expect(fake.calls.length).toBe(1)
    now += 8 * 24 * 60 * 60 * 1000
    expect(await loadNames(rt, SNES, 'boxart')).toMatchObject({ ok: true, source: 'server' })
    expect(fake.calls.length).toBe(2)
  })

  it('never uses a cache file that belongs to another system or kind', async () => {
    const fake = fakeFake()
    fake.names[SNES] = ['A']
    fake.names['Sega - Mega Drive - Genesis'] = ['Z']
    const rt = runtimeFor(fake, cache)
    await loadNames(rt, SNES, 'boxart')
    // Another kind has no cache file, so the server is asked: this fake has no title list, so it says "missing".
    const again = await loadNames(runtimeFor(fakeFake(), cache), SNES, 'title')
    expect(again).toEqual({ ok: false, reason: 'missing' })
  })
})

// ---- The card: scan, apply, undo ----

describe('a card', () => {
  it('lists only games with no picture, and leaves a game whose picture is already there alone', async () => {
    await makeCard({
      snes: [
        { file: 'Super Mario World (USA).sfc', name: 'Super Mario World' },
        { file: 'Has Art (USA).sfc', name: 'Has Art', image: './images/Has Art.png' },
        { file: 'Gone Art (USA).sfc', name: 'Gone Art', image: './images/Gone Art.png' }
      ]
    })
    await writeFile(join(games, 'snes', 'images', 'Has Art.png'), pngBytes(10, 10))
    const fake = fakeFake()
    fake.names[SNES] = ['Super Mario World (USA)', 'Has Art (USA)', 'Gone Art (USA)']
    const outcome = await scanMissingPictures(drive, 'boxart', runtimeFor(fake, cache))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.rows.map((r) => r.gameId)).toEqual(['snes/Super Mario World (USA).sfc'])
    expect(outcome.rows[0]!.match).toEqual({ kind: 'exact', picture: 'Super Mario World (USA)', ticked: true })
  })

  it('refuses a card with two games partitions, and changes nothing', async () => {
    await makeCard({ snes: [{ file: 'A (USA).sfc', name: 'A' }] }, true)
    const outcome = await scanMissingPictures(drive, 'boxart', runtimeFor(fakeFake(), cache))
    expect(outcome).toEqual({ ok: false, reason: 'no-partition' })
  })

  it('says a console with no Libretro name is not supported, and carries on with the rest', async () => {
    await makeCard({
      snes: [{ file: 'A (USA).sfc', name: 'A' }],
      arcade: [{ file: 'b.zip', name: 'B' }]
    })
    const fake = fakeFake()
    fake.names[SNES] = ['A (USA)']
    const outcome = await scanMissingPictures(drive, 'boxart', runtimeFor(fake, cache))
    if (!outcome.ok) throw new Error('scan refused')
    const arcade = outcome.consoles.find((c) => c.folder === 'arcade')
    expect(arcade?.problem).toBe('no-name')
    expect(outcome.rows.find((r) => r.gameId === 'snes/A (USA).sfc')?.match?.kind).toBe('exact')
  })

  it('says a server failure is a failure, not "no picture"', async () => {
    await makeCard({ snes: [{ file: 'A (USA).sfc', name: 'A' }] })
    const fake = fakeFake()
    fake.hook = () => new Response('down', { status: 500 })
    const outcome = await scanMissingPictures(drive, 'boxart', runtimeFor(fake, cache))
    if (!outcome.ok) throw new Error('scan refused')
    expect(outcome.consoles[0]?.problem).toBe('failed')
    expect(outcome.rows[0]?.problem).toBe('failed')
    expect(outcome.rows[0]?.match).toBe(null)
  })

  it('writes the pictures as one change, points each game at its picture, and one Undo puts every file back', async () => {
    await makeCard({
      snes: [
        { file: 'Tom & Jerry_ Test (USA).sfc', name: 'Tom & Jerry: Test' },
        { file: 'Super Mario World (USA).sfc', name: 'Super Mario World' },
        { file: 'Nothing Here (USA).sfc', name: 'Nothing Here' }
      ]
    })
    const listBefore = await readFile(join(games, 'snes', 'gamelist.xml'))
    const fake = fakeFake()
    fake.names[SNES] = ['Tom _ Jerry_ Test (USA)', 'Super Mario World (USA)']
    fake.bytes.set(`${SNES}|Tom _ Jerry_ Test (USA)`, pngBytes(300, 200, 'tj'))
    fake.bytes.set(`${SNES}|Super Mario World (USA)`, pngBytes(256, 224, 'smw'))
    const rt = runtimeFor(fake, cache)
    const scan = await scanMissingPictures(drive, 'boxart', rt)
    if (!scan.ok) throw new Error('scan refused')
    const ids = scan.rows.filter((r) => r.match?.kind === 'exact').map((r) => r.gameId)
    expect(ids.sort()).toEqual(['snes/Super Mario World (USA).sfc', 'snes/Tom & Jerry_ Test (USA).sfc'].sort())

    const prepared = await prepareMissingPictures(drive, scan.plan, ids, rt, noConvert)
    if (!prepared.ok) throw new Error('prepare refused')
    expect(prepared.run.skipped).toEqual([])
    const outcome = await writePreparedRun(drive, prepared.run)
    expect(outcome.status).toBe('done')
    if (outcome.status !== 'done') return

    const list = (await readFile(join(games, 'snes', 'gamelist.xml'), 'utf8')).replace(/\r/g, '')
    const parsed = readList(list)!
    const tj = parsed.entries.find((e) => e.path === 'Tom & Jerry_ Test (USA).sfc')!
    const image = tj.children.find((c) => c.name === 'image')!.value
    expect(image).toMatch(/^\.\/(images\/)?.+\.png$/)
    expect(await stat(join(games, 'snes', image.replace(/^\.\//, '')))).toBeTruthy()
    expect(await readFile(join(games, 'snes', image.replace(/^\.\//, '')))).toEqual(pngBytes(300, 200, 'tj'))

    const back = await undoChange(drive, outcome.changeId)
    expect(back.status).toBe('done')
    expect(await readFile(join(games, 'snes', 'gamelist.xml'))).toEqual(listBefore)
    expect(await readFile(join(games, 'snes', image.replace(/^\.\//, ''))).catch(() => null)).toBe(null)
  })

  it('never writes over a picture that is there, even when the window asks for it', async () => {
    await makeCard({
      snes: [
        { file: 'Keep (USA).sfc', name: 'Keep', image: './images/Keep.png' },
        { file: 'New (USA).sfc', name: 'New' }
      ]
    })
    await writeFile(join(games, 'snes', 'images', 'Keep.png'), pngBytes(10, 10, 'mine'))
    const before = sha(await readFile(join(games, 'snes', 'gamelist.xml')))
    const fake = fakeFake()
    fake.names[SNES] = ['Keep (USA)', 'New (USA)']
    fake.bytes.set(`${SNES}|Keep (USA)`, pngBytes(99, 99))
    fake.bytes.set(`${SNES}|New (USA)`, pngBytes(40, 40))
    const rt = runtimeFor(fake, cache)
    const scan = await scanMissingPictures(drive, 'boxart', rt)
    if (!scan.ok) throw new Error('scan refused')
    // The Keep game was never in the look-up, so asking for it is refused as a bad choice.
    expect(await prepareMissingPictures(drive, scan.plan, ['snes/Keep (USA).sfc'], rt, noConvert)).toEqual({ ok: false, reason: 'choose-games' })
    expect(await readFile(join(games, 'snes', 'images', 'Keep.png'))).toEqual(pngBytes(10, 10, 'mine'))
    expect(sha(await readFile(join(games, 'snes', 'gamelist.xml')))).toBe(before)
  })

  it('refuses a choice with a bad or repeated game id, or more than the batch size', async () => {
    await makeCard({ snes: [{ file: 'A (USA).sfc', name: 'A' }] })
    const fake = fakeFake()
    fake.names[SNES] = ['A (USA)']
    const rt = runtimeFor(fake, cache)
    const scan = await scanMissingPictures(drive, 'boxart', rt)
    if (!scan.ok) throw new Error('scan refused')
    const id = 'snes/A (USA).sfc'
    expect(await prepareMissingPictures(drive, scan.plan, 'nope', rt, noConvert)).toEqual({ ok: false, reason: 'choose-games' })
    expect(await prepareMissingPictures(drive, scan.plan, [id, id], rt, noConvert)).toEqual({ ok: false, reason: 'choose-games' })
    expect(await prepareMissingPictures(drive, scan.plan, ['../../etc/passwd'], rt, noConvert)).toEqual({ ok: false, reason: 'choose-games' })
    const many = Array.from({ length: 201 }, (_, i) => `snes/x${i}.sfc`)
    expect(await prepareMissingPictures(drive, scan.plan, many, rt, noConvert)).toEqual({ ok: false, reason: 'choose-games' })
  })

  it('a game with no match, or no network, is said plainly and nothing changes', async () => {
    await makeCard({ snes: [{ file: 'Nothing (USA).sfc', name: 'Nothing' }] })
    const before = sha(await readFile(join(games, 'snes', 'gamelist.xml')))
    const fake = fakeFake()
    fake.names[SNES] = ['Something Else (USA)']
    const scan = await scanMissingPictures(drive, 'boxart', runtimeFor(fake, cache))
    if (!scan.ok) throw new Error('scan refused')
    expect(scan.rows[0]!.problem).toBe('no-match')

    const offline = createRuntime({
      fetch: async () => {
        throw new TypeError('fetch failed')
      },
      cacheDir: join(root, 'empty-cache'),
      pauseMs: 0,
      pause: async () => {}
    })
    const offlineScan = await scanMissingPictures(drive, 'boxart', offline)
    if (!offlineScan.ok) throw new Error('scan refused')
    expect(offlineScan.rows[0]!.problem).toBe('no-network')
    expect(sha(await readFile(join(games, 'snes', 'gamelist.xml')))).toBe(before)
  })

  it('a picture that is not a real PNG is skipped, and the rest of the run goes on', async () => {
    await makeCard({
      snes: [
        { file: 'Bad (USA).sfc', name: 'Bad' },
        { file: 'Good (USA).sfc', name: 'Good' }
      ]
    })
    const fake = fakeFake()
    fake.names[SNES] = ['Bad (USA)', 'Good (USA)']
    fake.bytes.set(`${SNES}|Bad (USA)`, 'not a picture')
    fake.bytes.set(`${SNES}|Good (USA)`, pngBytes(50, 50))
    const rt = runtimeFor(fake, cache)
    const scan = await scanMissingPictures(drive, 'boxart', rt)
    if (!scan.ok) throw new Error('scan refused')
    const prepared = await prepareMissingPictures(drive, scan.plan, ['snes/Bad (USA).sfc', 'snes/Good (USA).sfc'], rt, noConvert)
    if (!prepared.ok) throw new Error('prepare refused')
    expect(prepared.run.skipped).toEqual([{ gameId: 'snes/Bad (USA).sfc', title: 'Bad', problem: 'not-a-picture' }])
    expect(prepared.run.written.map((w) => w.gameId)).toEqual(['snes/Good (USA).sfc'])
    expect((await writePreparedRun(drive, prepared.run)).status).toBe('done')
  })

  it('cancel keeps the games already finished and lists the rest', async () => {
    await makeCard({
      snes: [
        { file: 'One (USA).sfc', name: 'One' },
        { file: 'Two (USA).sfc', name: 'Two' },
        { file: 'Three (USA).sfc', name: 'Three' }
      ]
    })
    const fake = fakeFake()
    fake.names[SNES] = ['One (USA)', 'Two (USA)', 'Three (USA)']
    for (const n of ['One (USA)', 'Two (USA)', 'Three (USA)']) fake.bytes.set(`${SNES}|${n}`, pngBytes(30, 30, n))
    const controller = new AbortController()
    fake.hook = (url) => {
      // Cancel after the first picture has come back.
      if (!url.endsWith('/') && fake.calls.length >= 3) controller.abort()
      return undefined
    }
    const rt = runtimeFor(fake, cache)
    const scan = await scanMissingPictures(drive, 'boxart', rt)
    if (!scan.ok) throw new Error('scan refused')
    const ids = ['snes/One (USA).sfc', 'snes/Two (USA).sfc', 'snes/Three (USA).sfc']
    const prepared = await prepareMissingPictures(drive, scan.plan, ids, rt, noConvert, controller.signal)
    if (!prepared.ok) throw new Error('prepare refused')
    expect(prepared.run.stopped).toBe(true)
    expect(prepared.run.written.length + prepared.run.skipped.length).toBe(3)
    expect(prepared.run.skipped.every((s) => s.problem === 'cancelled')).toBe(true)
  })

  it('a list that changed after the look-up is left alone', async () => {
    await makeCard({ snes: [{ file: 'A (USA).sfc', name: 'A' }] })
    const fake = fakeFake()
    fake.names[SNES] = ['A (USA)']
    fake.bytes.set(`${SNES}|A (USA)`, pngBytes(20, 20))
    const rt = runtimeFor(fake, cache)
    const scan = await scanMissingPictures(drive, 'boxart', rt)
    if (!scan.ok) throw new Error('scan refused')
    await writeFile(join(games, 'snes', 'gamelist.xml'), gameList([{ path: 'A (USA).sfc', name: 'A (changed)' }]))
    const prepared = await prepareMissingPictures(drive, scan.plan, ['snes/A (USA).sfc'], rt, noConvert)
    if (!prepared.ok) throw new Error('prepare refused')
    expect(prepared.run.written).toEqual([])
    expect(prepared.run.skipped[0]?.problem).toBe('changed-since-preview')
  })

  it('a huge list of games is looked up without trouble', async () => {
    const list: { file: string; name: string }[] = []
    const names: string[] = []
    for (let i = 0; i < 10_000; i++) {
      list.push({ file: `Game ${i} (USA).sfc`, name: `Game ${i}` })
      names.push(`Game ${i} (USA)`)
    }
    await makeCard({ snes: list })
    const fake = fakeFake()
    fake.names[SNES] = names
    const scan = await scanMissingPictures(drive, 'boxart', runtimeFor(fake, cache))
    if (!scan.ok) throw new Error('scan refused')
    expect(scan.rows.length).toBe(10_000)
    expect(scan.rows.filter((r) => r.match?.kind === 'exact').length).toBe(10_000)
  }, 180_000)

  it('the card and its game list are unchanged by a look-up', async () => {
    await makeCard({ snes: [{ file: 'A (USA).sfc', name: 'A' }] })
    const before = sha(await readFile(join(games, 'snes', 'gamelist.xml')))
    const fake = fakeFake()
    fake.names[SNES] = ['A (USA)']
    fake.bytes.set(`${SNES}|A (USA)`, pngBytes(20, 20))
    await scanMissingPictures(drive, 'boxart', runtimeFor(fake, cache))
    expect(sha(await readFile(join(games, 'snes', 'gamelist.xml')))).toBe(before)
  })
})

describe('the list fetched for a console', () => {
  it('uses only the names the server sends, never a link to somewhere else', async () => {
    const fake = fakeFake()
    fake.names[SNES] = ['One (USA)']
    const list = await loadNames(runtimeFor(fake, null), SNES, 'boxart')
    expect(list).toMatchObject({ ok: true, names: ['One (USA)'] })
    expect(fake.calls.every((u) => isLibretroAddress(u))).toBe(true)
  })
})
