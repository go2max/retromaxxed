/**
 * "Old and new compared" (step 5 of the guided set-up): one sentence per card and one simple bar comparison.
 * Pure. The numbers are the ones the speed test already measured; a missing number gives no sentence and no bar.
 */
import { compareSpeeds, type SpeedResult } from './speed-results'

export interface CompareBar {
  /** Plain words for the bar's row: "Writes big files", "Reads big files". */
  label: string
  /** The old card's value and the new card's value, in MB per second (or files per second for small files). */
  oldValue: number
  newValue: number
  /** Width of each bar, 0 to 100, relative to the larger value. */
  oldWidth: number
  newWidth: number
  /** Shown as text next to each bar: numbers, never colour alone. */
  oldText: string
  newText: string
}

export interface CompareView {
  /** One sentence per card, in plain words. */
  cardSentences: string[]
  /** The bars for write and read speed. Small files are a sentence only. */
  bars: CompareBar[]
  /** The sentence comparing the two cards, from speed-results. */
  sentences: string[]
}

const UNIT = { bigWriteMBps: 'MB/s', bigReadMBps: 'MB/s' } as const

function cardSentence(name: string, r: SpeedResult): string {
  const parts: string[] = [`writes big files at ${r.bigWriteMBps.toFixed(1)} MB/s`]
  if (r.bigReadMBps !== null) parts.push(`reads them at ${r.bigReadMBps.toFixed(1)} MB/s`)
  if (r.smallPerSecond !== null) parts.push(`handles ${Math.round(r.smallPerSecond)} small files a second`)
  return `${name}: ${parts.join(', ')}.`
}

function bar(label: string, oldValue: number, newValue: number, unit: string): CompareBar {
  const top = Math.max(oldValue, newValue, Number.EPSILON)
  return {
    label,
    oldValue,
    newValue,
    oldWidth: Math.round((oldValue / top) * 100),
    newWidth: Math.round((newValue / top) * 100),
    oldText: `${oldValue.toFixed(1)} ${unit}`,
    newText: `${newValue.toFixed(1)} ${unit}`
  }
}

/** The comparison of the new card with the old one. Null when either card has no measured result. */
export function compareView(oldCard: SpeedResult | null, newCard: SpeedResult | null): CompareView | null {
  if (!oldCard || !newCard) return null
  const bars: CompareBar[] = [bar('Writes big files', oldCard.bigWriteMBps, newCard.bigWriteMBps, UNIT.bigWriteMBps)]
  if (oldCard.bigReadMBps !== null && newCard.bigReadMBps !== null) {
    bars.push(bar('Reads big files', oldCard.bigReadMBps, newCard.bigReadMBps, UNIT.bigReadMBps))
  }
  const sentences = [compareSpeeds(newCard, oldCard, 'bigWrite', { current: 'The new card', reference: 'the old card' }).sentence, compareSpeeds(newCard, oldCard, 'bigRead', { current: 'The new card', reference: 'the old card' }).sentence, compareSpeeds(newCard, oldCard, 'small', { current: 'The new card', reference: 'the old card' }).sentence].filter((s): s is string => s !== null)
  return {
    cardSentences: [cardSentence('The old card', oldCard), cardSentence('The new card', newCard)],
    bars,
    sentences
  }
}
