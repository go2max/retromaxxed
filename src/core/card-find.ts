/*
 * Finding and ordering remembered cards. Pure: the window imports it, so it must not import anything from node.
 */

/** What a card list can be searched by. Only words and dates: never a path. */
export interface FindableCard {
  name: string
  note: string | null
  kind: string
  /** Console folders on the card, such as "gba". */
  consoles: string[]
  /** ISO time of the last complete read, or null when never. */
  lastSeen: string | null
}

/**
 * Whether a card matches what the person typed. Case-insensitive; every word typed must match something (so "gba 2026-12"
 * finds the GBA cards seen in December 2026). Matches the name, the note, the kind, a console folder, or the day last seen
 * (YYYY-MM-DD, so "2026-12" or "12-28" both work). Empty text matches every card.
 */
export function cardMatches(card: FindableCard, text: string): boolean {
  const words = text.trim().toLowerCase().split(/\s+/).filter((w) => w.length > 0)
  if (words.length === 0) return true
  const seen = card.lastSeen ? card.lastSeen.slice(0, 10) : ''
  const haystack = [card.name, card.note ?? '', card.kind, seen, ...card.consoles].join('\n').toLowerCase()
  return words.every((w) => haystack.includes(w))
}

/** Sorts a copy of the list: by name (A to Z), or by last seen (newest first, never-seen last). Ties keep name order. */
export function sortCards<T extends { name: string; lastSeen: string | null }>(cards: T[], by: 'name' | 'lastSeen'): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name)
  if (by === 'name') return [...cards].sort(byName)
  return [...cards].sort((a, b) => {
    if (a.lastSeen === b.lastSeen) return byName(a, b)
    if (a.lastSeen === null) return 1
    if (b.lastSeen === null) return -1
    return a.lastSeen < b.lastSeen ? 1 : -1
  })
}
