/**
 * Keeps a card's page on screen while a tool is open on it. The card list is polled every few seconds, and a card can
 * drop out of one poll (busy computer, a card being written) and come back: the page used to close on the first and
 * open again on the second, which threw away a tool's result. While a tool is open, its card is held: the page stays,
 * the card that comes back is not opened again, and a card that is taken out keeps its page. The hold ends when the
 * person leaves the tool.
 */

const holds = new Map<string, number>()

/** Holds a card. The returned function releases this hold (call it when the tool closes). */
export function holdCard(id: string): () => void {
  holds.set(id, (holds.get(id) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const left = (holds.get(id) ?? 1) - 1
    if (left > 0) holds.set(id, left)
    else holds.delete(id)
  }
}

export function isCardHeld(id: string): boolean {
  return holds.has(id)
}

/** True while any tool is open on any card. A new card does not open by itself then. */
export function anyCardHeld(): boolean {
  return holds.size > 0
}
