/**
 * The stock-card banner (issue #8). Says "This may be the card that came with your handheld" only when a signature
 * we have a source for matches this card. Nothing here guesses a brand or a maker.
 *
 * Pure functions only, apart from the tool file in src/main/tools/stock-card.ts that reads and writes the choices.
 * Cards are remembered by their size and their partition sizes (sorted). Never by drive id, reader name or label.
 */
import type { DtbFile, Drive } from './types'

export interface StockSignature {
  id: string
  /** Shown to the person. Plain words, no maker names. */
  reason: string
  /** Where this came from: the card it was checked on, or the issue it came from. Required; a signature without one is ignored. */
  source: string
  /** Matches when a readable start-up .dtb file has one of these SHA-256 hashes. */
  dtbSha256?: string[]
  /** Matches when the card's partition sizes, sorted, are exactly these. */
  partitionSizes?: number[]
}

/**
 * Signatures verified on real stock cards. Empty on purpose: the issue names no source for any fingerprint yet.
 * Add an entry only with a real source. The banner stays hidden until then.
 */
export const STOCK_SIGNATURES: StockSignature[] = []

export type StockChoice = 'mine' | 'not-mine' | 'dismissed'

export const STOCK_CHOICES: readonly StockChoice[] = ['mine', 'not-mine', 'dismissed']

/** Keeps the choices file small. The oldest choice goes first. */
export const MAX_REMEMBERED = 200

/**
 * A key for this card from its size and its partition sizes. Null when any size is unknown, since then the card
 * can't be told apart reliably, and the banner shows nothing.
 */
export function cardKey(drive: Drive): string | null {
  if (drive.size === null || drive.partitions.length === 0) return null
  const sizes = drive.partitions.map((p) => p.size)
  if (sizes.some((s) => s === null)) return null
  const sorted = (sizes as number[]).slice().sort((a, b) => a - b)
  return `total:${drive.size}|parts:${sorted.join(',')}`
}

/**
 * The reasons this card matches a signature. Empty when none match, or when the matching can't be done.
 * `dtbs` is null when the start-up partition couldn't be read. A signature that needs a file can't match then.
 */
export function stockReasons(drive: Drive, dtbs: DtbFile[] | null, table: StockSignature[] = STOCK_SIGNATURES): string[] {
  const sizes = drive.partitions.map((p) => p.size)
  const reasons: string[] = []
  for (const sig of table) {
    if (!sig.source || !sig.reason) continue
    const needs = (sig.dtbSha256?.length ?? 0) > 0 || (sig.partitionSizes?.length ?? 0) > 0
    if (!needs) continue
    let holds = true
    if (sig.dtbSha256?.length) {
      const hashes = dtbs ? dtbs.filter((d) => d.readable && d.sha256).map((d) => d.sha256) : []
      holds = holds && hashes.some((h) => sig.dtbSha256!.includes(h))
    }
    if (sig.partitionSizes?.length) {
      const known = sizes.every((s): s is number => s !== null)
      const sorted = known ? (sizes as number[]).slice().sort((a, b) => a - b) : []
      const wanted = sig.partitionSizes.slice().sort((a, b) => a - b)
      holds = holds && known && sorted.length === wanted.length && sorted.every((s, i) => s === wanted[i])
    }
    if (holds) reasons.push(sig.reason)
  }
  return reasons
}

/** Reads the saved choices. Anything that isn't a valid choice is dropped, so a damaged file gives no choices. */
export function readChoices(text: string): Record<string, StockChoice> {
  try {
    const data: unknown = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    const out: Record<string, StockChoice> = {}
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (typeof value === 'string' && (STOCK_CHOICES as readonly string[]).includes(value)) out[key] = value as StockChoice
    }
    return out
  } catch {
    return {}
  }
}

/** Returns a copy with this card's choice set. The oldest choices are dropped past MAX_REMEMBERED. */
export function withChoice(store: Record<string, StockChoice>, key: string, choice: StockChoice): Record<string, StockChoice> {
  const next: Record<string, StockChoice> = { ...store }
  delete next[key]
  next[key] = choice
  const keys = Object.keys(next)
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_REMEMBERED))) delete next[old]
  return next
}

export function isStockChoice(value: unknown): value is StockChoice {
  return typeof value === 'string' && (STOCK_CHOICES as readonly string[]).includes(value)
}
