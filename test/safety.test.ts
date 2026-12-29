import { describe, expect, it } from 'vitest'
import { checkDrive, MAX_CARD_BYTES } from '../src/core/safety'
import type { Drive } from '../src/core/types'

const card: Drive = {
  id: 'x', name: 'Card', size: 64e9, bus: 'usb', removable: true, system: false, partitions: []
}

describe('checkDrive', () => {
  it('accepts a removable SD card', () => {
    expect(checkDrive(card).ok).toBe(true)
    expect(checkDrive({ ...card, bus: 'Secure Digital' }).ok).toBe(true)
  })

  it.each<[string, Partial<Drive>]>([
    ['the system drive, even on USB', { system: true }],
    ['a fixed drive', { removable: false }],
    ['a drive that does not say if it is removable', { removable: null }],
    ['an internal connection', { bus: 'nvme' }],
    ['an unknown connection', { bus: null }],
    ['an empty reader', { size: 0 }],
    ['an unknown size', { size: null }],
    ['a very large drive', { size: MAX_CARD_BYTES + 1 }]
  ])('refuses %s', (_name, change) => {
    expect(checkDrive({ ...card, ...change }).ok).toBe(false)
  })
})
