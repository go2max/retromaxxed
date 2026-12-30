/**
 * The card mark: what tells one card in a slot from the next. It is the drive id (the slot's device name), the sizes,
 * and each partition's volume id (the Linux lsblk UUID, read without administrator rights) when the system gives one.
 *
 * A card with a volume id for every partition is "strong": its mark can be trusted to stay the same while it is in.
 * A card without them is "weak": its mark is only the slot and the sizes, so nothing may be kept for it. Callers check
 * a weak card again every time (never "fine" from an earlier look). Mac (VolumeUUID) and Windows (VolumeSerialNumber)
 * ids are not read yet, so those cards are weak for now.
 */
import type { Drive } from './types'
import { fingerprintOfSizes } from './save-vault'

export const NOT_THIS_CARD = 'This is not the card you looked at. Nothing was changed.'
export const CARD_GONE = 'This card is no longer plugged in. Nothing was changed.'

/** The mark of the card in this slot right now. Equal marks mean the same card, as far as the system can tell. */
export function cardMark(drive: Drive): string {
  const sizes = fingerprintOfSizes([drive.size, ...drive.partitions.map((p) => p.size)]) ?? 'no-sizes'
  return `${drive.id}|${sizes}|${isStrongMark(drive) ? `vol:${drive.partitions.map((p) => p.volumeId).join(',')}` : 'weak'}`
}

/** True when every partition has a volume id from the system, so the mark can be kept and trusted. */
export function isStrongMark(drive: Drive): boolean {
  return drive.partitions.length > 0 && drive.partitions.every((p) => typeof p.volumeId === 'string' && p.volumeId !== '')
}

/** The check a change makes before its first write: the card seen at the start must still be the card in the slot. */
export function checkSameCard(seen: Drive, now: Drive | null): { ok: true } | { ok: false; sentence: string } {
  if (now === null) return { ok: false, sentence: CARD_GONE }
  return cardMark(seen) === cardMark(now) ? { ok: true } : { ok: false, sentence: NOT_THIS_CARD }
}
