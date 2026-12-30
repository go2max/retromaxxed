import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listChanges, undoChange } from '../src/core/changes'
import { ChdReader, eccFill } from '../src/core/chd'
import { parseCue, planCue, parseMsf } from '../src/core/cd-cue'
import { repointPaths } from '../src/core/gamelist-edit'
import { scanShrink, convertDisc, shrinkConsoles } from '../src/core/disc-shrink'
import { tool } from '../src/main/tools/disc-playlists'
import type { ToolContext } from '../src/core/tool-types'
import type { Drive } from '../src/core/types'

/*
 * Made-up discs only: random sectors, a sync header and parity on the data sectors, a volume header in sector 16.
 * Every test works on its own card folder in the system's temp folder. Names include quotes-free capitals and an
 * apostrophe, which Windows allows.
 */

const SECTOR = 2352
let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'studio-shrink-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'shrink-card',
    name: 'Shrink card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A MODE2 sector: sync, mode 2, subheader, random data; parity on. Sector 16 holds a volume header. */
function mode2(i: number, blocks: number): Buffer {
  const s = new Uint8Array(SECTOR)
  s.set(randomBytes(SECTOR))
  s.set([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0], 0)
  s[15] = 2
  if (i === 16) {
    s[24] = 1
    s.set(Buffer.from('CD001', 'latin1'), 25)
    s[24 + 80] = blocks & 0xff
    s[24 + 81] = (blocks >> 8) & 0xff
    s[24 + 82] = (blocks >> 16) & 0xff
    s[24 + 83] = (blocks >>> 24) & 0xff
  } else eccFill(s)
  return Buffer.from(s)
}

function audio(): Buffer {
  return randomBytes(SECTOR)
}

/** A two-track disc: data (MODE2) and audio with a pregap in the file. */
function discBytes(dataFrames: number, audioFrames: number, pregap: number, blocks: number): Buffer {
  const data = Array.from({ length: dataFrames }, (_, i) => mode2(i, blocks))
  const pre = Array.from({ length: pregap }, () => audio())
  const tune = Array.from({ length: audioFrames }, () => audio())
  return Buffer.concat([...data, ...pre, ...tune])
}

const DISC_CUE = (bin: string) =>
  `FILE "${bin}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n  TRACK 02 AUDIO\r\n    INDEX 00 00:00:40\r\n    INDEX 01 00:00:45\r\n`

async function put(rel: string, content: Buffer | string): Promise<string> {
  const abs = join(games, ...rel.split('/'))
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  return abs
}

const GAMELIST = (entries: string[]) =>
  `<?xml version="1.0"?>\n<gameList>\n${entries.map((p) => `\t<game>\n\t\t<path>./${p}</path>\n\t\t<name>${p}</name>\n\t</game>`).join('\n')}\n</gameList>\n`

/** A card with a two-disc game, a single disc and a game list. */
async function fixture(): Promise<void> {
  await put('psx/Crash Bandicoot\'s Game (USA) (Disc 1).cue', DISC_CUE("Crash Bandicoot's Game (USA) (Disc 1).bin"))
  await put("psx/Crash Bandicoot's Game (USA) (Disc 1).bin", discBytes(40, 20, 5, 30))
  await put('psx/Crash Bandicoot\'s Game (USA) (Disc 2).cue', DISC_CUE("Crash Bandicoot's Game (USA) (Disc 2).bin"))
  await put("psx/Crash Bandicoot's Game (USA) (Disc 2).bin", discBytes(40, 20, 5, 30))
  await put('psx/Solo Racer (Europe).cue', DISC_CUE('Solo Racer (Europe).bin'))
  await put('psx/Solo Racer (Europe).bin', discBytes(40, 20, 5, 30))
  await put(
    'psx/gamelist.xml',
    GAMELIST(["Crash Bandicoot's Game (USA) (Disc 1).cue", "Crash Bandicoot's Game (USA) (Disc 2).cue", 'Solo Racer (Europe).cue'])
  )
}

function ctx(controller = new AbortController()): ToolContext & { record: ReturnType<typeof vi.fn> } {
  return {
    drive,
    vault: root,
    signal: controller.signal,
    progress: () => {},
    change: async (task) => task(),
    record: vi.fn(async () => {}),
    askSave: async () => null,
    askOpen: async () => []
  } as ToolContext & { record: ReturnType<typeof vi.fn> }
}

describe('cue sheets', () => {
  it('reads tracks, pregaps and files', () => {
    const parsed = parseCue(DISC_CUE('a.bin'))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.sheet.tracks.map((t) => [t.number, t.type])).toEqual([
      [1, 'MODE2_RAW'],
      [2, 'AUDIO']
    ])
    expect(parsed.sheet.tracks[1]).toMatchObject({ index0: 40, index1: 45 })
  })

  it('refuses what it does not know, and says why', () => {
    expect(parseCue('FILE "a.bin" BINARY\n  TRACK 01 MODE1/2048\n    INDEX 01 00:00:00\n')).toMatchObject({ ok: false })
    expect(parseCue('FILE "a.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n  FLAGS DCP\n')).toMatchObject({ ok: false })
    expect(parseCue('FILE "../a.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n')).toMatchObject({ ok: false })
    expect(parseCue('FILE "a.gdi" GDI\n  TRACK 01 MODE1/2352\n    INDEX 01 00:00:00\n')).toMatchObject({ ok: false })
    expect(parseCue('FILE "a.bin" BINARY\n  TRACK 01 MODE1/2352\n    INDEX 01 00:61:00\n')).toMatchObject({ ok: false })
  })

  it('plans a missing file as a refusal, not a guess', () => {
    const parsed = parseCue(DISC_CUE('a.bin'))
    if (!parsed.ok) throw new Error('parse')
    expect(planCue(parsed.sheet, [40 * SECTOR + 1]).ok).toBe(false)
    expect(planCue(parsed.sheet, [])).toMatchObject({ ok: false })
    expect(parseMsf('00:02:00')).toBe(150)
  })
})

describe('scan', () => {
  it('finds the two-disc game, the single disc, and says what each would save', async () => {
    await fixture()
    const scan = await scanShrink(drive)
    const titles = scan.games.map((g) => `${g.kind}:${g.title}`).sort()
    expect(titles).toEqual(["set:Crash Bandicoot's Game (USA)", 'single:Solo Racer (Europe)'])
    for (const g of scan.games) {
      expect(g.ok, g.reason).toBe(true)
      expect(g.estimateBytes).not.toBeNull()
    }
    expect(shrinkConsoles().map((c) => c.folder)).toContain('psx')
  })

  it('refuses a disc whose file is not a whole number of raw sectors, and names it', async () => {
    await fixture()
    const bin = join(games, 'psx', 'Solo Racer (Europe).bin')
    const bytes = await readFile(bin)
    await writeFile(bin, bytes.subarray(0, bytes.length - 100))
    const scan = await scanShrink(drive)
    const solo = scan.games.find((g) => g.title === 'Solo Racer (Europe)')!
    expect(solo.ok).toBe(false)
    expect(solo.reason).toMatch(/Solo Racer/)
    expect(solo.reason).toMatch(/whole number of raw CD sectors/)
  })

  it('does not offer a joined game again once its discs are .chd files', async () => {
    await fixture()
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const set = scanned.games.find((g) => g.title.startsWith('Crash'))!
    await tool.actions.shrink!(cv, { choices: [{ id: set.id, choice: 'both' }] })
    const again = await scanShrink(drive)
    expect(again.games.map((g) => g.title)).toEqual(['Solo Racer (Europe)'])
  })

  it('offers a single raw image with no .cue, and refuses a Dreamcast .gdi set whose sheet is unreadable, saying why', async () => {
    await put('psx/Raw Image (USA).img', discBytes(40, 0, 0, 30))
    await put('dreamcast/Dream Set (Disc 1).gdi', 'x')
    await put('dreamcast/Dream Set (Disc 2).gdi', 'y')
    const scan = await scanShrink(drive)
    const raw = scan.games.find((g) => g.title === 'Raw Image (USA)')
    expect(raw?.ok, raw?.reason).toBe(true)
    expect(raw?.discs[0]?.chdName).toBe('Raw Image (USA).chd')
    const dream = scan.games.find((g) => g.title.startsWith('Dream Set'))!
    expect(dream.ok).toBe(false)
    expect(dream.reason).toMatch(/track count/)
  })

  it('refuses a disc whose ISO 9660 header says it is bigger than the file', async () => {
    await put('psx/Big Header (USA).cue', DISC_CUE('Big Header (USA).bin'))
    await put('psx/Big Header (USA).bin', discBytes(40, 20, 5, 500))
    const scan = await scanShrink(drive)
    const big = scan.games.find((g) => g.title === 'Big Header (USA)')!
    expect(big.ok).toBe(false)
    expect(big.reason).toMatch(/cut off/)
  })

  it('leaves a game alone when a .chd with its name is already here', async () => {
    await fixture()
    await put('psx/Solo Racer (Europe).chd', 'not really')
    const cv = ctx()
    const scanned = await tool.actions.scanShrink!(cv, undefined)
    const solo = (scanned as { games: { title: string; id: string; canShrink: boolean }[] }).games.find((g) => g.title === 'Solo Racer (Europe)')!
    const result = await tool.actions.shrink!(cv, { choices: [{ id: solo.id, choice: 'shrink' }] })
    expect((result as { results: { result: string; reason: string }[] }).results[0]!.result).toBe('refused')
  })
})

describe('convert and check', () => {
  it('writes a .chd that reads back as the disc, track by track', async () => {
    await fixture()
    const scan = await scanShrink(drive)
    const solo = scan.games.find((g) => g.title === 'Solo Racer (Europe)')!
    const out = join(root, 'solo.chd')
    const res = await convertDisc(games, solo.discs[0]!, out, {})
    expect(res.ok).toBe(true)
    const reader = await ChdReader.open(out)
    try {
      expect(reader.info.tracks.map((t) => [t.number, t.type, t.frames, t.pregap])).toEqual([
        [1, 'MODE2_RAW', 40, 0],
        [2, 'AUDIO', 25, 5]
      ])
      for (let h = 0; h < reader.info.hunkCount; h++) await reader.readHunk(h)
    } finally {
      await reader.close()
    }
  })

  it('cancelling in the middle of the write leaves the card as it was and no .chd or .part file', async () => {
    // Long enough that the writer works through several groups of frames before it finishes (512 frames a group).
    // Track 2 starts after the 1500 data frames (20 seconds in), so the sheet must say so.
    await put(
      'psx/Long Disc (Europe).cue',
      `FILE "Long Disc (Europe).bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n  TRACK 02 AUDIO\r\n    INDEX 00 00:20:00\r\n    INDEX 01 00:20:05\r\n`
    )
    await put('psx/Long Disc (Europe).bin', discBytes(1500, 20, 5, 1500))
    const scan = await scanShrink(drive)
    const long = scan.games.find((g) => g.title === 'Long Disc (Europe)')!
    expect(long.ok).toBe(true)
    const before = await snapshot(games)
    const controller = new AbortController()
    const local = join(root, 'cancelled', 'Long Disc (Europe).chd')
    await mkdir(join(root, 'cancelled'), { recursive: true })
    let calls = 0
    const res = await convertDisc(games, long.discs[0]!, local, {
      signal: controller.signal,
      onProgress: () => {
        calls++
        // Stop after the first hunk group is written, so the write is cut in the middle.
        if (calls === 1) controller.abort()
      }
    })
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({ reason: expect.stringMatching(/^Cancelled/) })
    expect(calls).toBeGreaterThan(0)
    expect((await stat(local).catch(() => null))).toBeNull()
    expect((await stat(`${local}.part`).catch(() => null))).toBeNull()
    expect(await snapshot(games)).toEqual(before)
  })

  it('a disc changed after the preview is not converted', async () => {
    await fixture()
    const scan = await scanShrink(drive)
    const solo = scan.games.find((g) => g.title === 'Solo Racer (Europe)')!
    const bin = join(games, 'psx', 'Solo Racer (Europe).bin')
    await writeFile(bin, Buffer.concat([await readFile(bin), Buffer.alloc(SECTOR)]))
    const res = await convertDisc(games, solo.discs[0]!, join(root, 'x.chd'), {})
    expect(res).toMatchObject({ ok: false })
    expect((await stat(join(root, 'x.chd')).catch(() => null))).toBeNull()
  })
})

describe('the shrink run (History and Undo)', () => {
  it('makes the .chd copies, the playlist and menu entries, sets the old discs aside, and one Undo per entry puts it back', async () => {
    await fixture()
    const before = await snapshot(games)
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const set = scanned.games.find((g) => g.title.startsWith('Crash'))!
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const result = (await tool.actions.shrink!(cv, {
      choices: [
        { id: set.id, choice: 'both' },
        { id: single.id, choice: 'shrink' }
      ]
    })) as { results: { result: string; reason: string }[] }
    expect(result.results.map((r) => r.result)).toEqual(['done', 'done'])

    const psx = await readdir(join(games, 'psx'))
    expect(psx).toContain("Crash Bandicoot's Game (USA) (Disc 1).chd")
    expect(psx).toContain("Crash Bandicoot's Game (USA) (Disc 2).chd")
    expect(psx).toContain('Solo Racer (Europe).chd')
    expect(psx).not.toContain('Solo Racer (Europe).cue')
    expect(psx).toContain("Crash Bandicoot's Game (USA).m3u")
    const playlist = await readFile(join(games, 'psx', "Crash Bandicoot's Game (USA).m3u"), 'utf8')
    expect(playlist).toBe("Crash Bandicoot's Game (USA) (Disc 1).chd\nCrash Bandicoot's Game (USA) (Disc 2).chd\n")
    const list = await readFile(join(games, 'psx', 'gamelist.xml'), 'utf8')
    expect(list).toContain('./Solo Racer (Europe).chd')
    expect(list).toContain("./Crash Bandicoot's Game (USA) (Disc 1).chd")
    expect(list).toContain('<hidden>true</hidden>')

    const history = await listChanges(drive)
    expect(history.length).toBe(6)
    // History lists the newest first. Undo in that order: the card comes back as it was before the run.
    for (const record of history) {
      if (record.state === 'undone') continue
      const outcome = await undoChange(drive, record.id)
      expect(outcome.status).toBe('done')
    }
    const afterUndo = await snapshot(games)
    expect(Object.keys(afterUndo).sort()).toEqual(Object.keys(before).sort())
    expect(afterUndo).toEqual(before)
  })

  it('a changed file after the preview stops that game and leaves the card alone', async () => {
    await fixture()
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const bin = join(games, 'psx', 'Solo Racer (Europe).bin')
    await writeFile(bin, Buffer.concat([await readFile(bin), Buffer.alloc(SECTOR)]))
    const before = await snapshot(games)
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string }[] }
    expect(result.results[0]!.result).toBe('refused')
    expect(await snapshot(games)).toEqual(before)
  })

  it('a set with a missing track is refused and named, and the other game in the same run is still finished', async () => {
    await fixture()
    await rm(join(games, 'psx', "Crash Bandicoot's Game (USA) (Disc 2).bin"))
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string; ok: boolean; reason: string }[] }
    const set = scanned.games.find((g) => g.title.startsWith('Crash'))!
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    expect(set.ok).toBe(false)
    expect(set.reason).toContain("Crash Bandicoot's Game (USA) (Disc 2).bin is missing")
    const crashBefore = await snapshot(join(games, 'psx'))
    const result = (await tool.actions.shrink!(cv, {
      choices: [
        { id: set.id, choice: 'both' },
        { id: single.id, choice: 'shrink' }
      ]
    })) as { results: { result: string; reason: string }[] }
    expect(result.results.map((r) => r.result)).toEqual(['refused', 'done'])
    expect(result.results[0]!.reason).toContain('is missing')
    const psx = await readdir(join(games, 'psx'))
    expect(psx).toContain('Solo Racer (Europe).chd')
    expect(psx).not.toContain('Solo Racer (Europe).cue')
    // The refused game is untouched: its files are as they were, and no copy or playlist was made for it.
    const crashAfter = await snapshot(join(games, 'psx'))
    const crashFiles = Object.keys(crashBefore).filter((k) => k.startsWith('Crash'))
    expect(crashFiles.length).toBeGreaterThan(0)
    for (const key of crashFiles) expect(crashAfter[key]).toBe(crashBefore[key])
    expect(psx.some((n) => n.startsWith('Crash') && n.endsWith('.chd'))).toBe(false)
    expect(psx).not.toContain("Crash Bandicoot's Game (USA).m3u")
  })

  it('a cancel before the start changes nothing', async () => {
    await fixture()
    const controller = new AbortController()
    const cv = ctx(controller)
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string }[] }
    const before = await snapshot(games)
    controller.abort()
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: scanned.games[0]!.id, choice: 'shrink' }] })) as { results: { result: string }[] }
    expect(result.results[0]!.result).toBe('cancelled')
    expect(await snapshot(games)).toEqual(before)
  })

  it('keeps a name the person typed in the menu file', async () => {
    await fixture()
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    // The person edits the menu file before the run: the run works on what is there, and keeps that edit.
    const list = join(games, 'psx', 'gamelist.xml')
    const text = await readFile(list, 'utf8')
    await writeFile(list, text.replace('<name>Solo Racer (Europe).cue</name>', '<name>Solo  Racer, Typed</name>'))
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string }[] }
    expect(result.results[0]!.result).toBe('done')
    const after = await readFile(list, 'utf8')
    expect(after).toContain('<name>Solo  Racer, Typed</name>')
    expect(after).toContain('./Solo Racer (Europe).chd')
  })

  it('a copy damaged after it is written is refused before anything is set aside, and no copy is kept', async () => {
    await fixture()
    const scan = await scanShrink(drive)
    const solo = scan.games.find((g) => g.title === 'Solo Racer (Europe)')!
    const out = join(root, 'written-damaged.chd')
    const res = await convertDisc(games, solo.discs[0]!, out, {
      afterWrite: async (part) => {
        const bytes = await readFile(part)
        const at = Math.floor(bytes.length / 2)
        bytes[at] = (bytes[at] ?? 0) ^ 0x33
        await writeFile(part, bytes)
      }
    })
    expect(res.ok).toBe(false)
    expect(await stat(out).catch(() => null)).toBeNull()
    expect(await stat(`${out}.part`).catch(() => null)).toBeNull()
    expect(await readFile(join(games, 'psx', 'Solo Racer (Europe).bin'))).toBeDefined()
  })

  it('a copy whose bytes are damaged is refused by the read-back check, and nothing is set aside', async () => {
    await fixture()
    const scan = await scanShrink(drive)
    const solo = scan.games.find((g) => g.title === 'Solo Racer (Europe)')!
    const out = join(root, 'damaged.chd')
    expect((await convertDisc(games, solo.discs[0]!, out, {})).ok).toBe(true)
    const { ChdReader, verifyAgainstSource } = await import('../src/core/chd')
    const { openSource } = await import('../src/core/disc-shrink')
    const good = await readFile(out)
    const source = await openSource(games, solo.discs[0]!.files)
    // One damaged byte in the middle, and one in each of the first bytes of the first packed hunk: its flags, its length, and
    // the packed data's own block header, where zlib gives up by itself. Each must be a plain "no", never an error thrown.
    const reader = await ChdReader.open(out)
    const map = (reader as unknown as { hunks: { type: number; offset: number }[] }).hunks
    await reader.close()
    const first = map.find((h) => h.type === 0)!.offset
    const places = [Math.floor(good.length / 2), ...Array.from({ length: 12 }, (_, k) => first + k)]
    for (const at of places) {
      const bytes = Buffer.from(good)
      bytes[at] = (bytes[at] ?? 0) ^ 0x5a
      await writeFile(out, bytes)
      const res = await verifyAgainstSource(out, solo.discs[0]!.plan!, source!.read)
      expect(res.ok, `byte ${at} of ${bytes.length}`).toBe(false)
    }
    await source!.close()
    expect(await readFile(join(games, 'psx', 'Solo Racer (Europe).cue'), 'utf8')).toContain('TRACK 01')
  })
})

describe('stopping at each phase (the card stays as it was, History tells the truth)', () => {
  /** A context whose change() runs `hook(call)` before and/or after each change, by its number (1 is the copies). */
  function phased(controller: AbortController, hook: (call: number) => { before?: () => Promise<void>; after?: () => void }) {
    const base = ctx(controller)
    let call = 0
    return {
      ...base,
      change: async <T>(task: () => Promise<T>): Promise<T> => {
        call++
        const h = hook(call)
        await h.before?.()
        const result = await task()
        h.after?.()
        return result
      }
    } as ToolContext & { record: ReturnType<typeof vi.fn> }
  }

  it('cancel while the copies are being added: nothing is left on the card', async () => {
    await fixture()
    const controller = new AbortController()
    const cv = phased(controller, () => ({ before: async () => controller.abort() }))
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const before = await snapshot(games)
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string }[] }
    expect(result.results[0]!.result).not.toBe('done')
    expect(await snapshot(games)).toEqual(before)
    expect((await listChanges(drive)).filter((r) => r.state === 'done')).toEqual([])
  })

  it('cancel after the copies and the menu edit, before anything is set aside: both entries are undone', async () => {
    await fixture()
    const controller = new AbortController()
    const cv = phased(controller, (call) => (call === 2 ? { after: () => controller.abort() } : {}))
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const before = await snapshot(games)
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string; reason: string }[] }
    expect(result.results[0]!.result).toBe('cancelled')
    expect(await snapshot(games)).toEqual(before)
    const history = await listChanges(drive)
    expect(history.filter((r) => r.state === 'done')).toEqual([])
    expect(history.length).toBe(2)
  })

  it('card pulled while the copies are being added: refused, no partial copy', async () => {
    await fixture()
    const controller = new AbortController()
    const cv = phased(controller, () => ({ before: async () => rm(join(games, 'psx'), { recursive: true, force: true }) }))
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string }[] }
    expect(result.results[0]!.result).toBe('refused')
    expect(await stat(join(games, 'psx', 'Solo Racer (Europe).chd')).catch(() => null)).toBeNull()
  })

  it('a copy with one wrong byte on the card is refused by the read-back, and nothing is set aside', async () => {
    await fixture()
    const { applyStreamedFiles } = await import('../src/core/changes')
    const real = await readFile(join(games, 'psx', 'Solo Racer (Europe).bin'))
    const local = join(root, 'local-copy.chd')
    const out = await convertDisc(games, (await scanShrink(drive)).games.find((g) => g.title.startsWith('Solo'))!.discs[0]!, local, {})
    expect(out.ok).toBe(true)
    const bytes = await readFile(local)
    const crc = await (await import('../src/core/disc-shrink')).crcOf(local)
    const wrong = Buffer.from(bytes)
    expect(wrong[Math.floor(wrong.length / 3)]).toBeDefined()
    wrong[Math.floor(wrong.length / 3)]! ^= 0x01
    const outcome = await applyStreamedFiles(
      drive,
      [{ path: 'psx/Solo Racer (Europe).chd', bytes: bytes.length, crc32: crc, open: async () => (async function* () { yield wrong })() }],
      'Test: one wrong byte'
    )
    expect(outcome.status).not.toBe('done')
    expect(await stat(join(games, 'psx', 'Solo Racer (Europe).chd')).catch(() => null)).toBeNull()
    expect(await readFile(join(games, 'psx', 'Solo Racer (Europe).bin'))).toEqual(real)
  })
})

describe('a long list', () => {
  it('lists 10,000 disc games in a few seconds, measuring only the first ones', async () => {
    const dir = join(games, 'psx')
    await mkdir(dir, { recursive: true })
    const sector = Buffer.alloc(SECTOR, 7)
    const writes: Promise<void>[] = []
    for (let i = 0; i < 10_000; i++) {
      const name = `Game ${String(i).padStart(5, '0')} (USA).bin`
      writes.push(writeFile(join(dir, name), sector))
      writes.push(writeFile(join(dir, `Game ${String(i).padStart(5, '0')} (USA).cue`), `FILE "${name}" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n`))
      if (writes.length >= 400) await Promise.all(writes.splice(0))
    }
    await Promise.all(writes)
    const t0 = Date.now()
    const scan = await scanShrink(drive)
    const seconds = (Date.now() - t0) / 1000
    expect(scan.games.length).toBe(10_000)
    expect(scan.games.filter((g) => g.estimateBytes !== null).length).toBeLessThanOrEqual(100)
    expect(seconds).toBeLessThan(120)
  }, 600_000)
})

describe('room and set-aside checks', () => {
  afterEach(async () => {
    const { setFreeSpaceForTests } = await import('../src/main/tools/disc-playlists')
    setFreeSpaceForTests(null)
  })

  it('a full computer is refused before anything is converted', async () => {
    await fixture()
    const { setFreeSpaceForTests } = await import('../src/main/tools/disc-playlists')
    setFreeSpaceForTests(async (path) => (path.includes('shrink-work') ? 1024 : 1e12))
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const before = await snapshot(games)
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string; reason: string }[] }
    expect(result.results[0]!.result).toBe('refused')
    expect(result.results[0]!.reason).toMatch(/not enough room on this computer/)
    expect(await snapshot(games)).toEqual(before)
  })

  it('a full card is refused before the copies are added, and nothing is left behind', async () => {
    await fixture()
    const { setFreeSpaceForTests } = await import('../src/main/tools/disc-playlists')
    setFreeSpaceForTests(async (path) => (path.includes('shrink-work') ? 1e12 : 1024))
    const cv = ctx()
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const before = await snapshot(games)
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string; reason: string }[] }
    expect(result.results[0]!.result).toBe('refused')
    expect(result.results[0]!.reason).toMatch(/not enough room on the card/)
    expect(await snapshot(games)).toEqual(before)
  })

  it('cancel while the old discs are being set aside: both earlier entries are undone and the card is as it was', async () => {
    await fixture()
    const controller = new AbortController()
    const cv = phasedSetAside(controller)
    const scanned = (await tool.actions.scanShrink!(cv, undefined)) as { games: { id: string; title: string }[] }
    const single = scanned.games.find((g) => g.title.startsWith('Solo'))!
    const before = await snapshot(games)
    const result = (await tool.actions.shrink!(cv, { choices: [{ id: single.id, choice: 'shrink' }] })) as { results: { result: string }[] }
    // The set-aside is one engine step: it finishes or puts itself back. A cancel during it never leaves half of it.
    const after = await snapshot(games)
    if (result.results[0]!.result === 'done') {
      expect(after['psx/Solo Racer (Europe).cue']).toBeUndefined()
      expect(after['psx/Solo Racer (Europe).chd']).toBeDefined()
    } else {
      expect(result.results[0]!.result).toBe('cancelled')
      expect(after).toEqual(before)
    }
  })
})

function phasedSetAside(controller: AbortController): ToolContext & { record: ReturnType<typeof vi.fn> } {
  const base = ctx(controller)
  let call = 0
  return {
    ...base,
    change: async <T>(task: () => Promise<T>): Promise<T> => {
      call++
      if (call === 3) controller.abort()
      return task()
    }
  } as ToolContext & { record: ReturnType<typeof vi.fn> }
}

describe('repointing the menu entries', () => {
  it('changes only the path text, and says which entries it did not find', () => {
    const text = GAMELIST(['A (Disc 1).cue', 'B.cue'])
    const out = repointPaths(text, new Map([['A (Disc 1).cue', 'A (Disc 1).chd']]))
    expect(out).not.toBeNull()
    expect(out!.text).toContain('./A (Disc 1).chd')
    expect(out!.text).toContain('./B.cue')
    expect(out!.changed).toEqual(['A (Disc 1).cue'])
    expect(out!.missing).toEqual([])
    const none = repointPaths(text, new Map([['Z.cue', 'Z.chd']]))
    expect(none!.missing).toEqual(['Z.cue'])
  })
})

/** Every file under the games folder, with its bytes (as text for lists, a hash for the rest). */
async function snapshot(dir: string, prefix = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.rk3326-studio')) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(out, await snapshot(join(dir, entry.name), rel))
    else out[rel] = createHash('sha256').update(await readFile(join(dir, entry.name))).digest('hex')
  }
  return out
}

