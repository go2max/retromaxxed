import { labelsFor } from '../../core/card-label'
import type { CardLayout, Drive, Partition } from '../../core/types'

/** One calm sentence, the same on every screen that shows it. Windows and Mac word the prompt differently. */
export const UNREADABLE_NOTE =
  'If Windows says "You need to format the disk", choose Cancel. If a Mac says "The disk you attached was not readable", choose Ignore. Formatting would erase the card. The message is normal: your computer just can\'t read one part of it.'

/** True when this computer can't open some part of the card, or can't see any part at all. Both mean "couldn't read", never "empty". */
export function hasUnreadablePart(partitions: Partition[]): boolean {
  return partitions.length === 0 || partitions.some((p) => !p.mountPath)
}

/** What the window knows about a listed card beyond its drive: the friendly name, what it holds, when it was remembered. */
export interface KnownCard {
  name?: string | null
  layout?: CardLayout | null
  since?: string | null
}

/**
 * The label for each listed card, keyed by the computer's id (never shown): the friendly name when the person chose one,
 * else a plain suggestion from the card's content ("Games card, 125 GB"). Cards that would read the same are told apart
 * by size, the day they were remembered, or a number (see core/card-label.ts).
 */
export function cardLabels(cards: Drive[], known: Map<string, KnownCard> = new Map()): Map<string, string> {
  return labelsFor(
    cards.map((d) => {
      const k = known.get(d.id)
      return { id: d.id, name: k?.name ?? null, layout: k?.layout ?? null, sizeBytes: d.size, since: k?.since ?? null }
    })
  )
}
