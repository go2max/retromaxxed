/*
 * The volume serial of a file system, read from its boot sector, and compared with the card's volume id (issue #386).
 * Pure functions: no reading here. Callers read the 512 bytes; this module says what they mean.
 *
 * - exFAT: 4-byte little-endian serial at offset 100 of the boot sector (signature "EXFAT   " at offset 3).
 * - FAT32: 4-byte little-endian serial at offset 67 (signature "FAT32   " at offset 82).
 * - The card's volume id: Linux gives "XXXX-XXXX", Windows gives the serial as 8 hex digits ("serial:" prefix from
 *   drives.ts). macOS gives a UUID, which is not a serial: that is "can't tell", as is a missing id.
 */

const hex8 = (value: number): string => value.toString(16).padStart(8, '0').toUpperCase()

/** The serial in the boot sector as 8 upper-case hex digits, or null when the sector is not exFAT or FAT32, or the serial is 0. */
export function serialFromBootSector(sector: Uint8Array): string | null {
  if (sector.length < 512) return null
  const text = (from: number, to: number) => String.fromCharCode(...sector.subarray(from, to))
  let offset: number
  if (text(3, 11) === 'EXFAT   ') offset = 100
  else if (text(82, 90) === 'FAT32   ') offset = 67
  else return null
  const value = (sector[offset]! | (sector[offset + 1]! << 8) | (sector[offset + 2]! << 16) | (sector[offset + 3]! << 24)) >>> 0
  return value === 0 ? null : hex8(value)
}

/** The card's volume id as 8 upper-case hex digits, or null when it is not a serial (a UUID, an empty id, nothing). */
export function normaliseVolumeId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim().replace(/^serial:/i, '').trim()
  const match = /^([0-9A-F]{4})-?([0-9A-F]{4})$/i.exec(text)
  return match ? `${match[1]}${match[2]}`.toUpperCase() : null
}

export type SerialAnswer = 'same' | 'different' | 'unknown'

/** Same, different, or can't tell. "Can't tell" when either side has no serial. */
export function compareVolumeSerial(copySerial: string | null, cardId: string | null | undefined): SerialAnswer {
  const card = normaliseVolumeId(cardId)
  if (copySerial === null || card === null) return 'unknown'
  return copySerial === card ? 'same' : 'different'
}
