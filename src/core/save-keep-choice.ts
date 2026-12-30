import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * Per-card settings for keeping a copy of a card's saves on this computer. Copying is ON by default for every
 * card that can be told apart. This file only records the exceptions and what the person has seen:
 * - off: the person turned copying off for this card (it can be turned on again in the Saves tab);
 * - told: the one calm line on the Overview has been shown for this card.
 * One small file in the app's data folder, never on the card. A card is named only by its fingerprint.
 * A damaged file is moved aside with a dated name, never deleted.
 */

const FORMAT = 2
const FINGERPRINT = /^[0-9a-f]{12}$/

export interface CardKeepRecord {
  off: boolean
  told: boolean
  /** ISO 8601 time of the last copy run for this card, when one has finished. */
  lastAt?: string
  /** How many new saves that last run kept. */
  lastAdded?: number
}

export type KeepRecords = Map<string, CardKeepRecord>

export function parseRecords(text: string | null): KeepRecords | null {
  if (text === null) return new Map()
  try {
    const raw = JSON.parse(text) as { format?: unknown; cards?: unknown }
    if (raw.format !== FORMAT || typeof raw.cards !== 'object' || raw.cards === null || Array.isArray(raw.cards)) return null
    const out: KeepRecords = new Map()
    for (const [fp, value] of Object.entries(raw.cards as Record<string, unknown>)) {
      if (!FINGERPRINT.test(fp) || typeof value !== 'object' || value === null) return null
      const v = value as Record<string, unknown>
      if (typeof v.off !== 'boolean' || typeof v.told !== 'boolean') return null
      const record: CardKeepRecord = { off: v.off, told: v.told }
      if (typeof v.lastAt === 'string' && !Number.isNaN(Date.parse(v.lastAt))) record.lastAt = v.lastAt
      if (typeof v.lastAdded === 'number' && Number.isSafeInteger(v.lastAdded) && v.lastAdded >= 0) record.lastAdded = v.lastAdded
      out.set(fp, record)
    }
    return out
  } catch {
    return null
  }
}

export function serialiseRecords(records: KeepRecords): string {
  const cards: Record<string, CardKeepRecord> = {}
  for (const fp of [...records.keys()].sort()) cards[fp] = records.get(fp) as CardKeepRecord
  return `${JSON.stringify({ format: FORMAT, cards }, null, 2)}\n`
}

/** A file written by a newer version of the app. An older app must never move it aside or write over it. */
function isNewer(text: string | null): boolean {
  if (text === null) return false
  try {
    const raw = JSON.parse(text) as { format?: unknown }
    return typeof raw.format === 'number' && raw.format > FORMAT
  } catch {
    return false
  }
}

export const UNREADABLE_TEXT = 'The keep-a-copy choices could not be read, so they were not changed.'

/** The file's text. Null only when there is no file. Any other read error (locked, busy, I/O) is never "no file". */
async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(UNREADABLE_TEXT)
  }
}

/** Reads the records. Missing means none. A damaged file is set aside and counts as none. Throws when the file can't be read at all. */
export async function readRecords(file: string): Promise<KeepRecords> {
  const text = await readText(file)
  const parsed = parseRecords(text)
  if (parsed !== null) return parsed
  if (isNewer(text)) return new Map()
  await rename(file, `${file}.damaged-${Date.now()}`).catch(() => undefined)
  return new Map()
}

/** True when the file on disk was written by a newer version of the app. Throws when it can't be read. */
export async function isNewerFile(file: string): Promise<boolean> {
  return isNewer(await readText(file))
}

/** Writes the whole file to a temporary name, reads it back, then renames it over the old one. */
async function writeRecords(file: string, records: KeepRecords): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  const body = serialiseRecords(records)
  await writeFile(temp, body, 'utf8')
  const back = await readFile(temp, 'utf8')
  if (back !== body) throw new Error('The saved choice could not be read back')
  await rename(temp, file)
}

function current(records: KeepRecords, fingerprint: string): CardKeepRecord {
  return records.get(fingerprint) ?? { off: false, told: false }
}

/** One change at a time: a copy run that ends while the person turns copying off must not write the old choice back. */
let queue: Promise<unknown> = Promise.resolve()
function change(file: string, edit: (records: KeepRecords) => void): Promise<void> {
  const next = queue.then(async () => {
    if (isNewer(await readText(file))) {
      throw new Error('The keep-a-copy choices were saved by a newer version of the app, so they were not changed.')
    }
    const records = await readRecords(file)
    edit(records)
    await writeRecords(file, records)
  })
  queue = next.catch(() => undefined)
  return next
}

/** Turns copying on or off for one card. Keeps the rest of its record. */
export async function setCopyOff(file: string, fingerprint: string, off: boolean): Promise<void> {
  if (!FINGERPRINT.test(fingerprint)) throw new Error('Unknown card')
  await change(file, (records) => {
    records.set(fingerprint, { ...current(records, fingerprint), off })
  })
}

/** Marks that the one calm line for this card has been shown. */
export async function markTold(file: string, fingerprint: string): Promise<void> {
  if (!FINGERPRINT.test(fingerprint)) return
  await change(file, (records) => {
    records.set(fingerprint, { ...current(records, fingerprint), told: true })
  })
}

/** Records when a copy run for a card last finished, and how many saves it kept. */
export async function recordKeepRun(file: string, fingerprint: string, at: string, added: number): Promise<void> {
  if (!FINGERPRINT.test(fingerprint)) return
  await change(file, (records) => {
    records.set(fingerprint, { ...current(records, fingerprint), lastAt: at, lastAdded: added })
  })
}
