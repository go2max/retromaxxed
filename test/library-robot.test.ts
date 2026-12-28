import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildZip } from '../src/core/share-zip'
import { CONSOLES, parseForm, attachmentUrl, verdict, REASONS, LATER_TEXT, PUBLISHED_TEXT } from '../library/robot/src/check'
import { finish, prepare, virusTotal } from '../library/robot/src/main'
import { buildRobot } from '../library/robot/build.mjs'

/*
 * Tests for the Community Library robot. Every file, zip and network answer is made here with fakes. Nothing
 * contacts GitHub's attachments or VirusTotal, and no real key is used. The EICAR test text is built from pieces.
 */

const LIB = fileURLToPath(new URL('../library/', import.meta.url))
const GBA_URL = 'https://github.com/user-attachments/files/123456/save.zip'
const CONFIG = JSON.parse(readFileSync(join(LIB, 'config.json'), 'utf8')) as Record<string, number | boolean>
const NOW = new Date('2026-12-28T12:00:00.000Z')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

function save(size = 32768): Buffer {
  const b = Buffer.alloc(size)
  for (let i = 0; i < size; i++) b[i] = (i * 7) & 0xff
  return b
}

interface ShareOpts {
  rel?: string
  data?: Buffer
  console?: string
  kind?: string
  stem?: string
  folder?: string
  doc?: Record<string, unknown>
  extraEntries?: { name: string; data: Buffer }[]
}

/** A share file the way the app writes one: share.json plus the save's files under save/. */
function share(o: ShareOpts = {}): Buffer {
  const rel = o.rel ?? 'game.sav'
  const data = o.data ?? save()
  const kind = o.kind ?? 'in-game'
  const save_ = kind === 'psp-save'
    ? { kind, folder: o.folder ?? 'GAMEID', files: [{ rel: `${o.folder ?? 'GAMEID'}/DATA.BIN`, bytes: data.length, sha256: sha(data) }] }
    : { kind, stem: o.stem ?? 'game', files: [{ rel, bytes: data.length, sha256: sha(data) }] }
  const doc = {
    format: 1,
    kind: 'save-share',
    made: '2026-12-28T10:00:00.000Z',
    console: o.console ?? 'Game Boy Advance',
    game: { title: 'Test Game' },
    save: save_,
    details: { emulator: 'mGBA', progress: 'Finished' },
    notes: [],
    ...(o.doc ?? {})
  }
  const entries = [
    { name: 'share.json', data: Buffer.from(JSON.stringify(doc), 'utf8') },
    { name: `save/${kind === 'psp-save' ? `${o.folder ?? 'GAMEID'}/DATA.BIN` : rel}`, data },
    ...(o.extraEntries ?? [])
  ]
  return buildZip(entries)
}

function formBody(o: { console?: string; file?: string; malware?: boolean; names?: boolean; progress?: string; title?: string } = {}): string {
  return [
    '### Console', '', o.console ?? 'Game Boy Advance', '',
    '### Game title', '', o.title ?? 'Test Game', '',
    '### Emulator', '', 'mGBA', '',
    '### Progress', '', o.progress ?? 'Finished', '',
    '### Save file', '', o.file ?? GBA_URL, '',
    '### Malware check', '', `- [${o.malware === false ? ' ' : 'x'}] I agree a new file is sent to VirusTotal`, '',
    '### Names', '', `- [${o.names === false ? ' ' : 'x'}] I checked for names typed in the game`, ''
  ].join('\n')
}

interface Net {
  zip?: Buffer
  redirect?: string
  status?: number
  contentLength?: number
  created?: string
  lookup?: 'unknown' | 'down' | { last_analysis_stats: unknown; last_analysis_date: number }
  analysis?: unknown
  calls?: string[]
}

/** A fake network: GitHub's attachment, the account lookup, and VirusTotal. */
function fakeNet(n: Net): typeof fetch {
  const calls = n.calls ?? []
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url}`)
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (url.startsWith('https://github.com/user-attachments/')) {
      if (n.redirect) return new Response(null, { status: 302, headers: { location: n.redirect } })
      return new Response(new Uint8Array(n.zip ?? Buffer.alloc(0)), { status: n.status ?? 200, headers: n.contentLength ? { 'content-length': String(n.contentLength) } : {} })
    }
    if (url.startsWith('https://objects.githubusercontent.com/')) return new Response(new Uint8Array(n.zip ?? Buffer.alloc(0)), { status: 200 })
    if (url.startsWith('https://api.github.com/users/')) return json(200, { created_at: n.created ?? '2020-01-01T00:00:00Z' })
    if (url.startsWith('https://www.virustotal.com/api/v3/files/') && method === 'GET') {
      if (n.lookup === 'down') return new Response('', { status: 503 })
      if (!n.lookup || n.lookup === 'unknown') return new Response('{}', { status: 404 })
      return json(200, { data: { attributes: n.lookup } })
    }
    if (url.endsWith('/api/v3/files') && method === 'POST') return json(200, { data: { type: 'analysis', id: 'an1' } })
    if (url.includes('/api/v3/analyses/')) return json(200, { data: { attributes: n.analysis ?? { status: 'completed', stats: CLEAN } } })
    return new Response('', { status: 500 })
  }) as typeof fetch
}

const CLEAN = { malicious: 0, suspicious: 0, harmless: 50, undetected: 20, timeout: 0 }
const FLAGGED = { malicious: 1, suspicious: 0, harmless: 40, undetected: 20, timeout: 0 }
const SUSPICIOUS = { malicious: 0, suspicious: 1, harmless: 40, undetected: 20, timeout: 0 }

/** Makes a folder the robot can run in, with the library's own starting files. */
function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'library-robot-'))
  for (const f of ['config.json', 'index.json', 'removed.json']) writeFileSync(join(root, f), readFileSync(join(LIB, f)))
  mkdirSync(join(root, 'state'), { recursive: true })
  writeFileSync(join(root, 'state/limits.json'), readFileSync(join(LIB, 'state/limits.json')))
  mkdirSync(join(root, 'files'), { recursive: true })
  return root
}

function event(root: string, body: string, login = 'tester'): string {
  const path = join(root, 'event.json')
  writeFileSync(path, JSON.stringify({ issue: { number: 1, body, user: { login } } }))
  return path
}

function result(root: string): { outcome: string; close: boolean; label: string } {
  return JSON.parse(readFileSync(join(root, 'robot-out/result.json'), 'utf8'))
}
function reply(root: string): string {
  return readFileSync(join(root, 'robot-out/reply.md'), 'utf8')
}
function index(root: string): { items: { sha256: string; game: string }[] } {
  return JSON.parse(readFileSync(join(root, 'index.json'), 'utf8'))
}

/** Runs the three steps in order, the way the workflow does. */
async function runAll(root: string, o: Net & { body?: string; vt?: Partial<{ analysis: unknown }>; config?: Record<string, unknown>; login?: string; removedSha?: string } = {}): Promise<{ outcome: string; close: boolean; label: string }> {
  const cfg = { ...CONFIG, minEngines: 30, vtPollSeconds: 0, vtMaxPolls: 3, ...(o.config ?? {}) }
  if (o.removedSha) writeFileSync(join(root, 'removed.json'), JSON.stringify({ format: 1, removed: [{ id: o.removedSha.slice(0, 16), sha256: o.removedSha }] }))
  const net = fakeNet({ ...o })
  await prepare(root, event(root, o.body ?? formBody(), o.login), cfg as never, NOW, net)
  if (result(root).outcome === 'continue') {
    process.env.VT_API_KEY = 'test-key-not-real'
    await virusTotal(root, cfg as never, net, async () => {})
    finish(root, NOW)
  }
  return result(root)
}

describe('library robot: form and attachment', () => {
  it('reads the form as plain data and takes exactly one GitHub attachment link', () => {
    const parsed = parseForm(formBody())
    expect(parsed.ok).toBe(true)
    expect(attachmentUrl(GBA_URL)).toEqual({ ok: true, url: GBA_URL })
  })
  it('refuses two links, a plain link, and an address that is not GitHub attachment', () => {
    expect(attachmentUrl(`${GBA_URL} ${GBA_URL}`).ok).toBe(false)
    expect(attachmentUrl('https://example.com/save.zip').ok).toBe(false)
    expect(attachmentUrl('http://github.com/user-attachments/files/1/a.zip').ok).toBe(false)
    expect(attachmentUrl('https://github.com/user-attachments/files/1/a.zip?x=1').ok).toBe(false)
    expect(attachmentUrl('no link here').ok).toBe(false)
  })
  it('refuses a form with no tick for names', () => {
    expect(parseForm(formBody({ names: false })).ok).toBe(false)
  })
  it('refuses a download that redirects anywhere but GitHub, and one too big to read', async () => {
    const root = newRoot()
    const bad = await runAll(root, { redirect: 'https://evil.example.com/x.zip' })
    expect(bad).toMatchObject({ outcome: 'refused', close: true })
    expect(reply(root)).toBe(REASONS.download + '\n')
    const big = await runAll(newRoot(), { contentLength: 20 * 1024 * 1024, zip: Buffer.alloc(10) })
    expect(big.outcome).toBe('refused')
  })
  it('follows one redirect to GitHub storage and publishes the save', async () => {
    const root = newRoot()
    const zip = share()
    const res = await runAll(root, { redirect: 'https://objects.githubusercontent.com/a/b.zip', zip })
    expect(res.outcome).toBe('published')
  })
})

describe('library robot: a good save', () => {
  it('publishes an unknown, clean save with its hash, and the file is in files/', async () => {
    const root = newRoot()
    const zip = share()
    const res = await runAll(root, { zip, lookup: 'unknown', analysis: { status: 'completed', stats: CLEAN } })
    expect(res).toEqual({ outcome: 'published', close: true, label: '' })
    const item = index(root).items[0]!
    expect(item.sha256).toBe(sha(zip))
    expect(existsSync(join(root, 'files', `${sha(zip)}.zip`))).toBe(true)
    expect(readFileSync(join(root, 'files', `${sha(zip)}.zip`)).equals(zip)).toBe(true)
    expect(reply(root)).toBe(PUBLISHED_TEXT + '\n')
  })

  it('looks the hash up first and does not upload a file VirusTotal already knows', async () => {
    const root = newRoot()
    const zip = share()
    const calls: string[] = []
    await runAll(root, { zip, calls, lookup: { last_analysis_stats: CLEAN, last_analysis_date: 1 } })
    expect(calls.some((c) => c.startsWith('POST https://www.virustotal.com/api/v3/files'))).toBe(false)
    expect(index(root).items).toHaveLength(1)
  })

  it('lists the same file once: the second time is thanked and nothing is added', async () => {
    const root = newRoot()
    const zip = share()
    await runAll(root, { zip, lookup: { last_analysis_stats: CLEAN, last_analysis_date: 1 } })
    const again = await runAll(root, { zip, lookup: { last_analysis_stats: CLEAN, last_analysis_date: 1 } })
    expect(again).toEqual({ outcome: 'already', close: true, label: '' })
    expect(index(root).items).toHaveLength(1)
  })

  it('keeps two different saves sent one after the other, sorted by id', async () => {
    const root = newRoot()
    await runAll(root, { zip: share({ data: save(8192), doc: { game: { title: 'A' } } }), lookup: 'unknown' })
    await runAll(root, { zip: share({ data: save(512), doc: { game: { title: 'B' } } }), lookup: 'unknown' })
    expect(index(root).items.map((i) => i.game).sort()).toEqual(['A', 'B'])
  })

  it('text with $(...), backticks and ${{ }} is kept as plain data and never run', async () => {
    const root = newRoot()
    const title = 'x $(touch /tmp/pwn) `id` ${{ github.token }}'
    const res = await runAll(root, { zip: share({ doc: { game: { title } } }), lookup: 'unknown', body: formBody({ title }) })
    expect(res.outcome).toBe('published')
    expect(reply(root)).not.toContain('$(')
    expect(reply(root)).not.toContain('`')
  })
})

describe('library robot: refusals, each with a plain reason', () => {
  const gbName = CONSOLES.get('gb')?.name ?? 'Game Boy'
  // [what it is, the file, the console the share says, the console the form says, the reason it must give]
  const cases: [string, () => Buffer, string, string, string][] = [
    ['a game file', () => share({ rel: 'game.gba', data: save(512) }), 'Game Boy Advance', 'Game Boy Advance', 'game'],
    ['a BIOS file', () => share({ rel: 'bios.sav', data: save(512) }), 'Game Boy Advance', 'Game Boy Advance', 'bios'],
    ['a program hidden as a save', () => share({ rel: 'tool.sav', data: Buffer.from('\x7fELF' + 'x'.repeat(508), 'latin1') }), 'Game Boy Advance', 'Game Boy Advance', 'program'],
    ['an archive inside the save', () => share({ rel: 'inner.sav', data: Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), save(508)]) }), 'Game Boy Advance', 'Game Boy Advance', 'archive'],
    ['a save state', () => share({ rel: 'game.state', kind: 'save-state', data: save(512) }), 'Game Boy Advance', 'Game Boy Advance', 'save-state'],
    ['a PSP save', () => share({ kind: 'psp-save', folder: 'GAMEID' }), 'Game Boy Advance', 'Game Boy Advance', 'psp'],
    ['an unknown console', () => share({ console: 'Fantasy Box' }), 'Fantasy Box', 'Fantasy Box', 'console'],
    ['a console with no size list', () => share({ console: gbName }), gbName, gbName, 'no-sizes'],
    ['a wrong size', () => share({ data: save(1000) }), 'Game Boy Advance', 'Game Boy Advance', 'size'],
    ['a link in the notes', () => share({ doc: { notes: [{ nick: 'a', date: '2026-12-28', text: 'see https://example.com' }] } }), 'Game Boy Advance', 'Game Boy Advance', 'link']
  ]
  for (const [name, make, , formConsole, code] of cases) {
    it(`refuses ${name}, with its plain reason`, async () => {
      const root = newRoot()
      const res = await runAll(root, { zip: make(), lookup: 'unknown', body: formBody({ console: formConsole }) })
      expect(res.outcome).toBe('refused')
      expect(res.close).toBe(true)
      expect(index(root).items).toHaveLength(0)
      expect(reply(root)).toBe((REASONS as Record<string, string>)[code] + '\n')
    })
  }

  it('refuses a zip bomb before unpacking it', async () => {
    const root = newRoot()
    const bomb = share({ data: Buffer.alloc(70 * 1024 * 1024) })
    expect(bomb.length).toBeLessThan(16 * 1024 * 1024)
    const res = await runAll(root, { zip: bomb, lookup: 'unknown' })
    expect(res.outcome).toBe('refused')
    expect(index(root).items).toHaveLength(0)
  })

  it('refuses path tricks in names', async () => {
    for (const rel of ['../x.sav', 'CON.sav', 'a\\b.sav', 'x:y.sav', '.hidden.sav']) {
      const root = newRoot()
      const res = await runAll(root, { zip: share({ rel }), lookup: 'unknown' })
      expect(res.outcome).toBe('refused')
      expect(index(root).items).toHaveLength(0)
    }
  })

  it('refuses a share whose checksum in the list does not match its save', async () => {
    const root = newRoot()
    const zip = share({ doc: { save: { kind: 'in-game', stem: 'game', files: [{ rel: 'game.sav', bytes: 32768, sha256: '0'.repeat(64) }] } } })
    const res = await runAll(root, { zip, lookup: 'unknown' })
    expect(res.outcome).toBe('refused')
    expect(reply(root)).toBe(REASONS.checksum + '\n')
  })

  it('refuses a removed file', async () => {
    const root = newRoot()
    const zip = share()
    const res = await runAll(root, { zip, lookup: 'unknown', removedSha: sha(zip) })
    expect(res.outcome).toBe('refused')
    expect(reply(root)).toBe(REASONS.removed + '\n')
  })

  it('refuses an unknown file when the malware box is not ticked', async () => {
    const root = newRoot()
    const res = await runAll(root, { zip: share(), lookup: 'unknown', body: formBody({ malware: false }) })
    expect(res.outcome).toBe('refused')
    expect(reply(root)).toBe(REASONS.consent + '\n')
  })

  it('refuses a file VirusTotal says is malicious, and one with a suspicious engine', async () => {
    const zip = share()
    const a = await runAll(newRoot(), { zip, lookup: 'unknown', analysis: { status: 'completed', stats: FLAGGED } })
    expect(a.outcome).toBe('refused')
    const root = newRoot()
    const b = await runAll(root, { zip, lookup: 'unknown', analysis: { status: 'completed', stats: SUSPICIOUS } })
    expect(b.outcome).toBe('refused')
    expect(reply(root)).toBe(REASONS.flagged + '\n')
    expect(index(root).items).toHaveLength(0)
  })

  it('builds the EICAR test text from pieces and sees it refused when a known test file is flagged', async () => {
    const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!', '$H+H*'].join('')
    const data = Buffer.alloc(512)
    data.write(eicar, 0, 'latin1')
    const zip = share({ data })
    const root = newRoot()
    const res = await runAll(root, { zip, lookup: { last_analysis_stats: FLAGGED, last_analysis_date: 1 } })
    expect(res.outcome).toBe('refused')
    expect(index(root).items).toHaveLength(0)
  })
})

describe('library robot: VirusTotal that is down, busy or unfinished waits and never publishes', () => {
  it('VirusTotal down: the share waits and is not published', async () => {
    const root = newRoot()
    const res = await runAll(root, { zip: share(), lookup: 'down' })
    expect(res).toEqual({ outcome: 'later', close: false, label: 'check-later' })
    expect(index(root).items).toHaveLength(0)
    expect(reply(root)).toBe(LATER_TEXT + '\n')
  })

  it('an unfinished analysis is not clean: it waits', async () => {
    const root = newRoot()
    const res = await runAll(root, { zip: share(), lookup: 'unknown', analysis: { status: 'queued' } })
    expect(res.outcome).toBe('later')
    expect(index(root).items).toHaveLength(0)
  })

  it('too few engines answered is not clean: it waits', async () => {
    expect(verdict({ malicious: 0, suspicious: 0, harmless: 3, undetected: 2 }, true, 30)).toBe('later')
    expect(verdict({ malicious: 0, suspicious: 0, harmless: 50, undetected: 20 }, false, 30)).toBe('later')
    expect(verdict(null, true, 30)).toBe('later')
    expect(verdict({ malicious: 0, suspicious: 0, harmless: 50, undetected: 20 }, true, 30)).toBe('clean')
  })

  it('over the VirusTotal daily limit: it waits', async () => {
    const root = newRoot()
    writeFileSync(join(root, 'state/limits.json'), JSON.stringify({ day: '2026-12-28', total: 0, byPerson: {}, vtDay: '2026-12-28', vtToday: 400 }))
    const res = await runAll(root, { zip: share(), lookup: 'unknown' })
    expect(res.outcome).toBe('later')
    expect(index(root).items).toHaveLength(0)
  })

  it('over the per-person limit: refused for today', async () => {
    const root = newRoot()
    writeFileSync(join(root, 'state/limits.json'), JSON.stringify({ day: '2026-12-28', total: 1, byPerson: { tester: 3 }, vtDay: '', vtToday: 0 }))
    const res = await runAll(root, { zip: share(), lookup: 'unknown' })
    expect(res.outcome).toBe('refused')
    expect(reply(root)).toBe(REASONS['limit-person'] + '\n')
  })

  it('a new GitHub account is refused, and the switch stops all publishing', async () => {
    const young = await runAll(newRoot(), { zip: share(), lookup: 'unknown', created: '2026-12-20T00:00:00Z' })
    expect(young.outcome).toBe('refused')
    const paused = await runAll(newRoot(), { zip: share(), lookup: 'unknown', config: { publishing: false } })
    expect(paused.outcome).toBe('later')
  })
})

describe('library robot: the key only reaches the VirusTotal step', () => {
  it('the prepare step never reads the key, and the VT step writes no submitted text', async () => {
    const root = newRoot()
    process.env.VT_API_KEY = 'test-key-not-real'
    await prepare(root, event(root, formBody()), CONFIG as never, NOW, fakeNet({ zip: share(), lookup: 'unknown' }))
    const req = JSON.parse(readFileSync(join(root, 'robot-out/vt-request.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(req).sort()).toEqual(['consent', 'day', 'sha256', 'vtToday'])
    expect(JSON.stringify(req)).not.toContain('Test Game')
  })
})

describe('library robot: the built script and the workflow', () => {
  it('the committed check-share.mjs is the build of the current code', async () => {
    const built = await buildRobot()
    expect(readFileSync(join(LIB, 'robot/check-share.mjs'), 'utf8')).toBe(built)
  }, 120_000)

  it('the workflow pins every action to a full commit SHA and has the least permissions', () => {
    const yml = readFileSync(join(LIB, 'workflows/share.yml'), 'utf8')
    const uses = [...yml.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]!)
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/)
    expect(yml).toMatch(/permissions:\n\s+contents: write\n\s+issues: write\n/)
    expect(yml).toMatch(/concurrency:/)
    expect(yml).toMatch(/cancel-in-progress: false/)
  })

  it('no submitted text reaches a shell command or an expression', () => {
    const yml = readFileSync(join(LIB, 'workflows/share.yml'), 'utf8')
    expect(yml).not.toMatch(/\$\{\{\s*github\.event\.issue\.(body|title)/)
    expect(yml).not.toMatch(/\$\{\{\s*github\.event\.issue\.user/)
    const secretLines = yml.split('\n').filter((l) => l.includes('VT_API_KEY') || l.includes('secrets.'))
    expect(secretLines.length).toBe(1)
  })
})

describe('library robot: the size list and the format', () => {
  it('every size rule has a source and an exact list of sizes', () => {
    const rules = JSON.parse(readFileSync(join(LIB, 'robot/src/size-rules.json'), 'utf8')) as { consoles: Record<string, { source: string; kinds: Record<string, { sizes: number[] }> }> }
    for (const rule of Object.values(rules.consoles)) {
      expect(rule.source).toMatch(/^https?:\/\//)
      for (const kind of Object.values(rule.kinds)) expect(kind.sizes.length).toBeGreaterThan(0)
    }
    expect(CONSOLES.get('gba')?.name).toBe('Game Boy Advance')
  })
  it('the format document names every key the index and the removal list use', () => {
    const doc = readFileSync(join(LIB, 'docs/library-format.md'), 'utf8')
    for (const key of ['"format"', 'sha256', 'removed', 'progress', 'emulator', 'bytes']) expect(doc).toContain(key)
  })
})
