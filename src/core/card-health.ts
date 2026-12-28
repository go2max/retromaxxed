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

export type HealthKind = 'speed' | 'check' | 'capacity'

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
  if (!(v.kind === 'speed' || v.kind === 'check' || v.kind === 'capacity' || v.kind === 'month')) return false
  if (typeof v.error !== 'boolean' || typeof v.summary !== 'string' || typeof v.clockBack !== 'boolean') return false
  if (!isNullableString(v.reader) || !isNullableNumber(v.writeMBps) || !isNullableNumber(v.readMBps)) return false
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
  kind: 'error' | 'slow'
  /** Plain sentence for the window. */
  text: string
}

/** Warnings from the lines. A read or verify error warns at once. Slowdown needs SLOW_RUN results in a row. */
export function warningsFor(file: CardFile): Warning[] {
  const warnings: Warning[] = []
  const details = file.lines.filter((l) => l.kind !== 'month').sort((a, b) => a.seq - b.seq)
  const errors = details.filter((l) => l.error)
  if (errors.length > 0) {
    const latest = errors[errors.length - 1] as HealthLine
    warnings.push({
      kind: 'error',
      text: `A read or verify error was recorded on ${latest.date}: ${latest.summary} Copy your saves off this card now, while it still reads.`
    })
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

export type LoadedCard =
  | { status: 'none'; files: []; setAside: string[]; pending: null }
  | { status: 'ok'; files: CardFile[]; setAside: string[]; pending: Pending | null }
  | { status: 'unreadable'; files: CardFile[]; setAside: string[]; pending: null; problem: string }

export interface Pending {
  name: string
  /** The slot the app suggests, or null for a new card. */
  suggested: number | null
  reason: 'name' | 'fit'
  candidates: CardChoice[]
  line: NewLine
}

/**
 * Loads every history file for one fingerprint. A file that can't be parsed is set aside under a dated name and
 * reported; a file that can't be READ at all makes the status 'unreadable', never 'none': nothing is guessed.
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
  const pending = await loadPending(store, key)
  if (problem) return { status: 'unreadable', files, setAside, pending: null, problem }
  if (files.length === 0) return { status: 'none', files: [], setAside, pending: null }
  return { status: 'ok', files, setAside, pending }
}

async function loadPending(store: HealthStore, key: string): Promise<Pending | null> {
  const name = pendingNameFor(key)
  if (!(await store.list()).includes(name)) return null
  try {
    const data = JSON.parse(await store.read(name)) as Pending
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

export async function savePending(store: HealthStore, key: string, pending: Pending | null): Promise<void> {
  if (pending === null) return void (await store.remove(pendingNameFor(key)))
  await store.write(pendingNameFor(key), `${JSON.stringify(pending, null, 2)}\n`)
}

/** The fingerprint for a drive, or null when the computer didn't report every size. Null means: keep nothing. */
export function keyFor(drive: Drive): string | null {
  return fingerprintOf(drive)
}

/** One result, in the card's file. Used by the tests and by the tools that finish a test. */
export interface AddOutcome {
  status: 'saved' | 'asked' | 'unknown' | 'failed'
  message: string
  slot?: number
}

/**
 * Records one finished test. Saves it when the card is known; asks first when the card's name is new or the write
 * speed doesn't fit the card's history. Never throws: the test has already finished, so failures are reported.
 */
export async function addResult(
  store: HealthStore,
  drive: Drive,
  line: NewLine,
  today: string = new Date().toISOString().slice(0, 10)
): Promise<AddOutcome> {
  try {
    const key = keyFor(drive)
    if (key === null) return { status: 'unknown', message: "This computer didn't report the card's sizes, so the result was not kept." }
    const name = drive.name.trim()
    const loaded = await loadCard(store, key, today)
    if (loaded.status === 'unreadable') return { status: 'failed', message: loaded.problem }
    const id = identify(name, loaded.files)
    if (id.status === 'ask' || (id.status === 'match' && loaded.files.length > 0 && doesNotFit(loaded.files.find((f) => f.slot === id.slot) as CardFile, line.writeMBps))) {
      const suggested = id.status === 'match' ? id.slot : null
      const pending: Pending = {
        name,
        suggested,
        reason: id.status === 'ask' ? 'name' : 'fit',
        candidates: id.status === 'ask' ? id.candidates : loaded.files.map((f) => ({ slot: f.slot, label: f.label, names: f.names })),
        line
      }
      await savePending(store, key, pending)
      return { status: 'asked', message: 'Is this the same card? The result is kept until you say.' }
    }
    const slot = id.slot
    const current = loaded.files.find((f) => f.slot === slot) ?? newCardFile(key, slot, name)
    await store.write(fileNameFor(key, slot), serializeCardFile(appendLine(current, line)))
    return { status: 'saved', message: 'Saved to this computer.', slot }
  } catch (error) {
    const message = error instanceof HealthWriteError ? error.message : "The result couldn't be kept. The test itself finished."
    return { status: 'failed', message }
  }
}

/** Answers the pending question: which card the result belongs to, or a new one. Saves the held result. */
export async function answerPending(store: HealthStore, drive: Drive, choice: { slot: number } | 'new', today: string): Promise<AddOutcome> {
  const key = keyFor(drive)
  if (key === null) return { status: 'unknown', message: "This computer didn't report the card's sizes." }
  const loaded = await loadCard(store, key, today)
  if (loaded.status === 'unreadable') return { status: 'failed', message: loaded.problem }
  const pending = loaded.pending
  if (!pending) return { status: 'failed', message: 'There is no question waiting for an answer.' }
  const name = pending.name
  if (choice !== 'new' && !loaded.files.some((f) => f.slot === choice.slot)) return { status: 'failed', message: 'That card is not in this history.' }
  try {
    const applied = applyAnswer(loaded.files, key, name, choice)
    const target = applied.files.find((f) => f.slot === applied.slot) as CardFile
    await store.write(fileNameFor(key, applied.slot), serializeCardFile(appendLine(target, pending.line)))
    await savePending(store, key, null)
    return { status: 'saved', message: 'Saved to this computer.', slot: applied.slot }
  } catch (error) {
    return { status: 'failed', message: error instanceof HealthWriteError ? error.message : "The answer couldn't be saved." }
  }
}

/** The card's name the person gave. Empty names are refused: there is nothing to show. */
export async function renameCard(store: HealthStore, key: string, slot: number, label: string, today: string): Promise<'done' | 'missing'> {
  const loaded = await loadCard(store, key, today)
  const file = loaded.files.find((f) => f.slot === slot)
  if (!file) return 'missing'
  await store.write(fileNameFor(key, slot), serializeCardFile({ ...file, label: label.trim() === '' ? null : label.trim() }))
  return 'done'
}

/** Deletes one card's history file. Only that file; nothing else in the folder is touched. */
export async function deleteCard(store: HealthStore, key: string, slot: number): Promise<boolean> {
  const name = fileNameFor(key, slot)
  if (!(await store.list()).includes(name)) return false
  await store.remove(name)
  return true
}
