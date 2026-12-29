// Counts file calls, not seconds, so this test can't be flaky on a busy computer.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeTestCard } from '../scripts/make-test-card.mjs'
import { scanCard } from '../src/core/scan'
import { scanShared } from '../src/main/scan-share'
import type { CardReport, Drive } from '../src/core/types'

const calls = vi.hoisted(() => ({ n: 0 }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const counted = <F extends (...args: never[]) => unknown>(fn: F): F =>
    ((...args: never[]) => {
      calls.n++
      return fn(...args)
    }) as F
  return {
    ...real,
    stat: counted(real.stat),
    lstat: counted(real.lstat),
    readdir: counted(real.readdir),
    readFile: counted(real.readFile),
    open: counted(real.open)
  }
})

const GAMES = 600
const SAVES = 60
let folder = ''
let drive: Drive

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'rk-scan-calls-'))
  await makeTestCard(folder, { games: GAMES, consoles: 6, pictures: 100, saves: SAVES })
  drive = {
    id: '/test/small-card',
    name: 'Small test card',
    size: 512_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [
      { label: 'BOOT', filesystem: 'vfat', size: 1, mountPath: `${folder}/BOOT` },
      { label: 'EASYROMS', filesystem: 'vfat', size: 1, mountPath: `${folder}/EASYROMS` }
    ]
  }
})

afterAll(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('file calls on a card scan', () => {
  it('one scan makes about one size check per game file, and no more', async () => {
    calls.n = 0
    const report: CardReport = await scanCard(drive)
    const found = report.consoles.reduce((sum, c) => sum + c.games, 0)
    expect(found).toBe(GAMES)
    // Each game file gets one size check. Saves and game lists add a few more. Pictures are in a skipped folder.
    expect(calls.n).toBeGreaterThanOrEqual(GAMES)
    expect(calls.n).toBeLessThanOrEqual(GAMES + SAVES * 3 + 200)
  })

  it('two scans that start together make the calls of one', async () => {
    calls.n = 0
    await scanCard(drive)
    const single = calls.n
    calls.n = 0
    const run = () => scanCard(drive)
    await Promise.all([scanShared(drive, run), scanShared(drive, run)])
    expect(calls.n).toBe(single)
  })
})
