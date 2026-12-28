import type { Drive, Partition } from '../../core/types'
import { formatSize } from './format'

/** One calm sentence, the same on every screen that shows it. Windows and Mac word the prompt differently. */
export const UNREADABLE_NOTE =
  'If Windows says "You need to format the disk", choose Cancel. If a Mac says "The disk you attached was not readable", choose Ignore. Formatting would erase the card. The message is normal: your computer just can\'t read one part of it.'

/** True when this computer can't open some part of the card, or can't see any part at all. Both mean "couldn't read", never "empty". */
export function hasUnreadablePart(partitions: Partition[]): boolean {
  return partitions.length === 0 || partitions.some((p) => !p.mountPath)
}

/**
 * A label for each listed card that tells cards with the same name apart: name and size. If two cards still share both,
 * the second and later get a number. Keyed by the computer's id, which is never shown.
 */
export function cardLabels(cards: Drive[]): Map<string, string> {
  const base = (d: Drive) => `${d.name} · ${formatSize(d.size)}`
  const totals = new Map<string, number>()
  for (const d of cards) totals.set(base(d), (totals.get(base(d)) ?? 0) + 1)
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  for (const d of cards) {
    const label = base(d)
    const n = (seen.get(label) ?? 0) + 1
    seen.set(label, n)
    out.set(d.id, (totals.get(label) ?? 0) > 1 ? `${label} (${n})` : label)
  }
  return out
}
