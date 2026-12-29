import { rm, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SECTOR_BYTES } from '../src/core/chd'
import { scanShrink } from '../src/core/disc-shrink'
import { parseGdi, planGdi } from '../src/core/gdi'
import { SAMPLE_GDI, SAMPLE_HEADER, sampleFiles, sampleSector } from './fixtures/gdrom/sample'
import { decodeSectors, expectSameTracks, FIXTURE, LOGICAL_FRAMES, newCard, putSample, type Card } from './gdrom-helpers'

/* The .gdi sheet, its layout, the refusals, and the chdman-made fixture read back. No conversion here, so it is quick. */

let card: Card

beforeEach(async () => {
  card = await newCard()
})

afterEach(async () => {
  await rm(card.root, { recursive: true, force: true })
})

describe('reading the sheet and planning its layout', () => {
  it('reads the three track lines, the quoted names and the pad after track 1', () => {
    const parsed = parseGdi(SAMPLE_GDI)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.sheet.tracks.map((t) => [t.number, t.start, t.kind, t.name])).toEqual([
      [1, 0, 'data', 'track01.bin'],
      [2, 45000, 'data', 'track02.raw'],
      [3, 45150, 'audio', 'track03.raw']
    ])
    const quoted = parseGdi('1\n1 0 4 2352 "Dream Game (USA) track 01.bin" 0\n')
    expect(quoted.ok && quoted.sheet.tracks[0]!.name).toBe('Dream Game (USA) track 01.bin')
    const sizes = [...sampleFiles().values()].map((b) => b.length)
    const plan = planGdi(parsed.sheet, sizes)
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    expect(plan.tracks.map((t) => [t.number, t.type, t.frames, t.gap])).toEqual([
      [1, 'MODE1_RAW', 45000, 44900],
      [2, 'MODE1_RAW', 150, 0],
      [3, 'AUDIO', 30, 0]
    ])
  })

  it('refuses a sheet it does not know, and says why', () => {
    const cases: [string, RegExp][] = [
      ['2\n1 0 4 2352 a.bin 0\n', /lists 2 tracks but has 1/],
      ['1\n1 0 4 2048 a.bin 0\n', /2048-byte sectors/],
      ['1\n1 0 4 2352 a.bin 512\n', /starts inside its file/],
      ['1\n1 0 2 2352 a.bin 0\n', /type this app doesn't read/],
      ['2\n2 0 4 2352 a.bin 0\n1 45000 0 2352 b.raw 0\n', /numbered 1, 2, 3 in order/],
      ['2\n1 0 4 2352 a.bin 0\n2 45000 0 2352 A.bin 0\n', /same file/],
      ['', /is empty/],
      ['x\n', /does not start with a track count/]
    ]
    for (const [text, why] of cases) {
      const parsed = parseGdi(text)
      expect(parsed.ok, text).toBe(false)
      if (!parsed.ok) expect(parsed.reason, text).toMatch(why)
    }
  })

  it('refuses a layout the format does not allow, and names the track', () => {
    const sizes = (frames: number[]) => frames.map((f) => f * SECTOR_BYTES)
    const layout = (starts: number[]) => {
      const p = parseGdi(`${starts.length}\n${starts.map((s, i) => `${i + 1} ${s} ${i === 2 ? 0 : 4} 2352 t${i + 1}.bin 0`).join('\n')}\n`)
      if (!p.ok) throw new Error(p.reason)
      return p.sheet
    }
    // Track 2 before the high-density area.
    expect(planGdi(layout([0, 44000, 44150]), sizes([100, 150, 30]))).toMatchObject({ ok: false, reason: expect.stringMatching(/before the high-density area/) })
    // Track 2 not at frame 45000 (a gap after track 1 that is not the pad).
    expect(planGdi(layout([0, 45100, 45250]), sizes([100, 150, 30]))).toMatchObject({ ok: false, reason: expect.stringMatching(/must start at frame 45000/) })
    // Track 1 longer than the single-density area.
    expect(planGdi(layout([0, 45000, 91000]), sizes([46000, 150, 30]))).toMatchObject({ ok: false, reason: expect.stringMatching(/runs into the high-density area/) })
    // A gap between later tracks could be a track cut short, so it is refused.
    expect(planGdi(layout([0, 45000, 45200]), sizes([100, 150, 30]))).toMatchObject({ ok: false, reason: expect.stringMatching(/doesn't follow track 2 directly/) })
    // A file that is not a whole number of raw sectors.
    expect(planGdi(layout([0, 45000, 45150]), [100 * SECTOR_BYTES + 1, 150 * SECTOR_BYTES, 30 * SECTOR_BYTES])).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not a whole number of raw CD sectors/)
    })
    // A missing track file.
    expect(planGdi(layout([0, 45000, 45150]), sizes([100, 150]))).toMatchObject({ ok: false, reason: expect.stringMatching(/missing/) })
  })
})

describe('a made-up Dreamcast .gdi on the card: what the scan offers and refuses', () => {
  it('offers the sample disc with a size estimate', async () => {
    await putSample(card)
    const before = await decodeSectors(FIXTURE).then(() => null)
    expect(before).toBeNull()
    const scan = await scanShrink(card.drive)
    const game = scan.games.find((g) => g.title === 'Dream Game (USA)')!
    expect(game.ok, game.reason).toBe(true)
    expect(game.discs[0]!.chdName).toBe('Dream Game (USA).chd')
    expect(game.estimateBytes).not.toBeNull()
  })

  it('refuses a disc whose first sector lacks the Dreamcast header, and names the disc', async () => {
    await putSample(card, 'No Header (USA)', (files) => {
      const first = sampleSector(false, 0, 1)
      first.fill(0, 16, 16 + SAMPLE_HEADER.length)
      files.set('track01.bin', Buffer.concat([first, files.get('track01.bin')!.subarray(SECTOR_BYTES)]))
    })
    const scan = await scanShrink(card.drive)
    const game = scan.games.find((g) => g.title === 'No Header (USA)')!
    expect(game.ok).toBe(false)
    expect(game.reason).toMatch(/Dreamcast header/)
  })

  it('refuses a track cut short in the middle of the disc, and names it', async () => {
    await putSample(card, 'Cut Track (USA)')
    await truncate(join(card.games, 'dreamcast', 'track02.raw'), 149 * SECTOR_BYTES)
    const scan = await scanShrink(card.drive)
    const game = scan.games.find((g) => g.title === 'Cut Track (USA)')!
    expect(game.ok).toBe(false)
    expect(game.reason).toMatch(/Track 3 doesn't follow track 2 directly/)
  })

  it('refuses a disc with a track file missing, and names the file', async () => {
    await putSample(card, 'Lost Track (USA)')
    await rm(join(card.games, 'dreamcast', 'track03.raw'))
    const scan = await scanShrink(card.drive)
    const game = scan.games.find((g) => g.title === 'Lost Track (USA)')!
    expect(game.ok).toBe(false)
    expect(game.reason).toMatch(/track03\.raw is missing/)
  })
})

describe('the chdman-made fixture, read with no chdman', () => {
  it('reads to the same tracks, with the pad where chdman puts it and zero subcode', async () => {
    const decoded = await decodeSectors(FIXTURE)
    expect(decoded.frames).toBe(LOGICAL_FRAMES)
    expect(decoded.subcodeBytes).toBe(0)
    expect(decoded.tracks).toEqual(['1|MODE1_RAW|45000|44900', '2|MODE1_RAW|150|0', '3|AUDIO|30|0'])
    expectSameTracks(decoded.sectors, sampleFiles())
  })
})

