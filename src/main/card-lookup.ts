/**
 * One lookup of the cards plugged in, shared by the handlers that only READ. Looking at a real card asks the computer
 * for every drive again (on a Mac that is several commands per partition), so a page that reads a card would wait
 * on each click. Here a list is reused for a few seconds, and simultaneous readers share one running lookup.
 *
 * Writers never use this. They ask afresh, as they always did (see the list in test/card-lookup.test.ts).
 * The stored list is thrown away when the computer's card jobs claim or release the card locks (every change to a
 * card goes through those), on eject, and when the window's card poll reports a fresh list (remember).
 */
import type { Drive } from '../core/types'

export const SHARED_CARD_LOOKUP_MS = 5_000

export interface CardLookup {
  /** For read-only handlers: the stored list if it is young enough, else one lookup, shared by everyone waiting. */
  shared(): Promise<Drive[]>
  /** Stores a list that was just read fresh (the card poll does this), so readers use it. */
  remember(drives: Drive[]): void
  /** Drops the stored list and any running lookup. The next reader asks afresh. */
  forget(): void
}

export function createCardLookup(
  scan: () => Promise<Drive[]>,
  options: { maxAgeMs?: number; now?: () => number } = {}
): CardLookup {
  const maxAgeMs = options.maxAgeMs ?? SHARED_CARD_LOOKUP_MS
  const now = options.now ?? Date.now
  let stored: { at: number; drives: Drive[] } | null = null
  let running: Promise<Drive[]> | null = null
  // Counts forgets. A lookup that started before a forget is not stored when it ends, so it can't bring back an old card.
  let generation = 0

  return {
    shared(): Promise<Drive[]> {
      if (stored && now() - stored.at < maxAgeMs) return Promise.resolve(stored.drives)
      if (running) return running
      const started = generation
      const lookup: Promise<Drive[]> = scan().then(
        (drives) => {
          if (running === lookup) running = null
          if (started === generation) stored = { at: now(), drives }
          return drives
        },
        (error: unknown) => {
          if (running === lookup) running = null
          throw error
        }
      )
      running = lookup
      return lookup
    },
    remember(drives: Drive[]): void {
      stored = { at: now(), drives }
    },
    forget(): void {
      generation++
      stored = null
      running = null
    }
  }
}
