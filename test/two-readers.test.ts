import { describe, expect, it } from 'vitest'
import { CardLocks } from '../src/core/card-locks'
import { SERIAL_SENTENCE, provenSeparate, snapshotCard, stillSameCard } from '../src/core/two-readers'
import type { Drive, Partition } from '../src/core/types'

/** A whole drive: one partition per size, each on its own device (the drive id plus a number). */
function cardFrom(
  id: string,
  partitions: { size: number | null; mount?: string | null; volumeId?: string | null }[],
  removable: boolean | null = true
): Drive {
  const sizes = partitions.map((p) => p.size)
  const total = sizes.every((n): n is number => n !== null) ? sizes.reduce<number>((sum, n) => sum + n, 0) : null
  const parts: Partition[] = partitions.map((p, i) => ({
    label: `P${i}`,
    filesystem: 'exfat',
    size: p.size,
    mountPath: p.mount ?? null,
    device: `${id}${i + 1}`,
    volumeId: p.volumeId
  }))
  return { id, name: 'Card', size: total, bus: 'usb', removable, system: false, partitions: parts }
}

const SIZE_A = 64 * 1024
const SIZE_B = 32 * 1024

describe('two cards in one list are proven apart without comparing sizes', () => {
  it('equal sizes with weak marks (no volume ids) are NOT proven apart: done one after the other', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: '/media/a' }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_A, mount: '/media/b' }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'cannot-tell-apart' })
    expect(SERIAL_SENTENCE).toMatch(/same size/)
  })

  it('equal sizes with strong marks and different volume ids are proven apart', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: '/media/a', volumeId: 'AAAA-1' }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_A, mount: '/media/b', volumeId: 'BBBB-2' }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: true })
  })

  it('equal sizes, strong marks, but one shared volume id: not proven apart', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: '/media/a', volumeId: 'SAME' }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_A, mount: '/media/b', volumeId: 'SAME' }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'cannot-tell-apart' })
  })

  it('two removable drives in one list, own devices and folders, different sizes: proven apart', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: '/media/a' }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B, mount: '/media/b' }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: true })
  })

  it('two different sizes are proven apart too', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: '/media/a' }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B, mount: '/media/b' }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: true })
  })

  it('the same drive id is refused', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const b = cardFrom('/dev/sdb', [{ size: SIZE_B }])
    expect(provenSeparate(a, b, [a])).toEqual({ ok: false, why: 'same-id' })
  })

  it('only one of the two in the list is refused', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B }])
    expect(provenSeparate(a, b, [a])).toEqual({ ok: false, why: 'not-in-one-list' })
  })

  it('a drive that is not removable (or not known to be) is refused', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B }], null)
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'not-removable' })
  })

  it('a part of the other drive (its id, or its partition is the other drive) is refused', () => {
    const whole = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const partOfWhole = cardFrom('/dev/sdb1', [{ size: SIZE_B }])
    expect(provenSeparate(whole, partOfWhole, [whole, partOfWhole])).toEqual({ ok: false, why: 'part-of-other' })
    // A drive whose partition device is the other drive's id: a view of it.
    const view = cardFrom('/dev/sdz', [{ size: SIZE_B }])
    view.partitions.forEach((p) => {
      p.device = '/dev/sdc'
    })
    const other = cardFrom('/dev/sdc', [{ size: SIZE_A }])
    expect(provenSeparate(view, other, [view, other])).toEqual({ ok: false, why: 'part-of-other' })
  })

  it('a shared folder is refused, whatever the case or separator style', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: 'E:\\' }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B, mount: 'e:/' }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'shared-mount' })
  })

  it('a partition device shared by both is refused', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B }])
    b.partitions.forEach((p) => {
      p.device = a.partitions[0]?.device ?? null
    })
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'shared-device' })
  })

  it('a card without a partition device is refused', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const b = cardFrom('/dev/sdc', [{ size: SIZE_B }])
    b.partitions.forEach((p) => {
      p.device = null
    })
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'missing-device' })
  })

  it('a card with an unknown size is refused', () => {
    const a = cardFrom('/dev/sdb', [{ size: SIZE_A }])
    const b = cardFrom('/dev/sdc', [{ size: null }])
    expect(provenSeparate(a, b, [a, b])).toEqual({ ok: false, why: 'missing-size' })
  })
})

describe('a running job checks its card again before its password window and its first erased byte', () => {
  const card = (): Drive => cardFrom('/dev/sdb', [{ size: SIZE_A }, { size: 8 * 1024 }])

  it('the same card, same head, untouched: still the same card', () => {
    const started = snapshotCard(card(), 'head-1')
    expect(stillSameCard(started, card(), 'head-1')).toBe(true)
  })

  it('a card pulled (not in the reader any more) is a change', () => {
    const started = snapshotCard(card(), 'head-1')
    expect(stillSameCard(started, null, null)).toBe(false)
  })

  it('a head that could not be read now, or was never read, is a change', () => {
    expect(stillSameCard(snapshotCard(card(), 'head-1'), card(), null)).toBe(false)
    expect(stillSameCard(snapshotCard(card(), null), card(), null)).toBe(false)
  })

  it('the drive id now showing a card of another size is a change', () => {
    const started = snapshotCard(card(), 'head-1')
    expect(stillSameCard(started, cardFrom('/dev/sdb', [{ size: SIZE_B }, { size: 8 * 1024 }]), 'head-1')).toBe(false)
  })

  it('a card whose partition layout changed is a change', () => {
    const started = snapshotCard(card(), 'head-1')
    expect(stillSameCard(started, cardFrom('/dev/sdb', [{ size: SIZE_A / 2 }, { size: SIZE_A / 2 }, { size: 8 * 1024 }]), 'head-1')).toBe(false)
  })

  it('SWAP: another card of the same size and layout in the same slot is a change, through the head hash', () => {
    // The first card's head hash was "head-1". The reader now holds a different card with the same id, size and layout:
    // only its head hash differs, and the job stops before its password window or its first erased byte.
    const started = snapshotCard(card(), 'head-1')
    const swapped = card()
    expect(stillSameCard(started, swapped, 'head-2')).toBe(false)
    // The same card read again (same head) is still the same card.
    expect(stillSameCard(started, swapped, 'head-1')).toBe(true)
  })
})

/** The claim a job takes for one card it writes to. */
function claimCard(locks: CardLocks, job: string, cardId: string) {
  return locks.claim({ job, cards: [{ cardId, mode: 'write' }] })
}

describe('two jobs on two proven cards: one card goes wrong, the other goes on', () => {
  // Two whole cards in one list, different sizes: proven apart by their ids, devices and sizes.
  const cardA = cardFrom('/dev/sdb', [{ size: SIZE_A, mount: '/media/a' }])
  const cardB = cardFrom('/dev/sdc', [{ size: SIZE_B, mount: '/media/b' }])
  const list = [cardA, cardB]

  it('both jobs hold their claims at once when the cards are proven apart', () => {
    expect(provenSeparate(cardA, cardB, list).ok).toBe(true)
    const locks = new CardLocks()
    expect(claimCard(locks, 'Fill the travel card', cardA.id).ok).toBe(true)
    expect(claimCard(locks, 'Write the system card', cardB.id).ok).toBe(true)
    expect(locks.all().map((c) => c.job)).toEqual(['Fill the travel card', 'Write the system card'])
  })

  it('one card pulled: its job stops and gives its claim back; the other keeps its claim and its card', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', cardA.id)
    const b = claimCard(locks, 'Write the system card', cardB.id)
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')
    const startedA = snapshotCard(cardA, 'ha')
    const startedB = snapshotCard(cardB, 'hb')
    expect(stillSameCard(startedA, null, null)).toBe(false)
    a.release()
    expect(locks.all().map((c) => c.job)).toEqual(['Write the system card'])
    expect(stillSameCard(startedB, cardB, 'hb')).toBe(true)
    expect(claimCard(locks, 'Fill the travel card again', cardA.id).ok).toBe(true)
    b.release()
  })

  it('one job stopped: its claim is released at once and the other job is not touched', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', cardA.id)
    const b = claimCard(locks, 'Write the system card', cardB.id)
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')
    const stop = new AbortController()
    stop.abort()
    if (stop.signal.aborted) a.release()
    expect(locks.onCard(cardA.id)).toHaveLength(0)
    expect(locks.onCard(cardB.id).map((c) => c.job)).toEqual(['Write the system card'])
    expect(stillSameCard(snapshotCard(cardB, 'hb'), cardB, 'hb')).toBe(true)
    b.release()
  })

  it('one job fails: the claim is still given back in a finally, and the other job is not touched', () => {
    const locks = new CardLocks()
    const b = claimCard(locks, 'Write the system card', cardB.id)
    if (!b.ok) throw new Error('claim should be taken')
    const run = (): void => {
      const a = claimCard(locks, 'Fill the travel card', cardA.id)
      if (!a.ok) throw new Error('claim should be taken')
      try {
        throw new Error('the copy failed')
      } finally {
        a.release()
      }
    }
    expect(run).toThrow('the copy failed')
    expect(locks.onCard(cardA.id)).toHaveLength(0)
    expect(locks.onCard(cardB.id)).toHaveLength(1)
    b.release()
  })

  it('the drive id changes hands in the middle: job A stops, card B is untouched, A never keeps a claim on the new card', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', cardA.id)
    const b = claimCard(locks, 'Write the system card', cardB.id)
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')
    const startedA = snapshotCard(cardA, 'ha')
    // The reader now reports card A's id for a different card: other size, other head.
    const newcomer = cardFrom(cardA.id, [{ size: SIZE_B }])
    expect(stillSameCard(startedA, newcomer, 'hz')).toBe(false)
    a.release()
    expect(stillSameCard(snapshotCard(cardB, 'hb'), cardB, 'hb')).toBe(true)
    expect(locks.onCard(cardB.id)).toHaveLength(1)
    b.release()
  })

  it('a second job on card A is refused while A is held, so no two jobs write one card', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', cardA.id)
    expect(a.ok).toBe(true)
    const again = claimCard(locks, 'Second job on A', cardA.id)
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.blockedBy.map((c) => c.job)).toEqual(['Fill the travel card'])
    if (a.ok) a.release()
  })
})
