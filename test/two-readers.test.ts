import { describe, expect, it, afterAll, beforeAll } from 'vitest'
import { mkdtemp, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { CardLocks } from '../src/core/card-locks'
import { provenSeparate, snapshotCard, stillSameCard } from '../src/core/two-readers'
import type { Drive, Partition } from '../src/core/types'

// Two fake cards: two ordinary files of different sizes. No reader or device is opened.
let folder = ''
beforeAll(async () => {
  folder = await mkdtemp(`${tmpdir()}/rk3326-two-readers-`)
})
afterAll(async () => {
  if (folder !== '') await rm(folder, { recursive: true, force: true })
})

async function cardFile(name: string, bytes: number): Promise<string> {
  const path = `${folder}/${name}`
  await writeFile(path, '')
  await truncate(path, bytes)
  return path
}

/** A card made from a file: one partition as big as the file, its own device name and folder. */
function cardFrom(id: string, device: string, partitions: { size: number | null; mount?: string | null }[]): Drive {
  const total = partitions.every((p) => p.size !== null) ? partitions.reduce((sum, p) => sum + (p.size ?? 0), 0) : null
  const parts: Partition[] = partitions.map((p, i) => ({
    label: `P${i}`,
    filesystem: 'exfat',
    size: p.size,
    mountPath: p.mount ?? null,
    device: `${device}${i + 1}`
  }))
  return { id, name: 'Card', size: total, bus: 'usb', removable: true, system: false, partitions: parts }
}

describe('two cards are proven different only from their own facts', () => {
  it('two cards of different sizes, own devices and own folders are proven apart', async () => {
    const a = await cardFile('card-a.img', 64 * 1024)
    const b = await cardFile('card-b.img', 32 * 1024)
    // The sizes the cards report are the sizes of these files.
    const cardA = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024, mount: '/media/a' }])
    const cardB = cardFrom('card-b', '/dev/sdc', [{ size: 32 * 1024, mount: '/media/b' }])
    expect((await stat(a)).size).toBe(cardA.size)
    expect((await stat(b)).size).toBe(cardB.size)
    expect(provenSeparate(cardA, cardB)).toEqual({ ok: true })
  })

  it('two cards of the same size are never proven apart, even with other ids and devices', async () => {
    await cardFile('same-a.img', 16 * 1024)
    await cardFile('same-b.img', 16 * 1024)
    const cardA = cardFrom('card-a', '/dev/sdb', [{ size: 16 * 1024, mount: '/media/a' }])
    const cardB = cardFrom('card-b', '/dev/sdc', [{ size: 16 * 1024, mount: '/media/b' }])
    expect(provenSeparate(cardA, cardB)).toEqual({ ok: false, why: 'not-proven-different' })
  })

  it('the same drive id (one reader, or a swap in the same slot) is refused', () => {
    const one = cardFrom('slot-1', '/dev/sdb', [{ size: 64 * 1024 }])
    const two = cardFrom('slot-1', '/dev/sdc', [{ size: 32 * 1024 }])
    expect(provenSeparate(one, two)).toEqual({ ok: false, why: 'same-id' })
  })

  it('a shared folder is refused, whatever the case or separator style', () => {
    const a = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024, mount: 'E:\\' }])
    const b = cardFrom('card-b', '/dev/sdc', [{ size: 32 * 1024, mount: 'e:/' }])
    expect(provenSeparate(a, b)).toEqual({ ok: false, why: 'shared-mount' })
  })

  it('a card without a partition device is refused, because the proof needs one', () => {
    const a = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }])
    const b = cardFrom('card-b', '/dev/sdc', [{ size: 32 * 1024 }])
    a.partitions.forEach((p) => {
      p.device = null
    })
    expect(provenSeparate(a, b)).toEqual({ ok: false, why: 'missing-device' })
  })

  it('a partition device shared by both cards is refused', () => {
    const a = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }])
    const b = cardFrom('card-b', '/dev/sdb', [{ size: 32 * 1024 }])
    expect(provenSeparate(a, b)).toEqual({ ok: false, why: 'shared-device' })
  })

  it('a card with an unknown size proves nothing', () => {
    const a = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }])
    const b = cardFrom('card-b', '/dev/sdc', [{ size: 32 * 1024 }])
    b.size = null
    expect(provenSeparate(a, b).ok).toBe(false)
  })
})

describe('a running job checks its card again before each step', () => {
  it('the same card, untouched, still matches', () => {
    const card = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }, { size: 8 * 1024 }])
    const started = snapshotCard(card)
    expect(stillSameCard(started, cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }, { size: 8 * 1024 }]))).toBe(true)
  })

  it('a card that was pulled (not in the reader any more) is a change', () => {
    const started = snapshotCard(cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }]))
    expect(stillSameCard(started, null)).toBe(false)
  })

  it('the drive id now showing a card of another size is a change', () => {
    const started = snapshotCard(cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }]))
    expect(stillSameCard(started, cardFrom('card-a', '/dev/sdb', [{ size: 32 * 1024 }]))).toBe(false)
  })

  it('a card whose partition layout changed is a change', () => {
    const started = snapshotCard(cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }]))
    expect(stillSameCard(started, cardFrom('card-a', '/dev/sdb', [{ size: 32 * 1024 }, { size: 32 * 1024 }]))).toBe(false)
  })

  it('a card with an unknown partition size is never the same card', () => {
    const card = cardFrom('card-a', '/dev/sdb', [{ size: null }])
    expect(stillSameCard(snapshotCard(card), cardFrom('card-a', '/dev/sdb', [{ size: null }]))).toBe(false)
  })
})

/** The claim a job takes for one card it writes to. */
function claimCard(locks: CardLocks, job: string, cardId: string) {
  return locks.claim({ job, cards: [{ cardId, mode: 'write' }] })
}

describe('two jobs on two proven cards: one card goes wrong, the other goes on', () => {
  const cardA = cardFrom('card-a', '/dev/sdb', [{ size: 64 * 1024 }])
  const cardB = cardFrom('card-b', '/dev/sdc', [{ size: 32 * 1024 }])

  it('both jobs hold their claims at once when the cards are proven apart', () => {
    expect(provenSeparate(cardA, cardB).ok).toBe(true)
    const locks = new CardLocks()
    expect(claimCard(locks, 'Fill the travel card', 'card-a').ok).toBe(true)
    expect(claimCard(locks, 'Write the system card', 'card-b').ok).toBe(true)
    expect(locks.all().map((c) => c.job)).toEqual(['Fill the travel card', 'Write the system card'])
  })

  it('one card pulled: its job stops and gives its claim back; the other job keeps its claim and its card', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', 'card-a')
    const b = claimCard(locks, 'Write the system card', 'card-b')
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')
    const startedA = snapshotCard(cardA)
    const startedB = snapshotCard(cardB)
    // Card A is taken out: its job sees that before its next step and releases.
    expect(stillSameCard(startedA, null)).toBe(false)
    a.release()
    expect(locks.all().map((c) => c.job)).toEqual(['Write the system card'])
    expect(stillSameCard(startedB, cardB)).toBe(true)
    expect(locks.onCard('card-b')).toHaveLength(1)
    // The freed card can be used again by a new job.
    expect(claimCard(locks, 'Fill the travel card again', 'card-a').ok).toBe(true)
    b.release()
  })

  it('one job stopped: its claim is released at once and the other job is not touched', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', 'card-a')
    const b = claimCard(locks, 'Write the system card', 'card-b')
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')
    const stop = new AbortController()
    stop.abort()
    if (stop.signal.aborted) a.release()
    expect(locks.onCard('card-a')).toHaveLength(0)
    expect(locks.onCard('card-b').map((c) => c.job)).toEqual(['Write the system card'])
    expect(stillSameCard(snapshotCard(cardB), cardB)).toBe(true)
    b.release()
  })

  it('one job fails: the claim is still given back in a finally, and the other job is not touched', () => {
    const locks = new CardLocks()
    const b = claimCard(locks, 'Write the system card', 'card-b')
    if (!b.ok) throw new Error('claim should be taken')
    const run = (): void => {
      const a = claimCard(locks, 'Fill the travel card', 'card-a')
      if (!a.ok) throw new Error('claim should be taken')
      try {
        throw new Error('the copy failed')
      } finally {
        a.release()
      }
    }
    expect(run).toThrow('the copy failed')
    expect(locks.onCard('card-a')).toHaveLength(0)
    expect(locks.onCard('card-b')).toHaveLength(1)
    b.release()
  })

  it('the drive id changes hands in the middle: job A stops, nothing of card B moves, A can not keep its claim on the new card', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', 'card-a')
    const b = claimCard(locks, 'Write the system card', 'card-b')
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')
    const startedA = snapshotCard(cardA)
    // The reader now reports card-a's id for a different card (a different size).
    const newcomer = cardFrom('card-a', '/dev/sdb', [{ size: 16 * 1024 }])
    expect(stillSameCard(startedA, newcomer)).toBe(false)
    a.release()
    // Job B and its card are as they were.
    expect(stillSameCard(snapshotCard(cardB), cardB)).toBe(true)
    expect(locks.onCard('card-b')).toHaveLength(1)
    // A new job on card-a starts from the new card's own facts, not from the old snapshot.
    expect(stillSameCard(snapshotCard(newcomer), newcomer)).toBe(true)
    expect(stillSameCard(startedA, newcomer)).toBe(false)
    b.release()
  })

  it('a claim on the same card id is refused while the other job holds it, so no two jobs write one card', () => {
    const locks = new CardLocks()
    const a = claimCard(locks, 'Fill the travel card', 'card-a')
    expect(a.ok).toBe(true)
    const again = claimCard(locks, 'Second job on A', 'card-a')
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.blockedBy.map((c) => c.job)).toEqual(['Fill the travel card'])
    if (a.ok) a.release()
  })
})
