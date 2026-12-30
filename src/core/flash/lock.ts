/**
 * The card write lock, held by the app's main process.
 *
 * Alone (no card id): one holder, and it blocks every other card action (the old rule, unchanged).
 * With a card id: refused when the same card or an app-wide lock is held. Two different cards may be held together
 * ONLY inside a pair: the pair gives its work a permit that names exactly its two card ids (runAsPair). Anything else
 * still sees "a card is being written": isFlashRunning() is true and assertNoFlash() throws while any lock is held.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export class FlashBusyError extends Error {
  constructor() {
    super('A card is being written. Wait for it to finish before doing anything else with cards.')
    this.name = 'FlashBusyError'
  }
}

/** Only src/main/new-cards-pair.ts makes these. A permit is valid only when this module issued it. */
export interface PairPermit {
  readonly ids: readonly [string, string]
}

const issued = new WeakSet<PairPermit>()
const pairScope = new AsyncLocalStorage<PairPermit>()

/** The pair's permit for two different card ids. Used by new-cards-pair.ts only. */
export function issuePairPermit(a: string, b: string): PairPermit {
  if (!a || !b || a === b) throw new Error('A pair needs two different card ids.')
  const permit: PairPermit = Object.freeze({ ids: Object.freeze([a, b]) as unknown as readonly [string, string] })
  issued.add(permit)
  return permit
}

/** Runs fn inside the pair's permit: lock requests made by fn (and what it awaits) may use the pair's two cards. */
export function runAsPair<T>(permit: PairPermit, fn: () => Promise<T>): Promise<T> {
  if (!issued.has(permit)) throw new Error('Not a pair permit.')
  return pairScope.run(permit, fn)
}

interface Hold {
  /** null: alone, blocks everything. */
  readonly cardId: string | null
}

const holds = new Set<Hold>()

/** Returns a release function, or null when the lock is refused. Without an id: the old rule (alone). */
export function tryAcquireFlashLock(cardId?: string): (() => void) | null {
  if (cardId === undefined) {
    if (holds.size > 0) return null
  } else if (holds.size > 0) {
    const permit = pairScope.getStore()
    if (!permit || !issued.has(permit) || !permit.ids.includes(cardId)) return null
    for (const h of holds) {
      // Refused: an app-wide hold, the same card, or a card outside the pair.
      if (h.cardId === null || h.cardId === cardId || !permit.ids.includes(h.cardId)) return null
    }
  }
  const hold: Hold = { cardId: cardId ?? null }
  holds.add(hold)
  let released = false
  return () => {
    if (!released) {
      released = true
      holds.delete(hold)
    }
  }
}

export function isFlashRunning(): boolean {
  return holds.size > 0
}

/** Call before any other card action (eject, backup, move, copy). Throws while any write is running. */
export function assertNoFlash(): void {
  if (holds.size > 0) throw new FlashBusyError()
}
