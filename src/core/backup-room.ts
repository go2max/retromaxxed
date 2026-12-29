/**
 * Whether the backup place has room for a card's backup. Electron-free, so the tests can load it.
 *
 * A backup holds the card's files, and the app has no quick count of them. So the room asked for is the card's full
 * size: the most a backup can need. When the card size or the free space is not known, the answer is "unknown" and
 * nothing goes on until the person checks again. It is never read as "enough".
 */
export type RoomCheck =
  | { status: 'ok'; neededBytes: number; freeBytes: number }
  | { status: 'short'; neededBytes: number; freeBytes: number; missingBytes: number }
  | { status: 'unknown' }

export function roomCheck(cardBytes: number | null, freeBytes: number | null): RoomCheck {
  if (cardBytes === null || !Number.isFinite(cardBytes) || cardBytes <= 0) return { status: 'unknown' }
  if (freeBytes === null || !Number.isFinite(freeBytes) || freeBytes < 0) return { status: 'unknown' }
  if (freeBytes >= cardBytes) return { status: 'ok', neededBytes: cardBytes, freeBytes }
  return { status: 'short', neededBytes: cardBytes, freeBytes, missingBytes: cardBytes - freeBytes }
}

/** A size in plain words, rounded up: "12 GB", "900 MB". */
export function roomWords(bytes: number): string {
  const gb = bytes / 1e9
  if (gb >= 1) return `${Math.ceil(gb)} GB`
  return `${Math.max(1, Math.ceil(bytes / 1e6))} MB`
}
