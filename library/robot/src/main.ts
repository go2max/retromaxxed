import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  attachmentUrl, consoleByName, downloadAttachment, emptyLedger, finishPublish, formTextProblem, freshLedger,
  gateProblem, itemFor, LATER_TEXT, libraryProblem, parseForm, personProblem, PUBLISHED_TEXT, readShare, rebuildZip,
  REASONS, saveIdentity, saveProblem, sha256, STOPPED_TEXT, verdict, type Code, type Config, type Item,
  type Ledger, type Stats
} from './check'
import { keptRecords, makeRecord, type BadRecord, type RecordResult } from './records'
import {
  GAME_LISTED_TEXT, gameFileProblem, gameItemFor, gameState, parseGameForm, parseMarkForm, parseTakedownForm, sourceNames,
  sourceProblem, sourceStep, tally, type GameItem, type GameForm, type MarkFile
} from './games'
import {
  admit, buildStatus, holders, move, positions, sentence, serializeStatus, start, type Kind, type Rec, type Status, type StatusFile
} from './status'

/*
 * The robot works through every open library-share issue, oldest first, in four steps. Run from the library's root.
 *   prepare  reads each issue's form and file, applies the rules, and writes what will be published. No key.
 *   vt       asks VirusTotal about the published bytes only. The only step with the key.
 *   finish   publishes, writes the index and the counts, and writes the replies to post. No key.
 *   reply    posts the replies and labels or closes the issues. Runs only after the push worked.
 * Everything is kept per issue in robot-out/<number>/, so one bad issue never stops the others.
 * status.json is written last, from index.json, removed.json and the records in state/queue.json. It is never the
 * only copy of anything, so a failed run leaves the last committed status in place.
 */

const OUT = 'robot-out'
const HEX64 = /^[0-9a-f]{64}$/
const LOGIN = /^[A-Za-z0-9-]{1,39}$/
const NUMBER = /^[0-9]{1,9}$/

export interface QueueIssue {
  number: number
  body: string
  login: string
  /** "game" for a game form; anything else is a save share. */
  kind?: string
}
export type Outcome = 'continue' | 'published' | 'held' | 'refused' | 'later' | 'stopped'
export interface Result {
  outcome: Outcome
  code?: Code
  /** For "held": the save the issue was answered about. */
  save?: string
  /** For "published": true when the listed item is a game. */
  game?: boolean
  /** The SHA-256 of the file the issue sent, when the robot read it. Used only for the private record. */
  sha?: string
}
/** The index as the robot reads it: saves (with "save") and games (kind "game"). */
type AnyItem = Item | GameItem
interface IndexFile { format: number; items: AnyItem[] }
interface RemovedFile { format: number; removed: { save: string }[]; games?: { id: string; sha256: string }[] }
function isGame(i: AnyItem): i is GameItem {
  return (i as GameItem).kind === 'game'
}
/** The index with only the saves in it: the save statuses are built from these alone. */
function saveOnly(index: IndexFile): { items: Item[] } {
  return { items: index.items.filter((i) => !isGame(i)) as Item[] }
}
interface QueueEntry {
  tries: number
  personCounted: boolean
  libCounted: boolean
  lastReply: string
  stop: boolean
  /** Not tried again before this time (ISO). Each wait is longer, so a full daily limit has time to clear. */
  after?: string
  /** This issue's place for its save, once the save is known. */
  record?: Rec
}
type Queue = Record<string, QueueEntry>

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
}
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}
function dayUtc(now: Date): string {
  return now.toISOString().slice(0, 10)
}
function freshEntry(): QueueEntry {
  return { tries: 0, personCounted: false, libCounted: false, lastReply: '', stop: false }
}

/** Moves a record to a new status. A record already there stays as it is. A refused move is a bug: it throws. */
function settle(rec: Rec, to: Status, day: string, reason?: Code, item?: string): Rec {
  if (rec.status === to) return rec
  const step = move(rec, to, { day, reason, item })
  if (!step.ok) throw new Error(step.why)
  return step.rec
}

/** A new open place for this issue, or the same place again when the issue retries it. */
function openPlace(prev: Rec | undefined, save: string, issue: number, day: string): Rec {
  if (prev && prev.save === save && prev.issue === issue) {
    if (prev.status === 'checking') return prev
    if (prev.status === 'waiting' || prev.status === 'needs-person') return settle(prev, 'checking', day)
  }
  const step = start(save, 'save' as Kind, issue, day)
  if (!step.ok) throw new Error(step.why)
  return step.rec
}

/** The record after an issue's final result. Held issues keep no place of their own. */
function recordFor(rec: Rec | undefined, result: Result, day: string, item?: string): Rec | undefined {
  if (!rec) return undefined
  switch (result.outcome) {
    case 'published': return settle(rec, 'accepted', day, undefined, item)
    case 'held': return undefined
    case 'refused': return settle(rec, 'denied', day, result.code ?? 'form')
    case 'later': return settle(rec, 'waiting', day)
    case 'stopped': return settle(rec, 'needs-person', day)
    default: return rec
  }
}

async function accountCreated(login: string, fetchFn: typeof fetch): Promise<Date | null> {
  if (!LOGIN.test(login)) return null
  const res = await fetchFn(`https://api.github.com/users/${login}`, { headers: { accept: 'application/vnd.github+json' } })
  if (res.status !== 200) return null
  const body = (await res.json()) as { created_at?: unknown }
  return typeof body.created_at === 'string' ? new Date(body.created_at) : null
}

interface Ctx {
  root: string
  config: Config
  now: Date
  ledger: Ledger
  index: IndexFile
  statuses: Map<string, Rec>
  fetchFn: typeof fetch
  /** SHA-256 of game files that are on the commercial list. Hashes only; never a file. */
  blocked: string[]
  /** Games taken down: their file must not come back. */
  removedGames: { sha256: string }[]
}

/** One issue, from its form to "ready for VirusTotal" or a final answer. Throws only for problems it did not expect. */
async function prepareOne(ctx: Ctx, issue: QueueIssue, entry: QueueEntry, dir: string): Promise<Result> {
  const parsed = parseForm(issue.body)
  if (!parsed.ok) return { outcome: 'refused', code: parsed.code }
  const form = parsed.form
  const formProblem = formTextProblem(form)
  if (formProblem) return { outcome: 'refused', code: formProblem }

  const created = await accountCreated(issue.login, ctx.fetchFn)
  const gate = gateProblem(issue.login, created, ctx.now, ctx.config)
  if (gate === 'later') return { outcome: 'later' }
  if (gate) return { outcome: 'refused', code: gate }
  // A person's attempt counts once. A retry is not a new attempt.
  if (!entry.personCounted) {
    const p = personProblem(ctx.ledger, issue.login, ctx.config)
    if (p) return { outcome: 'refused', code: p }
    ctx.ledger.byPerson[issue.login] = (ctx.ledger.byPerson[issue.login] ?? 0) + 1
    entry.personCounted = true
  }

  const url = attachmentUrl(form.file)
  if (!url.ok) return { outcome: 'refused', code: url.code }
  const got = await downloadAttachment(url.url, ctx.fetchFn)
  if (!got.ok) return { outcome: 'refused', code: got.code }
  const share = readShare(got.data)
  if (!share.ok) return { outcome: 'refused', code: share.code }
  const info = consoleByName(share.share.doc.console)
  if (!info || info.name.toLowerCase() !== form.console.toLowerCase()) return { outcome: 'refused', code: info ? 'form' : 'console' }

  // The save's identity decides duplicates and removals, so a new note or file name does not get it listed again.
  // Whoever holds the save answers first: a second issue gets that status instead, and is closed.
  const identity = saveIdentity(info.folder, share.share.doc.save.files)
  const day = dayUtc(ctx.now)
  const admitted = admit(ctx.statuses, identity, issue.number)
  if (admitted.held) return { outcome: 'held', save: identity }
  const rec = openPlace(entry.record, identity, issue.number, day)
  entry.record = rec
  ctx.statuses.set(identity, rec)

  const problem = saveProblem(share.share, info)
  if (problem) return { outcome: 'refused', code: problem }

  // Only a share that passes the file check counts towards the library's total, and only once.
  if (!entry.libCounted) {
    const lp = libraryProblem(ctx.ledger, ctx.config)
    if (lp) return { outcome: 'refused', code: lp }
    ctx.ledger.total += 1
    entry.libCounted = true
  }

  // The bytes that will be published, rebuilt from the checked entries. VirusTotal gets exactly these.
  const publish = rebuildZip(share.share)
  const recheck = readShare(publish)
  if (!recheck.ok) return { outcome: 'later' }
  const item = itemFor(share.share, form, info, publish, ctx.now)
  if (!HEX64.test(item.sha256)) return { outcome: 'later' }
  writeFileSync(join(dir, 'publish.zip'), publish)
  writeJson(join(dir, 'vt-request.json'), { sha256: item.sha256, consent: form.consentVirusTotal, day: dayUtc(ctx.now) })
  writeJson(join(dir, 'pending-item.json'), { item })
  return { outcome: 'continue' }
}

/** One game from its form to "ready for VirusTotal" or a final answer. Its own checks; the same waiting rules as saves. */
async function prepareGame(ctx: Ctx, issue: QueueIssue, entry: QueueEntry, dir: string): Promise<Result> {
  const parsed = parseGameForm(issue.body)
  if (!parsed.ok) return { outcome: 'refused', code: parsed.code }
  const form: GameForm = parsed.form

  const created = await accountCreated(issue.login, ctx.fetchFn)
  const gate = gateProblem(issue.login, created, ctx.now, ctx.config)
  if (gate === 'later') return { outcome: 'later' }
  if (gate) return { outcome: 'refused', code: gate }
  if (!entry.personCounted) {
    const p = personProblem(ctx.ledger, issue.login, ctx.config)
    if (p) return { outcome: 'refused', code: p }
    ctx.ledger.byPerson[issue.login] = (ctx.ledger.byPerson[issue.login] ?? 0) + 1
    entry.personCounted = true
  }

  const url = attachmentUrl(form.file)
  if (!url.ok) return { outcome: 'refused', code: url.code }
  const got = await downloadAttachment(url.url, ctx.fetchFn)
  if (!got.ok) return { outcome: 'refused', code: got.code }
  const data = got.data
  const sha = sha256(data)
  const refuse = (code: Code): Result => ({ outcome: 'refused', code, sha })

  const fileProblem = gameFileProblem(form.console, data)
  if (fileProblem) return refuse(fileProblem)
  if (ctx.blocked.includes(sha)) return refuse('blocked')
  if (ctx.removedGames.some((g) => g.sha256 === sha)) return refuse('removed')
  if (ctx.index.items.some((i) => i.sha256 === sha)) return refuse('listed')

  // The source repository, as GitHub sees it now: public, the chosen open licence, and the sender's own account.
  const answer = await fetchRepo(form.owner, form.repo, ctx.fetchFn)
  const sp = sourceProblem(answer, form, issue.login)
  if (sp === 'later') return { outcome: 'later' }
  if (sp) return refuse(sp)

  if (!entry.libCounted) {
    const lp = libraryProblem(ctx.ledger, ctx.config)
    if (lp) return refuse(lp)
    ctx.ledger.total += 1
    entry.libCounted = true
  }

  const item = gameItemFor(form, data, sha, issue.login, dayUtc(ctx.now))
  writeFileSync(join(dir, 'publish.zip'), data)
  writeJson(join(dir, 'vt-request.json'), { sha256: sha, consent: true, day: dayUtc(ctx.now) })
  writeJson(join(dir, 'pending-item.json'), { item })
  return { outcome: 'continue', sha }
}

/** The source repository's facts from GitHub. Nothing is sent: an unauthenticated read of a public repository. */
async function fetchRepo(owner: string, repo: string, fetchFn: typeof fetch): Promise<{ status: number; body: unknown }> {
  const res = await fetchFn(`https://api.github.com/repos/${owner}/${repo}`, { headers: { accept: 'application/vnd.github+json' } })
  return { status: res.status, body: res.status === 200 ? await res.json().catch(() => null) : null }
}

export async function prepare(root: string, now: Date, fetchFn: typeof fetch = fetch): Promise<void> {
  const out = join(root, OUT)
  const at = (rel: string) => join(root, rel)
  mkdirSync(out, { recursive: true })
  const config = readJson<Config>(at('config.json'), null as never)
  const issues = readJson<QueueIssue[]>(join(out, 'issues.json'), [])
  const queue = readJson<Queue>(at('state/queue.json'), {})
  const index = readJson<IndexFile>(at('index.json'), { format: 1, items: [] })
  const removed = readJson<RemovedFile>(at('removed.json'), { format: 1, removed: [] })
  const day = dayUtc(now)
  const ctx: Ctx = {
    root,
    config,
    now,
    ledger: freshLedger(readJson<Ledger>(at('state/limits.json'), emptyLedger()), day),
    index,
    statuses: holders(saveOnly(index), removed, Object.values(queue).flatMap((e) => (e.record ? [e.record] : []))),
    fetchFn,
    blocked: readJson<{ format: number; sha256: string[] }>(at('state/blocked.json'), { format: 1, sha256: [] }).sha256,
    removedGames: removed.games ?? []
  }
  const batch: { number: number }[] = []
  let picked = 0
  // While publishing is off, nothing is tried or counted, so waiting shares are still there when it is on again.
  for (const issue of config.publishing ? issues : []) {
    if (!Number.isSafeInteger(issue.number) || !NUMBER.test(String(issue.number))) continue
    if (picked >= config.maxPerRun) break
    const key = String(issue.number)
    const entry = queue[key] ?? freshEntry()
    if (entry.stop || (entry.after && now.toISOString() < entry.after)) continue
    picked++
    entry.tries += 1
    entry.after = new Date(now.getTime() + entry.tries * config.retryHours * 3_600_000).toISOString()
    const dir = join(out, key)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    let result: Result
    try {
      result = issue.kind === 'game' ? await prepareGame(ctx, issue, entry, dir) : await prepareOne(ctx, issue, entry, dir)
    } catch {
      result = { outcome: 'later' }
    }
    if (result.outcome === 'later' && entry.tries >= config.maxTries) {
      result = { outcome: 'stopped' }
      entry.stop = true
    }
    if (result.outcome === 'held') entry.record = undefined
    try {
      if (entry.record) entry.record = recordFor(entry.record, result, day)
    } catch {
      // The record keeps its last status; the next run tries again.
    }
    writeJson(join(dir, 'result.json'), result)
    queue[key] = entry
    if (result.outcome === 'continue') batch.push({ number: issue.number })
  }
  writeJson(at('state/queue.json'), queue)
  writeJson(at('state/limits.json'), ctx.ledger)
  writeJson(join(out, 'vt-batch.json'), batch)
  writeStatus(root)
}

/* ---------- VirusTotal: hash lookup first, upload only for an unknown file with consent ---------- */

const VT = 'https://www.virustotal.com/api/v3'

export async function virusTotal(root: string, config: Config, fetchFn: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), now: Date = new Date()): Promise<void> {
  const out = join(root, OUT)
  const ledger = readJson<Ledger>(join(root, 'state/limits.json'), emptyLedger())
  const base = ledger.vtDay === dayUtc(now) ? ledger.vtToday : 0
  const batch = readJson<{ number: number }[]>(join(out, 'vt-batch.json'), [])
  const key = process.env.VT_API_KEY ?? ''
  const spacing = Math.ceil(60_000 / config.vtPerMinute)
  let lastAt = 0
  let used = 0

  for (const { number } of batch) {
    const dir = join(out, String(number))
    let requests = 0
    // Every request goes through here: the per-minute spacing and the per-day budget hold for every call.
    const call = async (url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown } | null> => {
      if (base + used + requests >= config.vtPerDay) return null
      const wait = lastAt + spacing - Date.now()
      if (wait > 0) await sleep(wait)
      lastAt = Date.now()
      requests++
      const res = await fetchFn(url, { ...init, headers: { 'x-apikey': key, ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(60_000) })
      const body = res.status === 200 ? await res.json().catch(() => null) : null
      return { status: res.status, body }
    }
    let v: 'clean' | 'flagged' | 'later' | 'consent' = 'later'
    try {
      v = await checkOne(dir, config, call, sleep)
    } catch {
      v = 'later'
    }
    used += requests
    writeJson(join(dir, 'vt.json'), { verdict: v, requests })
  }
}

async function checkOne(
  dir: string,
  config: Config,
  call: (url: string, init?: RequestInit) => Promise<{ status: number; body: unknown } | null>,
  sleep: (ms: number) => Promise<void>
): Promise<'clean' | 'flagged' | 'later' | 'consent'> {
  const req = readJson<{ sha256: string; consent: boolean }>(join(dir, 'vt-request.json'), null as never)
  if (!HEX64.test(req.sha256) || !process.env.VT_API_KEY) return 'later'
  const known = await call(`${VT}/files/${req.sha256}`)
  if (!known) return 'later'
  if (known.status === 200) {
    const attrs = ((known.body as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes ?? {}) as Record<string, unknown>
    return verdict((attrs.last_analysis_stats ?? null) as Stats | null, typeof attrs.last_analysis_date === 'number', config.minEngines)
  }
  if (known.status !== 404) return 'later'
  if (!req.consent) return 'consent'

  // Unknown file, consent given: upload the exact published bytes under a fixed name, then wait for the finished result.
  const form = new FormData()
  form.append('file', new Blob([readFileSync(join(dir, 'publish.zip'))]), 'share.zip')
  const up = await call(`${VT}/files`, { method: 'POST', body: form })
  const analysisId = (up?.body as { data?: { id?: unknown } } | null)?.data?.id
  if (up?.status !== 200 || typeof analysisId !== 'string' || !/^[A-Za-z0-9_=-]{1,200}$/.test(analysisId)) return 'later'
  for (let poll = 0; poll < config.vtMaxPolls; poll++) {
    const res = await call(`${VT}/analyses/${analysisId}`)
    if (!res) return 'later'
    const attrs = ((res.body as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes ?? {}) as Record<string, unknown>
    if (res.status === 200 && attrs.status === 'completed') return verdict((attrs.stats ?? null) as Stats | null, true, config.minEngines)
    await sleep(config.vtPollSeconds * 1000)
  }
  return 'later'
}

/* ---------- Finish: publish, decide the replies, keep the counts and the statuses ---------- */

/** The reply for one issue. Held and waiting replies use the status sentences, so every person sees the same words. */
function replyText(result: Result, rec: Rec | undefined, statuses: Map<string, Rec>, pos: Map<string, number>): string {
  switch (result.outcome) {
    case 'published': return result.game ? GAME_LISTED_TEXT : PUBLISHED_TEXT
    case 'held': return sentence(result.save ? statuses.get(result.save) : undefined, result.save ? pos.get(result.save) : undefined)
    case 'refused': return REASONS[result.code ?? 'form']
    case 'stopped': return STOPPED_TEXT
    case 'later': return rec && rec.status === 'waiting' ? sentence(rec, pos.get(rec.save)) : LATER_TEXT
    default: return LATER_TEXT
  }
}

export interface Reply {
  number: number
  kind: Outcome
  close: boolean
  label: boolean
  file: string
}

export function finish(root: string, now: Date, config: Config): void {
  const out = join(root, OUT)
  const at = (rel: string) => join(root, rel)
  const day = dayUtc(now)
  const queue = readJson<Queue>(at('state/queue.json'), {})
  const ledger = freshLedger(readJson<Ledger>(at('state/limits.json'), emptyLedger()), day)
  let vtRequests = 0
  const done: { key: string; number: number; result: Result; rec?: Rec }[] = []

  const numbers = readdirSync(out).filter((n) => NUMBER.test(n)).sort((a, b) => Number(a) - Number(b))
  const issueWho = new Map<number, { login: string; account: number }>()
  for (const i of readJson<{ number: number; login: string; account?: number }[]>(join(out, 'issues.json'), [])) {
    issueWho.set(i.number, { login: i.login, account: i.account ?? 0 })
  }
  for (const key of numbers) {
    const dir = join(out, key)
    const resultFile = join(dir, 'result.json')
    if (!existsSync(resultFile)) continue
    let result = readJson<Result>(resultFile, { outcome: 'later' })
    const entry = queue[key] ?? freshEntry()
    if (result.outcome === 'continue') {
      try {
        const vt = readJson<{ verdict: string; requests: number }>(join(dir, 'vt.json'), { verdict: 'later', requests: 0 })
        vtRequests += vt.requests ?? 0
        if (vt.verdict === 'consent') result = { outcome: 'refused', code: 'consent' }
        else if (vt.verdict === 'flagged') result = { outcome: 'refused', code: 'flagged' }
        else if (vt.verdict !== 'clean') result = { outcome: 'later' }
        else result = publishOne(root, dir)
      } catch {
        result = { outcome: 'later' }
      }
      writeJson(resultFile, result)
    }
    if (result.outcome === 'later' && entry.tries >= config.maxTries) {
      result = { outcome: 'stopped' }
      entry.stop = true
    }
    const item = result.outcome === 'published' ? readJson<{ item: Item }>(join(dir, 'pending-item.json'), null as never)?.item.id : undefined
    try {
      entry.record = recordFor(entry.record, result, day, item)
    } catch {
      // The record keeps its last status; nothing is posted as if it had moved.
    }
    queue[key] = entry
    if (result.outcome === 'refused' || result.outcome === 'stopped') {
      try {
        writeBadRecord(root, Number(key), result, day, issueWho.get(Number(key)))
      } catch {
        // The record is for the maintainers; a failure to write it never changes the reply.
      }
    }
    done.push({ key, number: Number(key), result, rec: entry.record })
  }

  writeJson(at('state/limits.json'), { ...ledger, vtDay: day, vtToday: ledger.vtToday + vtRequests })
  writeJson(at('state/queue.json'), queue)
  const statuses = holders(
    saveOnly(readJson<IndexFile>(at('index.json'), { format: 1, items: [] })),
    readJson<RemovedFile>(at('removed.json'), { format: 1, removed: [] }),
    Object.values(queue).flatMap((e) => (e.record ? [e.record] : []))
  )
  const pos = positions(statuses)

  const replies: Reply[] = []
  for (const { key, number, result, rec } of done) {
    const entry = queue[key]!
    const close = result.outcome === 'published' || result.outcome === 'held' || result.outcome === 'refused'
    // One comment per outcome, not one per try. An issue that should be closed but is still open never got its reply.
    if (entry.lastReply === result.outcome && !close) continue
    entry.lastReply = result.outcome
    const file = join(out, key, 'reply.md')
    writeFileSync(file, replyText(result, rec, statuses, pos) + '\n')
    replies.push({
      number,
      kind: result.outcome,
      close,
      label: result.outcome === 'later' || result.outcome === 'stopped',
      file: `${OUT}/${key}/reply.md`
    })
  }
  writeJson(at('state/queue.json'), queue)
  writeJson(join(out, 'replies.json'), replies)
  writeStatus(root)
}

/**
 * The private record of a refused or stopped share (#302). It is written only when LIBRARY_RECORDS_DIR is set: the
 * workflow checks out the private records repository there with its own token. Nothing is printed and nothing is
 * written under robot-out/ (that folder is never committed). Only the fields records.ts keeps are written.
 */
export function writeBadRecord(root: string, number: number, result: Result, day: string, who: { login: string; account: number } | undefined): void {
  const dir = process.env.LIBRARY_RECORDS_DIR
  if (!dir || !who || who.account < 1) return
  const sha256v = result.sha ?? readJson<{ item?: { sha256?: string } }>(join(root, OUT, String(number), 'pending-item.json'), {}).item?.sha256 ?? ''
  if (!HEX64.test(sha256v)) return
  const kind: RecordResult = result.outcome === 'stopped' ? 'stopped' : result.code === 'flagged' ? 'malware' : 'refused'
  const file = join(dir, 'records.json')
  const list = readJson<{ format: number; records: BadRecord[] }>(file, { format: 1, records: [] })
  const next = [...list.records, makeRecord({ account: who.account, name: who.login, sha256: sha256v, day, result: kind, reason: REASONS[result.code ?? 'form'] ?? '' })]
  writeJson(file, { format: 1, records: keptRecords(next, day) })
}

/** Publishes one clean item. Returns "held" if its save got listed while this was waiting. */
function publishOne(root: string, dir: string): Result {
  const pending = readJson<{ item: AnyItem }>(join(dir, 'pending-item.json'), null as never)
  const bytes = readFileSync(join(dir, 'publish.zip'))
  if (sha256(bytes) !== pending.item.sha256 || !HEX64.test(pending.item.sha256)) return { outcome: 'later' }
  const indexFile = join(root, 'index.json')
  const index = readJson<IndexFile>(indexFile, { format: 1, items: [] })
  if (isGame(pending.item)) return publishGame(root, pending.item, bytes, index)
  const next = finishPublish({ format: 1, items: index.items as Item[] }, pending.item as Item)
  if (!next.ok) return { outcome: 'held', save: pending.item.save }
  writeFileSync(join(root, pending.item.path), bytes)
  writeJson(indexFile, next.index)
  return { outcome: 'published' }
}

/** Lists one game: its own copy, named by its SHA-256, and its entry with state "waiting". Refuses a file already listed. */
function publishGame(root: string, item: GameItem, bytes: Buffer, index: IndexFile): Result {
  if (index.items.some((i) => i.sha256 === item.sha256)) return { outcome: 'refused', code: 'listed', sha: item.sha256 }
  const expected = `files/games/${item.sha256}.`
  if (!item.file.startsWith(expected) || item.file.includes('..')) return { outcome: 'later' }
  mkdirSync(join(root, 'files', 'games'), { recursive: true })
  writeFileSync(join(root, item.file), bytes)
  const items = [...index.items, item].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  writeJson(join(root, 'index.json'), { format: 1, items })
  return { outcome: 'published', game: true }
}

/* ---------- status.json: built from index.json, removed.json and the queue's records ---------- */

/** Writes status.json (and status/<c>.json when it is over 5 MB) from the three files that are the truth. */
export function writeStatus(root: string): StatusFile {
  const index = saveOnly(readJson<IndexFile>(join(root, 'index.json'), { format: 1, items: [] })) as { items: { save: string; id: string; date: string }[] }
  const removed = readJson<RemovedFile>(join(root, 'removed.json'), { format: 1, removed: [] })
  const queue = readJson<Queue>(join(root, 'state/queue.json'), {})
  const records = Object.values(queue).flatMap((e) => (e.record ? [e.record] : []))
  const file = buildStatus(index, removed, records)
  const files = serializeStatus(file)
  const dir = join(root, 'status')
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) if (/^[0-9a-f]\.json$/.test(f) && !files.has(`status/${f}`)) rmSync(join(dir, f))
  }
  for (const [rel, text] of files) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
  return file
}

/* ---------- Reply: only after the push worked ---------- */

export async function reply(root: string, post: (r: Reply, body: string) => Promise<void>): Promise<void> {
  const replies = [...readJson<Reply[]>(join(root, OUT, 'replies.json'), []), ...readJson<Reply[]>(join(root, OUT, 'side-replies.json'), [])]
  for (const r of replies) {
    const body = readFileSync(join(root, r.file), 'utf8')
    await post(r, body)
  }
}

async function postToGitHub(r: Reply, body: string): Promise<void> {
  const repo = process.env.GH_REPO ?? ''
  const token = process.env.GH_TOKEN ?? ''
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !token) throw new Error('GH_REPO and GH_TOKEN are needed.')
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json' }
  const base = `https://api.github.com/repos/${repo}/issues/${r.number}`
  const ok = async (res: Response) => {
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  }
  await ok(await fetch(`${base}/comments`, { method: 'POST', headers, body: JSON.stringify({ body }) }))
  if (r.label) await ok(await fetch(`${base}/labels`, { method: 'POST', headers, body: JSON.stringify({ labels: ['check-later'] }) }))
  if (r.close) await ok(await fetch(base, { method: 'PATCH', headers, body: JSON.stringify({ state: 'closed' }) }))
}

const mode = process.argv[2]
// Only runs when started as the script, so the tests can import the steps above. Paths are relative to the folder it is run from.
if (process.argv[1] && /check-share\.mjs$/.test(process.argv[1])) {
  const config = readJson<Config>('config.json', null as never)
  const now = new Date()
  if (mode === 'prepare') await prepare('.', now)
  else if (mode === 'vt') await virusTotal('.', config, fetch, undefined, now)
  else if (mode === 'marks') await marks('.', now, config)
  else if (mode === 'takedown') takedown('.')
  else if (mode === 'weekly') await weekly('.', now)
  else if (mode === 'finish') finish('.', now, config)
  else if (mode === 'reply') await reply('.', postToGitHub)
  else if (mode === 'status') writeStatus('.')
  else throw new Error('Use prepare, vt, finish, marks, takedown, weekly, reply or status.')
}

/* ---------- Games (#302): tester marks, take-down, the weekly source check ---------- */

const MARK_COUNTED_TEXT = 'Thank you. Your mark has been counted. One mark counts per account.'
const TAKEN_DOWN_TEXT = 'The game has been taken down from the library, and its file was removed.'
const NOT_IN_LIBRARY_TEXT = 'This game is not in the library, so nothing was changed.'

interface SourceFile { format: number; games: Record<string, { missingSince: string | null; gone: boolean }> }

function gamesOf(index: IndexFile): GameItem[] {
  return index.items.filter(isGame)
}
function readMarks(root: string): MarkFile {
  return readJson<MarkFile>(join(root, 'state', 'marks.json'), { format: 1, byGame: {} })
}
function readSources(root: string): SourceFile {
  return readJson<SourceFile>(join(root, 'state', 'sources.json'), { format: 1, games: {} })
}

/** A reply for an issue this run answered. The text is a fixed sentence, written to a file the reply step posts. */
function sideReply(root: string, number: number, text: string): Reply {
  const file = `${OUT}/side/${number}.md`
  mkdirSync(join(root, OUT, 'side'), { recursive: true })
  writeFileSync(join(root, file), text + '\n')
  return { number, kind: 'continue', close: true, label: false, file }
}

/** Adds this run's replies to side-replies.json, so the marks and the take-down runs in one job both get posted. */
function appendSide(root: string, list: Reply[]): void {
  const file = join(root, OUT, 'side-replies.json')
  writeJson(file, [...readJson<Reply[]>(file, []), ...list])
}

/**
 * Tester marks (#302). Each mark form is one issue. One mark counts per account: a tester who marks again replaces
 * their own mark. The maker's marks never count. The state follows the rule in games.ts.
 */
export async function marks(root: string, now: Date, config: Config, fetchFn: typeof fetch = fetch): Promise<void> {
  const issues = readJson<QueueIssue[]>(join(root, OUT, 'mark-issues.json'), [])
  const index = readJson<IndexFile>(join(root, 'index.json'), { format: 1, items: [] })
  const before = JSON.stringify(index)
  const markFile = readMarks(root)
  const sources = readSources(root)
  const replies: Reply[] = []
  for (const issue of issues) {
    if (!Number.isSafeInteger(issue.number)) continue
    const parsed = parseMarkForm(issue.body)
    let code: Code | null = null
    if (!parsed.ok) code = parsed.code
    else {
      const game = gamesOf(index).find((g) => g.id === parsed.game)
      if (!game) code = 'mark'
      else if (game.maker.toLowerCase() === issue.login.toLowerCase()) code = 'own'
      else {
        const created = await accountCreated(issue.login, fetchFn)
        const gate = gateProblem(issue.login, created, now, config)
        if (gate === 'later') continue
        if (gate) code = gate
        else {
          const votes = (markFile.byGame[game.id] ??= {})
          votes[issue.login.toLowerCase()] = parsed.vote
          game.marks = tally(votes)
          game.state = gameState(game.marks, sources.games[game.id]?.gone ?? false)
        }
      }
    }
    replies.push(sideReply(root, issue.number, code ? REASONS[code] : MARK_COUNTED_TEXT))
  }
  if (JSON.stringify(index) !== before) writeJson(join(root, 'index.json'), index)
  writeJson(join(root, 'state', 'marks.json'), markFile)
  appendSide(root, replies)
}

/**
 * Take-down (#302). Only the game's maker can take it down. Its entry leaves the index, its file is removed, and its
 * SHA-256 goes on the removed list so it never comes back. Nothing else is deleted.
 */
export function takedown(root: string): void {
  const issues = readJson<QueueIssue[]>(join(root, OUT, 'takedown-issues.json'), [])
  const index = readJson<IndexFile>(join(root, 'index.json'), { format: 1, items: [] })
  const removed = readJson<RemovedFile>(join(root, 'removed.json'), { format: 1, removed: [] })
  const replies: Reply[] = []
  let changed = false
  for (const issue of issues) {
    if (!Number.isSafeInteger(issue.number)) continue
    const parsed = parseTakedownForm(issue.body)
    if (!parsed.ok) {
      replies.push(sideReply(root, issue.number, REASONS[parsed.code]))
      continue
    }
    const game = gamesOf(index).find((g) => g.id === parsed.game)
    if (!game) {
      replies.push(sideReply(root, issue.number, NOT_IN_LIBRARY_TEXT))
      continue
    }
    if (game.maker.toLowerCase() !== issue.login.toLowerCase()) {
      replies.push(sideReply(root, issue.number, REASONS['not-maker']))
      continue
    }
    index.items = index.items.filter((i) => !(isGame(i) && i.id === game.id))
    removed.games = [...(removed.games ?? []), { id: game.id, sha256: game.sha256 }]
    if (game.file.startsWith('files/games/') && !game.file.includes('..')) rmSync(join(root, game.file), { force: true })
    changed = true
    replies.push(sideReply(root, issue.number, TAKEN_DOWN_TEXT))
  }
  if (changed) {
    writeJson(join(root, 'index.json'), index)
    writeJson(join(root, 'removed.json'), removed)
  }
  appendSide(root, replies)
}

/**
 * The weekly check (#302). Saves and games: each file must still match its SHA-256; a mismatch is only reported in
 * state/weekly.json for a person. Games: the source repository is looked for. Missing for two weeks in a row is
 * "source-gone"; back when it returns, the state goes back by the rule. Nothing is deleted here.
 */
export async function weekly(root: string, now: Date, fetchFn: typeof fetch = fetch): Promise<void> {
  const index = readJson<IndexFile>(join(root, 'index.json'), { format: 1, items: [] })
  const before = JSON.stringify(index)
  const sources = readSources(root)
  const sourcesBefore = JSON.stringify(sources)
  const today = dayUtc(now)
  const badFiles: string[] = []
  for (const item of index.items) {
    const file = join(root, isGame(item) ? item.file : (item as Item).path)
    if (!existsSync(file) || sha256(readFileSync(file)) !== item.sha256) badFiles.push(item.id)
  }
  let gone = 0
  for (const game of gamesOf(index)) {
    const names = sourceNames(game.source)
    let seen: 'present' | 'missing' | 'unknown' = 'unknown'
    if (names) {
      try {
        const res = await fetchFn(`https://api.github.com/repos/${names.owner}/${names.repo}`, { headers: { accept: 'application/vnd.github+json' } })
        seen = res.status === 200 ? 'present' : res.status === 404 ? 'missing' : 'unknown'
      } catch {
        seen = 'unknown'
      }
    }
    const step = sourceStep(sources.games[game.id] ?? { missingSince: null, gone: false }, seen, today)
    sources.games[game.id] = { missingSince: step.missingSince, gone: step.gone }
    game.state = gameState(game.marks, step.gone)
    if (step.gone) gone++
  }
  if (JSON.stringify(index) !== before) writeJson(join(root, 'index.json'), index)
  if (JSON.stringify(sources) !== sourcesBefore) writeJson(join(root, 'state', 'sources.json'), sources)
  writeJson(join(root, 'state', 'weekly.json'), { format: 1, badFiles, checkedItems: index.items.length, sourcesGone: gone })
}
