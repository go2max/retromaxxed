import { describe, expect, it } from 'vitest'
import { compareVolumeSerial, normaliseVolumeId, serialFromBootSector } from '../src/core/volume-serial'

/** A made-up boot sector with the given signature at `at` and the serial's 4 bytes (little endian) at `serialAt`. */
function sector(sig: string, sigAt: number, serialAt: number, serial: number): Uint8Array {
  const s = new Uint8Array(512)
  for (let i = 0; i < sig.length; i++) s[sigAt + i] = sig.charCodeAt(i)
  s[serialAt] = serial & 0xff
  s[serialAt + 1] = (serial >>> 8) & 0xff
  s[serialAt + 2] = (serial >>> 16) & 0xff
  s[serialAt + 3] = (serial >>> 24) & 0xff
  return s
}

describe('volume serial: reading the boot sector', () => {
  it('reads the exFAT serial at offset 100, little endian, as 8 upper-case hex digits', () => {
    expect(serialFromBootSector(sector('EXFAT   ', 3, 100, 0x1a2b3c4d))).toBe('1A2B3C4D')
  })
  it('reads the FAT32 serial at offset 67', () => {
    expect(serialFromBootSector(sector('FAT32   ', 82, 67, 0x00ab12cd))).toBe('00AB12CD')
  })
  it('gives null for another file system, a short sector, or a zero serial', () => {
    expect(serialFromBootSector(sector('NTFS    ', 3, 100, 0x1234))).toBeNull()
    expect(serialFromBootSector(new Uint8Array(100))).toBeNull()
    expect(serialFromBootSector(sector('EXFAT   ', 3, 100, 0))).toBeNull()
  })
})

describe('volume serial: normalising the card id', () => {
  it('reads a Linux id "XXXX-XXXX" and a Windows "serial:XXXXXXXX" the same way', () => {
    expect(normaliseVolumeId('1A2B-3C4D')).toBe('1A2B3C4D')
    expect(normaliseVolumeId('serial:1a2b3c4d')).toBe('1A2B3C4D')
    expect(normaliseVolumeId('  serial:1A2B-3C4D ')).toBe('1A2B3C4D')
  })
  it('gives null for a macOS UUID, an empty id, a missing id, or anything that is not a serial', () => {
    expect(normaliseVolumeId('6F1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D')).toBeNull()
    expect(normaliseVolumeId('')).toBeNull()
    expect(normaliseVolumeId('serial:')).toBeNull()
    expect(normaliseVolumeId(null)).toBeNull()
    expect(normaliseVolumeId(undefined)).toBeNull()
  })
})

describe('volume serial: same, different, or can\'t tell', () => {
  it('same when the copy and the card have the same serial', () => {
    expect(compareVolumeSerial('1A2B3C4D', 'serial:1A2B3C4D')).toBe('same')
    expect(compareVolumeSerial('1A2B3C4D', '1A2B-3C4D')).toBe('same')
  })
  it('different when both have a serial and they are not the same (another card of the same layout)', () => {
    expect(compareVolumeSerial('1A2B3C4D', 'serial:FFFFFFFF')).toBe('different')
  })
  it("can't tell when the card has no serial (a macOS UUID or nothing), or the copy has none", () => {
    expect(compareVolumeSerial('1A2B3C4D', '6F1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D')).toBe('unknown')
    expect(compareVolumeSerial('1A2B3C4D', null)).toBe('unknown')
    expect(compareVolumeSerial(null, '1A2B-3C4D')).toBe('unknown')
  })
})
