/**
 * The short sentences the "keep a copy" feature shows. Each returns null when nothing should be said,
 * so a quiet run shows nothing at all.
 */

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

/** "Kept 4 new saves." Nothing when nothing new was kept. */
export function keptSentence(added: number): string | null {
  if (!Number.isSafeInteger(added) || added <= 0) return null
  return `Kept ${added.toLocaleString('en-GB')} new ${plural(added, 'save', 'saves')}.`
}

/** A clear line when some saves couldn't be read, with the count. Nothing when there were none. */
export function unreadableSentence(count: number): string | null {
  if (!Number.isSafeInteger(count) || count <= 0) return null
  return count === 1
    ? "1 save on this card couldn't be read, so it was not copied. Nothing was changed."
    : `${count.toLocaleString('en-GB')} saves on this card couldn't be read, so they were not copied. Nothing was changed.`
}

/** Saves from last time that are not on the card now. The copies are never removed. */
export function missingSentence(count: number): string | null {
  if (!Number.isSafeInteger(count) || count <= 0) return null
  return count === 1
    ? '1 save from last time is missing on this card. The copy is safe here.'
    : `${count.toLocaleString('en-GB')} saves from last time are missing on this card. The copies are safe here.`
}

/** The one calm line on the Overview, shown the first time for a card. */
export const KEEP_NOTICE = 'This app keeps a copy of this card\'s saves on this computer.'

/** Not enough room on the computer: nothing is written, and the amount needed is said. */
export function noRoomSentence(neededBytes: number): string {
  const mb = Math.max(1, Math.ceil(neededBytes / (1024 * 1024)))
  return `There isn't enough room on this computer to keep copies. About ${mb.toLocaleString('en-GB')} MB more is needed. Nothing was written.`
}

/** When a choice was last kept, as a plain date and time. Null when it never ran. */
export function lastRunSentence(lastAt: string | null | undefined, lastAdded: number | null | undefined): string | null {
  if (!lastAt || Number.isNaN(Date.parse(lastAt))) return null
  const when = new Date(lastAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
  const added = typeof lastAdded === 'number' && Number.isSafeInteger(lastAdded) ? lastAdded : null
  return added === null
    ? `Last kept on ${when}.`
    : `Last kept on ${when}. ${added.toLocaleString('en-GB')} new ${plural(added, 'save', 'saves')} then.`
}
