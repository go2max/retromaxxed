import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { classify, measureSpace, RootUnreadable, STUDIO_FOLDER } from '../src/core/storage-space'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-space-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function put(path: string, bytes: number): Promise<void> {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), Buffer.alloc(bytes, 1))
}

/** Adds up every regular file under a folder with no clever rules, to check the scanner against. */
async function plainTotal(dir: string): Promise<number> {
  const { lstat } = await import('node:fs/promises')
  let sum = 0
  const names = await readdir(dir, { recursive: true })
  for (const name of names) {
    const info = await lstat(join(dir, name))
    if (info.isFile()) sum += info.size
  }
  return sum
}

const controller = () => new AbortController()

describe('measureSpace', () => {
  it('totals match a plain count of the same folder', async () => {
    await put('gba/Mario.gba', 4000)
    await put('gba/images/Mario.png', 900)
    await put('gba/videos/Intro.mp4', 3000)
    await put('gba/saves/Mario.srm', 300)
    await put('psx/Crash.chd', 7000)
    await put('psx/._Crash.chd', 12)
    await put('notes.txt', 50)
    const report = await measureSpace(root, { signal: controller().signal })
    expect(report.total.bytes).toBe(await plainTotal(root))
    expect(report.complete).toBe(true)
    expect(report.consoles.map((c) => c.folder)).toEqual(['gba', 'psx'])
    expect(report.consoles[1]).toMatchObject({ name: 'PlayStation', bytes: 7012, files: 2 })
  })

  it('splits each console by type and keeps its largest files', async () => {
    await put('gba/Mario.gba', 4000)
    await put('gba/images/Mario.png', 900)
    await put('gba/videos/Intro.mp4', 3000)
    await put('gba/Mario.state1', 300)
    const gba = (await measureSpace(root, { signal: controller().signal })).consoles[0]!
    expect(gba.byType).toEqual({ games: 4000, artwork: 900, videos: 3000, saves: 300, other: 0 })
    expect(gba.largest.map((f) => f.name)).toEqual(['Mario.gba', 'videos/Intro.mp4', 'images/Mario.png', 'Mario.state1'])
    expect(gba.largest[1]!.type).toBe('videos')
  })

  it('shows the app folder as its own item and leaves it out of the console totals', async () => {
    await put('gba/Mario.gba', 100)
    await put(`${STUDIO_FOLDER}/archive/20260101-000000-abcdef/gba/Old.gba`, 500)
    const report = await measureSpace(root, { signal: controller().signal })
    expect(report.setAside).toEqual({ bytes: 500, files: 1 })
    expect(report.consoles[0]!.bytes).toBe(100)
    expect(report.total.bytes).toBe(600)
  })

  it('lists other folders and loose files separately', async () => {
    await put('Other stuff/big.bin', 800)
    await put('loose.dat', 20)
    const report = await measureSpace(root, { signal: controller().signal })
    expect(report.consoles).toEqual([])
    expect(report.other).toEqual({ bytes: 820, files: 2 })
  })

  it('handles an empty folder', async () => {
    const report = await measureSpace(root, { signal: controller().signal })
    expect(report).toMatchObject({ consoles: [], total: { bytes: 0, files: 0 }, complete: true })
  })

  it('does not follow links, and says so', async () => {
    await put('gba/Mario.gba', 100)
    await mkdir(join(root, 'elsewhere'))
    await put('elsewhere/huge.bin', 5000)
    try {
      await symlink(join(root, 'elsewhere'), join(root, 'gba', 'link'), 'dir')
    } catch {
      return // this computer may not allow links; nothing to check
    }
    const report = await measureSpace(root, { signal: controller().signal })
    expect(report.consoles[0]!.bytes).toBe(100)
    expect(report.notes.some((n) => n.includes('links were skipped'))).toBe(true)
  })

  it('reports a missing top folder as unreadable', async () => {
    await expect(measureSpace(join(root, 'gone'), { signal: controller().signal })).rejects.toBeInstanceOf(RootUnreadable)
  })

  it('stops when cancelled', async () => {
    await put('gba/Mario.gba', 100)
    const c = controller()
    c.abort()
    await expect(measureSpace(root, { signal: c.signal })).rejects.toThrow()
  })

  it('changes nothing on disk', async () => {
    await put('gba/Mario.gba', 100)
    const before = (await readdir(root, { recursive: true })).sort()
    await measureSpace(root, { signal: controller().signal })
    expect((await readdir(root, { recursive: true })).sort()).toEqual(before)
  })

  it('stays quick with 10,000 games', async () => {
    for (let i = 0; i < 10_000; i++) await put(`gba/Game ${i}.gba`, 10)
    const started = Date.now()
    const report = await measureSpace(root, { signal: controller().signal })
    expect(report.consoles[0]).toMatchObject({ files: 10_000, bytes: 100_000 })
    expect(Date.now() - started).toBeLessThan(60_000)
  }, 120_000)
})

describe('classify', () => {
  it('sorts by name and console', () => {
    expect(classify('Mario.gba', 'gba')).toBe('games')
    expect(classify('Mario.gba', null)).toBe('other')
    expect(classify('Shot.PNG', 'gba')).toBe('artwork')
    expect(classify('Intro.MKV', 'psx')).toBe('videos')
    expect(classify('Mario.srm', 'gba')).toBe('saves')
    expect(classify('._Mario.gba', 'gba')).toBe('games')
    expect(classify('readme', 'gba')).toBe('other')
  })
})
