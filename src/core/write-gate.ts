/**
 * Decides whether a change to a card may go ahead, from the exFAT file-list check of each of its exFAT partitions.
 * Pure: no file or device access. The main process gathers the checks (see src/main/write-gate.ts).
 *
 * - Any partition with a "don't write" verdict blocks every change to the card, with the sentence below and an offer
 *   of a full backup.
 * - "Couldn't check" is shown but does not block: the check is not a reason to stop a change the person asked for.
 * - "Fine" and no exFAT partition at all do not block either.
 */
import type { ExfatCheck, Verdict } from './exfat-check'

export const BLOCK_SENTENCE = "Don't write to this card: back up first."
export const BLOCK_DETAIL = 'Your handheld may refuse to save on this card. Making a full backup is the first step.'
export const UNKNOWN_NOTE = "Couldn't check this card's file list. Changes go ahead without that check. A full backup can check it."

/** One exFAT partition's check, as kept for the card. `when` is the local time the check finished, as text. */
export interface PartitionCheck {
  /** Position in the card's partition list. */
  index: number
  label: string | null
  size: number | null
  verdict: Verdict
  headline: string
  lines: string[]
  when: string
  /** True when this process read the partition itself. False when the result came from a stored copy. */
  direct: boolean
}

const VERDICTS: readonly Verdict[] = ['fine', 'dont-write', 'could-not-check']

/** Checks a stored list read back from disk. Anything that doesn't have the right shape makes the whole list unusable. */
export function parsePartitionChecks(list: unknown[]): PartitionCheck[] | null {
  const out: PartitionCheck[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) return null
    const c = item as Record<string, unknown>
    const ok =
      typeof c.index === 'number' &&
      Number.isSafeInteger(c.index) &&
      c.index >= 0 &&
      (c.label === null || typeof c.label === 'string') &&
      (c.size === null || (typeof c.size === 'number' && Number.isFinite(c.size))) &&
      VERDICTS.includes(c.verdict as Verdict) &&
      typeof c.headline === 'string' &&
      Array.isArray(c.lines) &&
      c.lines.every((l) => typeof l === 'string') &&
      typeof c.when === 'string' &&
      typeof c.direct === 'boolean'
    if (!ok) return null
    out.push({
      index: c.index as number,
      label: c.label as string | null,
      size: c.size as number | null,
      verdict: c.verdict as Verdict,
      headline: c.headline as string,
      lines: c.lines as string[],
      when: c.when as string,
      direct: c.direct as boolean
    })
  }
  return out
}

export type WriteGate =
  | { ok: true; note: string | null }
  | { ok: false; sentence: string; detail: string; lines: string[]; offerBackup: true }

export function partitionCheckOf(index: number, label: string | null, size: number | null, result: ExfatCheck, when: string, direct: boolean): PartitionCheck {
  return { index, label, size, verdict: result.verdict, headline: result.headline, lines: result.lines, when, direct }
}

/** The gate for a card, from its partitions' checks. An empty list means the card has no exFAT partition. */
export function gateFor(checks: PartitionCheck[]): WriteGate {
  const blocked = checks.filter((c) => c.verdict === 'dont-write')
  if (blocked.length > 0) {
    const lines = blocked.flatMap((c) => c.lines)
    return { ok: false, sentence: BLOCK_SENTENCE, detail: BLOCK_DETAIL, lines, offerBackup: true }
  }
  if (checks.some((c) => c.verdict === 'could-not-check')) return { ok: true, note: UNKNOWN_NOTE }
  return { ok: true, note: null }
}

/** The same words everywhere a page says a card can't be written because of its file list. */
export const FORMAT_DAMAGED_TEXT = "This card's file list is damaged. Making it new repairs that and erases everything. Back up first."
export const WHAT_IS_THIS_TEXT =
  'Some space the card marks as free is in use by files or folders. New files could be written over them. A full backup copies the card\'s files to this computer and does not change the card.'

/** What a page shows about the card's file list. Null from the main process means the card isn't there. */
export interface FileListStatus {
  blocked: boolean
  sentence: string | null
  detail: string | null
  note: string | null
}

export function fileListStatusOf(gate: WriteGate): FileListStatus {
  return gate.ok
    ? { blocked: false, sentence: null, detail: null, note: gate.note }
    : { blocked: true, sentence: gate.sentence, detail: gate.detail, note: null }
}
