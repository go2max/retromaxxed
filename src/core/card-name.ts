/**
 * The name a card is shown by. A reader often reports its own generic name (macOS says "MassStorageClass" for many
 * readers), which says nothing about the card. Those names are replaced by the games partition's label, or by
 * "Card in your reader, 58 GB". The computer's own name is kept for the details.
 * Pure: no Electron, no file reads.
 */
import type { Drive } from './types'

/** Names readers report instead of the card's. Matched whole, ignoring case and spaces at the ends. */
const GENERIC = new Set([
  'massstorageclass',
  'massstoragedevice',
  'mass storage device',
  'mass storage class',
  'generic',
  'generic-',
  'generic storage',
  'generic usb',
  'usb sd reader',
  'usb storage',
  'usb mass storage device',
  'sd card',
  'sd/mmc',
  'sd card reader',
  'card reader',
  'multi-card reader',
  'unknown',
  'untitled'
])

/** True when the name is empty, or one a reader reports for itself. */
export function isGenericCardName(name: string | null | undefined): boolean {
  const t = (name ?? '').trim().toLowerCase()
  if (t === '') return true
  return GENERIC.has(t) || /^generic\b/.test(t) || /^usb\s+(sd|mmc|card)/.test(t)
}

/** Whole gigabytes for a card, as the app shows sizes elsewhere: "58 GB", or "size unknown". */
export function cardSizeWords(bytes: number | null): string {
  return bytes === null ? 'size unknown' : `${Math.round(bytes / 1e9)} GB`
}

/**
 * What a card is called on screen. The name is kept as it is when it is a real one. A generic reader name gives the
 * games partition's label when it has one, or "Card in your reader, 58 GB".
 */
export function cardDisplayName(drive: Pick<Drive, 'name' | 'size' | 'partitions'>): string {
  if (!isGenericCardName(drive.name)) return drive.name.trim()
  const games = drive.partitions.find((p) => {
    const label = (p.label ?? '').trim()
    return label !== '' && !isGenericCardName(label) && /^(EASYROMS|EEROMS|ROMS|GAMES)/i.test(label)
  })
  if (games) return games.label!.trim()
  return `Card in your reader, ${cardSizeWords(drive.size)}`
}
