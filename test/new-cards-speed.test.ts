import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { measureNewCard, NEW_CARDS_SPEED_FOLDER } from '../src/core/new-cards-speed'
import { speedResultStore } from '../src/core/speed-results'
import type { Drive } from '../src/core/types'

/*
 * The speed test runs on a folder that stands in for a new card's games part. Nothing here touches a real disk: the
 * "card" is a folder the test makes, and the data folder is another one. Test size is 1 MB (the app uses 256 MB or less).
 */
let base = ''
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'new-speed-'))
})
afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true })
})

const cardFolder = async (name: string): Promise<string> => {
  const dir = join(base, `card-${name}`)
  await mkdir(dir, { recursive: true })
  return dir
}
const cardOf = (mount: string): Drive => ({
  id: '/dev/sdq',
  name: 'Reader',
  size: 16 * 1024 * 1024 * 1024,
  bus: 'usb',
  removable: true,
  system: false,
  partitions: [{ label: 'ROMS2', filesystem: 'exfat', size: 16 * 1024 * 1024 * 1024, mountPath: mount }]
})

describe('the speed of a new card, after its check', () => {
  it('measures the card with the app speed test, stores the result, and leaves no test files on the card', async () => {
    const mount = await cardFolder('measure')
    const data = join(base, 'data-measure')
    const r = await measureNewCard({
      drive: cardOf(mount),
      computerFolders: [],
      dataFolder: data,
      label: 'New games card',
      signal: new AbortController().signal,
      progress: () => undefined,
      testBytes: 1024 * 1024
    })
    expect(r.status).toBe('measured')
    if (r.status !== 'measured') return
    expect(r.result.bigWriteMBps).toBeGreaterThan(0)
    expect(r.result.cardBytes).toBe(16 * 1024 * 1024 * 1024)
    expect(await readdir(mount)).toEqual([])
    const stored = await speedResultStore(join(data, NEW_CARDS_SPEED_FOLDER)).load()
    expect(stored.ok && stored.results.map((x) => x.id)).toEqual([r.result.id])
  })

  it('a folder on this computer is not a card: nothing is tested', async () => {
    const mount = await cardFolder('home')
    const r = await measureNewCard({
      drive: cardOf(mount),
      computerFolders: [mount],
      dataFolder: join(base, 'data-home'),
      label: 'x',
      signal: new AbortController().signal,
      progress: () => undefined,
      testBytes: 1024 * 1024
    })
    expect(r.status).toBe('not-measured')
    expect(await readdir(mount)).toEqual([])
  })

  it('a stop during the test: not measured, and the test files are removed', async () => {
    const mount = await cardFolder('stop')
    const controller = new AbortController()
    const r = await measureNewCard({
      drive: cardOf(mount),
      computerFolders: [],
      dataFolder: join(base, 'data-stop'),
      label: 'x',
      signal: controller.signal,
      progress: () => controller.abort(),
      testBytes: 1024 * 1024
    })
    expect(r.status).toBe('not-measured')
    expect(await readdir(mount)).toEqual([])
  })
})
