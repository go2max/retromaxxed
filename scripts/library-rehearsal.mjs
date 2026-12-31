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
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const LIB = join(HERE, '..', 'library')
const robot = await import(pathToFileURL(join(LIB, 'robot', 'check-share.mjs')).href)
const { finish, marks, prepare, reply, takedown, virusTotal, weekly } = robot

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

/* ---------- games (#302): made-up game files, fake GitHub repositories, the same fake VirusTotal ---------- */

/** A Game Boy Advance file with the fixed byte and a valid complement check. Made here, never a real game. */
function gbaRom(extra = 0) {
  const d = Buffer.alloc(64 * 1024 + extra, 0x11)
  d[0xb2] = 0x96
  let s = 0
  for (let i = 0xa0; i <= 0xbc; i++) s = (s + d[i]) & 0xff
  d[0xbd] = (-(s + 0x19)) & 0xff
  return d
}

function gameBody(n, o = {}) {
  const boxes = o.statements === false
    ? ['- [ ] The game is mine', '- [x] The source is open', '- [x] The game is complete', '- [x] No ads, no tracking']
    : ['- [x] The game is mine', '- [x] The source is open', '- [x] The game is complete', '- [x] No ads, no tracking']
  return [
    '### Console', '', 'Game Boy Advance', '',
    '### Game title', '', 'Rehearsal Game', '',
    '### Number of players', '', '1', '',
    '### Licence', '', o.licence ?? 'MIT', '',
    '### Source link', '', o.source ?? 'https://github.com/maker/rehearsal-game', '',
    '### Picture link', '', '_No response_', '',
    '### Game file', '', `https://github.com/user-attachments/files/${n}/game.gba`, '',
    '### Statements', '', ...boxes, '',
    '### Malware check', '', '- [x] I agree to VirusTotal', ''
  ].join('\n')
}

function markBody(game, result) {
  return `### Game id\n\n${game}\n\n### Result\n\n${result}\n\n### Handheld\n\nRG351P\n\n### System\n\nArkOS\n`
}
function takedownBody(game) {
  return `### Game id\n\n${game}\n\n### Confirm\n\n- [x] I made this game\n`
}

/** The game files and the GitHub repositories, on top of the save fakes. Anything else goes to the save fakes. */
function gameNet(base, games, repos) {
  return async (input, init) => {
    const url = String(input)
    const g = /^https:\/\/github\.com\/user-attachments\/files\/(\d+)\/game\.gba$/.exec(url)
    if (g) {
      const b = games.get(Number(g[1]))
      return b ? new Response(new Uint8Array(b), { status: 200 }) : new Response('', { status: 404 })
    }
    const r = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/.exec(url)
    if (r) {
      const a = repos.get(r[1]) ?? { status: 404, body: null }
      return new Response(a.body ? JSON.stringify(a.body) : '', { status: a.status, headers: { 'content-type': 'application/json' } })
    }
    return base(input, init)
  }
}
const repoOk = (owner, licence = 'MIT') => ({ status: 200, body: { private: false, license: { spdx_id: licence }, owner: { login: owner } } })

/** One mark run: writes the forms the workflow would list, runs the marks step, and returns the replies it wrote. */
async function markRun(root, issues, net) {
  rmSync(join(root, 'robot-out'), { recursive: true, force: true })
  mkdirSync(join(root, 'robot-out'), { recursive: true })
  writeFileSync(join(root, 'robot-out', 'mark-issues.json'), JSON.stringify(issues))
  await marks(root, NOW, JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')), net)
  return sideTexts(root)
}
async function takeRun(root, issues) {
  rmSync(join(root, 'robot-out'), { recursive: true, force: true })
  mkdirSync(join(root, 'robot-out'), { recursive: true })
  writeFileSync(join(root, 'robot-out', 'takedown-issues.json'), JSON.stringify(issues))
  takedown(root)
  return sideTexts(root)
}
/** The text of each reply written this run, by issue number. */
function sideTexts(root) {
  const list = JSON.parse(readFileSync(join(root, 'robot-out', 'side-replies.json'), 'utf8'))
  return new Map(list.map((r) => [r.number, readFileSync(join(root, r.file), 'utf8').trim()]))
}
const games = (root) => index(root).filter((i) => i.kind === 'game')

  // 13. A game (#302): the form and checks, its own copy, waiting; tester marks; source gone and back; take-down.
  {
    const root = freshRoot()
    const good = gbaRom()
    const goodSha = sha(good)
    const fakes = new Map([[30, good]])
    const repos = new Map([['maker/rehearsal-game', repoOk('maker')]])
    const base = fakeNet({ zips: new Map() })
    const net = gameNet(base, fakes, repos)
    const gi = (n, login = 'maker', o) => ({ number: n, login, body: gameBody(n, o), kind: 'game' })

    const first = await run(root, [gi(30)], net)
    const g = games(root)[0]
    check('a game goes through the form, the checks and VirusTotal, and is listed as waiting',
      first.replies[0]?.kind === 'published' && g?.state === 'waiting' && g.marks.works === 0, first.replies[0]?.kind)
    check('a listed game is its own copy, named by its SHA-256', g?.sha256 === goodSha && g.file === `files/games/${goodSha}.gba` && existsSync(join(root, g.file)))

    const ann = await markRun(root, [{ number: 31, login: 'ann', body: markBody(g.id, 'Works') }, { number: 32, login: 'bo', body: markBody(g.id, 'Works') }], net)
    check('two testers say works: the game is tested', games(root)[0].state === 'tested' && games(root)[0].marks.works === 2)
    const own = await markRun(root, [{ number: 33, login: 'maker', body: markBody(g.id, 'Works') }], net)
    check("the maker's own mark is not counted", games(root)[0].marks.works === 2 && /cannot mark/.test(own.get(33) ?? ''), own.get(33))
    check('the reply to a counted mark says so', /counted/.test(ann.get(31) ?? ''), ann.get(31))

    await markRun(root, [{ number: 34, login: 'dee', body: markBody(g.id, 'Problem') }], net)
    check('a problem mark puts the game back to waiting', games(root)[0].state === 'waiting' && games(root)[0].marks.problem === 1)
    await markRun(root, [{ number: 35, login: 'dee', body: markBody(g.id, 'Works') }], net)
    check('the same tester changing to works counts once, and the game is tested again', games(root)[0].state === 'tested' && games(root)[0].marks.works === 3 && games(root)[0].marks.problem === 0)

    const gone = gameNet(base, fakes, new Map())
    await weekly(root, NOW, gone)
    check('a source missing once is not gone yet', games(root)[0].state === 'tested')
    await weekly(root, new Date(NOW.getTime() + 14 * 86_400_000), gone)
    check('a source missing for two weeks is source-gone', games(root)[0].state === 'source-gone')
    await weekly(root, new Date(NOW.getTime() + 21 * 86_400_000), gameNet(base, fakes, repos))
    check('when the source returns the game goes back by the rule', games(root)[0].state === 'tested')

    // Refusals: each one bad game, each with its own reply.
    const bad = new Map([[40, gbaRom(1)], [41, gbaRom(2)], [42, gbaRom(3)], [43, gbaRom(4)], [45, good], [46, gbaRom(5)]])
    const badHeader = bad.get(40)
    badHeader[0xbd] = (badHeader[0xbd] + 1) & 0xff
    const refusals = gameNet(base, new Map([...fakes, ...bad]), new Map([...repos, ['maker/other-game', { status: 404, body: null }]]))
    // Each refusal below is sent from the same made-up account, so the per-account daily limit is raised for this part only.
    const raise = () => writeFileSync(join(root, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')), sharesPerPersonPerDay: 100 }))
    raise()
    await writeFile(join(root, 'state', 'blocked.json'), JSON.stringify({ format: 1, sha256: [sha(bad.get(46))] }))
    const r = await run(root, [
      gi(40),
      gi(41, 'maker', { licence: 'GPL-3.0-only' }),
      gi(42, 'someone-else'),
      gi(43, 'maker', { source: 'https://github.com/maker/other-game' }),
      gi(44, 'maker', { statements: false }),
      gi(45),
      gi(46)
    ], refusals)
    const kindOf = (n) => r.replies.find((x) => x.number === n)?.kind
    check('a game file with a wrong header is refused', kindOf(40) === 'refused' && /not a valid game/.test(r.reasonOf(40)), r.reasonOf(40))
    check('a licence the repository does not have is refused', kindOf(41) === 'refused' && /licence/.test(r.reasonOf(41)), r.reasonOf(41))
    check('a repository of another account is refused', kindOf(42) === 'refused' && /account that sends/.test(r.reasonOf(42)), r.reasonOf(42))
    check('a repository that is gone is refused', kindOf(43) === 'refused' && /could not be found/.test(r.reasonOf(43)), r.reasonOf(43))
    check('a statement not ticked is refused', kindOf(44) === 'refused' && /tick every statement/.test(r.reasonOf(44)), r.reasonOf(44))
    check('a copy of a listed game is not listed again', kindOf(45) === 'refused' && games(root).length === 1, r.reasonOf(45))
    check('a file on the commercial list is refused', kindOf(46) === 'refused' && /known commercial/.test(r.reasonOf(46)), r.reasonOf(46))

    // Take-down: only the maker; the file goes; the same file is not listed again.
    const notMaker = await takeRun(root, [{ number: 50, login: 'ann', body: takedownBody(g.id) }])
    check('a take-down by someone who is not the maker changes nothing', games(root).length === 1 && /Only the maker/.test(notMaker.get(50) ?? ''))
    await takeRun(root, [{ number: 51, login: 'maker', body: takedownBody(g.id) }])
    check('a take-down by the maker removes the game from the list and its file', games(root).length === 0 && !existsSync(join(root, g.file)))
    const removedGames = JSON.parse(readFileSync(join(root, 'removed.json'), 'utf8')).games
    check('the taken-down checksum stays on the removed list', removedGames.some((x) => x.sha256 === goodSha))
    fakes.set(52, good)
    raise()
    const back = await run(root, [gi(52)], net)
    check('a taken-down game sent again is refused', back.replies[0]?.kind === 'refused' && /removed from the library/.test(back.reasonOf(52)), back.reasonOf(52))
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
