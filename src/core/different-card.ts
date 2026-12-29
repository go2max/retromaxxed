import type { Partition } from './types'

/**
 * True only when `card` can't be the card in `known`: its size in bytes differs, or its partitions have other sizes.
 * The drive id is not used: with one card reader every card gets the same id, and the same card can come back under
 * another. Names and formats are not used either, because a computer can take a moment to read them. Sizes come from
 * the card's own partition table. When the sizes can't tell the two apart, the answer is false, so the card is kept.
 */
export function isDifferentCard(
  known: { size: number | null; partitions: Partition[] },
  card: { size: number | null; partitions: Partition[] }
): boolean {
  if (known.size === null || card.size === null) return false
  if (known.size !== card.size) return true
  const sizes = (list: Partition[]) => list.map((p) => p.size).sort((a, b) => (a ?? 0) - (b ?? 0))
  const a = sizes(known.partitions)
  const b = sizes(card.partitions)
  // An empty or half-read list proves nothing.
  if (a.length === 0 || b.length === 0 || a.includes(null) || b.includes(null)) return false
  return a.length !== b.length || a.some((size, i) => size !== b[i])
}
