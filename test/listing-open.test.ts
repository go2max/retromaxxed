import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mapInOrder, OPEN_AT_ONCE } from '../src/core/listing'
import { readLibrary } from '../src/core/library'
import type { Drive } from '../src/core/types'

// Opening files for titles runs up to 8 at a time, and the results must match a one-at-a-time run.

describe('mapInOrder: up to a set number at once, results in item order', () => {
  it('never runs more than the limit at once, and does use all of it', async () => {
    let running = 0
    let most = 0
    const items = Array.from({ length: 60 }, (_, i) => i)
    await mapInOrder(items, 8, async (i) => {
      running++
      most = Math.max(most, running)
      // Uneven waits, so the lanes finish in a different order from the items.
      await new Promise((resolve) => setTimeout(resolve, (i * 7) % 5))
      running--
      return i
    })
    expect(most).toBe(8)
  })

  it('returns the results in the order of the items, whichever finishes first', async () => {
    const items = Array.from({ length: 40 }, (_, i) => `file-${i}`)
    const out = await mapInOrder(items, 8, async (name) => {
      const index = Number(name.slice(5))
      await new Promise((resolve) => setTimeout(resolve, (40 - index) % 6))
      return `${name}:read`
    })
    expect(out).toEqual(items.map((name) => `${name}:read`))
  })

  it('gives the same answers as one at a time, and handles an empty list', async () => {
    const items = [3, 1, 4, 1, 5, 9, 2, 6]
    const work = async (n: number) => n * n
    const sequential: number[] = []
    for (const n of items) sequential.push(await work(n))
    expect(await mapInOrder(items, 8, work)).toEqual(sequential)
    expect(await mapInOrder([], 8, work)).toEqual([])
  })

  it('a limit of one runs them one after another', async () => {
    let running = 0
    let most = 0
    await mapInOrder([1, 2, 3], 1, async (n) => {
      running++
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 1))
      running--
      return n
    })
    expect(most).toBe(1)
  })
})

describe('reading titles from disc sheets with many files at once', () => {
  it('the games list opens up to eight files at once', () => {
    expect(OPEN_AT_ONCE).toBe(8)
  })

  let base = ''
  const GAMES = 30

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'rk3326-listing-open-'))
    const psx = join(base, 'card', 'EASYROMS', 'psx')
    await mkdir(psx, { recursive: true })
    // Thirty games, each a sheet that points at its own track. The track is hidden and the sheet is the game.
    for (let i = 0; i < GAMES; i++) {
      const n = String(i).padStart(2, '0')
      await writeFile(join(psx, `game-${n}.bin`), Buffer.alloc(2048, i))
      await writeFile(join(psx, `game-${n}.cue`), `FILE "game-${n}.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n`)
    }
    // One sheet that points nowhere useful, to see that a broken one is still listed as a game.
    await writeFile(join(psx, 'broken.cue'), 'this is not a sheet\n')
  })

  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true })
  })

  it('lists each sheet as one game, hides its track, and keeps the broken sheet', async () => {
    const drive = {
      id: '/test/listing-open',
      name: 'Test card',
      size: 1,
      bus: 'usb',
      removable: true,
      system: false,
      partitions: [
        { label: 'BOOT', filesystem: 'vfat', size: 1, mountPath: join(base, 'card', 'BOOT') },
        { label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: join(base, 'card', 'EASYROMS') }
      ]
    } as unknown as Drive
    const library = await readLibrary(drive)
    const ids = library.games.map((g) => g.id)
    expect(ids).toHaveLength(GAMES + 1)
    expect(ids).toContain('psx/game-00.cue')
    expect(ids).toContain('psx/game-29.cue')
    expect(ids).toContain('psx/broken.cue')
    expect(ids.some((id) => id.endsWith('.bin'))).toBe(false)
    // Same answer every time, in the same order.
    expect((await readLibrary(drive)).games.map((g) => g.id)).toEqual(ids)
  })
})
