// The app's reads on a big card must not freeze the main process. A timer checks how long the event loop was
// blocked while each read ran. The card is made once, with 40,000 small files, in a temporary folder.
// The same figures come from scripts/measure-big-card.mjs; this file is the pass/fail check.
import { mkdtemp, rm } from 'node:fs/promises'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeTestCard } from '../scripts/make-test-card.mjs'
import { scanCard } from '../src/core/scan'
import { readLibrary } from '../src/core/library'
import type { Drive } from '../src/core/types'

/** The most the main process may be blocked at one time. Measured here at about 40 ms; the rest is room for slow machines. */
const LIMIT_MS = 200

let base = ''
let drive: Drive

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'rk-block-'))
  const card = join(base, 'card')
  await makeTestCard(card, { games: 40000, consoles: 60, pictures: 0, saves: 0 })
  drive = {
    id: '/test/blocking-card',
    name: 'Blocking test card',
    size: 512_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 1, mountPath: `${card}/BOOT` },
      { label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: `${card}/EASYROMS` }
    ]
  }
}, 60_000)

afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

/** Runs the work and returns the longest time, in ms, that the event loop was blocked while it ran. */
async function longestBlock(work: () => Promise<unknown>): Promise<number> {
  const delay = monitorEventLoopDelay({ resolution: 5 })
  delay.enable()
  try {
    // The first sample only sets the clock, so wait for one before the work, and one after it, so a block at either end is seen.
    await new Promise((resolve) => setTimeout(resolve, 20))
    await work()
    await new Promise((resolve) => setTimeout(resolve, 30))
  } finally {
    delay.disable()
  }
  return delay.max / 1e6
}

/** Fails when the longest block is over the limit. Used by the reads below and by the check that proves the check works. */
async function expectNotBlocked(label: string, work: () => Promise<unknown>): Promise<void> {
  const blocked = await longestBlock(work)
  if (blocked > LIMIT_MS) throw new Error(`${label} blocked the main process for ${Math.round(blocked)} ms (limit ${LIMIT_MS} ms)`)
}

function busyFor(ms: number): void {
  const end = Date.now() + ms
  while (Date.now() < end) {
    // A loop that holds the main process, as a sync read of a slow card would.
  }
}

describe('a big card does not freeze the main process', () => {
  it('the quick look of 40,000 files never blocks for more than 200 ms at a time', async () => {
    await expectNotBlocked('the quick look', () => scanCard(drive, false, { quick: true }))
  }, 20_000)

  it('the full overview of 40,000 files never blocks for more than 200 ms at a time', async () => {
    await expectNotBlocked('the full overview', () => scanCard(drive))
  }, 20_000)

  it('the games list of 40,000 files never blocks for more than 200 ms at a time', async () => {
    await expectNotBlocked('the games list', () => readLibrary(drive))
  }, 20_000)

  it('the check does fail when the main process is blocked: a deliberate 400 ms loop is refused', async () => {
    await expect(expectNotBlocked('a deliberate loop', async () => busyFor(400))).rejects.toThrow(/blocked the main process for \d+ ms/)
  }, 20_000)
})
