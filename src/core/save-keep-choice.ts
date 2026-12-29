import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * The per-card choice for "Keep a copy of this card's saves on this computer each time you put it in".
 * One small file in the app's own data folder, never on the card. A card is named only by its fingerprint.
 * A damaged file is moved aside with a dated name, never deleted. "Not now" is not stored: it is asked again.
 */

const FORMAT = 1
const FINGERPRINT = /^[0-9a-f]{12}$/

export type CardKeepChoice = 'yes' | 'off'

export interface KeepCardRecord {
  choice: CardKeepChoice
  /** ISO 8601 time of the last copy run for this card, when one has finished. */
  lastAt?: string
  /** How many new saves that last run kept. */
  lastAdded?: number
}

export type KeepChoices = Map<string, KeepCardRecord>

export function parseChoices(text: string | null): KeepChoices | null {
  if (text === null) return new Map()
  try {
    const raw = JSON.parse(text) as { format?: unknown; cards?: unknown }
    if (raw.format !== FORMAT || typeof raw.cards !== 'object' || raw.cards === null || Array.isArray(raw.cards)) return null
    const out: KeepChoices = new Map()
    for (const [fp, value] of Object.entries(raw.cards as Record<string, unknown>)) {
      if (!FINGERPRINT.test(fp) || typeof value !== 'object' || value === null) return null
      const v = value as Record<string, unknown>
      if (v.choice !== 'yes' && v.choice !== 'off') return null
      const record: KeepCardRecord = { choice: v.choice }
      if (typeof v.lastAt === 'string' && !Number.isNaN(Date.parse(v.lastAt))) record.lastAt = v.lastAt
      if (typeof v.lastAdded === 'number' && Number.isSafeInteger(v.lastAdded) && v.lastAdded >= 0) record.lastAdded = v.lastAdded
      out.set(fp, record)
    }
    return out
  } catch {
    return null
  }
}

export function serialiseChoices(choices: KeepChoices): string {
  const cards: Record<string, KeepCardRecord> = {}
  for (const fp of [...choices.keys()].sort()) cards[fp] = choices.get(fp) as KeepCardRecord
  return `${JSON.stringify({ format: FORMAT, cards }, null, 2)}\n`
}

/** Reads the choices. Missing means none. A damaged file is set aside and counts as none. Never throws. */
export async function readChoices(file: string): Promise<KeepChoices> {
  const text = await readFile(file, 'utf8').catch(() => null)
  const parsed = parseChoices(text)
  if (parsed !== null) return parsed
  await rename(file, `${file}.damaged-${Date.now()}`).catch(() => undefined)
  return new Map()
}

/** Writes the whole file to a temporary name, reads it back, then renames it over the old one. */
async function writeChoices(file: string, choices: KeepChoices): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  const body = serialiseChoices(choices)
  await writeFile(temp, body, 'utf8')
  const back = await readFile(temp, 'utf8')
  if (back !== body) throw new Error('The saved choice could not be read back')
  await rename(temp, file)
}

/** Sets the choice for one card. Keeps its last-run record. */
export async function setKeepChoice(file: string, fingerprint: string, choice: CardKeepChoice): Promise<void> {
  if (!FINGERPRINT.test(fingerprint)) throw new Error('Unknown card')
  const choices = await readChoices(file)
  const previous = choices.get(fingerprint)
  choices.set(fingerprint, { ...(previous ?? {}), choice })
  await writeChoices(file, choices)
}

/** Records when a copy run for a card last finished, and how many saves it kept. Only for a card that has a choice. */
export async function recordKeepRun(file: string, fingerprint: string, at: string, added: number): Promise<void> {
  if (!FINGERPRINT.test(fingerprint)) return
  const choices = await readChoices(file)
  const previous = choices.get(fingerprint)
  if (!previous) return
  choices.set(fingerprint, { ...previous, lastAt: at, lastAdded: added })
  await writeChoices(file, choices)
}
