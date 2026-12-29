import { describe, expect, it } from 'vitest'
import { CARD_SPEEDS, fillTimeRange, timeLeftSeconds } from '../src/core/fill-estimate'
import { clusterBytesFor, roundedSize } from '../src/core/fill-card'

/*
 * The time before and during a fill (issue #359). The measured run: a new card copied 38.35 GB in 45,154 files in 27.4
 * minutes and checked them in 8.2 minutes. An old stock card: 9.6 MB/s and 28 small files a second; a new card 43 MB/s
 * and 83 a second.
 */
const GB = 1e9

describe('fill time before the copy', () => {
  it('matches the measured new-card run (27.4 minutes to copy, 8.2 to check)', () => {
    const range = fillTimeRange(45154, 38.35 * GB)
    expect(range.fastSeconds / 60).toBeGreaterThan(26)
    expect(range.fastSeconds / 60).toBeLessThan(29)
    expect(range.checkFastSeconds / 60).toBeGreaterThan(7.5)
    expect(range.checkFastSeconds / 60).toBeLessThan(9)
  })

  it('an old stock card is the slow end, and the range always runs fast to slow', () => {
    const range = fillTimeRange(45154, 38.35 * GB)
    expect(range.slowSeconds).toBeGreaterThan(range.fastSeconds * 3)
    expect(range.checkSlowSeconds).toBeGreaterThan(range.checkFastSeconds)
  })

  it('uses the measured card speeds', () => {
    expect(CARD_SPEEDS.new).toEqual({ bytesPerSec: 43e6, filesPerSec: 83 })
    expect(CARD_SPEEDS.stock).toEqual({ bytesPerSec: 9.6e6, filesPerSec: 28 })
  })

  it('no files, no time', () => {
    expect(fillTimeRange(0, 0).fastSeconds).toBe(0)
  })
})

describe('time left during the copy', () => {
  it('is null until there is enough done to be honest', () => {
    expect(timeLeftSeconds(2000, { files: 500, bytes: 5 * GB }, { files: 1000, bytes: 10 * GB })).toBeNull()
    expect(timeLeftSeconds(10000, { files: 5, bytes: 1e6 }, { files: 1000, bytes: 10 * GB })).toBeNull()
  })

  it('scales the time spent by the work left, at the speed so far', () => {
    // Half the work done in 60 seconds: about 60 seconds left, whatever the mix of files and bytes.
    const left = timeLeftSeconds(60000, { files: 10000, bytes: 5 * GB }, { files: 20000, bytes: 10 * GB })
    expect(left).toBeGreaterThan(58)
    expect(left).toBeLessThan(62)
  })

  it('a slow start shows a longer time left', () => {
    const fast = timeLeftSeconds(60000, { files: 10000, bytes: 5 * GB }, { files: 20000, bytes: 10 * GB })!
    const slow = timeLeftSeconds(120000, { files: 10000, bytes: 5 * GB }, { files: 20000, bytes: 10 * GB })!
    expect(slow).toBeGreaterThan(fast * 1.9)
  })
})

describe('blocks: many small files take more room', () => {
  it('a small file takes one whole block, and an empty file none', () => {
    const block = 128 * 1024
    expect(roundedSize(1024, block)).toBe(block)
    expect(roundedSize(0, block)).toBe(0)
    expect(roundedSize(block, block)).toBe(block)
    expect(roundedSize(block + 1, block)).toBe(2 * block)
  })

  it("uses the card's own block size when it reports one of 32 KB or more, else 128 KB", () => {
    expect(clusterBytesFor(32 * 1024)).toBe(32 * 1024)
    expect(clusterBytesFor(128 * 1024)).toBe(128 * 1024)
    expect(clusterBytesFor(4096)).toBe(128 * 1024)
  })
})

describe('the room a plan asks for, from a real folder', () => {
  it('many 1 KB files need one whole block each, so the room is far more than their bytes', async () => {
    const { mkdtemp, mkdir, rm, writeFile, statfs } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { planFill } = await import('../src/core/fill-card')
    const base = await mkdtemp(join(tmpdir(), 'fill-room-'))
    try {
      const src = join(base, 'src', 'roms', 'gb')
      const target = join(base, 'card', 'games')
      await mkdir(src, { recursive: true })
      await mkdir(target, { recursive: true })
      const files = 1500
      for (let i = 0; i < files; i++) await writeFile(join(src, `game-${i}.sav`), Buffer.alloc(1024, i & 255))
      const plan = await planFill(join(base, 'src', 'roms'), target)
      expect(plan.refusal).toBeNull()
      const st = await statfs(target)
      expect(plan.blockBytes).toBe(clusterBytesFor(Number(st.bsize)))
      const bytes = plan.sections.reduce((n, s) => n + s.bytes, 0)
      expect(bytes).toBe(files * 1024)
      // Each file takes one whole block; the new folder takes one more.
      expect(plan.neededBytes).toBeGreaterThanOrEqual(files * plan.blockBytes)
      expect(plan.neededBytes).toBeLessThanOrEqual(files * plan.blockBytes + 4 * plan.blockBytes)
      expect(plan.neededBytes).toBeGreaterThan(bytes * 10)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('the bytes a copy reports', () => {
  it('counts each file once: never more bytes done than the total, and the total at the end', async () => {
    const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { planFill, runFill } = await import('../src/core/fill-card')
    const base = await mkdtemp(join(tmpdir(), 'fill-bytes-'))
    try {
      const src = join(base, 'src', 'roms', 'gb')
      const target = join(base, 'card', 'games')
      await mkdir(src, { recursive: true })
      await mkdir(target, { recursive: true })
      // Two big files (streamed, read in chunks) and one small file (copied whole).
      await writeFile(join(src, 'Made up big one.gb'), Buffer.alloc(3 * 1024 * 1024, 1))
      await writeFile(join(src, 'Made up big two.gb'), Buffer.alloc(2 * 1024 * 1024 + 5, 2))
      await writeFile(join(src, 'Made up small.gb'), Buffer.alloc(4000, 3))
      const plan = await planFill(join(base, 'src', 'roms'), target)
      expect(plan.refusal).toBeNull()
      const total = 3 * 1024 * 1024 + 2 * 1024 * 1024 + 5 + 4000
      const seen: number[] = []
      const result = await runFill(plan, {
        selected: ['gb'],
        part: 'all',
        onProgress: (p) => seen.push(p.bytes)
      })
      expect(result.outcome.status).toBe('done')
      expect(Math.max(...seen)).toBeLessThanOrEqual(total)
      expect(seen.at(-1)).toBe(total)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }, 120_000)
})
