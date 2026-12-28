import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  attachmentUrl, consoleByName, downloadAttachment, emptyLedger, finishPublish, formTextProblem, freshLedger,
  itemFor, LATER_TEXT, parseForm, PUBLISHED_TEXT, readShare, REASONS, saveProblem, sha256, submissionLimit,
  THANKS_TEXT, verdict, type Code, type Config, type Item, type Ledger, type Stats
} from './check'

/*
 * The robot, in three steps. Run from the library's root folder.
 *   prepare  reads the issue and the file. Has no VirusTotal key.
 *   vt       asks VirusTotal about the hash only. Has the key. Never reads the issue or the file's text.
 *   finish   writes the index, the file and the reply. Has no key.
 * Each step writes its results into robot-out/, which is never committed as-is.
 */

const OUT = 'robot-out'
const HEX64 = /^[0-9a-f]{64}$/
const LOGIN = /^[A-Za-z0-9-]{1,39}$/

function readJson<T>(path: string, fallback: T): T {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback
}
function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}
function dayUtc(now: Date): string {
  return now.toISOString().slice(0, 10)
}

/** The reply and what happens to the issue. Only fixed sentences are written. */
function outcome(out: string, kind: 'published' | 'already' | 'refused' | 'later', code?: Code): void {
  mkdirSync(out, { recursive: true })
  const text =
    kind === 'published' ? PUBLISHED_TEXT
    : kind === 'already' ? THANKS_TEXT
    : kind === 'later' ? LATER_TEXT
    : REASONS[code ?? 'form']
  const close = kind === 'published' || kind === 'already' || kind === 'refused'
  writeFileSync(join(out, 'reply.md'), text + '\n')
  writeJson(join(out, 'result.json'), { outcome: kind, close, label: kind === 'later' ? 'check-later' : '' })
}

async function accountCreated(login: string, fetchFn: typeof fetch): Promise<Date | null> {
  if (!LOGIN.test(login)) return null
  const res = await fetchFn(`https://api.github.com/users/${login}`, { headers: { accept: 'application/vnd.github+json' } })
  if (res.status !== 200) return null
  const body = (await res.json()) as { created_at?: unknown }
  return typeof body.created_at === 'string' ? new Date(body.created_at) : null
}

export async function prepare(root: string, eventPath: string, config: Config, now: Date, fetchFn: typeof fetch = fetch): Promise<void> {
  const out = join(root, OUT)
  const at = (rel: string) => join(root, rel)
  const event = JSON.parse(readFileSync(eventPath, 'utf8')) as { issue: { body?: string; user: { login: string } } }
  const body = event.issue.body ?? ''
  const login = event.issue.user.login
  const day = dayUtc(now)
  const indexFile = readJson<{ items: Item[] }>(at('index.json'), { items: [] })
  const removed = readJson<{ removed: { sha256: string }[] }>(at('removed.json'), { removed: [] })
  let ledger: Ledger = freshLedger(readJson<Ledger>(at('state/limits.json'), emptyLedger()), day)
  // Every attempt counts, before any download, so a bad file can't be tried again and again for free.
  ledger = { ...ledger, total: ledger.total + 1, byPerson: { ...ledger.byPerson, [login]: (ledger.byPerson[login] ?? 0) + 1 } }
  writeJson(at('state/limits.json'), ledger)
  mkdirSync(out, { recursive: true })

  const parsed = parseForm(body)
  if (!parsed.ok) return outcome(out, 'refused', parsed.code)
  const form = parsed.form
  const formProblem = formTextProblem(form)
  if (formProblem) return outcome(out, 'refused', formProblem)
  const created = await accountCreated(login, fetchFn)
  if (!created) return outcome(out, 'later')
  const limit = submissionLimit(ledger, login, created, now, config)
  if (limit) return outcome(out, limit === 'paused' ? 'later' : 'refused', limit)
  const url = attachmentUrl(form.file)
  if (!url.ok) return outcome(out, 'refused', url.code)
  const got = await downloadAttachment(url.url, fetchFn)
  if (!got.ok) return outcome(out, 'refused', got.code)
  const share = readShare(got.data)
  if (!share.ok) return outcome(out, 'refused', share.code)
  const info = consoleByName(share.share.doc.console)
  if (!info || info.name.toLowerCase() !== form.console.toLowerCase()) return outcome(out, 'refused', info ? 'form' : 'console')
  const problem = saveProblem(share.share, info)
  if (problem) return outcome(out, 'refused', problem)
  const sha = share.share.sha256
  if (!HEX64.test(sha)) return outcome(out, 'later')
  if (indexFile.items.some((i) => i.sha256 === sha)) return outcome(out, 'already')
  if (removed.removed.some((r) => r.sha256 === sha)) return outcome(out, 'refused', 'removed')

  writeFileSync(join(out, 'share.zip'), got.data)
  writeJson(join(out, 'vt-request.json'), { sha256: sha, consent: form.consentVirusTotal, vtToday: ledger.vtDay === day ? ledger.vtToday : 0, day })
  writeJson(join(out, 'pending-item.json'), { item: itemFor(share.share, form, info, got.data.length) })
  writeJson(join(out, 'vt.json'), { verdict: 'later', requests: 0 })
  writeJson(join(out, 'result.json'), { outcome: 'continue', close: false, label: '' })
  console.log('prepare: waiting for the malware check')
}

/* ---------- VirusTotal: hash first, upload only for an unknown file with consent ---------- */

const VT = 'https://www.virustotal.com/api/v3'

export async function virusTotal(root: string, config: Config, fetchFn: typeof fetch = fetch, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const out = join(root, OUT)
  const req = readJson<{ sha256: string; consent: boolean; vtToday: number; day: string }>(join(out, 'vt-request.json'), null as never)
  const key = process.env.VT_API_KEY ?? ''
  mkdirSync(out, { recursive: true })
  let requests = 0
  let lastAt = 0
  const spacing = Math.ceil(60_000 / config.vtPerMinute)
  const budgetLeft = () => req.vtToday + requests < config.vtPerDay

  // Every request goes through here, so the per-minute and per-day limits hold for every call.
  const call = async (url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown } | null> => {
    if (!budgetLeft()) return null
    const wait = lastAt + spacing - Date.now()
    if (wait > 0) await sleep(wait)
    lastAt = Date.now()
    requests++
    const res = await fetchFn(url, { ...init, headers: { 'x-apikey': key, ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(60_000) })
    const body = res.status === 200 ? await res.json().catch(() => null) : null
    return { status: res.status, body }
  }
  const done = (v: 'clean' | 'flagged' | 'later' | 'consent'): void => {
    writeJson(join(out, 'vt.json'), { verdict: v, requests })
  }

  if (!HEX64.test(req.sha256) || !key) return done('later')
  const known = await call(`${VT}/files/${req.sha256}`)
  if (!known) return done('later')
  if (known.status === 200) {
    const attrs = ((known.body as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes ?? {}) as Record<string, unknown>
    const stats = (attrs.last_analysis_stats ?? null) as Stats | null
    return done(verdict(stats, typeof attrs.last_analysis_date === 'number', config.minEngines))
  }
  if (known.status !== 404) return done('later')
  if (!req.consent) return done('consent')

  // Unknown file, consent given: upload the saved copy under a fixed name, then wait for the finished result.
  const form = new FormData()
  form.append('file', new Blob([readFileSync(join(out, 'share.zip'))]), 'share.zip')
  const up = await call(`${VT}/files`, { method: 'POST', body: form })
  const analysisId = (up?.body as { data?: { id?: unknown } } | null)?.data?.id
  if (up?.status !== 200 || typeof analysisId !== 'string' || !/^[A-Za-z0-9_=-]{1,200}$/.test(analysisId)) return done('later')
  for (let poll = 0; poll < config.vtMaxPolls; poll++) {
    const res = await call(`${VT}/analyses/${analysisId}`)
    if (!res) return done('later')
    const attrs = ((res.body as { data?: { attributes?: Record<string, unknown> } })?.data?.attributes ?? {}) as Record<string, unknown>
    if (res.status === 200 && attrs.status === 'completed') {
      return done(verdict((attrs.stats ?? null) as Stats | null, true, config.minEngines))
    }
    await sleep(config.vtPollSeconds * 1000)
  }
  done('later')
}

/* ---------- Finish: publish, or reply and wait ---------- */

export function finish(root: string, now: Date): void {
  const out = join(root, OUT)
  const at = (rel: string) => join(root, rel)
  const day = dayUtc(now)
  const result = readJson<{ outcome: string }>(join(out, 'result.json'), { outcome: 'later' })
  const vt = readJson<{ verdict: string; requests: number }>(join(out, 'vt.json'), { verdict: 'later', requests: 0 })
  let ledger = freshLedger(readJson<Ledger>(at('state/limits.json'), emptyLedger()), day)
  ledger = { ...ledger, vtDay: day, vtToday: ledger.vtToday + (vt.requests ?? 0) }
  writeJson(at('state/limits.json'), ledger)

  if (result.outcome !== 'continue') return
  if (vt.verdict === 'consent') return outcome(out, 'refused', 'consent')
  if (vt.verdict === 'flagged') return outcome(out, 'refused', 'flagged')
  if (vt.verdict !== 'clean') return outcome(out, 'later')

  const pending = readJson<{ item: Item }>(join(out, 'pending-item.json'), null as never)
  const bytes = readFileSync(join(out, 'share.zip'))
  if (sha256(bytes) !== pending.item.sha256 || !HEX64.test(pending.item.sha256)) return outcome(out, 'later')
  const index = readJson<{ format: number; items: Item[] }>(at('index.json'), { format: 1, items: [] })
  const next = finishPublish(index, pending.item)
  if (!next.ok) return outcome(out, 'already')
  writeFileSync(at(pending.item.path), bytes)
  writeJson(at('index.json'), next.index)
  outcome(out, 'published')
  console.log('finish: published', pending.item.id)
}

const mode = process.argv[2]
// Only runs when started as the script, so the tests can import the steps above. Paths are relative to the folder it is run from.
if (process.argv[1] && /check-share\.mjs$/.test(process.argv[1])) {
  const config = readJson<Config>('config.json', null as never)
  const now = new Date()
  if (mode === 'prepare') await prepare('.', process.env.GITHUB_EVENT_PATH ?? '', config, now)
  else if (mode === 'vt') await virusTotal('.', config)
  else if (mode === 'finish') finish('.', now)
  else throw new Error('Use prepare, vt or finish.')
}
