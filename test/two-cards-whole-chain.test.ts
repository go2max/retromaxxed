import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, open, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { CardLocks } from '../src/core/card-locks'
import { SERIAL_SENTENCE, provenSeparate, snapshotCard, stillSameCard } from '../src/core/two-readers'
import type { Drive } from '../src/core/types'

// Two card files of DIFFERENT sizes (equal sizes with weak marks are done one after the other: see two-readers.ts).
// No device is opened: the files stand for the cards.
const SIZE = 64 * 1024
const SIZE_B = 96 * 1024
let folder = ''

beforeAll(async () => {
  folder = await mkdtemp(`${tmpdir()}/rk3326-two-cards-`)
})
afterAll(async () => {
  if (folder !== '') await rm(folder, { recursive: true, force: true })
})

/** The head hash, the same kind as new-cards.ts reads: the first 1 KB of the card. */
async function headOf(path: string): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const buf = Buffer.alloc(1024)
    const { bytesRead } = await handle.read(buf, 0, 1024, 0)
    return createHash('sha256').update(buf.subarray(0, bytesRead)).digest('hex')
  } finally {
    await handle.close()
  }
}

/** The drive the listing shows for one card file: its own id, device and folder. */
function driveFor(id: string, device: string, mount: string, size: number): Drive {
  return {
    id,
    name: 'Card',
    size,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'P0', filesystem: 'exfat', size, mountPath: mount, device: `${device}1` }]
  }
}

async function makeCard(name: string, fill: number, size: number): Promise<string> {
  const path = `${folder}/${name}`
  await writeFile(path, Buffer.alloc(1024, fill))
  await truncate(path, size)
  return path
}

describe('two card files at once: different sizes, one card swapped mid-job', () => {
  it('both jobs run, then the card in B is swapped for another of the same size and layout: only B stops', async () => {
    const pathA = await makeCard('card-a.img', 1, SIZE)
    const pathB = await makeCard('card-b.img', 2, SIZE_B)
    const cardA = driveFor('card-a', '/dev/sdb', '/media/card-a', SIZE)
    const cardB = driveFor('card-b', '/dev/sdc', '/media/card-b', SIZE_B)
    const list = [cardA, cardB]

    // Step 1: the two are proven apart from the listing alone.
    expect(provenSeparate(cardA, cardB, list)).toEqual({ ok: true })

    // Step 2: both jobs claim their own card at once; the password window is taken by the one job at a time elsewhere.
    const locks = new CardLocks()
    const a = locks.claim({ job: 'Fill the travel card', cards: [{ cardId: cardA.id, mode: 'write' }] })
    const b = locks.claim({ job: 'Write the system card', cards: [{ cardId: cardB.id, mode: 'write' }] })
    if (!a.ok || !b.ok) throw new Error('both claims should be taken')

    const startedA = snapshotCard(cardA, await headOf(pathA))
    const startedB = snapshotCard(cardB, await headOf(pathB))

    // Step 3: card B is swapped for another card of the same size and layout (a different first kilobyte).
    await writeFile(pathB, Buffer.alloc(1024, 9))
    const swapped = driveFor('card-b', '/dev/sdc', '/media/card-b', SIZE_B)
    expect(stillSameCard(startedB, swapped, await headOf(pathB))).toBe(false)
    // B's job stops before its first erased byte and gives its claim back. Nothing was written.
    b.release()
    expect(locks.onCard(cardB.id)).toHaveLength(0)

    // Step 4: card A is untouched: the same card, the same head, and its claim is still held.
    expect(stillSameCard(startedA, cardA, await headOf(pathA))).toBe(true)
    expect(locks.onCard(cardA.id).map((c) => c.job)).toEqual(['Fill the travel card'])
    a.release()
  })
})

describe('two card files of equal size, no volume ids: never run at the same time', () => {
  it('the listing alone refuses them, with the sentence the page shows', async () => {
    const pathA = await makeCard('same-a.img', 3, SIZE)
    const pathB = await makeCard('same-b.img', 4, SIZE)
    const cardA = driveFor('same-a', '/dev/sdd', '/media/same-a', SIZE)
    const cardB = driveFor('same-b', '/dev/sde', '/media/same-b', SIZE)
    expect(provenSeparate(cardA, cardB, [cardA, cardB])).toEqual({ ok: false, why: 'cannot-tell-apart' })
    expect(pathA).not.toBe(pathB)
    expect(SERIAL_SENTENCE).toContain('one after the other')
  })
})
