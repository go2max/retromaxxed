import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { saveIdentity as robotSaveIdentity } from '../library/robot/src/check'
import {
  checkBeforeShare,
  checkItem,
  checkStatusEntry,
  downloadItem,
  knownSentence,
  knownState,
  LIBRARY_LIMITS,
  libraryBase,
  loadLibrary,
  parseIndex,
  parseRemoved,
  parseShard,
  plainText,
  queuePositions,
  readLibFile,
  saveIdentity,
  sha256Hex,
  type LibraryItem,
  type StatusEntry
} from '../src/core/shared-library'
import { readSubmissions, addSubmission, forgetSubmissions, type Sent } from '../src/core/shared-submissions'
import type { FetchLike } from '../src/core/app-update'

/* A fake GitHub: each address gives a response, a thrown error, or nothing (404). Every request is counted. */
type Reply = Response | Error
function fakeLibrary(files: Record<string, string | Uint8Array | Reply>) {
  const requests: string[] = []
  const fetchFn: FetchLike = async (url) => {
    requests.push(url)
    const rel = url.replace(BASE, '')
    const hit = files[rel]
    if (hit === undefined) return new Response('nope', { status: 404 })
    if (hit instanceof Error) throw hit
    if (hit instanceof Response) return hit
    return new Response(hit as BodyInit, { status: 200 })
  }
  return { fetchFn, requests }
}
const BASE = 'https://raw.githubusercontent.com/example-owner/example-library/main/'
const HEX = (n: string) => n.repeat(64).slice(0, 64)
const SAVE_A = HEX('a1')
const SAVE_B = HEX('b2')
const SAVE_C = HEX('c3')

function item(sha: string, overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: sha.slice(0, 16),
    console: 'gba',
    game: 'Test Game',
    emulator: 'mGBA',
    progress: 'Finished',
    bytes: 2048,
    sha256: sha,
    save: SAVE_A,
    date: '2026-12-28',
    path: `files/${sha}.zip`,
    ...overrides
  }
}

const indexJson = (items: unknown[]) => JSON.stringify({ format: 1, items })
const EMPTY_REMOVED = JSON.stringify({ format: 1, removed: [] })
const EMPTY_STATUS = JSON.stringify({ format: 1, entries: [] })

describe('library address and off-state', () => {
  it('an empty address makes no request and says the library is not open', async () => {
    expect(libraryBase('')).toBe('')
    const { fetchFn, requests } = fakeLibrary({})
    const loaded = await loadLibrary(fetchFn, '')
    expect(loaded).toEqual({ ok: false, problem: 'not-open' })
    expect(requests).toHaveLength(0)
    const check = await checkBeforeShare(fetchFn, '', SAVE_A)
    expect(check.allowed).toBe(true)
    expect(requests).toHaveLength(0)
  })

  it('a repository name gives the raw GitHub address', () => {
    expect(libraryBase('owner/name')).toBe('https://raw.githubusercontent.com/owner/name/main/')
  })
})

describe('reading the library', () => {
  it('loads the list, drops removed items, and keeps every shown field plain', async () => {
    const good = item(HEX('d4'))
    const removedItem = item(HEX('e5'), { save: SAVE_B })
    const { fetchFn } = fakeLibrary({
      'index.json': indexJson([good, removedItem]),
      'removed.json': JSON.stringify({ format: 1, removed: [{ id: removedItem.id, save: SAVE_B, sha256: removedItem.sha256 }] }),
      'status.json': EMPTY_STATUS
    })
    const loaded = await loadLibrary(fetchFn, BASE)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.data.items.map((i) => i.id)).toEqual([good.id])
  })

  it('a newer list format is reported as newer, never guessed at', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': JSON.stringify({ format: 2, items: [] }), 'removed.json': EMPTY_REMOVED, 'status.json': EMPTY_STATUS })
    expect(await loadLibrary(fetchFn, BASE)).toEqual({ ok: false, problem: 'newer' })
  })

  it('a damaged index is "bad", not an empty list', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': '{ not json', 'removed.json': EMPTY_REMOVED, 'status.json': EMPTY_STATUS })
    expect(await loadLibrary(fetchFn, BASE)).toEqual({ ok: false, problem: 'bad' })
  })

  it('a missing file is "not-found", never an empty library', async () => {
    const { fetchFn } = fakeLibrary({ 'removed.json': EMPTY_REMOVED, 'status.json': EMPTY_STATUS })
    expect(await loadLibrary(fetchFn, BASE)).toEqual({ ok: false, problem: 'not-found' })
  })

  it('offline is "offline"', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': new TypeError('fetch failed') })
    expect(await loadLibrary(fetchFn, BASE)).toEqual({ ok: false, problem: 'offline' })
  })

  it('too big is refused by the size limit, both when the length is declared and when the body grows', async () => {
    const big = new Uint8Array(100)
    const { fetchFn } = fakeLibrary({ 'x.json': big })
    expect(await readLibFile(fetchFn, BASE, 'x.json', 10)).toEqual({ ok: false, problem: 'too-big' })
    const declared = fakeLibrary({ 'x.json': new Response('0123456789012345', { status: 200, headers: { 'content-length': '999999999' } }) })
    expect(await readLibFile(declared.fetchFn, BASE, 'x.json', 10)).toEqual({ ok: false, problem: 'too-big' })
  })

  it('a redirect is refused, never followed', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }), 'removed.json': EMPTY_REMOVED, 'status.json': EMPTY_STATUS })
    expect((await loadLibrary(fetchFn, BASE)).ok).toBe(false)
  })

  it('a damaged or unlisted entry is skipped and counted, not shown as fine', () => {
    const bad = { ...item(HEX('f6')), path: '../evil.zip' }
    const badId = { ...item(HEX('f7')), id: '0000000000000000' }
    const badDate = { ...item(HEX('f8')), date: 'yesterday' }
    const hidden = { ...item(HEX('f9')), hidden: true }
    const parsed = parseIndex(indexJson([bad, badId, badDate, hidden, item(HEX('fa'))]))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.items).toHaveLength(1)
      expect(parsed.value.skipped).toBe(3)
    }
  })

  it('an empty list is an empty list, not a failure', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': indexJson([]), 'removed.json': EMPTY_REMOVED, 'status.json': EMPTY_STATUS })
    const loaded = await loadLibrary(fetchFn, BASE)
    expect(loaded.ok && loaded.data.items).toEqual([])
  })
})

describe('plain text from the library', () => {
  it('removes control and direction characters, and limits length in characters', () => {
    expect(plainText('ab\u0000c\u001b[31m\u202eevil\u2066', 50)).toBe('ab c [31mevil')
    expect(plainText('x'.repeat(300), 10)).toBe('xxxxxxxxx…')
    expect(plainText('  two\nlines\r\n  ', 50)).toBe('two lines')
  })

  it('keeps "../" and markup as plain words, never as a path or a link', () => {
    expect(plainText('../../etc/passwd', 100)).toBe('../../etc/passwd')
    expect(plainText('<a href="https://evil.example">click</a><img src=x onerror=alert(1)>', 200)).toBe('<a href="https://evil.example">click</a><img src=x onerror=alert(1)>')
  })

  it('a game name that is empty after cleaning drops the item', () => {
    expect(checkItem({ ...item(HEX('ab')), game: '\u0000\u0001' })).toBeNull()
  })

  it('a long name is cut to the limit', () => {
    const checked = checkItem(item(HEX('ac'), { game: 'g'.repeat(500) }))
    expect(checked?.game.length).toBe(LIBRARY_LIMITS.maxGameChars)
  })

  it('a status line with an unknown status or reason is refused', () => {
    expect(checkStatusEntry({ save: SAVE_A, status: 'hacked' })).toBeNull()
    expect(checkStatusEntry({ save: SAVE_A, status: 'denied', reason: '<script>' })?.reason).toBeUndefined()
  })
})

describe('the sentence for each status', () => {
  const cases: [string, StatusEntry | undefined, number | null, RegExp][] = [
    ['not seen', undefined, null, /Not seen in the library before/],
    ['waiting with a place', { save: SAVE_A, status: 'waiting', day: '2026-12-28', issue: 4 }, 3, /Submitted on 2026-12-28, waiting\. It is number 3 in the queue/],
    ['checking', { save: SAVE_A, status: 'checking', day: '2026-12-28' }, null, /Under review: it is being checked right now/],
    ['needs a person', { save: SAVE_A, status: 'needs-person', day: '2026-12-28' }, null, /Under review: a maintainer will look/],
    ['accepted', { save: SAVE_A, status: 'accepted', day: '2026-12-28', item: 'abcdef0123456789' }, null, /Already in the library/],
    ['denied, same file again', { save: SAVE_A, status: 'denied', day: '2026-12-28', reason: 'flagged', resend: false }, null, /Denied on 2026-12-28: The malware check flagged this file.*will be denied again/],
    ['denied, can change', { save: SAVE_A, status: 'denied', day: '2026-12-28', reason: 'age', resend: true }, null, /Your GitHub account is too new.*A changed save can be sent/],
    ['removed', { save: SAVE_A, status: 'removed', reason: 'removed' }, null, /Taken out of the library/]
  ]
  for (const [name, entry, position, expected] of cases) {
    it(name, () => {
      expect(knownSentence(knownState(entry, position))).toMatch(expected)
    })
  }

  it('offline is "couldn\'t check", and never says not seen', () => {
    const text = knownSentence('couldnt-check')
    expect(text).toMatch(/Couldn't check/)
    expect(text).not.toMatch(/Not seen/)
  })
})

describe('the check before sharing', () => {
  function libraryWith(statusEntries: unknown[], items: unknown[] = []) {
    return fakeLibrary({
      'index.json': indexJson(items),
      'removed.json': EMPTY_REMOVED,
      'status.json': JSON.stringify({ format: 1, entries: statusEntries })
    })
  }

  it('not seen lets the share go on', async () => {
    const { fetchFn } = libraryWith([])
    const check = await checkBeforeShare(fetchFn, BASE, SAVE_C)
    expect(check.allowed).toBe(true)
    expect(check.text).toMatch(/Not seen/)
  })

  it('waiting, under review, accepted and denied all stop the share', async () => {
    const { fetchFn } = libraryWith([
      { save: SAVE_A, status: 'waiting', issue: 4, day: '2026-12-28' },
      { save: SAVE_B, status: 'checking', issue: 5, day: '2026-12-28' },
      { save: SAVE_C, status: 'denied', reason: 'size', resend: false, day: '2026-12-28' }
    ])
    for (const save of [SAVE_A, SAVE_B, SAVE_C]) expect((await checkBeforeShare(fetchFn, BASE, save)).allowed).toBe(false)
  })

  it('accepted from the list alone also stops the share', async () => {
    const { fetchFn } = libraryWith([], [item(HEX('ce'), { save: SAVE_C })])
    const check = await checkBeforeShare(fetchFn, BASE, SAVE_C)
    expect(check.allowed).toBe(false)
    expect(check.text).toMatch(/Already in the library/)
  })

  it('offline or unreadable is "couldn\'t check" and stops the share', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': new TypeError('offline') })
    const check = await checkBeforeShare(fetchFn, BASE, SAVE_C)
    expect(check.allowed).toBe(false)
    expect(check.text).toMatch(/Couldn't check/)
    expect(check.text).not.toMatch(/Not seen/)
  })

  it('a status file that is gone is "couldn\'t check", never not seen', async () => {
    const { fetchFn } = fakeLibrary({ 'index.json': indexJson([]), 'removed.json': EMPTY_REMOVED })
    expect((await checkBeforeShare(fetchFn, BASE, SAVE_C)).allowed).toBe(false)
  })

  it('a missing part of a split status is "couldn\'t check", never "not seen"', async () => {
    const { fetchFn } = fakeLibrary({
      'index.json': indexJson([]),
      'removed.json': EMPTY_REMOVED,
      'status.json': JSON.stringify({ format: 1, split: 'first-hex', files: {} })
    })
    const check = await checkBeforeShare(fetchFn, BASE, SAVE_B)
    expect(check.allowed).toBe(false)
    expect(check.text).toContain("Couldn't check")
  })

  it('a split status reads only the one shard for the save', async () => {
    const { fetchFn, requests } = fakeLibrary({
      'index.json': indexJson([]),
      'removed.json': EMPTY_REMOVED,
      'status.json': JSON.stringify({ format: 1, split: 'first-hex', files: {} }),
      [`status/${SAVE_B[0]}.json`]: JSON.stringify({ format: 1, entries: [{ save: SAVE_B, status: 'waiting', issue: 2, day: '2026-12-28' }] })
    })
    const check = await checkBeforeShare(fetchFn, BASE, SAVE_B)
    expect(check.allowed).toBe(false)
    expect(requests.some((r) => r.endsWith(`status/${SAVE_B[0]}.json`))).toBe(true)
  })
})

describe('downloads', () => {
  const bytes = Buffer.from('a save file, pretend')
  const sha = sha256Hex(bytes)

  it('a file whose hash and size match the list is kept', async () => {
    const listed = item(sha, { bytes: bytes.length })
    const { fetchFn } = fakeLibrary({ [`files/${sha}.zip`]: bytes })
    const got = await downloadItem(fetchFn, BASE, listed)
    expect(got.ok && got.bytes.equals(bytes)).toBe(true)
  })

  it('a wrong hash is thrown away', async () => {
    const listed = item(sha, { bytes: bytes.length })
    const other = Buffer.alloc(bytes.length, 0x78) // same size, different bytes
    const { fetchFn } = fakeLibrary({ [`files/${sha}.zip`]: other })
    expect(await downloadItem(fetchFn, BASE, listed)).toEqual({ ok: false, problem: 'wrong-hash' })
  })

  it('a wrong size is thrown away', async () => {
    const listed = item(sha, { bytes: bytes.length + 5 })
    const { fetchFn } = fakeLibrary({ [`files/${sha}.zip`]: bytes })
    expect(await downloadItem(fetchFn, BASE, listed)).toEqual({ ok: false, problem: 'wrong-size' })
  })

  it('anything that is not exactly the listed file is refused before a request', async () => {
    const { fetchFn, requests } = fakeLibrary({})
    expect(await downloadItem(fetchFn, BASE, { ...item(sha), path: '../files/x.zip' })).toEqual({ ok: false, problem: 'wrong-file' })
    expect(await downloadItem(fetchFn, BASE, { ...item(sha), bytes: LIBRARY_LIMITS.fileBytes + 1 })).toEqual({ ok: false, problem: 'too-big' })
    expect(requests).toHaveLength(0)
  })

  it('no address, no request', async () => {
    const { fetchFn, requests } = fakeLibrary({})
    expect(await downloadItem(fetchFn, '', item(sha, { bytes: bytes.length }))).toEqual({ ok: false, problem: 'not-open' })
    expect(requests).toHaveLength(0)
  })
})

describe('the identity matches the robot', () => {
  it('the same save gives the same identity in the app and the robot', () => {
    const a = Buffer.from('save one')
    const b = Buffer.from('save two')
    const app = saveIdentity('gba', [a, b])
    const robot = robotSaveIdentity('gba', [{ sha256: sha256Hex(a) }, { sha256: sha256Hex(b) }])
    expect(app).toBe(robot)
    expect(saveIdentity('gba', [b, a])).toBe(app)
  })
})

describe('the status shards and queue order', () => {
  it('a shard parses only as lines', () => {
    expect(parseShard(JSON.stringify({ format: 1, entries: [{ save: SAVE_A, status: 'accepted', item: 'abcdef0123456789' }] })).ok).toBe(true)
    expect(parseShard('{"format":1,"split":"first-hex"}').ok).toBe(false)
  })

  it('the queue position follows issue order', () => {
    const map = queuePositions([
      { save: SAVE_B, status: 'waiting', issue: 9 },
      { save: SAVE_A, status: 'checking', issue: 3 },
      { save: SAVE_C, status: 'accepted' }
    ])
    expect(map.get(SAVE_A)).toBe(1)
    expect(map.get(SAVE_B)).toBe(2)
    expect(map.has(SAVE_C)).toBe(false)
  })

  it('a removed list with bad lines keeps the good ones', () => {
    const parsed = parseRemoved(JSON.stringify({ format: 1, removed: [{ save: SAVE_A }, { save: 'nope' }] }))
    expect(parsed.ok && [...parsed.value.saves]).toEqual([SAVE_A])
  })
})

describe('My submissions list', () => {
  let dir: string
  let path: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'shared-library-'))
    path = join(dir, 'my-submissions.json')
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const sent = (n: string, day: string, overrides: Partial<Sent> = {}): Sent => ({
    file: HEX(n),
    save: SAVE_A,
    game: `Game ${n}`,
    console: 'gba',
    day,
    issue: null,
    ...overrides
  })

  it('the same file is listed once, newest first', async () => {
    await addSubmission(path, sent('11', '2026-12-01'))
    await addSubmission(path, sent('22', '2026-12-05'))
    const items = await addSubmission(path, sent('11', '2026-12-09', { issue: 7 }))
    expect(items.map((i) => i.file)).toEqual([HEX('11'), HEX('22')])
    expect(items[0]!.issue).toBe(7)
  })

  it('a damaged list is set aside, not overwritten, and the list starts again', async () => {
    await writeFile(path, '{ this is broken')
    const read = await readSubmissions(path)
    expect(read.items).toEqual([])
    expect(read.setAside).not.toBeNull()
    const names = await readdir(dir)
    expect(names.some((n) => n.includes('.damaged-'))).toBe(true)
    expect(await readFile(read.setAside!, 'utf8')).toBe('{ this is broken')
  })

  it('a list with a bad line keeps the good lines and drops the bad one', async () => {
    await writeFile(path, JSON.stringify({ format: 1, items: [sent('33', '2026-12-02'), { file: 'bad' }] }))
    const read = await readSubmissions(path)
    expect(read.items.map((i) => i.file)).toEqual([HEX('33')])
  })

  it('hostile game names are plain text and short', async () => {
    await addSubmission(path, sent('44', '2026-12-03', { game: '<b>x</b>\u202e' + 'g'.repeat(400) }))
    const read = await readSubmissions(path)
    expect(read.items[0]!.game.length).toBeLessThanOrEqual(200)
    expect(read.items[0]!.game.startsWith('<b>x</b>')).toBe(true)
  })

  it('forgetting removes only this list file', async () => {
    await addSubmission(path, sent('55', '2026-12-04'))
    await forgetSubmissions(path)
    expect((await readSubmissions(path)).items).toEqual([])
  })
})
