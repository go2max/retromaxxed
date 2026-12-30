/**
 * Card health history: what the speed test, the card-errors check and the card-capacity test found, over time.
 *
 * One file per card on this computer, in the app's data folder. Nothing is written to the card. A card is found by
 * its fingerprint (fingerprintOf in save-vault.ts: card size and partition sizes). Two cards of the same model and
 * layout share a fingerprint, so when a card's name is not one this history has seen, the app asks; it never merges
 * two cards silently.
 *
 * Files are written the safe way: a temporary file, flushed to disk, then renamed over the old one. A file that
 * can't be read is never treated as empty: it is set aside under a dated name and a new history starts.
 *
 * This module never touches the card and never sends a path to the window. Pure logic plus a small store that
 * takes its folder as an argument, so tests can run it on a temporary folder.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises'
import { fingerprintOf } from './save-vault'
import type { Drive } from './types'

/** Most lines one card's history keeps, counting month summaries. */
export const LINE_CAP = 500
/** Detailed lines kept when the cap is passed. The rest are folded into monthly summaries. */
export const KEEP_DETAILED = 400
/** Monthly summary lines kept before the oldest two are joined. */
const MAX_MONTHS = 99
/** A slowdown needs this many write results before the middle value means anything. */
export const MIN_RESULTS_FOR_SLOW = 4
/** How many results in a row must be slow before the app warns. */
export const SLOW_RUN = 3
/** "More than a third below" the middle value: below two thirds of it. */
export const SLOW_SHARE = 2 / 3
/** A result this many times away from the middle value doesn't fit the card's history, so the app asks first. */
export const FIT_FACTOR = 3

/** What a job was. Each kind is written by the main process when the job ends (see recordJob in main/tools/card-health.ts). */
export type HealthKind = 'speed' | 'check' | 'capacity' | 'fill' | 'format' | 'setup' | 'problem'
export const HEALTH_KINDS: readonly HealthKind[] = ['speed', 'check', 'capacity', 'fill', 'format', 'setup', 'problem']

export interface HealthLine {
  /** Order the lines were recorded in. Always increases, even when the computer's clock goes backwards. */
  seq: number
  /** Local date the test finished, YYYY-MM-DD, as the computer reported it. */
  date: string
  kind: HealthKind | 'month'
  /** True for a read or verify error. Those warn at once. */
  error: boolean
  /** One plain sentence for the person. */
  summary: string
  /** The reader or bus name the computer gave, when it gave one. */
  reader: string | null
  writeMBps: number | null
  readMBps: number | null
  /** True when this line's date is earlier than the line before it. */
  clockBack: boolean
  /** How long the job took, in whole seconds, or null when it was not timed. Optional: older files don't have it. */
  seconds?: number | null
  /** Month summaries only: how many lines were folded in, and how many were errors. */
  count?: number
  errors?: number
  /** Month summaries only: middle write speed of the lines folded in, or null when there were none. */
  medianWriteMBps?: number | null
}

export interface CardFile {
  version: 1
  /** The fingerprint. Must match the name of the file. */
  key: string
  /** Which card with this fingerprint this is. Starts at 1. */
  slot: number
  /** Drive names this card has been seen under and the person accepted. */
  names: string[]
  /** A name the person chose. Null means none. */
  label: string | null
  lines: HealthLine[]
}

export type NewLine = Omit<HealthLine, 'seq' | 'clockBack'>

// ---- Reading and writing the file's text ----

export type ParseResult = { ok: true; file: CardFile } | { ok: false; reason: string }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isNullableNumber = (v: unknown): v is number | null => v === null || isNumber(v)
const isNullableString = (v: unknown): v is string | null => v === null || typeof v === 'string'
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function validLine(v: unknown): v is HealthLine {
  if (!isObject(v)) return false
  if (!isNumber(v.seq) || typeof v.date !== 'string' || !DATE_RE.test(v.date)) return false
  if (!(v.kind === 'month' || (HEALTH_KINDS as readonly string[]).includes(v.kind as string))) return false
  if (typeof v.error !== 'boolean' || typeof v.summary !== 'string' || typeof v.clockBack !== 'boolean') return false
  if (!isNullableString(v.reader) || !isNullableNumber(v.writeMBps) || !isNullableNumber(v.readMBps)) return false
  if (v.seconds !== undefined && !isNullableNumber(v.seconds)) return false
  if (v.count !== undefined && !isNumber(v.count)) return false
  if (v.errors !== undefined && !isNumber(v.errors)) return false
  if (v.medianWriteMBps !== undefined && !isNullableNumber(v.medianWriteMBps)) return false
  return true
}

/** Reads one history file's text. Any shape it doesn't expect is "damaged": the caller sets the file aside. */
export function parseCardFile(text: string): ParseResult {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not valid JSON' }
  }
  if (!isObject(data) || data.version !== 1) return { ok: false, reason: 'not a history file' }
  if (typeof data.key !== 'string' || !isNumber(data.slot) || !Number.isInteger(data.slot) || data.slot < 1) {
    return { ok: false, reason: 'missing card identity' }
  }
  if (!Array.isArray(data.names) || !data.names.every((n) => typeof n === 'string')) return { ok: false, reason: 'bad names' }
  if (!isNullableString(data.label)) return { ok: false, reason: 'bad label' }
  if (!Array.isArray(data.lines) || !data.lines.every(validLine)) return { ok: false, reason: 'bad line' }
  return { ok: true, file: data as unknown as CardFile }
}

export function serializeCardFile(file: CardFile): string {
  return `${JSON.stringify(file, null, 2)}\n`
}

// ---- Adding lines, the cap and the monthly summaries ----

export function newCardFile(key: string, slot: number, name: string | null): CardFile {
  return { version: 1, key, slot, names: name ? [name] : [], label: null, lines: [] }
}

const monthOf = (date: string) => date.slice(0, 7)

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const high = sorted[mid] as number
  return sorted.length % 2 ? high : ((sorted[mid - 1] as number) + high) / 2
}

/** Folds the oldest detailed lines into month summaries once the cap is passed. Keeps the order by seq. */
export function foldLines(lines: HealthLine[]): HealthLine[] {
  if (lines.length <= LINE_CAP) return lines
  const sorted = [...lines].sort((a, b) => a.seq - b.seq)
  const details = sorted.filter((l) => l.kind !== 'month')
  let months = sorted.filter((l) => l.kind === 'month')
  const old = details.slice(0, Math.max(0, details.length - KEEP_DETAILED))
  const keep = details.slice(old.length)

  const byMonth = new Map<string, HealthLine[]>()
  for (const line of old) {
    const key = monthOf(line.date)
    byMonth.set(key, [...(byMonth.get(key) ?? []), line])
  }
  for (const [month, group] of byMonth) {
    const writes = group.map((l) => l.writeMBps).filter((v): v is number => v !== null)
    months.push({
      seq: (group[0] as HealthLine).seq,
      date: `${month}-01`,
      kind: 'month',
      error: false,
      summary: `${group.length} results from ${month}${group.some((l) => l.error) ? ', with errors' : ''}`,
      reader: null,
      writeMBps: null,
      readMBps: null,
      clockBack: false,
      count: group.length,
      errors: group.filter((l) => l.error).length,
      medianWriteMBps: median(writes)
    })
  }
  months = months.sort((a, b) => a.seq - b.seq)
  while (months.length > MAX_MONTHS) {
    const first = months[0] as HealthLine
    const second = months[1] as HealthLine
    months.splice(0, 2, {
      ...first,
      summary: `Earlier results (${first.date.slice(0, 7)} to ${second.date.slice(0, 7)})`,
      count: (first.count ?? 0) + (second.count ?? 0),
      errors: (first.errors ?? 0) + (second.errors ?? 0),
      medianWriteMBps: null
    })
  }
  return [...months, ...keep].sort((a, b) => a.seq - b.seq)
}

/** Adds one line. Never drops a line except by folding it into a month summary. */
export function appendLine(file: CardFile, input: NewLine): CardFile {
  const detailed = file.lines.filter((l) => l.kind !== 'month')
  const seq = file.lines.reduce((max, l) => Math.max(max, l.seq), -1) + 1
  const last = detailed.reduce<HealthLine | null>((best, l) => (best === null || l.seq > best.seq ? l : best), null)
  const clockBack = last !== null && input.date < last.date
  const line: HealthLine = { ...input, seq, clockBack }
  return { ...file, lines: foldLines([...file.lines, line]) }
}

// ---- What the history says ----

export interface Warning {
  kind: 'error' | 'slow' | 'small'
  /** Plain sentence for the window. */
  text: string
}

/** How the summary of a card that holds less than it reports starts. The warning is found by it. */
const HOLDS_LESS = 'Real-size test: the card holds less than it reports'

/** The warning one result gives by itself, or null. Also used for a result that still waits for "which card is this?". */
export function warningForLine(line: Pick<HealthLine, 'date' | 'error' | 'summary'>): Warning | null {
  if (line.error) {
    return {
      kind: 'error',
      text: `A read or verify error was recorded on ${line.date}: ${line.summary} Copy your saves off this card now, while it still reads.`
    }
  }
  if (line.summary.startsWith(HOLDS_LESS)) {
    return {
      kind: 'small',
      text: `The real-size test on ${line.date} found that this card holds less than it reports. New files can overwrite or lose older ones, saves included. Copy your saves off it and stop using it.`
    }
  }
  return null
}

/** Warnings from the lines. A read or verify error warns at once. Slowdown needs SLOW_RUN results in a row. */
export function warningsFor(file: CardFile): Warning[] {
  const warnings: Warning[] = []
  const details = file.lines.filter((l) => l.kind !== 'month').sort((a, b) => a.seq - b.seq)
  const lastError = details.filter((l) => l.error).at(-1)
  // The latest real-size test decides: a card that holds less than it reports loses files once it fills up.
  const sizeTest = details.filter((l) => l.kind === 'capacity').at(-1)
  for (const line of new Set([lastError, sizeTest])) {
    const warning = line ? warningForLine(line) : null
    if (warning) warnings.push(warning)
  }
  const writes = details.filter((l) => l.kind === 'speed' && l.writeMBps !== null)
  const middle = median(writes.map((l) => l.writeMBps as number))
  if (writes.length >= MIN_RESULTS_FOR_SLOW && middle !== null) {
    const lastRun = writes.slice(-SLOW_RUN)
    if (lastRun.length === SLOW_RUN && lastRun.every((l) => (l.writeMBps as number) < middle * SLOW_SHARE)) {
      warnings.push({
        kind: 'slow',
        text: `The last ${SLOW_RUN} write speeds were more than a third below this card's usual ${middle.toFixed(1)} MB per second. Consider copying your saves off while you can.`
      })
    }
  }
  return warnings
}

/** The card's middle write speed, when there are enough results to say. */
export function middleWrite(file: CardFile): number | null {
  const writes = file.lines.filter((l) => l.kind === 'speed' && l.writeMBps !== null).map((l) => l.writeMBps as number)
  return writes.length >= MIN_RESULTS_FOR_SLOW ? median(writes) : null
}

/** True when a new write speed is so far from the card's middle that it may not be this card. */
export function doesNotFit(file: CardFile, writeMBps: number | null): boolean {
  const middle = middleWrite(file)
  if (middle === null || writeMBps === null) return false
  return writeMBps < middle / FIT_FACTOR || writeMBps > middle * FIT_FACTOR
}

// ---- Which card is this? ----

export interface CardChoice {
  slot: number
  label: string | null
  names: string[]
}

export type Identity =
  | { status: 'new'; slot: number }
  | { status: 'match'; slot: number }
  | { status: 'ask'; candidates: CardChoice[] }

/** Finds the card in this computer's files. Asks when the name is not one the history knows. Never merges silently. */
export function identify(name: string, files: CardFile[]): Identity {
  const drive = name.trim()
  if (files.length === 0) return { status: 'new', slot: 1 }
  const matches = files.filter((f) => drive !== '' && f.names.includes(drive))
  if (matches.length === 1) return { status: 'match', slot: (matches[0] as CardFile).slot }
  return { status: 'ask', candidates: files.map((f) => ({ slot: f.slot, label: f.label, names: f.names })) }
}

/** Applies the person's answer to "Is this the card you called ...?" Returns the slot the result goes to. */
export function applyAnswer(files: CardFile[], key: string, name: string, choice: { slot: number } | 'new'): { files: CardFile[]; slot: number } {
  if (choice === 'new') {
    const slot = files.reduce((max, f) => Math.max(max, f.slot), 0) + 1
    return { files: [...files, newCardFile(key, slot, name)], slot }
  }
  const target = files.find((f) => f.slot === choice.slot)
  if (!target) throw new Error('No card with that number.')
  if (target.names.includes(name)) return { files, slot: target.slot }
  return {
    files: files.map((f) => (f.slot === target.slot ? { ...f, names: [...f.names, name] } : f)),
    slot: target.slot
  }
}

// ---- The store: one folder, safe writes, set-aside damaged files ----

export class HealthWriteError extends Error {
  constructor(
    readonly why: 'full' | 'failed',
    message: string
  ) {
    super(message)
    this.name = 'HealthWriteError'
  }
}

export interface HealthStore {
  /** Names of the files in the folder. Empty when the folder doesn't exist yet. */
  list(): Promise<string[]>
  read(name: string): Promise<string>
  /** Writes through a temporary file: the old file stays whole unless the new one is complete. */
  write(name: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(name: string): Promise<void>
}

const FILE_RE = /^([0-9a-f]{12})-(\d+)\.json$/

export function fileNameFor(key: string, slot: number): string {
  return `${key}-${slot}.json`
}

export function pendingNameFor(key: string): string {
  return `${key}.pending.json`
}

/** The real store, in a folder the caller picks (the app's data folder). */
export function nodeHealthStore(folder: string): HealthStore {
  const path = (name: string) => `${folder}/${name}`
  return {
    async list() {
      try {
        return await readdir(folder)
      } catch (error) {
        if (codeOf(error) === 'ENOENT') return []
        throw error
      }
    },
    read: (name) => readFile(path(name), 'utf8'),
    async write(name, text) {
      const temp = path(`${name}.${randomBytes(4).toString('hex')}.tmp`)
      await mkdir(folder, { recursive: true })
      let handle: Awaited<ReturnType<typeof open>> | null = null
      try {
        handle = await open(temp, 'wx')
        await handle.writeFile(text, 'utf8')
        await handle.sync()
        await handle.close()
        handle = null
        await rename(temp, path(name))
      } catch (error) {
        if (handle) await handle.close().catch(() => undefined)
        await unlink(temp).catch(() => undefined)
        const code = codeOf(error)
        if (code === 'ENOSPC' || code === 'EDQUOT') {
          throw new HealthWriteError('full', 'The computer ran out of room, so the history was not saved. Nothing was lost; the last saved history is unchanged.')
        }
        throw new HealthWriteError('failed', "The history couldn't be saved. The last saved history is unchanged.")
      }
    },
    rename: (from, to) => rename(path(from), path(to)),
    async remove(name) {
      await unlink(path(name)).catch((error) => {
        if (codeOf(error) !== 'ENOENT') throw error
      })
    }
  }
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
}

/** A dated name for a file set aside. Never overwrites: a number is added when the name is taken. */
export async function setAsideName(store: HealthStore, name: string, date: string): Promise<string> {
  const existing = new Set(await store.list())
  const base = `${name}.damaged-${date}`
  if (!existing.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!existing.has(candidate)) return candidate
  }
}

// ---- Held results: questions waiting for an answer ----

/** Most results held at once across all questions. Errors are never dropped to make room for other results. */
export const HELD_CAP = 50

export interface Held {
  name: string
  /** 'name': the card's name is new. 'fit': the speed doesn't fit the card it matched. */
  reason: 'name' | 'fit'
  suggested: number | null
  candidates: CardChoice[]
  lines: NewLine[]
}

export interface Pending {
  version: 1
  key: string
  groups: Held[]
}

const isNewLine = (v: unknown): v is NewLine => {
  if (!isObject(v)) return false
  return (
    typeof v.date === 'string' &&
    DATE_RE.test(v.date) &&
    (HEALTH_KINDS as readonly string[]).includes(v.kind as string) &&
    typeof v.error === 'boolean' &&
    typeof v.summary === 'string' &&
    isNullableString(v.reader) &&
    isNullableNumber(v.writeMBps) &&
    isNullableNumber(v.readMBps)
  )
}

/** Reads the held file. Any unexpected shape is "damaged": the caller sets it aside. Never throws. */
export function parsePending(text: string, key: string): { ok: true; pending: Pending } | { ok: false; reason: string } {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not valid JSON' }
  }
  if (!isObject(data) || data.version !== 1 || data.key !== key || !Array.isArray(data.groups)) return { ok: false, reason: 'not a held-results file' }
  for (const g of data.groups) {
    if (!isObject(g) || typeof g.name !== 'string') return { ok: false, reason: 'bad question' }
    if (g.reason !== 'name' && g.reason !== 'fit') return { ok: false, reason: 'bad reason' }
    if (!isNullableNumber(g.suggested)) return { ok: false, reason: 'bad suggestion' }
    if (!Array.isArray(g.candidates) || !g.candidates.every((c) => isObject(c) && isNumber(c.slot) && isNullableString(c.label) && Array.isArray(c.names))) {
      return { ok: false, reason: 'bad candidates' }
    }
    if (!Array.isArray(g.lines) || !g.lines.every(isNewLine)) return { ok: false, reason: 'bad held result' }
  }
  return { ok: true, pending: data as unknown as Pending }
}

function heldCount(groups: Held[]): number {
  return groups.reduce((n, g) => n + g.lines.length, 0)
}

/** Adds a held result. When full, the oldest result that is not an error goes first. Returns false if nothing can go. */
function holdLine(groups: Held[], group: Held, line: NewLine): { groups: Held[]; ok: boolean } {
  const next = groups.map((g) => (g.name === group.name ? { ...g, lines: [...g.lines, line] } : g))
  if (!groups.some((g) => g.name === group.name)) next.push({ ...group, lines: [line] })
  let result = next
  let total = heldCount(result)
  while (total > HELD_CAP) {
    // Find the oldest non-error result across all questions.
    let victim: { g: number; l: number } | null = null
    result.forEach((g, gi) =>
      g.lines.forEach((l, li) => {
        if (!l.error && victim === null) victim = { g: gi, l: li }
      })
    )
    if (victim === null) return { groups, ok: false }
    const v = victim as { g: number; l: number }
    result = result.map((g, gi) => (gi === v.g ? { ...g, lines: g.lines.filter((_, li) => li !== v.l) } : g))
    total -= 1
  }
  return { groups: result.filter((g) => g.lines.length > 0), ok: true }
}

/** Loads and validates the held file. A damaged one is set aside under a dated name; its report says so. */
async function loadPending(store: HealthStore, key: string, today: string): Promise<{ pending: Pending | null; setAside: string[]; problem: string | null }> {
  const name = pendingNameFor(key)
  if (!(await store.list()).includes(name)) return { pending: null, setAside: [], problem: null }
  let text: string
  try {
    text = await store.read(name)
  } catch {
    return { pending: null, setAside: [], problem: "Results waiting for an answer couldn't be read. Nothing was changed. Check the computer's permissions, then open this again." }
  }
  const parsed = parsePending(text, key)
  if (parsed.ok) return { pending: parsed.pending, setAside: [], problem: null }
  const target = await setAsideName(store, name, today)
  await store.rename(name, target)
  return { pending: null, setAside: [target], problem: null }
}

// ---- Loading a card ----

export type LoadedCard =
  | { status: 'none'; files: []; setAside: string[]; pending: null; problem: null }
  | { status: 'ok'; files: CardFile[]; setAside: string[]; pending: Pending | null; problem: null }
  | { status: 'unreadable'; files: CardFile[]; setAside: string[]; pending: null; problem: string }

/**
 * Loads every history file and the held results for one fingerprint. A file that can't be parsed is set aside under a
 * dated name and reported; a file that can't be READ makes the status 'unreadable', never 'none'. Never throws on a
 * damaged file.
 */
export async function loadCard(store: HealthStore, key: string, today: string): Promise<LoadedCard> {
  const names = (await store.list()).filter((n) => {
    const m = FILE_RE.exec(n)
    return m !== null && m[1] === key
  })
  const files: CardFile[] = []
  const setAside: string[] = []
  let problem: string | null = null
  for (const name of names) {
    let text: string
    try {
      text = await store.read(name)
    } catch {
      problem = "A card's history couldn't be read. Nothing was changed. Check the computer's permissions, then open this again."
      continue
    }
    const parsed = parseCardFile(text)
    const m = FILE_RE.exec(name) as RegExpExecArray
    if (!parsed.ok || parsed.file.key !== key || parsed.file.slot !== Number(m[2])) {
      const target = await setAsideName(store, name, today)
      await store.rename(name, target)
      setAside.push(target)
      continue
    }
    files.push(parsed.file)
  }
  files.sort((a, b) => a.slot - b.slot)
  const held = await loadPending(store, key, today)
  if (held.setAside.length) setAside.push(...held.setAside)
  if (held.problem) problem = held.problem
  // A damaged history file is set aside, never read as empty: say so, or the screen would read "No results are kept".
  if (setAside.length > 0 && problem === null) {
    problem = "A card's history couldn't be read, so it was set aside under a dated name and a new history starts. Nothing else was changed."
  }
  if (problem) return { status: 'unreadable', files, setAside, pending: null, problem }
  if (files.length === 0) return { status: 'none', files: [], setAside, pending: null, problem: null }
  return { status: 'ok', files, setAside, pending: held.pending, problem: null }
}

export async function savePending(store: HealthStore, key: string, pending: Pending | null): Promise<void> {
  if (pending === null || pending.groups.length === 0) return void (await store.remove(pendingNameFor(key)))
  await store.write(pendingNameFor(key), `${JSON.stringify(pending, null, 2)}\n`)
}

/** The fingerprint for a drive, or null when the computer didn't report every size. Null means: keep nothing. */
export function keyFor(drive: Drive): string | null {
  return fingerprintOf(drive)
}

// ---- One change at a time per card ----

const queues = new Map<string, Promise<unknown>>()

/** Runs load-change-write for one card at a time. A second change waits for the first; a failure doesn't block the queue. */
export function serialFor<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(task)
  queues.set(
    key,
    next.catch(() => undefined)
  )
  return next
}

export interface AddOutcome {
  status: 'saved' | 'asked' | 'unknown' | 'failed'
  message: string
  slot?: number
}

/**
 * Records one finished test. Saves it when the card is known and the speed fits; otherwise holds it for a question.
 * Never throws: the test has already finished, so failures are reported.
 */
export function addResult(store: HealthStore, drive: Drive, line: NewLine, today: string = localToday()): Promise<AddOutcome> {
  const key = keyFor(drive)
  if (key === null) return Promise.resolve({ status: 'unknown', message: "This computer didn't report the card's sizes, so the result was not kept." })
  return serialFor(key, async () => {
    try {
      const name = drive.name.trim()
      const loaded = await loadCard(store, key, today)
      if (loaded.status === 'unreadable') return { status: 'failed' as const, message: loaded.problem }
      const pending = loaded.pending ?? { version: 1 as const, key, groups: [] }
      const heldGroup = pending.groups.find((g) => g.name === name)
      const id = identify(name, loaded.files)
      const matched = id.status === 'match' ? loaded.files.find((f) => f.slot === id.slot) : undefined
      const fits = matched === undefined || !doesNotFit(matched, line.writeMBps)
      if (!heldGroup && id.status === 'new') {
        await store.write(fileNameFor(key, id.slot), serializeCardFile(appendLine(newCardFile(key, id.slot, name), line)))
        return { status: 'saved' as const, message: 'Saved to this computer.', slot: id.slot }
      }
      if (!heldGroup && matched && fits) {
        await store.write(fileNameFor(key, matched.slot), serializeCardFile(appendLine(matched, line)))
        return { status: 'saved' as const, message: 'Saved to this computer.', slot: matched.slot }
      }
      // Hold it. Keep the question's choices current.
      const group: Held =
        heldGroup ??
        (id.status === 'ask'
          ? { name, reason: 'name', suggested: null, candidates: id.candidates, lines: [] }
          : id.status === 'match'
            ? { name, reason: 'fit', suggested: id.slot, candidates: loaded.files.map((f) => ({ slot: f.slot, label: f.label, names: f.names })), lines: [] }
            : { name, reason: 'name', suggested: null, candidates: [], lines: [] })
      const held = holdLine(pending.groups, group, line)
      if (!held.ok) return { status: 'failed' as const, message: `Too many results are waiting for an answer (${HELD_CAP} at most). Answer the question on screen first.` }
      await savePending(store, key, { ...pending, groups: held.groups })
      return { status: 'asked' as const, message: 'Is this the same card? The result is kept until you say.' }
    } catch (error) {
      return { status: 'failed' as const, message: error instanceof HealthWriteError ? error.message : "The result couldn't be kept. The test itself finished." }
    }
  })
}

function localToday(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Answers the first question: every held result with its name goes to one card, or to a new card. One answer covers
 * all of them. Writes the card first, then the held file; if the computer stops between the two, the results may
 * show twice, but none is lost.
 */
export function answerPending(store: HealthStore, drive: Drive, choice: { slot: number } | 'new', today: string): Promise<AddOutcome> {
  const key = keyFor(drive)
  if (key === null) return Promise.resolve({ status: 'unknown', message: "This computer didn't report the card's sizes." })
  return serialFor(key, async () => {
    try {
      const loaded = await loadCard(store, key, today)
      if (loaded.status === 'unreadable') return { status: 'failed' as const, message: loaded.problem }
      const pending = loaded.pending
      const group = pending?.groups[0]
      if (!pending || !group) return { status: 'failed' as const, message: 'There is no question waiting for an answer.' }
      if (choice !== 'new' && !loaded.files.some((f) => f.slot === choice.slot)) return { status: 'failed' as const, message: 'That card is not in this history.' }
      const applied = applyAnswer(loaded.files, key, group.name, choice)
      let target = applied.files.find((f) => f.slot === applied.slot) as CardFile
      for (const line of group.lines) target = appendLine(target, line)
      await store.write(fileNameFor(key, applied.slot), serializeCardFile(target))
      const rest = { ...pending, groups: pending.groups.slice(1) }
      await savePending(store, key, rest)
      return { status: 'saved' as const, message: 'Saved to this computer.', slot: applied.slot }
    } catch (error) {
      return { status: 'failed' as const, message: error instanceof HealthWriteError ? error.message : "The answer couldn't be saved." }
    }
  })
}

/**
 * "This is a different card": moves the card's latest result to a new card with the same name. Later results with that
 * name then go to the new card, because the name is now only on that card. The old card loses that name.
 */
export function splitLatest(store: HealthStore, drive: Drive, slot: number, today: string): Promise<AddOutcome> {
  const key = keyFor(drive)
  if (key === null) return Promise.resolve({ status: 'unknown', message: "This computer didn't report the card's sizes." })
  return serialFor(key, async () => {
    try {
      const loaded = await loadCard(store, key, today)
      if (loaded.status === 'unreadable') return { status: 'failed' as const, message: loaded.problem }
      const from = loaded.files.find((f) => f.slot === slot)
      const name = drive.name.trim()
      if (!from || !from.names.includes(name)) return { status: 'failed' as const, message: 'That card does not have this name.' }
      const detailed = from.lines.filter((l) => l.kind !== 'month')
      const latest = detailed.reduce<HealthLine | null>((best, l) => (best === null || l.seq > best.seq ? l : best), null)
      const newSlot = loaded.files.reduce((max, f) => Math.max(max, f.slot), 0) + 1
      const moved: NewLine = latest
        ? { date: latest.date, kind: latest.kind as HealthKind, error: latest.error, summary: latest.summary, reader: latest.reader, writeMBps: latest.writeMBps, readMBps: latest.readMBps }
        : { date: today, kind: 'speed', error: false, summary: 'Result moved to this card.', reader: null, writeMBps: null, readMBps: null }
      const fresh = appendLine(newCardFile(key, newSlot, name), moved)
      const remaining: CardFile = {
        ...from,
        names: from.names.filter((n) => n !== name),
        lines: latest ? from.lines.filter((l) => l !== latest) : from.lines
      }
      await store.write(fileNameFor(key, newSlot), serializeCardFile(fresh))
      try {
        await store.write(fileNameFor(key, from.slot), serializeCardFile(remaining))
      } catch (error) {
        await store.remove(fileNameFor(key, newSlot)).catch(() => undefined)
        throw error
      }
      return { status: 'saved' as const, message: `Moved to a new card (${newSlot}). Later results with this name go there.`, slot: newSlot }
    } catch (error) {
      return { status: 'failed' as const, message: error instanceof HealthWriteError ? error.message : "That couldn't be changed. Nothing was lost." }
    }
  })
}

/** The card's name the person gave. Empty names are refused: there is nothing to show. */
export function renameCard(store: HealthStore, key: string, slot: number, label: string, today: string): Promise<'done' | 'missing'> {
  return serialFor(key, async () => {
    const loaded = await loadCard(store, key, today)
    const file = loaded.files.find((f) => f.slot === slot)
    if (!file) return 'missing' as const
    await store.write(fileNameFor(key, slot), serializeCardFile({ ...file, label: label.trim() === '' ? null : label.trim() }))
    return 'done' as const
  })
}

/** Deletes one card's history file. Only that file; nothing else in the folder is touched. */
export function deleteCard(store: HealthStore, key: string, slot: number): Promise<boolean> {
  return serialFor(key, async () => {
    const name = fileNameFor(key, slot)
    if (!(await store.list()).includes(name)) return false
    await store.remove(name)
    return true
  })
}

// ---- The real-size test's outcomes ----

/** What a finished verify means for the history. Only read errors and damaged data are errors; a size fault is not. */
export function capacityOutcome(kind: 'pass' | 'cut-off' | 'wrap' | 'damaged' | 'read-errors'): { error: boolean; summary: string } {
  switch (kind) {
    case 'pass':
      return { error: false, summary: 'Real-size test: the card holds the size it reports.' }
    case 'cut-off':
      return { error: false, summary: `${HOLDS_LESS}.` }
    case 'wrap':
      return { error: false, summary: `${HOLDS_LESS} (data wrapped back to the start).` }
    case 'damaged':
      return { error: true, summary: 'Real-size test: data read back wrong. Read or verify error.' }
    case 'read-errors':
      return { error: true, summary: 'Real-size test: the card gave read errors.' }
  }
}

// ---- After a format: the same card with a new life? ----
//
// A format can change the card's sizes, and so its fingerprint. Then the card looks new, and its history would be lost
// from the screen. So a format that finished leaves a marker: "this history may go on under a new key". The app asks
// once, on the card's page, and only a yes moves the history. A no, or no question, leaves the old history where it was.
// A marker is matched only by the card's size, and the person still has to say yes. Nothing is guessed.

export interface CarryMarker {
  version: 1
  /** The fingerprint the card had before the format. */
  oldKey: string
  /** The card's size in bytes, which must match for the question to be asked. */
  sizeBytes: number
  /** Local date of the format, YYYY-MM-DD. */
  date: string
}

const CARRY_RE = /^carry-([0-9a-f]{12})\.json$/

export function carryNameFor(key: string): string {
  return `carry-${key}.json`
}

export function parseCarry(text: string): CarryMarker | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    if (!isObject(v) || v.version !== 1 || typeof v.oldKey !== 'string' || !/^[0-9a-f]{12}$/.test(v.oldKey)) return null
    if (!isNumber(v.sizeBytes) || !(v.sizeBytes > 0) || typeof v.date !== 'string' || !DATE_RE.test(v.date)) return null
    return { version: 1, oldKey: v.oldKey, sizeBytes: v.sizeBytes, date: v.date }
  } catch {
    return null
  }
}

/** Records that a finished format left this card's history behind under its old key. Only when there is one to carry. */
export async function markFormatted(store: HealthStore, drive: Drive, today: string): Promise<boolean> {
  const key = keyFor(drive)
  if (key === null || typeof drive.size !== 'number' || drive.size <= 0) return false
  const loaded = await loadCard(store, key, today)
  if (loaded.status !== 'ok') return false
  const marker: CarryMarker = { version: 1, oldKey: key, sizeBytes: drive.size, date: today }
  await store.write(carryNameFor(key), `${JSON.stringify(marker, null, 2)}\n`)
  return true
}

/**
 * The formats that may be this card: same size, different fingerprint, and their history still waiting. A marker for
 * this card's own key is dropped (the card did not change key). A marker that can't be read is left where it is.
 */
export async function carryCandidates(store: HealthStore, drive: Drive): Promise<CarryMarker[]> {
  const here = keyFor(drive)
  const out: CarryMarker[] = []
  for (const name of (await store.list()).filter((n) => CARRY_RE.test(n)).sort()) {
    let marker: CarryMarker | null = null
    try {
      marker = parseCarry(await store.read(name))
    } catch {
      continue
    }
    if (!marker) continue
    if (marker.oldKey === here) {
      await store.remove(name).catch(() => undefined)
      continue
    }
    if (marker.sizeBytes === drive.size) out.push(marker)
  }
  return out
}

/** The person said no, or the card was not this one: the marker goes, the old history stays where it was. */
export async function dropCarry(store: HealthStore, oldKey: string): Promise<void> {
  await store.remove(carryNameFor(oldKey))
}

/**
 * "Yes, the same card with a new life": moves every history file of the old key under the card's new key. The new files
 * are written first; the old ones are removed only after all of them are whole. Refuses when the new key already has a
 * history, so nothing is merged silently.
 */
export async function carryHistory(store: HealthStore, drive: Drive, oldKey: string, today: string): Promise<{ status: 'saved' | 'failed'; message: string }> {
  const newKey = keyFor(drive)
  if (newKey === null) return { status: 'failed', message: "This computer didn't report the card's sizes." }
  if (newKey === oldKey) return { status: 'failed', message: 'The card did not change, so there is nothing to carry.' }
  return serialFor(newKey, async () => {
    try {
      const oldLoaded = await loadCard(store, oldKey, today)
      if (oldLoaded.status !== 'ok') return { status: 'failed' as const, message: "The old history couldn't be read. Nothing was changed." }
      const newLoaded = await loadCard(store, newKey, today)
      if (newLoaded.status !== 'none') return { status: 'failed' as const, message: 'This card already has a history. Nothing was changed.' }
      const written: string[] = []
      try {
        for (const file of oldLoaded.files) {
          const name = fileNameFor(newKey, file.slot)
          await store.write(name, serializeCardFile({ ...file, key: newKey }))
          written.push(name)
        }
      } catch (error) {
        for (const name of written) await store.remove(name).catch(() => undefined)
        throw error
      }
      for (const file of oldLoaded.files) await store.remove(fileNameFor(oldKey, file.slot))
      await store.remove(carryNameFor(oldKey)).catch(() => undefined)
      return { status: 'saved' as const, message: 'The history goes on for this card.' }
    } catch (error) {
      return { status: 'failed' as const, message: error instanceof HealthWriteError ? error.message : "The history couldn't be moved. Nothing was lost." }
    }
  })
}
