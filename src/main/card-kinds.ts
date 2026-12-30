import { app } from 'electron'
import { readFile, rename, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isKindChoice,
  parseCorrections,
  serialiseCorrections,
  type KindCorrections
} from '../core/card-kind'
import { fingerprintOf } from '../core/save-vault'
import type { CardReport, Drive } from '../core/types'

/** The person's kind choices, one per card, kept in the app's own data folder. Never on a card. */
const FILE = 'card-kinds.json'

function corrections(): string {
  return join(app.getPath('userData'), FILE)
}

/** Reads the saved choices. A missing or damaged file means no choices. Never throws. */
export async function loadCorrections(): Promise<KindCorrections> {
  return (await loadCorrectionsChecked()).choices
}

/** The saved choices, and whether the file could not be read at all (locked, busy, I/O). Unreadable is not "no choices". */
export async function loadCorrectionsChecked(): Promise<{ choices: KindCorrections; unreadable: boolean }> {
  try {
    return { choices: parseCorrections(await readFile(corrections(), 'utf8')), unreadable: false }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { choices: parseCorrections(null), unreadable: false }
    return { choices: parseCorrections(null), unreadable: true }
  }
}

export const KIND_UNREADABLE_NOTE = "The kind you chose for this card couldn't be read right now, so the kind shown is the one found on the card. Try again in a moment."

/** Adds the plain note when the saved kind could not be read, so the page never shows the found kind as the chosen one silently. */
export function withKindNote(report: CardReport, unreadable: boolean): CardReport {
  return unreadable ? { ...report, notes: [...report.notes, KIND_UNREADABLE_NOTE] } : report
}

/**
 * Saves one card's kind. A damaged or unknown old file is moved aside with a dated name, never deleted.
 * The new file is written to a temporary name, read back, then renamed over the old one.
 */
export async function saveCorrection(fingerprint: string, kind: unknown): Promise<void> {
  if (!isKindChoice(kind)) throw new Error('Unknown kind')
  const path = corrections()
  // Only a missing file counts as none. Any other read error stops the save: the old choices are never written over.
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw new Error("The card kinds couldn't be read, so nothing was changed. Try again in a moment.")
  })
  if (text !== null && !isUsable(text)) await rename(path, `${path}.damaged-${Date.now()}`)
  const current = parseCorrections(text !== null && isUsable(text) ? text : null)
  current[fingerprint] = kind
  await mkdir(app.getPath('userData'), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  const body = serialiseCorrections(current)
  await writeFile(temp, body, 'utf8')
  const back = await readFile(temp, 'utf8')
  if (back !== body) throw new Error('The saved choice could not be read back')
  await rename(temp, path)
}

/** A file this app wrote: valid JSON in the format it uses. Anything else counts as damaged. */
function isUsable(text: string): boolean {
  try {
    const raw = JSON.parse(text) as { format?: unknown; cards?: unknown }
    return raw.format === 1 && typeof raw.cards === 'object' && raw.cards !== null
  } catch {
    return false
  }
}

/** The report with the person's kind applied. The scanned kind is kept as detectedLayout when they differ. */
export function withKindApplied(report: CardReport, drive: Drive, saved: KindCorrections): CardReport {
  const fingerprint = fingerprintOf(drive)
  if (fingerprint === null || saved[fingerprint] === undefined) return report
  const chosen = saved[fingerprint]!
  if (chosen === report.layout) return report
  return { ...report, detectedLayout: report.layout, layout: chosen }
}
