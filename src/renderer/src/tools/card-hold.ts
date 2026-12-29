import { isDifferentCard } from '../../../core/different-card'
import type { Drive } from '../../../core/types'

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

/** What a poll of the card list means for the open page. */
export type PollChoice = 'keep' | 'close' | { open: string }

/**
 * Decides after each poll. `lastSeen` is each card as it was last listed; `openId` the card whose page is open.
 * With one reader every card can have the same id, so a card that comes back is compared: another card in the same
 * place always closes the old page, also when a tool holds it, so nothing planned for one card is done to another.
 */
export function afterPoll(input: { openId: string | null; found: Drive[]; lastSeen: Map<string, Drive>; newId: string | null; mayOpen: boolean }): PollChoice {
  const { openId, found, lastSeen, newId, mayOpen } = input
  const now = openId === null ? undefined : found.find((c) => c.id === openId)
  const before = openId === null ? undefined : lastSeen.get(openId)
  if (openId !== null && now && before && isDifferentCard(before, now)) return mayOpen ? { open: openId } : 'close'
  if (newId !== null && mayOpen && !anyCardHeld()) return { open: newId }
  if (openId !== null && !now && !isCardHeld(openId)) return 'close'
  return 'keep'
}

/**
 * The pages kept after the shown card changes. A page is kept while a tool is open on its card or a job runs there
 * (`busy`). Every other page goes, as it always did. At most `max` pages: the oldest one without a running job goes
 * first. `prev` is oldest first; the shown page (if any) is last.
 */
export function pagesToKeep(input: {
  prev: string[]
  shown: string | null
  busy: (id: string) => boolean
  running: (id: string) => boolean
  max: number
}): string[] {
  const { prev, shown, busy, running, max } = input
  const others = prev.filter((id) => id !== shown && busy(id))
  while (others.length + (shown === null ? 0 : 1) > max) {
    const i = others.findIndex((id) => !running(id))
    if (i < 0) break
    others.splice(i, 1)
  }
  return shown === null ? others : [...others, shown]
}
