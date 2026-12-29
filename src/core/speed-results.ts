/**
 * Keeps the results of card speed tests, and says in plain words how two results compare.
 *
 * A result is what card-speed.ts measured, with a label the person chose ("New 125 GB card"). The store is one JSON
 * file in the vault folder on the computer, written through a temporary file and then renamed. The reader is strict:
 * a file that is not exactly the shape we write gives "damaged", never a partly read list.
 *
 * The comparison is pure. A difference under 20 % is not mentioned at all ("about the same"), because two runs on the
 * same card differ by about that much. Numbers are rounded to what the test can tell apart.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const SPEED_RESULTS_FILE = 'speed-results.json'
export const SPEED_RESULTS_VERSION = 1
/** A change smaller than this (either way) is not worth a sentence. */
export const SAME_BELOW = 0.2
/** Longest label the person may choose. */
export const LABEL_MAX = 60
const MAX_RESULTS = 500
const MAX_BYTES = 512 * 1024

export interface SpeedResult {
  /** Random, unique per result. Made by the app, never typed by the person. */
  id: string
  /** What the person calls the card. Plain text, no control characters. */
  label: string
  /** Size of the card in bytes. */
  cardBytes: number
  /** When the test ran, as an ISO 8601 date and time. */
  date: string
  /** Big-file write speed, MB per second. Always present. */
  bigWriteMBps: number
  /** Big-file read speed, MB per second. Null when this computer cannot skip its cache, so the number would not be fair. */
  bigReadMBps: number | null
  /** Small files per second, or null when the small-file test did not run. */
  smallPerSecond: number | null
}

export type ParseOutcome = { ok: true; results: SpeedResult[] } | { ok: false; reason: 'damaged' | 'too-big' | 'too-many' }

/** A label is text a person can read: no control characters, not empty, not too long. Returns the cleaned label or null. */
export function cleanLabel(input: string): string | null {
  const label = input.trim()
  if (label.length === 0 || label.length > LABEL_MAX) return null
  for (let i = 0; i < label.length; i++) {
    const c = label.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return null
  }
  return label
}

const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0
const isDate = (x: unknown): x is string => typeof x === 'string' && !Number.isNaN(Date.parse(x)) && x.length <= 40

/** Checks one stored result. Anything missing or wrong makes the whole file "damaged", so nothing is half-read. */
function readOne(x: unknown): SpeedResult | null {
  if (typeof x !== 'object' || x === null) return null
  const r = x as Record<string, unknown>
  const keys = ['id', 'label', 'cardBytes', 'date', 'bigWriteMBps', 'bigReadMBps', 'smallPerSecond']
  if (Object.keys(r).some((k) => !keys.includes(k)) || keys.some((k) => !(k in r))) return null
  if (typeof r.id !== 'string' || !/^[a-f0-9]{16,64}$/.test(r.id)) return null
  if (typeof r.label !== 'string' || cleanLabel(r.label) !== r.label) return null
  if (!positive(r.cardBytes) || !Number.isInteger(r.cardBytes)) return null
  if (!isDate(r.date)) return null
  if (!positive(r.bigWriteMBps)) return null
  if (r.bigReadMBps !== null && !positive(r.bigReadMBps)) return null
  if (r.smallPerSecond !== null && !positive(r.smallPerSecond)) return null
  return {
    id: r.id,
    label: r.label,
    cardBytes: r.cardBytes,
    date: r.date,
    bigWriteMBps: r.bigWriteMBps,
    bigReadMBps: r.bigReadMBps as number | null,
    smallPerSecond: r.smallPerSecond as number | null
  }
}

/** Reads the whole file, or says it is damaged. Never returns part of a list. */
export function parseSpeedResults(text: string): ParseOutcome {
  if (text.length > MAX_BYTES) return { ok: false, reason: 'too-big' }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'damaged' }
  }
  if (typeof data !== 'object' || data === null) return { ok: false, reason: 'damaged' }
  const top = data as Record<string, unknown>
  if (top.version !== SPEED_RESULTS_VERSION || !Array.isArray(top.results)) return { ok: false, reason: 'damaged' }
  if (top.results.length > MAX_RESULTS) return { ok: false, reason: 'too-many' }
  const results: SpeedResult[] = []
  for (const item of top.results) {
    const one = readOne(item)
    if (!one) return { ok: false, reason: 'damaged' }
    results.push(one)
  }
  return { ok: true, results }
}

export function serializeSpeedResults(results: SpeedResult[]): string {
  return `${JSON.stringify({ version: SPEED_RESULTS_VERSION, results }, null, 2)}\n`
}

export interface SpeedResultStore {
  load(): Promise<ParseOutcome>
  /** Adds one result, keeping the existing ones. Returns the list as saved. */
  add(result: SpeedResult): Promise<SpeedResult[]>
}

/** The store in one folder. A missing file is an empty list; a damaged one is reported, and not overwritten by add(). */
export function speedResultStore(directory: string): SpeedResultStore {
  const file = join(directory, SPEED_RESULTS_FILE)
  return {
    async load() {
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, results: [] }
        throw error
      }
      return parseSpeedResults(text)
    },
    async add(result) {
      const loaded = await this.load()
      if (!loaded.ok) throw new Error(`The speed results file is ${loaded.reason === 'too-big' ? 'too big' : 'damaged'}, so nothing was added.`)
      const results = [...loaded.results, result]
      await mkdir(directory, { recursive: true })
      const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(temp, serializeSpeedResults(results), { flag: 'wx' })
      await rename(temp, file)
      return results
    }
  }
}

// ---- Comparing ----

export type Metric = 'bigWrite' | 'bigRead' | 'small'

export interface Comparison {
  metric: Metric
  /** Plain words for the person. Null when nothing can be said. */
  sentence: string | null
  /** Current divided by reference. Null when either side is missing. */
  ratio: number | null
}

const WORDS: Record<Metric, { verb: string }> = {
  bigWrite: { verb: 'writes big files' },
  bigRead: { verb: 'reads big files' },
  small: { verb: 'handles small files' }
}

/** "5 times", "1.5 times": whole numbers from 2 up, one decimal below 2. */
export function timesWords(factor: number): string {
  if (factor >= 2) return `${Math.round(factor)} times`
  return `${(Math.round(factor * 10) / 10).toFixed(1)} times`
}

function valueOf(r: SpeedResult, metric: Metric): number | null {
  if (metric === 'bigWrite') return r.bigWriteMBps
  if (metric === 'bigRead') return r.bigReadMBps
  return r.smallPerSecond
}

/**
 * Compares one measure of two results. `current` is the card being judged, `reference` the card it is compared with.
 * Plain words such as "The new card writes 5 times as fast as the old card." Under 20 % either way: "about the same".
 * A missing value on either side gives no sentence at all, never a guess.
 */
export function compareSpeeds(
  current: SpeedResult,
  reference: SpeedResult,
  metric: Metric,
  names: { current: string; reference: string } = { current: 'The new card', reference: 'the old card' }
): Comparison {
  const a = valueOf(current, metric)
  const b = valueOf(reference, metric)
  if (a === null || b === null) return { metric, sentence: null, ratio: null }
  const ratio = a / b
  const { verb } = WORDS[metric]
  if (Math.abs(ratio - 1) < SAME_BELOW) {
    return { metric, sentence: `${names.current} ${verb} about as fast as ${names.reference}.`, ratio }
  }
  if (ratio > 1) {
    return { metric, sentence: `${names.current} ${verb} ${timesWords(ratio)} as fast as ${names.reference}.`, ratio }
  }
  const percent = Math.round(ratio * 100)
  return { metric, sentence: `${names.current} ${verb} at ${percent}% of the speed of ${names.reference}.`, ratio }
}

/** All the comparisons that can be made between two results, in a fixed order. Missing measures are left out. */
export function compareAll(current: SpeedResult, reference: SpeedResult): Comparison[] {
  const metrics: Metric[] = ['bigWrite', 'bigRead', 'small']
  return metrics.map((m) => compareSpeeds(current, reference, m)).filter((c) => c.sentence !== null)
}
