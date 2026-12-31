#!/usr/bin/env node
/*
 * Library rehearsal (#341): plays the whole way on this computer, with made-up save files and fake answers for each
 * step. No GitHub, no VirusTotal, no real key. Repeatable: every run starts from the library's own files, in a new
 * folder it makes and removes. Exits 1 if any step does not do what the rules say.
 *
 * Usage (from the app's root):  node scripts/library-rehearsal.mjs
 * It uses library/robot/check-share.mjs (built by library/robot/build.mjs) and copies of library/ in a temp folder.
 */
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIB = join(HERE, '..', 'library')
const robot = await import(pathToFileURL(join(LIB, 'robot', 'check-share.mjs')).href)
const { finish, prepare, reply, virusTotal } = robot

process.env.VT_API_KEY = 'rehearsal-not-a-real-key'
const NOW = new Date('2026-12-28T12:00:00.000Z')
const CLEAN = { malicious: 0, suspicious: 0, harmless: 50, undetected: 20, timeout: 0 }
const FLAGGED = { malicious: 1, suspicious: 0, harmless: 40, undetected: 20, timeout: 0 }
const sha = (b) => createHash('sha256').update(b).digest('hex')

/* ---------- made-up files ---------- */

function save(size = 32768, seed = 7) {
  const b = Buffer.alloc(size)
  for (let i = 0; i < size; i++) b[i] = (i * seed) & 0xff
  return b
}

/** A zip with stored entries, the way the app's share zip is read. Made here, never a real game. */
function zip(entries) {
  const local = []
  const central = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8')
    const crc = crc32(e.data)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14)
    head.writeUInt32LE(e.data.length, 18); head.writeUInt32LE(e.data.length, 22); head.writeUInt16LE(name.length, 26)
    local.push(head, name, e.data)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(e.data.length, 20); cen.writeUInt32LE(e.data.length, 24); cen.writeUInt16LE(name.length, 28)
    cen.writeUInt32LE(offset, 42)
    central.push(cen, name)
    offset += 30 + name.length + e.data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, cd, end])
}

/** The app's share file for one save: share.json plus the save under save/. */
function share(o = {}) {
  const rel = o.rel ?? 'game.sav'
  const data = o.data ?? save()
  const doc = {
    format: 1, kind: 'save-share', made: '2026-01-02T10:00:00.000Z', console: o.console ?? 'Game Boy Advance',
    game: { title: 'Rehearsal Game' },
    save: { kind: 'in-game', stem: rel.replace(/\.[^.]+$/, ''), files: [{ rel, bytes: data.length, sha256: sha(data) }] },
    details: { emulator: 'mGBA', progress: 'Finished' },
    notes: [{ nick: 'rehearsal', date: '2026-01-02', text: 'made up' }]
  }
  return zip([{ name: 'share.json', data: Buffer.from(JSON.stringify(doc), 'utf8') }, { name: `save/${rel}`, data }, ...(o.extra ?? [])])
}

function issueBody(n, o = {}) {
  return [
    '### Console', '', o.console ?? 'Game Boy Advance', '', '### Game title', '', 'Rehearsal Game', '', '### Emulator', '', 'mGBA', '',
    '### Progress', '', 'Finished', '', '### Save file', '', o.file ?? `https://github.com/user-attachments/files/${n}/save.zip`, '',
    '### Names', '', `- [${o.names === false ? ' ' : 'x'}] I checked for names typed in the game`, '',
    '### Malware check', '', `- [${o.malware === false ? ' ' : 'x'}] I agree a new file is sent to VirusTotal`, ''
  ].join('\n')
}

/* ---------- fake answers: GitHub's attachments, the GitHub API and VirusTotal ---------- */

function fakeNet({ zips, lookup = 'unknown', vtDown = false }) {
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  return async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const att = /^https:\/\/github\.com\/user-attachments\/files\/(\d+)\/save\.zip$/.exec(url)
    if (att) {
      const z = zips.get(Number(att[1]))
      return z ? new Response(new Uint8Array(z), { status: 200 }) : new Response('', { status: 404 })
    }
    if (/^https:\/\/api\.github\.com\/users\//.test(url)) return json(200, { created_at: '2020-01-01T00:00:00Z' })
    const file = /\/api\/v3\/files\/([0-9a-f]{64})$/.exec(url)
    if (file && method === 'GET') {
      if (vtDown) return new Response('', { status: 503 })
      const mode = typeof lookup === 'function' ? lookup(file[1]) : lookup
      if (mode === 'unknown') return new Response('{}', { status: 404 })
      return json(200, { data: { attributes: { last_analysis_stats: mode === 'flagged' ? FLAGGED : CLEAN, last_analysis_date: 1 } } })
    }
    if (url.endsWith('/api/v3/files') && method === 'POST') return json(200, { data: { type: 'analysis', id: 'an1' } })
    if (url.includes('/api/v3/analyses/')) return json(200, { data: { attributes: { status: 'completed', stats: CLEAN } } })
    return new Response('', { status: 500 })
  }
}

/* ---------- one run of the workflow ---------- */

function newLibrary(root, config = {}) {
  for (const f of ['index.json', 'removed.json', 'status.json', 'state/limits.json', 'state/queue.json']) {
    mkdirSync(join(root, f, '..'), { recursive: true })
    copyFileSync(join(LIB, f), join(root, f))
  }
  const base = JSON.parse(readFileSync(join(LIB, 'config.json'), 'utf8'))
  // The rehearsal switches publishing on, as the owner does once the place is ready. The shipped default stays off.
  writeFileSync(join(root, 'config.json'), JSON.stringify({ ...base, publishing: true, retryHours: 0, vtPollSeconds: 0, vtMaxPolls: 2, ...config }))
  mkdirSync(join(root, 'files'), { recursive: true })
}

async function run(root, issues, net) {
  const out = join(root, 'robot-out')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'issues.json'), JSON.stringify(issues))
  const cfg = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
  await prepare(root, NOW, net)
  await virusTotal(root, cfg, net, async () => {}, NOW)
  finish(root, NOW, cfg)
  const replies = JSON.parse(readFileSync(join(out, 'replies.json'), 'utf8'))
  const posted = []
  await reply(root, async (r, body) => void posted.push({ number: r.number, body }))
  const reasonOf = (n) => (existsSync(join(out, String(n), 'reply.md')) ? readFileSync(join(out, String(n), 'reply.md'), 'utf8').trim() : '')
  return { replies, posted, reasonOf }
}

const index = (root) => JSON.parse(readFileSync(join(root, 'index.json'), 'utf8')).items
const status = (root) => JSON.parse(readFileSync(join(root, 'status.json'), 'utf8'))

/* ---------- the rehearsal ---------- */

const work = mkdtempSync(join(tmpdir(), 'library-rehearsal-'))
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}
let seq = 0
const freshRoot = (config) => {
  const root = join(work, `run-${++seq}`)
  newLibrary(root, config)
  return root
}
const issuesFor = (...pairs) => pairs.map(([number, login = 'rehearsal']) => ({ number, login, body: issueBody(number) }))

try {
  // 1. A clean save goes through: listed, with its file kept and its status accepted.
  {
    const root = freshRoot()
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share()]]) }))
    const items = index(root)
    check('clean save is published', r.replies[0]?.kind === 'published' && items.length === 1, r.replies[0]?.kind)
    check('clean save: its file is kept in the library', items[0] !== undefined && existsSync(join(root, items[0].path)))
    check('clean save: the reply is posted once', r.posted.length === 1 && r.posted[0].number === 1)
    const pub = { root, item: items[0] }
    globalThis.__pub = pub
  }

  // 2. A copy of the same save is not listed twice.
  {
    const root = freshRoot()
    const zips = new Map([[1, share()], [2, share()]])
    const r = await run(root, issuesFor([1, 'a'], [2, 'b']), fakeNet({ zips }))
    check('a copy of a listed save is not listed twice', index(root).length === 1 && r.replies[1]?.kind !== 'published', r.replies.map((x) => x.kind).join(','))
  }

  // 3. A program with a changed name is refused, with its reason.
  {
    const root = freshRoot()
    // A made-up program (it starts with the MZ header of a Windows program) saved under a save's name.
    const program = save(32768, 5)
    program.set([0x4d, 0x5a], 0)
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share({ data: program })]]) }))
    check('a program with a changed name is refused', r.replies[0]?.kind === 'refused' && index(root).length === 0, r.reasonOf(1))
  }

  // 4. A file that is too big is refused.
  {
    const root = freshRoot()
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share({ data: save(26 * 1024 * 1024, 3) })]]) }))
    check('a file that is too big is refused', r.replies[0]?.kind === 'refused' && index(root).length === 0, r.reasonOf(1))
  }

  // 5. A damaged zip is refused.
  {
    const root = freshRoot()
    const damaged = Buffer.from(share())
    damaged.fill(0, 40, 80)
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, damaged]]) }))
    check('a damaged zip is refused', r.replies[0]?.kind === 'refused' && index(root).length === 0, r.reasonOf(1))
  }

  // 6. Each refusal on the form: no tick for names, no tick for malware, another console.
  for (const [label, o] of [['names not ticked', { names: false }], ['malware not agreed', { malware: false }], ['wrong console', { console: 'NES' }]]) {
    const root = freshRoot()
    const issues = [{ number: 1, login: 'rehearsal', body: issueBody(1, o) }]
    const r = await run(root, issues, fakeNet({ zips: new Map([[1, share()]]) }))
    check(`refused on the form: ${label}`, r.replies[0]?.kind === 'refused' && index(root).length === 0, r.reasonOf(1))
  }

  // 7. VirusTotal says the file is malicious: refused, nothing listed.
  {
    const root = freshRoot()
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share()]]), lookup: 'flagged' }))
    check('a file VirusTotal flags is refused', r.replies[0]?.kind === 'refused' && index(root).length === 0, r.reasonOf(1))
  }

  // 8. VirusTotal is down: the share waits for a later run, and nothing is listed.
  {
    const root = freshRoot()
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share()]]), vtDown: true }))
    check('VirusTotal down: waits, nothing listed', r.replies[0]?.kind === 'later' && index(root).length === 0, r.replies[0]?.kind)
  }

  // 9. Resubmission: the refused file is sent again and refused again; a changed save goes through.
  {
    const root = freshRoot()
    const bad = share({ rel: 'setup.exe' })
    await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, bad]]) }))
    const again = await run(root, issuesFor([2]), fakeNet({ zips: new Map([[2, bad]]) }))
    check('resubmitting the same refused file is refused again', again.replies[0]?.kind === 'refused', again.replies[0]?.kind)
    const fixed = await run(root, issuesFor([3]), fakeNet({ zips: new Map([[3, share({ data: save(32768, 99) })]]) }))
    check('a changed save is accepted on resubmission', fixed.replies[0]?.kind === 'published' && index(root).length === 1, fixed.replies[0]?.kind)
  }

  // 10. Take-down: the owner removes the save; it leaves the list and the same save is not accepted again.
  {
    const root = freshRoot()
    await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share()]]) }))
    const item = index(root)[0]
    const removed = JSON.parse(readFileSync(join(root, 'removed.json'), 'utf8'))
    removed.removed.push({ id: item.id, sha256: item.sha256, save: item.save })
    writeFileSync(join(root, 'removed.json'), JSON.stringify(removed))
    rmSync(join(root, item.path), { force: true })
    const r = await run(root, issuesFor([2]), fakeNet({ zips: new Map([[2, share()]]) }))
    const st = status(root).entries.find((e) => e.save === item.save)
    check('take-down: the save is shown as removed', st?.status === 'removed', st?.status)
    check('take-down: the same save is not listed again', r.replies[0]?.kind !== 'published' && index(root).length === 1)
    check('take-down: its file is gone from the library', !existsSync(join(root, item.path)))
  }

  // 11. The stop switch: with publishing off, nothing is tried, nothing is counted and nothing is posted.
  {
    const root = freshRoot({ publishing: false })
    const before = readFileSync(join(root, 'state/queue.json'), 'utf8')
    const r = await run(root, issuesFor([1]), fakeNet({ zips: new Map([[1, share()]]) }))
    check('stop switch: nothing is published', index(root).length === 0 && r.replies.length === 0)
    check('stop switch: waiting shares are kept as they were', readFileSync(join(root, 'state/queue.json'), 'utf8') === before)
    check('stop switch: nothing is posted', r.posted.length === 0)
  }

  // 12. The shipped switch is off.
  check('the shipped switch is off', JSON.parse(readFileSync(join(LIB, 'config.json'), 'utf8')).publishing === false)
} catch (e) {
  check('the rehearsal ran to the end', false, e instanceof Error ? e.message : String(e))
} finally {
  rmSync(work, { recursive: true, force: true })
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length} of ${results.length} steps as the rules say.`)
process.exit(failed.length === 0 ? 0 : 1)
