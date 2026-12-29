import { LATER_TEXT, REASONS, THANKS_TEXT, type Code } from './check'

/*
 * The submission status: one line per save, so anybody can look it up before sending a file.
 * Pure: no disk, no network. The truth is index.json (accepted), removed.json (removed) and the records kept in
 * state/queue.json (everything still open, and denied). status.json is built from those three and never edited
 * by hand, so it can always be rebuilt. Every change to a record goes through move().
 */

export const STATUS_FORMAT = 1
export const KINDS = ['save', 'fix', 'game'] as const
export type Kind = (typeof KINDS)[number]
export const STATUSES = ['waiting', 'checking', 'needs-person', 'accepted', 'denied', 'removed'] as const
export type Status = (typeof STATUSES)[number]

/** One save's status. `save` is the identity from saveIdentity. `issue` is the order key: the first issue that holds the place. */
export interface Rec {
  save: string
  kind: Kind
  status: Status
  issue?: number
  reason?: Code
  resend?: boolean
  day?: string
  item?: string
}

export type Step = { ok: true; rec: Rec } | { ok: false; why: string }

const HEX64 = /^[0-9a-f]{64}$/
const HEX16 = /^[0-9a-f]{16}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Reasons that lie in the save's own bytes. Only these block the same save for everybody. Anything else can come from
 * what one person wrote around it (a link in a note, a wrong console, an odd file name), and must never let that
 * person block a good save for others.
 */
const IN_THE_SAVE: ReadonlySet<Code> = new Set<Code>(['size', 'program', 'archive', 'flagged', 'removed'])

/** The only moves a record may make. accepted never goes back; removed is only ever reached from accepted. */
const MOVES: Record<Status, readonly Status[]> = {
  waiting: ['checking', 'needs-person', 'denied'],
  checking: ['waiting', 'needs-person', 'accepted', 'denied'],
  'needs-person': ['checking', 'accepted', 'denied'],
  accepted: ['removed'],
  denied: [],
  removed: []
}

export function canMove(from: Status, to: Status): boolean {
  return MOVES[from].includes(to)
}

export function canResend(reason: Code): boolean {
  return !IN_THE_SAVE.has(reason)
}

export function isOpen(status: Status): boolean {
  return status === 'waiting' || status === 'checking' || status === 'needs-person'
}

function fail(why: string): Step {
  return { ok: false, why }
}

/** A new save from a new issue. It starts as "being checked". */
export function start(save: string, kind: Kind, issue: number, day: string): Step {
  if (!HEX64.test(save)) return fail('bad identity')
  if (!(KINDS as readonly string[]).includes(kind)) return fail('bad kind')
  if (!Number.isSafeInteger(issue) || issue < 1) return fail('bad issue')
  if (!DAY.test(day)) return fail('bad day')
  return { ok: true, rec: { save, kind, status: 'checking', issue, day } }
}

/** The one way a record changes. Refuses any move the table does not allow, and any missing detail. */
export function move(rec: Rec, to: Status, change: { day: string; reason?: Code; item?: string }): Step {
  if (!canMove(rec.status, to)) return fail(`cannot go from ${rec.status} to ${to}`)
  if (!DAY.test(change.day)) return fail('bad day')
  const base = { save: rec.save, kind: rec.kind, status: to, issue: rec.issue, day: change.day }
  if (to === 'denied') {
    if (!change.reason) return fail('a denial needs a reason')
    return { ok: true, rec: { ...base, reason: change.reason, resend: canResend(change.reason) } }
  }
  if (to === 'accepted') {
    if (!change.item || !HEX16.test(change.item)) return fail('an accepted save needs its item id')
    return { ok: true, rec: { ...base, item: change.item } }
  }
  if (to === 'removed') return { ok: true, rec: { ...base, reason: 'removed', item: rec.item } }
  return { ok: true, rec: base }
}

/**
 * Who holds each save: removed.json first, then accepted items, then the records oldest issue first.
 * The first open issue keeps its place. A denial that can be sent again is replaced by a later record.
 */
export function holders(
  index: { items: { save: string; id: string; date: string }[] },
  removed: { removed: { save: string }[] },
  records: Rec[]
): Map<string, Rec> {
  const map = new Map<string, Rec>()
  for (const r of removed.removed) map.set(r.save, { save: r.save, kind: 'save', status: 'removed', reason: 'removed' })
  for (const i of index.items) {
    if (!map.has(i.save)) map.set(i.save, { save: i.save, kind: 'save', status: 'accepted', item: i.id, day: i.date })
  }
  const sorted = [...records].sort((a, b) => (a.issue ?? 0) - (b.issue ?? 0))
  for (const r of sorted) {
    const cur = map.get(r.save)
    if (!cur || (cur.status === 'denied' && cur.resend)) map.set(r.save, r)
  }
  return map
}

/**
 * Whether an issue may queue this save. Anything already holding it answers with its status instead, closed.
 * The same issue asking again (a retry) always keeps its own place.
 */
export function admit(map: Map<string, Rec>, save: string, issue: number): { held: false } | { held: true; holder: Rec } {
  const cur = map.get(save)
  if (!cur) return { held: false }
  if (cur.issue !== undefined && cur.issue === issue && cur.status !== 'accepted' && cur.status !== 'removed') return { held: false }
  if (cur.status === 'denied' && cur.resend) return { held: false }
  return { held: true, holder: cur }
}

/** Position in the queue (waiting and being checked), counted from order: 1 is first. Not stored anywhere. */
export function positions(map: Map<string, Rec>): Map<string, number> {
  const queue = [...map.values()]
    .filter((r) => r.status === 'waiting' || r.status === 'checking')
    .sort((a, b) => (a.issue ?? 0) - (b.issue ?? 0) || (a.save < b.save ? -1 : a.save > b.save ? 1 : 0))
  return new Map(queue.map((r, i) => [r.save, i + 1]))
}

/** The fixed sentences a person sees. Nothing they wrote is copied in. */
export function sentence(rec: Rec | undefined, position: number | undefined): string {
  if (!rec) return LATER_TEXT
  switch (rec.status) {
    case 'waiting': return `Somebody already sent this. It is number ${position ?? 1} in the queue.`
    case 'checking': return 'This is being checked right now.'
    case 'needs-person': return 'The robot was not sure. A maintainer will look.'
    case 'accepted': return THANKS_TEXT
    case 'denied': return REASONS[rec.reason ?? 'form'] + (rec.resend ? ' You can send this save again once that is put right.' : '')
    case 'removed': return REASONS.removed
  }
}

/** A line of status.json: public fields only, in a fixed order. */
export function publicLine(r: Rec): Rec {
  const out: Rec = { save: r.save, kind: r.kind, status: r.status }
  if (isOpen(r.status) && r.issue !== undefined) out.issue = r.issue
  if (r.status === 'denied') {
    out.reason = r.reason
    out.resend = r.resend
  }
  if (r.status === 'removed') out.reason = 'removed'
  if (r.day !== undefined) out.day = r.day
  if (r.status === 'accepted' && r.item !== undefined) out.item = r.item
  return out
}

export interface StatusFile {
  format: 1
  entries: Rec[]
}

export function buildStatus(
  index: { items: { save: string; id: string; date: string }[] },
  removed: { removed: { save: string }[] },
  records: Rec[]
): StatusFile {
  const entries = [...holders(index, removed, records).values()]
    .sort((a, b) => (a.save < b.save ? -1 : a.save > b.save ? 1 : 0))
    .map(publicLine)
  return { format: 1, entries }
}

/* ---------- Size: one line per save, and a split by first hex character over 5 MB ---------- */

export const SPLIT_LIMIT_BYTES = 5 * 1024 * 1024

function render(entries: Rec[]): string {
  const lines = entries.map((e) => '    ' + JSON.stringify(e))
  return `{\n  "format": 1,\n  "entries": [${lines.length ? '\n' + lines.join(',\n') + '\n  ' : ''}]\n}\n`
}

/** Returns the files to write, by path from the library's root. Over the limit, status.json points to status/<c>.json. */
export function serializeStatus(file: StatusFile): Map<string, string> {
  const one = render(file.entries)
  if (Buffer.byteLength(one) <= SPLIT_LIMIT_BYTES) return new Map([['status.json', one]])
  const groups = new Map<string, Rec[]>()
  for (const c of '0123456789abcdef') groups.set(c, [])
  for (const e of file.entries) groups.get(e.save[0] ?? '0')!.push(e)
  const files = new Map<string, string>()
  const names: Record<string, string> = {}
  for (const [c, list] of groups) {
    names[c] = `status/${c}.json`
    files.set(`status/${c}.json`, render(list))
  }
  files.set('status.json', JSON.stringify({ format: 1, split: 'first-hex', files: names }, null, 2) + '\n')
  return files
}
