import { describe, expect, it } from 'vitest'
import { cardKeyOf, fingerprintOf } from '../src/core/save-vault'
import type { Drive } from '../src/core/types'

const card = (volumeId: string | null | undefined, size = 16_000_000_000): Drive => ({
  id: '/dev/sdb',
  name: 'SanDisk',
  size: size + 1000,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'EASYROMS', filesystem: 'exfat', size, mountPath: '/media/x', device: '/dev/sdb1', volumeId }]
})

describe('the card key from its mark', () => {
  it('differs for two identical cards whose volume ids differ', () => {
    expect(cardKeyOf(card('AAAA-1111'))).not.toBe(cardKeyOf(card('BBBB-2222')))
    expect(cardKeyOf(card('AAAA-1111'))).toBe(cardKeyOf(card('AAAA-1111')))
  })

  it('keeps the sizes key for a weak card, so nothing changes for it', () => {
    expect(cardKeyOf(card(null))).toBe(fingerprintOf(card(null)))
    expect(cardKeyOf(card(''))).toBe(fingerprintOf(card('')))
  })

  it('is null when a size is unknown', () => {
    expect(cardKeyOf({ ...card('AAAA-1111'), size: 0 })).toBeNull()
  })
})
