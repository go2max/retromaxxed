import { describe, expect, it } from 'vitest'
import { CardLocks } from '../src/core/card-locks'
import { cardsHolding, PickedPaths } from '../src/core/picked-paths'
import { claimForChange } from '../src/core/tool-change'
import type { Drive } from '../src/core/types'

const card = (id: string, mount: string, size = 64e9): Drive => ({
  id, name: 'Reader', size, bus: 'usb', removable: true, system: false,
  partitions: [{ label: 'ROMS', filesystem: 'exfat', size: size - 1e6, mountPath: mount }]
})
const target = card('a', '/media/A')
const source = card('b', '/media/B')

describe('a folder picked on another card stays protected while it is copied', () => {
  it('is remembered from the picking call to the copying call, and claims that card', () => {
    const picks = new PickedPaths()
    picks.of('fill a', target).add(['/media/B/roms'])
    // The copy is a later call of the same tool on the same card.
    const others = cardsHolding(picks.of('fill a', target).all(), target, [target, source])
    expect(others).toEqual(['b'])
    const locks = new CardLocks()
    expect(claimForChange(locks, 'Fill from folder', 'a', others, ['mount-a']).ok).toBe(true)
    // Nothing may change card B now, but another job may read it.
    const clash = claimForChange(locks, 'Shrink pictures', 'b', [], ['mount-b'])
    expect(!clash.ok && clash.sentence).toBe('Fill from folder is using this card. Wait for it to finish, then try again.')
    expect(locks.claim({ job: 'Speed test', cards: [{ cardId: 'b', mode: 'read' }] }).ok).toBe(true)
  })
  it('a folder on the computer claims no other card', () => {
    expect(cardsHolding(['/home/me/roms'], target, [target, source])).toEqual([])
  })
  it('another card in the same reader starts with nothing picked', () => {
    const picks = new PickedPaths()
    picks.of('fill a', target).add(['/media/B/roms'])
    expect(picks.of('fill a', card('a', '/media/A', 32e9)).all()).toEqual([])
    expect(picks.of('tags a', target).all()).toEqual([])
  })
})

describe('a folder that is a whole card (its mount folder) claims that card', () => {
  it('the card itself as the source is held; a path on a card that is not picked is not', async () => {
    const { cardsHolding } = await import('../src/core/picked-paths')
    const card = (id: string, mount: string): Drive => ({
      id,
      name: id,
      size: 1,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 1, mountPath: mount, device: id }] as Drive['partitions']
    })
    const a = card('a', '/mnt/a/EASYROMS')
    const b = card('b', '/mnt/b/EASYROMS')
    expect(cardsHolding(['/mnt/b/EASYROMS'], a, [a, b])).toEqual(['b'])
    expect(cardsHolding(['/mnt/b/EASYROMS/gb'], a, [a, b])).toEqual(['b'])
    expect(cardsHolding(['/mnt/b/EASYROMS2'], a, [a, b])).toEqual([])
    expect(cardsHolding(['/mnt/a/EASYROMS/gb'], a, [a, b])).toEqual([])
  })
})
