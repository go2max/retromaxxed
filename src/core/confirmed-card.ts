/**
 * What a typed confirmation is tied to. Two new cards of one make can have the same sizes and the same partitions, so a
 * confirmation holds only for the card it was given to:
 *   - the slot (drive id) and the card mark (sizes and, where the system gives them, volume ids: see card-mark.ts)
 *   - and "not seen gone": once the card was missing from a listing, or a listing could not be read, the confirmation
 *     is over. Only the app's own checked write may move the mark on (the caller does that).
 * Cards whose system gives no volume id can still be swapped between two listings with nothing in between. That
 * can't be seen from here, and the sentence in the page says so only where it matters.
 *
 */
import type { Drive } from './types'
import { cardMark } from './card-mark'

export interface ConfirmedCard {
  /** The slot the card was confirmed in. */
  id: string
  /** The card's mark at the time of the confirmation (or after the app's own checked write). */
  mark: string
  /** True once a listing showed the card missing, showed another card in its slot, or could not be read. */
  goneSince: boolean
}

/** Whether `now` is the card that was confirmed: same slot, same mark, and never seen gone since. */
export function sameCardAsConfirmed(confirmed: ConfirmedCard | null, now: Drive | null): boolean {
  if (!confirmed || confirmed.goneSince || !now) return false
  return now.id === confirmed.id && cardMark(now) === confirmed.mark
}

/** Where a listing of the computer's drives is watched. The app's own listing and the step's lookups both report here. */
type Listing = Drive[] | null
const watchers = new Set<(listing: Listing) => void>()

/** Adds a watcher for every listing. A null listing means the list could not be read. Returns the way to stop watching. */
export function watchCardListings(watch: (listing: Listing) => void): () => void {
  watchers.add(watch)
  return () => {
    watchers.delete(watch)
  }
}

/** Called with every listing of the drives (null when the list could not be read). */
export function noteCardListing(listing: Listing): void {
  for (const watch of [...watchers]) watch(listing)
}
