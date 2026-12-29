import type { Drive } from './types'

/** Bigger than any SD card these handhelds use. Large drives are more likely to be someone's backup disk. */
export const MAX_CARD_BYTES = 2_100_000_000_000

const CARD_BUSES = new Set(['usb', 'sd', 'mmc', 'secure digital'])

export type SafetyResult = { ok: true } | { ok: false; reason: string }

/**
 * Decides whether a drive may be treated as a handheld's card.
 * Anything unclear is refused. Every feature that touches a drive must ask this first (issue #13).
 */
export function checkDrive(drive: Drive): SafetyResult {
  if (drive.system) return refuse('This drive runs your computer.')
  if (drive.removable !== true) return refuse('Your computer does not report this as a removable drive.')
  if (!drive.bus || !CARD_BUSES.has(drive.bus.toLowerCase())) {
    return refuse('This drive is not connected the way an SD card would be.')
  }
  if (!drive.size || drive.size <= 0) return refuse('No card is in the reader, or its size is unknown.')
  if (drive.size > MAX_CARD_BYTES) return refuse('This drive is too large to be a handheld card.')
  return { ok: true }
}

function refuse(reason: string): SafetyResult {
  return { ok: false, reason }
}
