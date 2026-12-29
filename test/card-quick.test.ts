import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { makeTestCard } from '../scripts/make-test-card.mjs'
import { scanCard } from '../src/core/scan'
import type { Drive } from '../src/core/types'

let folder = ''
let drive: Drive

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'rk-quick-'))
  await makeTestCard(join(folder, 'card'), { games: 300, consoles: 5, pictures: 30, saves: 20 })
  drive = {
    id: '/test/quick-card',
    name: 'Quick test card',
    size: 512_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 1, mountPath: `${folder}/card/BOOT` },
      { label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: `${folder}/card/EASYROMS` }
    ]
  }
})

afterAll(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('quick first look', () => {
  it('finds the same consoles and games as the full listing on a clean card, and says sizes are pending', async () => {
    const quick = await scanCard(drive, false, { quick: true })
    const full = await scanCard(drive)
    expect(quick.sizesPending).toBe(true)
    expect(full.sizesPending).toBe(false)
    expect(quick.consoles.map((c) => [c.folder, c.games])).toEqual(full.consoles.map((c) => [c.folder, c.games]))
    expect(quick.layout).toBe(full.layout)
  })
})
