import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildZip, readZip } from '../src/core/share-zip'
import { CONSOLES, parseForm, attachmentUrl, saveIdentity, verdict, REASONS, PUBLISHED_TEXT, STOPPED_TEXT, THANKS_TEXT } from '../library/robot/src/check'
import { finish, prepare, reply, virusTotal, writeStatus, type QueueIssue, type Reply } from '../library/robot/src/main'
import { buildRobot } from '../library/robot/build.mjs'

/*
 * Tests for the Community Library robot. Every file, zip, issue and network answer is made here with fakes.
 * Nothing contacts GitHub's attachments, the GitHub API or VirusTotal, and no real key is used.
 * The EICAR test text is built from pieces so no scanner flags this repository.
 */

const LIB = fileURLToPath(new URL('../library/', import.meta.url))
const NOW = new Date('2026-12-28T12:00:00.000Z')
const DAY = '2026-12-28'
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

function save(size = 32768, seed = 7): Buffer {
  const b = Buffer.alloc(size)
  for (let i = 0; i < size; i++) b[i] = (i * seed) & 0xff
  return b
}

interface ShareOpts {
  rel?: string
  data?: Buffer
  console?: string
  kind?: string
  folder?: string
  made?: string
  doc?: Record<string, unknown>
  notes?: unknown[]
  extraEntries?: { name: string; data: Buffer }[]
}

/** A share file the way the app writes one: share.json plus the save's files under save/. */
function share(o: ShareOpts = {}): Buffer {
  const rel = o.rel ?? 'game.sav'
  const data = o.data ?? save()
  const kind = o.kind ?? 'in-game'
  const save_ = kind === 'psp-save'
    ? { kind, folder: o.folder ?? 'GAMEID', files: [{ rel: `${o.folder ?? 'GAMEID'}/DATA.BIN`, bytes: data.length, sha256: sha(data) }] }
    : { kind, stem: rel.replace(/\.[^.]+$/, ''), files: [{ rel, bytes: data.length, sha256: sha(data) }] }
  const doc = {
    format: 1,
    kind: 'save-share',
    made: o.made ?? '2026-01-02T10:00:00.000Z',
    console: o.console ?? 'Game Boy Advance',
    game: { title: 'Test Game' },
    save: save_,
    details: { emulator: 'mGBA', progress: 'Finished' },
    notes: o.notes ?? [{ nick: 'tester', date: '2026-01-02', text: 'first note' }],
    ...(o.doc ?? {})
  }
  const entryName = kind === 'psp-save' ? `save/${o.folder ?? 'GAMEID'}/DATA.BIN` : `save/${rel}`
  return buildZip([
    { name: 'share.json', data: Buffer.from(JSON.stringify(doc), 'utf8') },
    { name: entryName, data },
    ...(o.extraEntries ?? [])
  ])
}

/** The form body for issue n. The file link is GitHub's attachment address for that issue. */
function issueBody(n: number, o: { console?: string; malware?: boolean; names?: boolean; title?: string; file?: string } = {}): string {
  return [
    '### Console', '', o.console ?? 'Game Boy Advance', '',
    '### Game title', '', o.title ?? 'Test Game', '',
    '### Emulator', '', 'mGBA', '',
    '### Progress', '', 'Finished', '',
    '### Save file', '', o.file ?? `https://github.com/user-attachments/files/${n}/save.zip`, '',
    '### Names', '', `- [${o.names === false ? ' ' : 'x'}] I checked for names typed in the game`, '',
    '### Malware check', '', `- [${o.malware === false ? ' ' : 'x'}] I agree a new file is sent to VirusTotal`, ''
  ].join('\n')
}

/** The status sentence for a save that is first in the queue and waiting. */
const WAITING_1 = 'Somebody already sent this. It is number 1 in the queue.'

const CLEAN = { malicious: 0, suspicious: 0, harmless: 50, undetected: 20, timeout: 0 }
const FLAGGED = { malicious: 1, suspicious: 0, harmless: 40, undetected: 20, timeout: 0 }

interface NetOpts {
  zips: Map<number, Buffer>
  created?: Record<string, string>
  /** 'unknown' (default), 'down' (503), or a stats object for a known file (finished). */
  lookup?: 'unknown' | 'down' | { stats: unknown } | ((sha: string) => 'unknown' | 'down' | 'throw' | { stats: unknown })
  analysis?: unknown
  calls?: string[]
}

/** A fake of GitHub's attachments, the GitHub API and VirusTotal. */
function fakeNet(o: NetOpts): typeof fetch {
  const calls = o.calls ?? []
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url}`)
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    const att = /^https:\/\/github\.com\/user-attachments\/files\/(\d+)\/save\.zip$/.exec(url)
    if (att) {
      const zip = o.zips.get(Number(att[1]))
      return zip ? new Response(new Uint8Array(zip), { status: 200 }) : new Response('', { status: 404 })
    }
    const user = /^https:\/\/api\.github\.com\/users\/([^/]+)$/.exec(url)
    if (user) return json(200, { created_at: o.created?.[user[1]!] ?? '2020-01-01T00:00:00Z' })
    const file = /\/api\/v3\/files\/([0-9a-f]{64})$/.exec(url)
    if (file && method === 'GET') {
      const mode = typeof o.lookup === 'function' ? o.lookup(file[1]!) : o.lookup ?? 'unknown'
      if (mode === 'throw') throw new Error('network went away')
      if (mode === 'down') return new Response('', { status: 503 })
      if (mode === 'unknown') return new Response('{}', { status: 404 })
      return json(200, { data: { attributes: { last_analysis_stats: mode.stats, last_analysis_date: 1 } } })
    }
    if (url.endsWith('/api/v3/files') && method === 'POST') return json(200, { data: { type: 'analysis', id: 'an1' } })
    if (url.includes('/api/v3/analyses/')) return json(200, { data: { attributes: o.analysis ?? { status: 'completed', stats: CLEAN } } })
    return new Response('', { status: 500 })
  }) as typeof fetch
}

function newRoot(config: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'library-robot-'))
  for (const f of ['index.json', 'removed.json', 'status.json', 'state/limits.json', 'state/queue.json']) {
    mkdirSync(join(root, f, '..'), { recursive: true })
    writeFileSync(join(root, f), readFileSync(join(LIB, f)))
  }
  const base = JSON.parse(readFileSync(join(LIB, 'config.json'), 'utf8')) as Record<string, unknown>
  // Tests switch publishing on; the shipped default is off, and a test checks that.
  writeFileSync(join(root, 'config.json'), JSON.stringify({ ...base, publishing: true, retryHours: 0, vtPollSeconds: 0, vtMaxPolls: 2, ...config }))
  mkdirSync(join(root, 'files'), { recursive: true })
  return root
}

const read = (root: string, rel: string) => JSON.parse(readFileSync(join(root, rel), 'utf8')) as Record<string, unknown>
const indexOf = (root: string) => read(root, 'index.json') as { items: { game: string; sha256: string; save: string; date: string; path: string }[] }

interface RunOpts {
  net: NetOpts
  push?: 'ok' | 'fail'
  now?: Date
  /** The push worked, but GitHub refused the replies. */
  replyFails?: boolean
}

/**
 * One workflow run: prepare, VirusTotal, finish, then the replies after the push. A failed push is simulated by
 * putting the committed files back and posting nothing, as the real run would leave them.
 */
async function run(root: string, issues: { number: number; body: string; login: string }[], o: RunOpts): Promise<{ replies: Reply[]; posted: { number: number; body: string }[] }> {
  const before = snapshot(root)
  const out = join(root, 'robot-out')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'issues.json'), JSON.stringify(issues as QueueIssue[]))
  const cfg = read(root, 'config.json') as never
  const net = fakeNet(o.net)
  const now = o.now ?? NOW
  await prepare(root, now, net)
  process.env.VT_API_KEY = 'test-key-not-real'
  await virusTotal(root, cfg, net, async () => {}, now)
  finish(root, now, cfg)
  const replies = JSON.parse(readFileSync(join(out, 'replies.json'), 'utf8')) as Reply[]
  const posted: { number: number; body: string }[] = []
  if (o.push === 'fail') restore(root, before)
  else if (!o.replyFails) await reply(root, async (r, body) => void posted.push({ number: r.number, body }))
  return { replies, posted }
}

function snapshot(root: string) {
  return {
    queue: readFileSync(join(root, 'state/queue.json'), 'utf8'),
    limits: readFileSync(join(root, 'state/limits.json'), 'utf8'),
    index: readFileSync(join(root, 'index.json'), 'utf8'),
    status: readFileSync(join(root, 'status.json'), 'utf8'),
    files: readdirSync(join(root, 'files'))
  }
}
function restore(root: string, s: ReturnType<typeof snapshot>) {
  writeFileSync(join(root, 'state/queue.json'), s.queue)
  writeFileSync(join(root, 'state/limits.json'), s.limits)
  writeFileSync(join(root, 'index.json'), s.index)
  writeFileSync(join(root, 'status.json'), s.status)
  for (const f of readdirSync(join(root, 'files'))) if (!s.files.includes(f)) rmSync(join(root, 'files', f))
}

const issue = (number: number, login = 'tester', body?: string) => ({ number, body: body ?? issueBody(number), login })

describe('library robot: form and attachment', () => {
  it('reads the form as plain data and takes exactly one GitHub attachment link', () => {
    expect(parseForm(issueBody(1)).ok).toBe(true)
    expect(attachmentUrl('https://github.com/user-attachments/files/1/save.zip')).toEqual({ ok: true, url: 'https://github.com/user-attachments/files/1/save.zip' })
  })
  it('refuses two links, a plain link, http, and a query on the link', () => {
    const u = 'https://github.com/user-attachments/files/1/a.zip'
    expect(attachmentUrl(`${u} ${u}`).ok).toBe(false)
    expect(attachmentUrl('https://example.com/save.zip').ok).toBe(false)
    expect(attachmentUrl('http://github.com/user-attachments/files/1/a.zip').ok).toBe(false)
    expect(attachmentUrl(`${u}?x=1`).ok).toBe(false)
  })
  it('refuses a form with no tick for names', () => {
    expect(parseForm(issueBody(1, { names: false })).ok).toBe(false)
  })
})

describe('library robot: a good save', () => {
  it('publishes a clean save, listed with its own date and its save identity', async () => {
    const root = newRoot()
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]) } })
    expect(r.replies[0]).toMatchObject({ number: 1, kind: 'published', close: true, label: false })
    const item = indexOf(root).items[0]!
    expect(item.date).toBe(DAY) // the robot's day, not the 2026-01-02 made date in the file
    expect(item.save).toMatch(/^[0-9a-f]{64}$/)
    expect(existsSync(join(root, item.path))).toBe(true)
    expect(r.posted).toEqual([{ number: 1, body: PUBLISHED_TEXT + '\n' }])
  })

  it('the shipped default keeps publishing off', () => {
    expect(read(LIB, 'config.json')).toMatchObject({ publishing: false })
  })

  it('three shares at once are all published', async () => {
    const root = newRoot()
    const zips = new Map([[1, share({ data: save(8192, 1) })], [2, share({ data: save(512, 2) })], [3, share({ data: save(32768, 3) })]])
    const r = await run(root, [issue(1, 'a'), issue(2, 'b'), issue(3, 'c')], { net: { zips } })
    expect(r.replies.map((x) => x.kind)).toEqual(['published', 'published', 'published'])
    expect(indexOf(root).items).toHaveLength(3)
  })

  it('a share from a run that was cancelled is picked up by the next run', async () => {
    const root = newRoot()
    // The first run never happened (cancelled while pending). The next run finds the open issue and handles it.
    const r = await run(root, [issue(5)], { net: { zips: new Map([[5, share()]]) } })
    expect(r.replies[0]!.kind).toBe('published')
  })

  it('the third share of the day is accepted and the fourth is refused', async () => {
    const root = newRoot()
    const zips = new Map<number, Buffer>()
    const issues = []
    for (let n = 1; n <= 4; n++) {
      zips.set(n, share({ data: save(8192, n + 10) }))
      issues.push(issue(n, 'same-person'))
    }
    const r = await run(root, issues, { net: { zips } })
    expect(r.replies.map((x) => x.kind)).toEqual(['published', 'published', 'published', 'refused'])
    expect(r.replies[3]!.file).toContain('/4/')
    const refusal = readFileSync(join(root, 'robot-out/4/reply.md'), 'utf8')
    expect(refusal).toBe(REASONS['limit-person'] + '\n')
  })

  it('a removed or refused attempt does not use up the library total; only a share that passes the file check does', async () => {
    const root = newRoot({ sharesPerDay: 1 })
    const zips = new Map([[1, share({ rel: 'game.gba', data: save(512) })], [2, share()]])
    const r = await run(root, [issue(1, 'a'), issue(2, 'b')], { net: { zips } })
    expect(r.replies.map((x) => x.kind)).toEqual(['refused', 'published'])
    const limits = read(root, 'state/limits.json') as { total: number }
    expect(limits.total).toBe(1)
  })

  it('the library total stops the second good share of the day', async () => {
    const root = newRoot({ sharesPerDay: 1 })
    const zips = new Map([[1, share({ data: save(8192, 1) })], [2, share({ data: save(512, 2) })]])
    const r = await run(root, [issue(1, 'a'), issue(2, 'b')], { net: { zips } })
    expect(r.replies.map((x) => x.kind)).toEqual(['published', 'refused'])
    expect(readFileSync(join(root, 'robot-out/2/reply.md'), 'utf8')).toBe(REASONS['limit-total'] + '\n')
  })

  it('60 junk issues from new accounts do not stop a good one', async () => {
    const root = newRoot()
    const zips = new Map<number, Buffer>()
    let open: { number: number; body: string; login: string }[] = []
    for (let n = 1; n <= 60; n++) {
      zips.set(n, share({ data: save(8192, n) }))
      open.push(issue(n, `junk${n}`))
    }
    zips.set(61, share({ data: save(512, 99) }))
    open.push(issue(61, 'good'))
    const created = Object.fromEntries([...Array(60)].map((_, i) => [`junk${i + 1}`, '2026-12-20T00:00:00Z']))
    let good: string | undefined
    for (let runNo = 0; runNo < 10 && !good; runNo++) {
      const batch = open.slice(0, 10)
      const r = await run(root, batch, { net: { zips, created } })
      const closed = new Set(r.replies.filter((x) => x.close).map((x) => x.number))
      open = open.filter((i) => !closed.has(i.number))
      good = r.replies.find((x) => x.number === 61 && x.kind === 'published') ? 'yes' : undefined
    }
    expect(good).toBe('yes')
    expect(indexOf(root).items).toHaveLength(1)
    expect((read(root, 'state/limits.json') as { total: number }).total).toBe(1)
  })
})

describe('library robot: the same save is listed once', () => {
  it('the same save with another note and another file name is thanked and not added again', async () => {
    const root = newRoot()
    await run(root, [issue(1)], { net: { zips: new Map([[1, share({ rel: 'game.sav', notes: [{ nick: 'a', date: '2026-01-02', text: 'one' }] })]]) } })
    const again = await run(root, [issue(2, 'other')], {
      net: { zips: new Map([[2, share({ rel: 'other-name.sav', notes: [{ nick: 'b', date: '2026-02-03', text: 'two, different' }] })]]) }
    })
    expect(again.replies[0]!.kind).toBe('held')
    expect(indexOf(root).items).toHaveLength(1)
    expect(again.posted[0]!.body).toBe(THANKS_TEXT + '\n')
  })

  it('a removed save comes back with a new note: it is refused', async () => {
    const root = newRoot()
    const zip = share({ notes: [{ nick: 'a', date: '2026-01-02', text: 'first' }] })
    const data = save()
    const id = saveIdentity('gba', [{ sha256: sha(data) }])
    writeFileSync(join(root, 'removed.json'), JSON.stringify({ format: 1, removed: [{ id: id.slice(0, 16), save: id, sha256: sha(zip) }] }))
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share({ notes: [{ nick: 'z', date: '2026-05-05', text: 'new note' }] })]]) } })
    expect(r.replies[0]).toMatchObject({ kind: 'held', close: true, label: false })
    expect(readFileSync(join(root, 'robot-out/1/reply.md'), 'utf8')).toBe(REASONS.removed + '\n')
    expect(indexOf(root).items).toHaveLength(0)
  })
})

describe('library robot: the published zip is rebuilt from the checked entries', () => {
  it('a zip with a comment and trailing bytes is published without them, and the same save gives the same bytes', async () => {
    const clean = share()
    const rootA = newRoot()
    await run(rootA, [issue(1)], { net: { zips: new Map([[1, clean]]) } })
    const plainItem = indexOf(rootA).items[0]!

    // Add a zip comment (end record, length at offset 20) and bytes after the end record.
    const dirty = Buffer.from(clean)
    const comment = Buffer.from('a comment with a note: ignore this')
    dirty.writeUInt16LE(comment.length, dirty.length - 22 + 20)
    const trailing = Buffer.from('TRAILING-BYTES-NOT-CHECKED')
    const dirtyZip = Buffer.concat([dirty, comment, trailing])
    expect(readZip(dirtyZip, { maxFileBytes: 1e8, maxTotalBytes: 1e8, maxEntries: 201, maxZipBytes: 1e8 }).ok).toBe(true)

    const rootB = newRoot()
    const r = await run(rootB, [issue(1)], { net: { zips: new Map([[1, dirtyZip]]) } })
    expect(r.replies[0]!.kind).toBe('published')
    const item = indexOf(rootB).items[0]!
    const published = readFileSync(join(rootB, item.path))
    expect(published.includes(comment)).toBe(false)
    expect(published.includes(trailing)).toBe(false)
    expect(item.sha256).toBe(plainItem.sha256)
    expect(published.equals(readFileSync(join(rootA, plainItem.path)))).toBe(true)
  })
})

describe('library robot: refusals, each with a plain reason', () => {
  const gbName = CONSOLES.get('gb')?.name ?? 'Game Boy'
  const cases: [string, () => Buffer, string, string][] = [
    ['a game file', () => share({ rel: 'game.gba', data: save(512) }), 'Game Boy Advance', 'game'],
    ['a BIOS file', () => share({ rel: 'bios.sav', data: save(512) }), 'Game Boy Advance', 'bios'],
    ['a program hidden as a save', () => share({ rel: 'tool.sav', data: Buffer.from('\x7fELF' + 'x'.repeat(508), 'latin1') }), 'Game Boy Advance', 'program'],
    ['an archive inside the save', () => share({ rel: 'inner.sav', data: Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), save(508)]) }), 'Game Boy Advance', 'archive'],
    ['a save state', () => share({ rel: 'game.state', kind: 'save-state', data: save(512) }), 'Game Boy Advance', 'save-state'],
    ['a PSP save', () => share({ kind: 'psp-save', folder: 'GAMEID' }), 'Game Boy Advance', 'psp'],
    ['an unknown console', () => share({ console: 'Fantasy Box' }), 'Fantasy Box', 'console'],
    ['a console with no size list', () => share({ console: gbName }), gbName, 'no-sizes'],
    ['a wrong size', () => share({ data: save(1000) }), 'Game Boy Advance', 'size'],
    ['a link in the notes', () => share({ notes: [{ nick: 'a', date: '2026-12-28', text: 'see https://example.com' }] }), 'Game Boy Advance', 'link']
  ]
  for (const [name, make, formConsole, code] of cases) {
    it(`refuses ${name}, with its plain reason`, async () => {
      const root = newRoot()
      const r = await run(root, [issue(1, 'tester', issueBody(1, { console: formConsole }))], { net: { zips: new Map([[1, make()]]) } })
      expect(r.replies[0]).toMatchObject({ kind: 'refused', close: true, label: false })
      expect(indexOf(root).items).toHaveLength(0)
      expect(readFileSync(join(root, 'robot-out/1/reply.md'), 'utf8')).toBe((REASONS as Record<string, string>)[code] + '\n')
    })
  }

  it('refuses a zip bomb before unpacking it', async () => {
    const root = newRoot()
    const bomb = share({ data: Buffer.alloc(70 * 1024 * 1024) })
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, bomb]]) } })
    expect(r.replies[0]!.kind).toBe('refused')
  })

  it('refuses path tricks in names', async () => {
    for (const rel of ['../x.sav', 'CON.sav', 'a\\b.sav', 'x:y.sav']) {
      const root = newRoot()
      const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share({ rel })]]) } })
      expect(r.replies[0]!.kind).toBe('refused')
      expect(indexOf(root).items).toHaveLength(0)
    }
  })

  it('refuses a checksum in the list that does not match the save', async () => {
    const root = newRoot()
    const zip = share({ doc: { save: { kind: 'in-game', stem: 'game', files: [{ rel: 'game.sav', bytes: 32768, sha256: '0'.repeat(64) }] } } })
    await run(root, [issue(1)], { net: { zips: new Map([[1, zip]]) } })
    expect(readFileSync(join(root, 'robot-out/1/reply.md'), 'utf8')).toBe(REASONS.checksum + '\n')
  })

  it('refuses an unknown file when the malware box is not ticked', async () => {
    const root = newRoot()
    await run(root, [issue(1, 'tester', issueBody(1, { malware: false }))], { net: { zips: new Map([[1, share()]]) } })
    expect(readFileSync(join(root, 'robot-out/1/reply.md'), 'utf8')).toBe(REASONS.consent + '\n')
  })

  it('refuses a file VirusTotal says is malicious, and one with a suspicious engine', async () => {
    const root = newRoot()
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]), lookup: 'unknown', analysis: { status: 'completed', stats: FLAGGED } } })
    expect(r.replies[0]!.kind).toBe('refused')
    expect(readFileSync(join(root, 'robot-out/1/reply.md'), 'utf8')).toBe(REASONS.flagged + '\n')
    const root2 = newRoot()
    const r2 = await run(root2, [issue(1)], { net: { zips: new Map([[1, share()]]), analysis: { status: 'completed', stats: { ...CLEAN, suspicious: 1 } } } })
    expect(r2.replies[0]!.kind).toBe('refused')
    expect(indexOf(root2).items).toHaveLength(0)
  })

  it('builds the EICAR test text from pieces and sees it refused when a known test file is flagged', async () => {
    const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!', '$H+H*'].join('')
    const data = Buffer.alloc(512)
    data.write(eicar, 0, 'latin1')
    const root = newRoot()
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share({ data })]]), lookup: { stats: FLAGGED } } })
    expect(r.replies[0]!.kind).toBe('refused')
    expect(indexOf(root).items).toHaveLength(0)
  })

  it('text with $(...), backticks and ${{ }} is kept as plain data and never run or copied into a reply', async () => {
    const root = newRoot()
    const title = 'x $(touch /tmp/pwn) `id` ${{ github.token }}'
    const r = await run(root, [issue(1, 'tester', issueBody(1, { title }))], { net: { zips: new Map([[1, share({ doc: { game: { title } } })]]) } })
    expect(r.replies[0]!.kind).toBe('published')
    expect(r.posted[0]!.body).not.toContain('$(')
    expect(r.posted[0]!.body).not.toContain('`')
  })
})

describe('library robot: VirusTotal and the queue', () => {
  it('VirusTotal throwing on issue 1 waits that issue, and issue 2 is still published', async () => {
    const root = newRoot()
    const zips = new Map([[1, share({ data: save(8192, 1) })], [2, share({ data: save(512, 2) })]])
    // The first lookup is issue 1's (issues are checked oldest first), and it fails.
    let lookups = 0
    const r = await run(root, [issue(1, 'a'), issue(2, 'b')], { net: { zips, lookup: () => (lookups++ === 0 ? 'throw' : 'unknown') } })
    expect(r.replies.map((x) => x.kind)).toEqual(['later', 'published'])
    expect(indexOf(root).items).toHaveLength(1)
  })

  it('VirusTotal down: waits, never publishes, and the reply says so once', async () => {
    const root = newRoot()
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]), lookup: 'down' } })
    expect(r.replies[0]).toMatchObject({ kind: 'later', close: false, label: true })
    expect(r.posted[0]!.body).toBe(WAITING_1 + '\n')
    expect(indexOf(root).items).toHaveLength(0)
  })

  it('a share that keeps waiting is retried, and after 5 tries it stops, keeps the label, and says so', async () => {
    const root = newRoot()
    const issues = [issue(1)]
    const net = { zips: new Map([[1, share()]]), lookup: 'down' as const }
    const comments: { kind: string; body: string }[] = []
    for (let i = 0; i < 6; i++) {
      const r = await run(root, issues, { net })
      for (const p of r.posted) comments.push({ kind: r.replies.find((x) => x.number === p.number)!.kind, body: p.body })
    }
    expect(comments.map((c) => c.body)).toEqual([WAITING_1 + '\n', STOPPED_TEXT + '\n'])
    const queue = read(root, 'state/queue.json') as Record<string, { tries: number; stop: boolean }>
    expect(queue['1']).toMatchObject({ tries: 5, stop: true })
  })

  it('a failed push followed by a retry posts exactly one comment', async () => {
    const root = newRoot()
    const net = { zips: new Map([[1, share()]]) }
    const failed = await run(root, [issue(1)], { net, push: 'fail' })
    expect(failed.posted).toHaveLength(0)
    expect(indexOf(root).items).toHaveLength(0)
    const retry = await run(root, [issue(1)], { net })
    expect(retry.posted).toHaveLength(1)
    expect(retry.posted[0]!.body).toBe(PUBLISHED_TEXT + '\n')
    expect(indexOf(root).items).toHaveLength(1)
  })

  it('over the VirusTotal daily limit: waits', async () => {
    const root = newRoot()
    writeFileSync(join(root, 'state/limits.json'), JSON.stringify({ day: DAY, total: 0, byPerson: {}, vtDay: DAY, vtToday: 400 }))
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]) } })
    expect(r.replies[0]!.kind).toBe('later')
  })

  it('a new account and the publishing switch: refused, and waits', async () => {
    const young = newRoot()
    const a = await run(young, [issue(1)], { net: { zips: new Map([[1, share()]]), created: { tester: '2026-12-20T00:00:00Z' } } })
    expect(a.replies[0]!.kind).toBe('refused')
    const off = newRoot({ publishing: false })
    // Off for a long time: nothing is tried, counted or answered, so the share is still there when it is on again.
    for (let i = 0; i < 7; i++) expect((await run(off, [issue(1)], { net: { zips: new Map([[1, share()]]) } })).replies).toHaveLength(0)
    writeFileSync(join(off, 'config.json'), JSON.stringify({ ...read(off, 'config.json'), publishing: true }))
    const on = await run(off, [issue(1)], { net: { zips: new Map([[1, share()]]) } })
    expect(on.replies[0]!.kind).toBe('published')
  })

  it('waits longer before each new try', async () => {
    const root = newRoot({ retryHours: 4 })
    const net = { zips: new Map([[1, share()]]), lookup: 'down' as const }
    const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000)
    const tries = () => (read(root, 'state/queue.json') as Record<string, { tries: number }>)['1']!.tries
    for (const [hours, expected] of [[0, 1], [3.9, 1], [4, 2], [11.9, 2], [12, 3]] as const) {
      await run(root, [issue(1)], { net, now: at(hours) })
      expect(tries(), `after ${hours} hours`).toBe(expected)
    }
  })

  it('a refused share whose reply could not be posted gets it on the next run', async () => {
    const root = newRoot()
    const net = { zips: new Map([[1, share({ console: 'Fantasy Box' })]]) }
    expect((await run(root, [issue(1)], { net, replyFails: true })).posted).toHaveLength(0)
    const next = await run(root, [issue(1)], { net })
    expect(next.posted).toHaveLength(1)
    expect(next.replies[0]!.close).toBe(true)
  })

  it('an unfinished analysis is not clean: it waits', async () => {
    const root = newRoot()
    const r = await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]), analysis: { status: 'queued' } } })
    expect(r.replies[0]!.kind).toBe('later')
  })

  it('verdict: too few engines and unfinished results wait; a finished clean one is clean', () => {
    expect(verdict({ malicious: 0, suspicious: 0, harmless: 3, undetected: 2 }, true, 30)).toBe('later')
    expect(verdict({ malicious: 0, suspicious: 0, harmless: 50, undetected: 20 }, false, 30)).toBe('later')
    expect(verdict(null, true, 30)).toBe('later')
    expect(verdict({ malicious: 0, suspicious: 0, harmless: 50, undetected: 20 }, true, 30)).toBe('clean')
  })
})

describe('library robot: the key only reaches the VirusTotal step', () => {
  it('the prepare step writes only the hash, the consent box and the day for the key step', async () => {
    const root = newRoot()
    await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]), lookup: 'down' } })
    const req = read(root, 'robot-out/1/vt-request.json')
    expect(Object.keys(req).sort()).toEqual(['consent', 'day', 'sha256'])
    expect(JSON.stringify(req)).not.toContain('Test Game')
  })
})

describe('library robot: the built script and the workflow', () => {
  it('the committed check-share.mjs is the build of the current code', async () => {
    const built = await buildRobot()
    expect(readFileSync(join(LIB, 'robot/check-share.mjs'), 'utf8')).toBe(built)
  }, 120_000)

  it('the built script has no absolute machine path and only LF line endings', () => {
    const text = readFileSync(join(LIB, 'robot/check-share.mjs'), 'utf8')
    expect(text).not.toMatch(/\/home\/|\/Users\/|\/tmp\/claude-|[A-Za-z]:\\\\Users/)
    expect(text).not.toContain('\r')
  })

  it('the workflow pins every action to a full commit SHA and has the least permissions', () => {
    const yml = readFileSync(join(LIB, 'workflows/share.yml'), 'utf8').replace(/\r\n/g, '\n')
    const uses = [...yml.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]!)
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/)
    expect(yml).toMatch(/permissions: \{\}/)
    expect(yml).toMatch(/permissions:\n\s+contents: write\n\s+issues: write\n/)
    expect(yml).toMatch(/group: library-robot/)
    expect(yml).toMatch(/cancel-in-progress: false/)
    expect(yml).toMatch(/queue: max/)
    expect(yml).toMatch(/schedule:/)
    expect(yml).toMatch(/workflow_dispatch:/)
  })

  it('no submitted text reaches a shell command or an expression, and the key is in one step only', () => {
    const yml = readFileSync(join(LIB, 'workflows/share.yml'), 'utf8').replace(/\r\n/g, '\n')
    expect(yml).not.toMatch(/\$\{\{\s*github\.event\.issue\.(body|title)/)
    expect(yml).not.toMatch(/\$\{\{\s*github\.event\.issue\.user/)
    // The VirusTotal key is read in one step only. The records token is read only by the two records steps.
    const keyLines = yml.split('\n').filter((l) => l.includes('VT_API_KEY') || l.includes('VIRUSTOTAL_API_KEY'))
    expect(keyLines.length).toBe(1)
    const tokenLines = yml.split('\n').filter((l) => l.includes('RECORDS_TOKEN'))
    expect(tokenLines.every((l) => !l.includes('VT_API_KEY'))).toBe(true)
    expect(yml).not.toMatch(/echo[^\n]*RECORDS_TOKEN/)
  })

  it('every step that calls gh or the GitHub API has GH_REPO set', () => {
    const yml = readFileSync(join(LIB, 'workflows/share.yml'), 'utf8').replace(/\r\n/g, '\n')
    const steps = yml.split(/\n\s+- /)
    for (const step of steps) {
      if (/\bgh |api\.github\.com|node robot\/check-share\.mjs reply/.test(step)) expect(step).toMatch(/GH_REPO:/)
    }
  })
})

describe('library robot: the size list and the format', () => {
  it('every size rule has a source and an exact list of sizes', () => {
    const rules = read(LIB, 'robot/src/size-rules.json') as { consoles: Record<string, { source: string; kinds: Record<string, { sizes: number[] }> }> }
    for (const rule of Object.values(rules.consoles)) {
      expect(rule.source).toMatch(/^https?:\/\//)
      for (const kind of Object.values(rule.kinds)) expect(kind.sizes.length).toBeGreaterThan(0)
    }
    expect(CONSOLES.get('gba')?.name).toBe('Game Boy Advance')
  })
  it('the format document names every key the index and the removal list use', () => {
    const doc = readFileSync(join(LIB, 'docs/library-format.md'), 'utf8')
    for (const key of ['"format"', 'sha256', 'save', 'removed', 'progress', 'emulator', 'bytes']) expect(doc).toContain(key)
  })
})

describe('library robot: one status per save, one queue place', () => {
  it('a second issue with the same save while the first waits is answered with its status and closed', async () => {
    const root = newRoot()
    const zips = new Map([[1, share()], [2, share({ rel: 'other.sav', notes: [{ nick: 'b', date: '2026-02-02', text: 'again' }] })]])
    const r = await run(root, [issue(1, 'a'), issue(2, 'b')], { net: { zips, lookup: 'down' } })
    expect(r.replies.map((x) => [x.number, x.kind, x.close])).toEqual([[1, 'later', false], [2, 'held', true]])
    expect(r.posted.map((p) => p.body)).toEqual([WAITING_1 + '\n', WAITING_1 + '\n'])
    const status = read(root, 'status.json') as { entries: { status: string; issue: number }[] }
    expect(status.entries).toEqual([expect.objectContaining({ status: 'waiting', issue: 1 })])
  })

  it('the second issue gets the denial reason of the first, and is closed', async () => {
    const root = newRoot()
    const zips = new Map([[1, share()], [2, share()]])
    const r = await run(root, [issue(1, 'a'), issue(2, 'b')], { net: { zips, lookup: { stats: FLAGGED } } })
    expect(r.replies.map((x) => [x.kind, x.close])).toEqual([['refused', true], ['held', true]])
    expect(r.posted[1]!.body).toBe(REASONS.flagged + '\n')
  })

  it('a denial that was not about the file never blocks that file: the same save is accepted later', async () => {
    const root = newRoot({ sharesPerDay: 0 })
    const net = { zips: new Map([[1, share()], [2, share()]]) }
    const first = await run(root, [issue(1)], { net })
    expect(first.replies[0]).toMatchObject({ kind: 'refused', close: true })
    const status1 = read(root, 'status.json') as { entries: Record<string, unknown>[] }
    expect(status1.entries).toEqual([expect.objectContaining({ status: 'denied', reason: 'limit-total', resend: true })])
    writeFileSync(join(root, 'config.json'), JSON.stringify({ ...(read(root, 'config.json') as object), sharesPerDay: 50 }))
    const second = await run(root, [issue(2, 'b')], { net })
    expect(second.replies[0]).toMatchObject({ number: 2, kind: 'published' })
    expect(indexOf(root).items).toHaveLength(1)
  })

  it('nobody can block a good save for others by sending it with a link in the note', async () => {
    const root = newRoot()
    const bad = share({ notes: [{ nick: 'x', date: '2026-01-02', text: 'see https://example.com' }] })
    const first = await run(root, [issue(1)], { net: { zips: new Map([[1, bad]]) } })
    expect(first.replies[0]!.kind).toBe('refused')
    const second = await run(root, [issue(2, 'b')], { net: { zips: new Map([[2, share()]]) } })
    expect(second.replies[0]).toMatchObject({ number: 2, kind: 'published' })
  })

  it('a denial about the file blocks it: the same save is answered with the reason, not sent again', async () => {
    const root = newRoot()
    await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]), lookup: { stats: FLAGGED } } })
    const status = read(root, 'status.json') as { entries: Record<string, unknown>[] }
    expect(status.entries).toEqual([expect.objectContaining({ status: 'denied', reason: 'flagged', resend: false })])
    const again = await run(root, [issue(2, 'b')], { net: { zips: new Map([[2, share()]]) } })
    expect(again.replies[0]).toMatchObject({ kind: 'held', close: true })
    expect(again.posted[0]!.body).toBe(REASONS.flagged + '\n')
  })

  it('an accepted save answers the next issue with the thank-you sentence, and the status file says accepted', async () => {
    const root = newRoot()
    await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]) } })
    const status = read(root, 'status.json') as { entries: Record<string, unknown>[] }
    expect(status.entries).toEqual([expect.objectContaining({ status: 'accepted', day: DAY, item: indexOf(root).items[0]!.sha256.slice(0, 16) })])
  })

  it('a failed push leaves the committed status file exactly as it was', async () => {
    const root = newRoot()
    const before = readFileSync(join(root, 'status.json'), 'utf8')
    await run(root, [issue(1)], { net: { zips: new Map([[1, share()]]) }, push: 'fail' })
    expect(readFileSync(join(root, 'status.json'), 'utf8')).toBe(before)
  })

  it('status.json is rebuilt from index, removed and the queue alone: deleting it and rebuilding gives the same bytes', async () => {
    const root = newRoot()
    const zips = new Map([[1, share({ data: save(8192, 1) })], [2, share({ data: save(512, 2) })], [3, share({ data: save(256, 3) })]])
    await run(root, [issue(1, 'a'), issue(2, 'b'), issue(3, 'c')], { net: { zips } })
    const live = readFileSync(join(root, 'status.json'), 'utf8')
    rmSync(join(root, 'status.json'))
    writeStatus(root)
    expect(readFileSync(join(root, 'status.json'), 'utf8')).toBe(live)
    expect((read(root, 'status.json') as { entries: unknown[] }).entries).toHaveLength(3)
  })
})

const linuxOnly = process.platform === 'linux' ? it : it.skip
describe('library workflow: the step that saves to the repository', () => {
  // The step's own text from the workflow, run with real git in a temporary folder. The push line is left out.
  const step = readFileSync(join(LIB, 'workflows/share.yml'), 'utf8').split('- name: Save to the repository')[1]!.split('run: |')[1]!.split('\n\n')[0]!
    .split('\n').filter((l) => !l.includes('git push')).join('\n')
  const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })

  linuxOnly('works with and without the split status folder, and saves a removal', () => {
    const root = newRoot()
    git(root, 'init', '-q')
    const save_ = () => execFileSync('bash', ['-e', '-c', step], { cwd: root, encoding: 'utf8' })
    save_()
    expect(git(root, 'ls-files')).toContain('status.json')
    mkdirSync(join(root, 'status'))
    writeFileSync(join(root, 'status/a.json'), '{}')
    save_()
    expect(git(root, 'ls-files')).toContain('status/a.json')
    rmSync(join(root, 'status/a.json'))
    save_()
    expect(git(root, 'ls-files')).not.toContain('status/a.json')
    expect(save_()).toContain('Nothing to save.')
  })
})
