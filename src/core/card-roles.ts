/**
 * Which card is the old one (with the system on it) and which is the new one (empty). Only from facts: whether a card
 * has a system, and whether it is empty. Electron-free, so the tests can load it.
 *
 * - Two facts that are known and clear: "roles". The answer still says the new card is erased only in its own step,
 *   after a Yes.
 * - Anything else is "ask", with the cards listed and the help "take one out and put it back". Two cards that look
 *   alike (same size, same contents) are never told apart by a guess.
 * - The card that is erased is never chosen here, not even when there is only one candidate.
 */
export interface RoleCard {
  id: string
  name: string
  size: number | null
  /** True when the scan found a system on the card, false when it found none, null when not read. */
  hasSystem: boolean | null
  /** True when the scan found no files on the card, false when it found some, null when not read. */
  empty: boolean | null
}

export type CardRoles =
  | { status: 'roles'; oldId: string; newId: string }
  | { status: 'ask'; help: string | null; ids: string[] }

export const TAKE_OUT_HELP = 'Take one card out, put it back, and look again. The card that comes back as the same one is the one you took out.'

export function cardRoles(cards: readonly RoleCard[]): CardRoles {
  const ids = cards.map((c) => c.id)
  const systems = cards.filter((c) => c.hasSystem === true)
  const empties = cards.filter((c) => c.empty === true)
  const known = cards.every((c) => c.hasSystem !== null && c.empty !== null)

  if (known && cards.length === 2 && systems.length === 1 && empties.length === 1 && systems[0]!.id !== empties[0]!.id) {
    return { status: 'roles', oldId: systems[0]!.id, newId: empties[0]!.id }
  }

  // Two cards that look alike: the same size and the same facts. Nothing tells them apart, so the help is shown.
  const alike = cards.length === 2 && cards[0]!.size !== null && cards[0]!.size === cards[1]!.size && cards[0]!.hasSystem === cards[1]!.hasSystem
  return { status: 'ask', help: alike ? TAKE_OUT_HELP : null, ids }
}

/**
 * Names the card keeps for itself: the system's and the computer's hidden or housekeeping entries. They don't make a card
 * "not empty". Anything else does.
 */
export function isSystemHidden(name: string): boolean {
  return name.startsWith('.') || /^(system volume information|\$recycle\.bin|lost\.dir|trashes)$/i.test(name)
}

/**
 * Whether a card is empty: every mounted partition was listed and holds nothing but the system's hidden entries.
 * A partition that can't be listed or isn't mounted is unknown (null), never "empty".
 */
export function emptyFact(listings: readonly (readonly string[] | null)[]): boolean | null {
  if (listings.length === 0 || listings.some((l) => l === null)) return null
  return listings.every((l) => l!.every(isSystemHidden))
}
