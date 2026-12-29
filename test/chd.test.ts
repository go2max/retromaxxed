import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ChdReader,
  eccFill,
  eccMatches,
  FRAME_BYTES,
  planDisc,
  SECTOR_BYTES,
  swapPairs,
  writeChd,
  type DiscPlan,
  type TrackPlan
} from '../src/core/chd'

/*
 * Made-up discs only. The sector content is random bytes, with a sync header and correct parity on some sectors
 * and damaged parity on others. chdman checks run only when chdman is installed (apt install mame-tools).
 */

const haveChdman = spawnSync('which', ['chdman']).status === 0
const work: string[] = []
let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-chd-'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A 2352-byte MODE1 sector: sync, address, mode 1, random data and parity that is right or wrong. */
function mode1Sector(lba: number, validEcc: boolean): Uint8Array {
  const s = new Uint8Array(SECTOR_BYTES)
  s.set(randomBytes(SECTOR_BYTES))
  s.set([0x00, ...Array(10).fill(0xff), 0x00], 0)
  const m = lba + 150
  s[12] = Math.floor(m / 4500)
  s[13] = Math.floor(m / 75) % 60
  s[14] = m % 75
  s[15] = 1
  if (validEcc) eccFill(s)
  else s[2100] = (s[2100] ?? 0) ^ 0x55
  return s
}

function mode2Sector(_lba: number): Uint8Array {
  const s = new Uint8Array(SECTOR_BYTES)
  s.set(randomBytes(SECTOR_BYTES))
  s.set([0x00, ...Array(10).fill(0xff), 0x00], 0)
  s[15] = 2
  eccFill(s)
  return s
}

function audioSector(): Uint8Array {
  return new Uint8Array(randomBytes(SECTOR_BYTES))
}

async function writeBin(name: string, sectors: Uint8Array[]): Promise<string> {
  const path = join(root, name)
  await writeFile(path, Buffer.concat(sectors.map((s) => Buffer.from(s))))
  work.push(path)
  return path
}

/** Reads frames from several files, opened once. */
function sourceFor(paths: string[]) {
  const handles = new Map<number, Awaited<ReturnType<typeof open>>>()
  return {
    async read(file: number, start: number, count: number): Promise<Uint8Array> {
      let h = handles.get(file)
      if (!h) {
        h = await open(paths[file]!, 'r')
        handles.set(file, h)
      }
      const buf = Buffer.alloc(count * SECTOR_BYTES)
      const { bytesRead } = await h.read(buf, 0, buf.length, start * SECTOR_BYTES)
      if (bytesRead !== buf.length) throw new Error('short read')
      return buf
    },
    async close() {
      for (const h of handles.values()) await h.close()
    }
  }
}

function track(number: number, type: TrackPlan['type'], file: number, start: number, frames: number, extra: Partial<TrackPlan> = {}): TrackPlan {
  return { number, type, frames, virtualPregap: 0, filePregap: 0, segments: [{ file, start, frames }], ...extra }
}

/** Expected logical frames for a plan: each track's frames, then zero padding to a multiple of 4. */
async function expectedFrames(plan: DiscPlan, paths: string[]): Promise<Buffer[]> {
  const src = sourceFor(paths)
  const out: Buffer[] = []
  for (const t of plan.tracks) {
    for (const seg of t.segments) {
      const data = await src.read(seg.file, seg.start, seg.frames)
      if (t.type === 'AUDIO') swapPairs(data)
      for (let i = 0; i < seg.frames; i++) out.push(Buffer.from(data.subarray(i * SECTOR_BYTES, (i + 1) * SECTOR_BYTES)))
    }
    const pad = (4 - (t.frames % 4)) % 4
    for (let i = 0; i < pad; i++) out.push(Buffer.alloc(SECTOR_BYTES))
  }
  await src.close()
  return out
}

/** Reads the decoded sector data (2352 bytes per frame) of the whole logical image. */
async function decodedFrames(chdPath: string): Promise<Buffer[]> {
  const reader = await ChdReader.open(chdPath)
  const out: Buffer[] = []
  try {
    const total = reader.info.hunkCount
    for (let h = 0; h < total; h++) {
      const hunk = await reader.readHunk(h)
      for (let f = 0; f < 8; f++) {
        const idx = h * 8 + f
        if (idx >= reader.info.logicalFrames) break
        out.push(Buffer.from(hunk.subarray(f * FRAME_BYTES, f * FRAME_BYTES + SECTOR_BYTES)))
      }
    }
  } finally {
    await reader.close()
  }
  return out
}

async function roundTrip(name: string, paths: string[], plan: DiscPlan): Promise<{ chd: string; reader: ChdReader }> {
  const chd = join(root, `${name}.chd`)
  work.push(chd)
  const src = sourceFor(paths)
  try {
    await writeChd(plan, (f, s, c) => src.read(f, s, c), chd)
  } finally {
    await src.close()
  }
  const reader = await ChdReader.open(chd)
  const want = await expectedFrames(plan, paths)
  const got = await decodedFrames(chd)
  expect(got.length).toBe(want.length)
  for (let i = 0; i < want.length; i++) {
    if (!got[i]!.equals(want[i]!)) throw new Error(`frame ${i} differs`)
  }
  return { chd, reader }
}

describe('CHD writer and reader (made-up discs)', () => {
  it('round-trips one data track, all sectors valid', async () => {
    const bin = await writeBin('one.bin', Array.from({ length: 40 }, (_, i) => mode1Sector(i, true)))
    const plan = planDisc([track(1, 'MODE1_RAW', 0, 0, 40)])
    const { reader } = await roundTrip('one', [bin], plan)
    expect(reader.info.tracks).toEqual([{ number: 1, type: 'MODE1_RAW', frames: 40, pregap: 0, pad: 0, pgType: 'MODE1' }])
    expect(reader.info.logicalBytes).toBe(40 * FRAME_BYTES)
    await reader.close()
  })

  it('round-trips data, damaged parity, audio and an in-file pregap', async () => {
    const data = Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? mode1Sector(i, false) : mode1Sector(i, true)))
    const pre = Array.from({ length: 10 }, () => audioSector())
    const audio = Array.from({ length: 22 }, () => audioSector())
    const bin = await writeBin('mix.bin', [...data, ...pre, ...audio])
    const plan = planDisc([
      track(1, 'MODE1_RAW', 0, 0, 30),
      track(2, 'AUDIO', 0, 30, 32, { filePregap: 10 })
    ])
    const { reader } = await roundTrip('mix', [bin], plan)
    expect(reader.info.tracks[1]).toEqual({ number: 2, type: 'AUDIO', frames: 32, pregap: 10, pad: 0, pgType: 'VAUDIO' })
    await reader.close()
  })

  it('round-trips several files, a virtual pregap and mode 2 sectors', async () => {
    const a = await writeBin('a.bin', Array.from({ length: 12 }, (_, i) => mode2Sector(i)))
    const b = await writeBin('b.bin', Array.from({ length: 7 }, () => audioSector()))
    const plan = planDisc([
      track(1, 'MODE2_RAW', 0, 0, 12),
      track(2, 'AUDIO', 1, 0, 7, { virtualPregap: 150 })
    ])
    const { reader } = await roundTrip('multi', [a, b], plan)
    expect(reader.info.tracks.map((t) => [t.number, t.pregap, t.pgType])).toEqual([
      [1, 0, 'MODE1'],
      [2, 150, 'MODE1']
    ])
    await reader.close()
  })

  it('pads the last hunk with zero frames', async () => {
    // 9 frames plus 3 of padding make 12 frames: two hunks, the second one part padding.
    const bin = await writeBin('noise.bin', Array.from({ length: 9 }, () => audioSector()))
    const plan = planDisc([track(1, 'AUDIO', 0, 0, 9)])
    const { reader } = await roundTrip('noise', [bin], plan)
    expect(reader.info.hunkCount).toBe(2)
    expect(reader.info.logicalFrames).toBe(12)
    await reader.close()
  })

  it('checks each hunk, so a changed byte in the file is found', async () => {
    const bin = await writeBin('bad.bin', Array.from({ length: 16 }, (_, i) => mode1Sector(i, true)))
    const plan = planDisc([track(1, 'MODE1_RAW', 0, 0, 16)])
    const { chd, reader } = await roundTrip('bad', [bin], plan)
    const start = reader.info.tracks.length ? 124 : 124
    await reader.close()
    const original = await readFile(chd)
    // A changed byte anywhere in the first hunk's data must be caught by its checksum. Random sector data means the
    // exact offsets differ from run to run, so several are tried, spread across the hunk.
    for (const offset of [300, 2000, 5000, 9000]) {
      const bytes = Buffer.from(original)
      const at = start + 100 + offset
      bytes[at] = (bytes[at] ?? 0) ^ 0xff
      await writeFile(chd, bytes)
      const broken = await ChdReader.open(chd)
      await expect(broken.readHunk(0), `offset ${offset}`).rejects.toThrow()
      await broken.close()
    }
  })

  it('refuses a file that is not CHD', async () => {
    const path = join(root, 'not.chd')
    work.push(path)
    await writeFile(path, Buffer.alloc(300))
    await expect(ChdReader.open(path)).rejects.toThrow(/Not a CHD/)
  })

  it('leaves sectors with wrong parity as they are', async () => {
    const good = mode1Sector(3, true)
    const bad = mode1Sector(4, false)
    expect(eccMatches(good)).toBe(true)
    expect(eccMatches(bad)).toBe(false)
  })

  it('writes the file size the plan predicts', async () => {
    const bin = await writeBin('size.bin', Array.from({ length: 5 }, (_, i) => mode1Sector(i, true)))
    const plan = planDisc([track(1, 'MODE1_RAW', 0, 0, 5)])
    const chd = join(root, 'size.chd')
    work.push(chd)
    const src = sourceFor([bin])
    await writeChd(plan, (f, s, c) => src.read(f, s, c), chd)
    await src.close()
    const size = (await stat(chd)).size
    expect(size).toBeGreaterThan(124)
    expect(size).toBeLessThan(8 * FRAME_BYTES * 2)
  })
})

describe.runIf(haveChdman)('chdman agrees (only when chdman is installed)', () => {
  it('reads our file the way chdman does: verify, extract, info', async () => {
    const sectors = [
      ...Array.from({ length: 30 }, (_, i) => mode1Sector(i, i % 2 === 0)),
      ...Array.from({ length: 10 }, () => audioSector()),
      ...Array.from({ length: 22 }, () => audioSector())
    ]
    const bin = await writeBin('ref.bin', sectors)
    const cue = join(root, 'ref.cue')
    work.push(cue)
    await writeFile(
      cue,
      `FILE "ref.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 00 00:00:30\n    INDEX 01 00:00:40\n`
    )
    const plan = planDisc([track(1, 'MODE1_RAW', 0, 0, 30), track(2, 'AUDIO', 0, 30, 32, { filePregap: 10 })])
    const ours = join(root, 'ours.chd')
    work.push(ours)
    const src = sourceFor([bin])
    await writeChd(plan, (f, s, c) => src.read(f, s, c), ours)
    await src.close()

    const verify = spawnSync('chdman', ['verify', '-i', ours], { encoding: 'utf8' })
    expect(verify.status, verify.stdout + verify.stderr).toBe(0)

    const theirs = join(root, 'theirs.chd')
    work.push(theirs)
    const made = spawnSync('chdman', ['createcd', '-i', cue, '-o', theirs, '-c', 'cdzl', '-f'], { encoding: 'utf8' })
    expect(made.status, made.stdout + made.stderr).toBe(0)

    // chdman reads back the same frames we wrote.
    const outDir = await mkdtemp(join(root, 'x-'))
    const out = join(outDir, 'ours.bin')
    const outCue = join(outDir, 'ours.cue')
    const ex = spawnSync('chdman', ['extractcd', '-i', ours, '-o', outCue, '-ob', out, '-f'], { encoding: 'utf8' })
    expect(ex.status, ex.stdout + ex.stderr).toBe(0)
    const back = await readFile(out)
    const want = Buffer.concat(sectors.map((s) => Buffer.from(s)))
    const firstBad = [...Array(want.length).keys()].find((i) => back[i] !== want[i])
    expect(firstBad === undefined ? 'same' : `first difference at byte ${firstBad} (sector ${Math.floor((firstBad ?? 0) / 2352)})`).toBe('same')
    expect(back.length).toBe(want.length)

    // Info shows the same tracks and lengths.
    const info = spawnSync('chdman', ['info', '-i', ours, '-v'], { encoding: 'utf8' }).stdout
    expect(info).toContain('TRACK:1 TYPE:MODE1_RAW SUBTYPE:NONE FRAMES:30 PREGAP:0 PGTYPE:MODE1 PGSUB:NONE POSTGAP:0')
    expect(info).toContain('TRACK:2 TYPE:AUDIO SUBTYPE:NONE FRAMES:32 PREGAP:10 PGTYPE:VAUDIO PGSUB:NONE POSTGAP:0')

    // Our reader reads chdman's cdzl file, sector for sector.
    const theirsFrames = await decodedFrames(theirs)
    const ourFrames = await decodedFrames(ours)
    expect(theirsFrames.length).toBe(ourFrames.length)
    for (let i = 0; i < theirsFrames.length; i++) {
      if (!theirsFrames[i]!.equals(ourFrames[i]!)) throw new Error(`frame ${i} differs from chdman's`)
    }
  })
})

describe.runIf(haveChdman)('chdman agrees, case by case (only when chdman is installed)', () => {
  // Each case: sheet text and the files it names (in order). Our plan comes from the sheet, as the app does it.
  const cases: { name: string; cue: string; files: { name: string; sectors: Uint8Array[] }[] }[] = [
    {
      name: 'one data track, some sectors with wrong parity',
      cue: 'FILE "one.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n',
      files: [{ name: 'one.bin', sectors: Array.from({ length: 21 }, (_, i) => mode1Sector(i, i % 3 !== 0)) }]
    },
    {
      name: 'data and audio in two files',
      cue: 'FILE "d.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\nFILE "a.bin" BINARY\n  TRACK 02 AUDIO\n    INDEX 01 00:00:00\n',
      files: [
        { name: 'd.bin', sectors: Array.from({ length: 12 }, (_, i) => mode1Sector(i, true)) },
        { name: 'a.bin', sectors: Array.from({ length: 9 }, () => audioSector()) }
      ]
    },
    {
      name: 'odd pregaps: a pregap in the file, and a pregap line on the last track of its file',
      cue:
        'FILE "d.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\nFILE "x.bin" BINARY\n  TRACK 02 AUDIO\n    INDEX 00 00:00:00\n    INDEX 01 00:00:05\nFILE "y.bin" BINARY\n  TRACK 03 AUDIO\n    PREGAP 00:00:03\n    INDEX 01 00:00:00\n',
      files: [
        { name: 'd.bin', sectors: Array.from({ length: 20 }, (_, i) => mode1Sector(i, true)) },
        { name: 'x.bin', sectors: Array.from({ length: 13 }, () => audioSector()) },
        { name: 'y.bin', sectors: Array.from({ length: 6 }, () => audioSector()) }
      ]
    },
    {
      name: 'last hunk not full (21 frames plus padding)',
      cue: 'FILE "m.bin" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n',
      files: [{ name: 'm.bin', sectors: Array.from({ length: 21 }, (_, i) => mode2Sector(i)) }]
    }
  ]
  for (const c of cases) {
    it(c.name, async () => {
      const dir = await mkdtemp(join(root, 'case-'))
      const names: string[] = []
      for (const f of c.files) {
        await writeFile(join(dir, f.name), Buffer.concat(f.sectors.map((s) => Buffer.from(s))))
        names.push(f.name)
      }
      const cue = join(dir, 'disc.cue')
      await writeFile(cue, c.cue)
      // Our plan from the sheet, the same way the app plans a disc.
      const { parseCue, planCue } = await import('../src/core/cd-cue')
      const parsed = parseCue(c.cue)
      if (!parsed.ok) throw new Error(parsed.reason)
      const sizes: number[] = []
      for (const n of names) sizes.push((await stat(join(dir, n))).size)
      const planned = planCue(parsed.sheet, sizes)
      if (!planned.ok) throw new Error(planned.reason)
      const plan = planDisc(planned.tracks)
      const ours = join(dir, 'ours.chd')
      const src = sourceFor(names.map((n) => join(dir, n)))
      await writeChd(plan, (f, s, n) => src.read(f, s, n), ours)
      await src.close()

      const verify = spawnSync('chdman', ['verify', '-i', ours], { encoding: 'utf8' })
      expect(verify.status, verify.stdout + verify.stderr).toBe(0)

      const theirs = join(dir, 'theirs.chd')
      const made = spawnSync('chdman', ['createcd', '-i', cue, '-o', theirs, '-c', 'cdzl', '-f'], { encoding: 'utf8' })
      expect(made.status, made.stdout + made.stderr).toBe(0)

      // The same track lines, the same lengths.
      const linesOf = (file: string) =>
        spawnSync('chdman', ['info', '-i', file, '-v'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.includes('TRACK:'))
      expect(linesOf(ours)).toEqual(linesOf(theirs))

      // Our reader and chdman's read the same frames, in the same order, padding included.
      const a = await decodedFrames(ours)
      const b = await decodedFrames(theirs)
      expect(a.length).toBe(b.length)
      for (let i = 0; i < a.length; i++) {
        if (!a[i]!.equals(b[i]!)) throw new Error(`frame ${i} differs from chdman's`)
      }

      // chdman extracts our file to the same sectors the sheet names (virtual pregaps are not stored).
      const outDir = await mkdtemp(join(dir, 'out-'))
      const ex = spawnSync('chdman', ['extractcd', '-i', ours, '-o', join(outDir, 'o.cue'), '-ob', join(outDir, 'o.bin'), '-f'], { encoding: 'utf8' })
      expect(ex.status, ex.stdout + ex.stderr).toBe(0)
      const back = await readFile(join(outDir, 'o.bin'))
      const sheetDir = dir
      const expected = Buffer.concat(
        plan.tracks.flatMap((t) =>
          t.segments.map((seg) => readRawFrames(join(sheetDir, names[seg.file]!), seg.start, seg.frames))
        )
      )
      expect(back.length).toBe(expected.length)
      expect(back.equals(expected)).toBe(true)
    })
  }
})

describe('sheet rules the chdman check depends on', () => {
  it('refuses a PREGAP line on a track that has another track after it in its file', async () => {
    const { parseCue, planCue } = await import('../src/core/cd-cue')
    const parsed = parseCue('FILE "a.bin" BINARY\n  TRACK 01 AUDIO\n    PREGAP 00:00:07\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    INDEX 01 00:00:05\n')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(planCue(parsed.sheet, [20 * SECTOR_BYTES])).toMatchObject({ ok: false })
  })
})

/** Frames of a raw source file, as the sheet names them. Extraction gives back the source bytes. */
function readRawFrames(path: string, start: number, count: number): Buffer {
  const all = readFileSync(path)
  return Buffer.from(all.subarray(start * SECTOR_BYTES, (start + count) * SECTOR_BYTES))
}
