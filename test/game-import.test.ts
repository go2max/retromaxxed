import { mkdtemp, mkdir, readFile, rm, stat, writeFile, lstat, readdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyStreamedFiles, undoChange, listChanges } from '../src/core/changes'
import { crc32Update, folderReason, namesInSheet, planImport, type IncomingFile, type PlanInput } from '../src/core/game-import'
import type { Drive } from '../src/core/types'

// Test helpers. Every file name here is valid on Windows.
const file = (name: string, bytes = 1000, extra: Partial<IncomingFile> = {}): IncomingFile => ({
  name,
  bytes,
  text: null,
  link: false,
  ...extra
})

const base = (over: Partial<PlanInput> = {}): PlanInput => ({
  files: [],
  choices: {},
  existing: new Set(),
  freeBytes: 10_000_000_000,
  fat: false,
  ...over
})

describe('planImport: one file, one console', () => {
  it('sends a .gba file to gba, ready to copy', () => {
    const plan = planImport(base({ files: [file('Mario.gba')] }))
    expect(plan.items[0]).toMatchObject({ status: 'ready', folder: 'gba', rel: 'gba/Mario.gba', reason: null })
    expect(plan.readyCount).toBe(1)
  })

  it('asks for a console when several use the type, and never guesses', () => {
    const plan = planImport(base({ files: [file('game.zip')] }))
    expect(plan.items[0]!.status).toBe('needs-choice')
    expect(plan.items[0]!.rel).toBeNull()
    const need = plan.needChoice.find((n) => n.ext === '.zip')!
    expect(need.files).toBe(1)
    expect(need.options.length).toBeGreaterThan(1)
  })

  it('uses the choice for every file of that type in one go', () => {
    const plan = planImport(base({ files: [file('a.zip'), file('b.zip')], choices: { '.zip': 'amiga' } }))
    expect(plan.items.map((i) => i.folder)).toEqual(['amiga', 'amiga'])
    expect(plan.needChoice).toEqual([])
  })

  it('ignores a choice that is not one of the consoles for that type', () => {
    const plan = planImport(base({ files: [file('a.zip')], choices: { '.zip': 'arduboy' } }))
    expect(plan.items[0]!.status).toBe('needs-choice')
  })

  it('refuses a type no console uses, and a file with no type', () => {
    const plan = planImport(base({ files: [file('notes.xyz'), file('README')] }))
    expect(plan.items[0]!.reason).toContain('No console uses .xyz')
    expect(plan.items[1]!.reason).toContain('no file type')
    expect(plan.items.every((i) => i.status === 'refused')).toBe(true)
  })

  it('refuses a link, and a file the computer would not let us read', () => {
    const plan = planImport(base({ files: [file('Mario.gba', 10, { link: true }), file('Zelda.gba', 10, { unreadable: true })] }))
    expect(plan.items[0]!.reason).toContain('link')
    expect(plan.items[1]!.reason).toContain('could not be read')
  })

  it('refuses a name Windows or FAT cannot hold', () => {
    const plan = planImport(base({ files: [file('Bad:Name.gba'), file('Trailing.gba.')] }))
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[1]!.status).toBe('refused')
  })

  it('refuses a BIOS file and points at the BIOS checker', () => {
    const plan = planImport(base({ files: [file('scph1001.bin', 524288)] }))
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toContain('BIOS checker')
  })

  it('refuses a name already on the card, and never replaces it', () => {
    const plan = planImport(base({ files: [file('Mario.gba')], existing: new Set(['gba/mario.gba']) }))
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toContain('Nothing is replaced')
  })

  it('refuses the same name picked twice in one batch', () => {
    const plan = planImport(base({ files: [file('Mario.gba'), file('mario.GBA')] }))
    expect(plan.items.filter((i) => i.status === 'ready')).toHaveLength(1)
    expect(plan.items[1]!.reason).toContain('picked twice')
  })

  it('refuses a file of 4 GB or more on FAT32 and allows it on exFAT', () => {
    const big = 4_294_967_296
    const fat = planImport(base({ files: [file('Big.iso', big)], fat: true, choices: { '.iso': 'psp' } }))
    expect(fat.items[0]!.reason).toContain('FAT32')
    const exfat = planImport(base({ files: [file('Big.iso', big)], fat: false, choices: { '.iso': 'psp' } }))
    expect(exfat.items[0]!.status).toBe('ready')
  })

  it('blocks the whole copy when the card is too full, and keeps 64 MB free', () => {
    const plan = planImport(base({ files: [file('Mario.gba', 1_000_000_000)], freeBytes: 1_000_000_000 }))
    expect(plan.blocked).toContain('not enough space')
    expect(plan.neededBytes).toBe(1_000_000_000 + 64 * 1024 * 1024)
  })

  it('says nothing is blocked when there is room with the reserve', () => {
    const plan = planImport(base({ files: [file('Mario.gba', 1_000_000)], freeBytes: 1_000_000 + 64 * 1024 * 1024 }))
    expect(plan.blocked).toBeNull()
  })
})

describe('planImport: files that belong together', () => {
  const cue = 'FILE "Game (Track 1).bin" BINARY\n  TRACK 01 MODE2/2352\n  INDEX 01 00:00:00\nFILE "Game (Track 2).bin" BINARY\n'

  it('copies a .cue with both of its .bin tracks, into the cue\'s console', () => {
    const plan = planImport(
      base({
        files: [
          file('Game.cue', 200, { text: cue }),
          file('Game (Track 1).bin', 1000),
          file('Game (Track 2).bin', 1000)
        ],
        choices: { '.cue': 'psx', '.bin': 'psx' }
      })
    )
    expect(plan.items.map((i) => i.status)).toEqual(['ready', 'ready', 'ready'])
    expect(plan.items.map((i) => i.folder)).toEqual(['psx', 'psx', 'psx'])
    expect(plan.items.every((i) => i.group === 'game.cue')).toBe(true)
  })

  it('names the missing track and refuses the whole set', () => {
    const plan = planImport(
      base({
        files: [file('Game.cue', 200, { text: cue }), file('Game (Track 1).bin', 1000)],
        choices: { '.cue': 'psx', '.bin': 'psx' }
      })
    )
    expect(plan.items[0]!.status).toBe('refused')
    expect(plan.items[0]!.reason).toContain('Game (Track 2).bin')
    expect(plan.items[1]!.status).toBe('refused')
    expect(plan.items[1]!.reason).toContain('Track 2')
    expect(plan.readyCount).toBe(0)
  })

  it('refuses a sheet that points outside its own folder', () => {
    const bad = 'FILE "..\\..\\other.bin" BINARY\n'
    const plan = planImport(base({ files: [file('Evil.cue', 50, { text: bad })], choices: { '.cue': 'psx' } }))
    expect(plan.items[0]!.reason).toContain('outside its own folder')
  })

  it('refuses a sheet that could not be read', () => {
    const plan = planImport(base({ files: [file('Broken.gdi', 50, { text: null })], choices: { '.gdi': 'dreamcast' } }))
    expect(plan.items[0]!.reason).toContain('could not be read')
  })

  it('reads .gdi track names and .m3u lines', () => {
    expect(namesInSheet('.gdi', '3\n1 0 4 2352 track01.bin 0\n2 600 0 2352 "track 02.raw" 0\n3 45000 4 2352 track03.bin 0\n')).toEqual([
      'track01.bin',
      'track 02.raw',
      'track03.bin'
    ])
    expect(namesInSheet('.m3u', '# comment\nDisc 1.chd\n\nDisc 2.chd\n')).toEqual(['Disc 1.chd', 'Disc 2.chd'])
  })

  it('waits for the sheet\'s console when the sheet type needs one', () => {
    const plan = planImport(base({ files: [file('Game.cue', 200, { text: cue }), file('Game (Track 1).bin', 1000), file('Game (Track 2).bin', 1000)] }))
    expect(plan.items.every((i) => i.status === 'needs-choice')).toBe(true)
    expect(plan.needChoice.map((n) => n.ext)).toEqual(['.cue'])
  })
})

describe('crc32', () => {
  it('matches the standard check value', () => {
    const bytes = new TextEncoder().encode('123456789')
    expect(crc32Update(0, bytes)).toBe(0xcbf43926)
  })

  it('gives the same answer in pieces', () => {
    const bytes = new TextEncoder().encode('hello, handheld')
    const whole = crc32Update(0, bytes)
    const pieces = crc32Update(crc32Update(0, bytes.slice(0, 5)), bytes.slice(5))
    expect(pieces).toBe(whole)
  })
})

/* ---------- The copy, on a real folder ---------- */

let work: string
let computer: string
let card: string
let drive: Drive

function cardFor(root: string): Drive {
  return {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: root }]
  }
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'import-test-'))
  computer = join(work, 'computer')
  card = join(work, 'card')
  await mkdir(computer)
  await mkdir(join(card, 'gba'), { recursive: true })
  drive = cardFor(card)
})

afterEach(async () => {
  await rm(work, { recursive: true, force: true })
})

/** A file of `bytes` bytes with a known pattern, written in pieces so the test itself stays light. */
async function makeFile(abs: string, bytes: number, seed = 7): Promise<number> {
  const { createWriteStream } = await import('node:fs')
  const out = createWriteStream(abs)
  let crc = 0
  let written = 0
  const chunk = Buffer.alloc(1024 * 1024)
  while (written < bytes) {
    const n = Math.min(chunk.length, bytes - written)
    for (let i = 0; i < n; i++) chunk[i] = (written + i + seed) & 0xff
    crc = crc32Update(crc, chunk.subarray(0, n))
    if (!out.write(Buffer.from(chunk.subarray(0, n)))) await new Promise<void>((r) => out.once("drain", () => r()))
    written += n
  }
  await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())))
  return crc
}

async function streamFrom(abs: string, bytes: number, crc32: number, cutAt: number | null = null) {
  return {
    path: 'gba/Mario.gba',
    bytes,
    crc32,
    open: async () => {
      const source = createReadStream(abs, { highWaterMark: 1024 * 1024 })
      if (cutAt === null) return source
      return (async function* () {
        let seen = 0
        for await (const chunk of source) {
          seen += chunk.length
          if (seen > cutAt) throw Object.assign(new Error('card removed'), { code: 'EIO' })
          yield chunk
        }
      })()
    }
  }
}

describe('copying through applyStreamedFiles', () => {
  it('copies a file, then undo takes it back and leaves the computer file alone', async () => {
    const src = join(computer, 'Mario.gba')
    const crc = await makeFile(src, 300_000)
    const before = await readFile(src)
    const outcome = await applyStreamedFiles(drive, [await streamFrom(src, 300_000, crc)], 'Imported 1 file')
    expect(outcome.status).toBe('done')
    expect(await readFile(join(card, 'gba', 'Mario.gba'))).toEqual(before)

    const changes = await listChanges(drive)
    const id = changes[0]!.id
    expect(await undoChange(drive, id)).toEqual({ status: 'done', files: 1 })
    await expect(lstat(join(card, 'gba', 'Mario.gba'))).rejects.toThrow()
    expect(await readFile(src)).toEqual(before)
  })

  it('a 300 MB file, cut off halfway: no half file is left, and the card is as it was', async () => {
    const src = join(computer, 'Big.gba')
    const size = 300 * 1024 * 1024
    const crc = await makeFile(src, size)
    const outcome = await applyStreamedFiles(drive, [await streamFrom(src, size, crc, size / 2)], 'Imported 1 file')
    expect(outcome.status).not.toBe('done')
    const names = await readdir(join(card, 'gba'))
    expect(names.filter((n) => n === 'Mario.gba' || n.endsWith('.part') || n.includes('.tmp'))).toEqual([])
  }, 120_000)

  it('the card removed mid-copy: nothing is left that looks finished', async () => {
    const src = join(computer, 'Mario.gba')
    const crc = await makeFile(src, 3_000_000)
    const outcome = await applyStreamedFiles(drive, [await streamFrom(src, 3_000_000, crc, 1_000_000)], 'Imported 1 file')
    expect(outcome.status).not.toBe('done')
    expect((await readdir(join(card, 'gba'))).filter((n) => n === 'Mario.gba')).toEqual([])
  })

  it('refuses to overwrite a file that appeared after the preview', async () => {
    const src = join(computer, 'Mario.gba')
    const crc = await makeFile(src, 1000)
    await writeFile(join(card, 'gba', 'Mario.gba'), 'someone else')
    const outcome = await applyStreamedFiles(drive, [await streamFrom(src, 1000, crc)], 'Imported 1 file')
    expect(outcome).toEqual({ status: 'failed', reason: 'changed-since-preview' })
    expect(await readFile(join(card, 'gba', 'Mario.gba'), 'utf8')).toBe('someone else')
  })

  it('a wrong CRC is caught on the card copy, and nothing is kept', async () => {
    const src = join(computer, 'Mario.gba')
    await makeFile(src, 5000)
    const outcome = await applyStreamedFiles(drive, [await streamFrom(src, 5000, 12345)], 'Imported 1 file')
    expect(outcome.status).not.toBe('done')
    expect((await readdir(join(card, 'gba'))).filter((n) => n === 'Mario.gba')).toEqual([])
  })

  it('leaves the card looking the same after the preview alone', async () => {
    await writeFile(join(card, 'gba', 'Other.gba'), 'x')
    const before = (await readdir(card, { recursive: true })).sort()
    planImport(base({ files: [file('Mario.gba')], existing: new Set() }))
    expect((await readdir(card, { recursive: true })).sort()).toEqual(before)
    expect((await stat(join(card, 'gba', 'Other.gba'))).size).toBe(1)
  })
})

describe('planImport: playlists with discs (two levels at most)', () => {
  const m3u = 'Disc 1.cue\nDisc 2.cue\n'
  const disc = (n: number, tracks: number[]) =>
    tracks.map((t) => `FILE "D${n} T${t}.img" BINARY`).join('\n') + '\n'
  const cueText = (n: number, tracks = [1, 2]) => disc(n, tracks)
  const set = (over: Partial<PlanInput> = {}) =>
    base({
      choices: { '.m3u': 'psx' },
      files: [
        file('Game.m3u', 50, { text: m3u }),
        file('Disc 1.cue', 50, { text: cueText(1) }),
        file('Disc 2.cue', 50, { text: cueText(2) }),
        file('D1 T1.img', 10),
        file('D1 T2.img', 10),
        file('D2 T1.img', 10),
        file('D2 T2.img', 10)
      ],
      ...over
    })

  it('copies a playlist, its two discs and four tracks as one set, into one console', () => {
    const plan = planImport(set())
    expect(plan.items.every((i) => i.status === 'ready')).toBe(true)
    expect(new Set(plan.items.map((i) => i.folder))).toEqual(new Set(['psx']))
    expect(plan.readyCount).toBe(7)
    expect(plan.needChoice).toEqual([])
  })

  it('refuses the whole set and names the missing track', () => {
    const plan = planImport(set({ files: set().files.filter((f) => f.name !== 'D2 T2.img') }))
    expect(plan.items.every((i) => i.status === 'refused')).toBe(true)
    expect(plan.items[0]!.reason).toContain('D2 T2.img')
    expect(plan.readyCount).toBe(0)
  })

  it('refuses a loop: a disc that lists its own playlist', () => {
    const files = set().files
    files[1] = file('Disc 1.cue', 50, { text: 'FILE "Game.m3u" BINARY\n' })
    const plan = planImport(set({ files }))
    expect(plan.items.slice(0, 3).every((i) => i.status === 'refused')).toBe(true)
    expect(plan.items[1]!.reason).toContain('loop')
  })

  it('refuses both playlists when a disc is shared by two of them', () => {
    const files = [...set().files, file('Other.m3u', 20, { text: 'Disc 1.cue\n' })]
    const plan = planImport(set({ files }))
    expect(plan.items.every((i) => i.status === 'refused')).toBe(true)
    expect(plan.items.find((i) => i.name === 'Game.m3u')!.reason).toContain('more than one game sheet')
    expect(plan.items.find((i) => i.name === 'Other.m3u')!.reason).toContain('more than one game sheet')
  })

  it('refuses a playlist that lists another playlist', () => {
    const files = [...set().files, file('More.m3u', 20, { text: 'Game.m3u\n' })]
    const plan = planImport(set({ files, choices: { '.m3u': 'psx' } }))
    expect(plan.items.find((i) => i.name === 'More.m3u')!.status).toBe('refused')
  })

  it('refuses a third level: a track that is itself a sheet', () => {
    const files = set().files
    files[1] = file('Disc 1.cue', 50, { text: 'FILE "Disc 2.cue" BINARY\n' })
    const plan = planImport(set({ files }))
    expect(plan.items.slice(0, 3).every((i) => i.status === 'refused')).toBe(true)
  })

  it('asks for the console once, for the playlist, and the discs wait for it', () => {
    const plan = planImport(set({ choices: {} }))
    expect(plan.needChoice.map((n) => n.ext)).toEqual(['.m3u'])
    expect(plan.items[1]!.status).toBe('needs-choice')
    expect(plan.items[3]!.status).toBe('needs-choice')
  })

  it('copies a chd disc listed by a playlist as a single file in the set', () => {
    const files = [file('Game.m3u', 20, { text: 'Disc A.chd\n' }), file('Disc A.chd', 100)]
    const plan = planImport(base({ files, choices: { '.m3u': 'psx' } }))
    expect(plan.items.map((i) => i.status)).toEqual(['ready', 'ready'])
  })
})

describe('planImport: warnings about what is already on the card', () => {
  const onCard = (...names: string[]) => names.map((fileName) => ({ folder: 'gba', fileName }))

  it('warns when the card has the same game from another region, and still copies it', () => {
    const plan = planImport(base({ files: [file('Metroid Fusion (Europe).gba')], cardGames: onCard('Metroid Fusion (USA).gba') }))
    expect(plan.items[0]).toMatchObject({ status: 'ready', rel: 'gba/Metroid Fusion (Europe).gba' })
    expect(plan.items[0]!.warning).toContain('most likely the same game in another region')
    expect(plan.items[0]!.warning).toContain('Metroid Fusion (USA).gba')
  })

  it('does not warn for a different game, the same region, or a name with no region', () => {
    const plan = planImport(
      base({
        files: [file('Metroid Zero (USA).gba'), file('Metroid Fusion (USA) (Rev 1).gba'), file('Metroid Fusion.gba')],
        cardGames: onCard('Metroid Fusion (USA).gba')
      })
    )
    expect(plan.items.map((i) => i.warning)).toEqual([null, null, null])
  })

  it('does not warn when the tags differ, such as a translation', () => {
    const plan = planImport(
      base({ files: [file('Metroid Fusion (Europe) (T+Eng).gba')], cardGames: onCard('Metroid Fusion (USA).gba') })
    )
    expect(plan.items[0]!.warning).toBeNull()
  })

  it('does not warn across consoles', () => {
    const plan = planImport(
      base({ files: [file('Metroid Fusion (Europe).gba')], cardGames: [{ folder: 'nes', fileName: 'Metroid Fusion (USA).nes' }] })
    )
    expect(plan.items[0]!.warning).toBeNull()
  })

  it('shows a name clash as a refusal that says it is skipped and nothing is replaced', () => {
    const plan = planImport(base({ files: [file('Mario.gba')], existing: new Set(['gba/mario.gba']) }))
    expect(plan.items[0]!.reason).toBe('a file with this name is already on the card, so it will be skipped. Nothing is replaced.')
  })

  it('handles a card with 10,000 games without trouble', () => {
    const cardGames = Array.from({ length: 10_000 }, (_, n) => ({ folder: 'gba', fileName: `Game ${n} (USA).gba` }))
    const files = Array.from({ length: 1000 }, (_, n) => file(`Game ${n} (Europe).gba`))
    const started = Date.now()
    const plan = planImport(base({ files, cardGames }))
    expect(plan.items.every((i) => i.warning?.includes('most likely the same game in another region'))).toBe(true)
    // Comparing every file with every game takes far longer than this.
    expect(Date.now() - started).toBeLessThan(5000)
  })
})

describe('planImport: where the console came from (filled in or chosen)', () => {
  it('fills in the console from the file type when only one console uses it, and says why', () => {
    const plan = planImport(base({ files: [file('Mario.gba')] }))
    expect(plan.items[0]).toMatchObject({ status: 'ready', folder: 'gba', folderFrom: 'one-console' })
    expect(plan.typeChoices).toEqual([
      expect.objectContaining({ ext: '.gba', folder: 'gba', from: 'one-console', files: 1 })
    ])
    expect(folderReason('one-console', '.gba', 'GBA')).toBe('Only GBA uses .gba files.')
  })

  it('can tell: a file type that more than one console uses gets no console, and is asked', () => {
    const plan = planImport(base({ files: [file('game.zip')] }))
    expect(plan.items[0]).toMatchObject({ status: 'needs-choice', folder: null, folderFrom: null })
    expect(plan.typeChoices).toEqual([])
    expect(plan.needChoice).toHaveLength(1)
  })

  it('a choice is where the console came from: "your-choice", and it is listed so it can be changed', () => {
    const plan = planImport(base({ files: [file('a.zip'), file('b.zip')], choices: { '.zip': 'amiga' } }))
    expect(plan.items.map((i) => i.folderFrom)).toEqual(['your-choice', 'your-choice'])
    expect(plan.typeChoices[0]).toMatchObject({ ext: '.zip', folder: 'amiga', from: 'your-choice', files: 2 })
    expect(plan.typeChoices[0]!.options.length).toBeGreaterThan(1)
    expect(folderReason('your-choice', '.zip', 'Commodore Amiga')).toBe('You chose Commodore Amiga for .zip files.')
  })

  it('a choice made by the person is never replaced by a filled-in one in the same plan', () => {
    const plan = planImport(base({ files: [file('Mario.gba')], choices: { '.gba': 'gba' } }))
    expect(plan.items[0]!.folderFrom).toBe('your-choice')
  })

  it('another game or another card starts with nothing chosen: the old choice is not carried over', () => {
    const before = planImport(base({ files: [file('a.zip')], choices: { '.zip': 'amiga' } }))
    expect(before.items[0]!.folder).toBe('amiga')
    const after = planImport(base({ files: [file('a.zip')], choices: {} }))
    expect(after.items[0]).toMatchObject({ status: 'needs-choice', folder: null, folderFrom: null })
  })

  it('a choice that is not a console for that type is ignored: nothing is guessed', () => {
    const plan = planImport(base({ files: [file('a.zip')], choices: { '.zip': 'no-such-console' } }))
    expect(plan.items[0]).toMatchObject({ status: 'needs-choice', folder: null, folderFrom: null })
    expect(plan.typeChoices).toEqual([])
  })

  it('a damaged or unreadable file gets no console, and is not listed as one', () => {
    const plan = planImport(base({ files: [file('Mario.gba', 1000, { unreadable: true })] }))
    expect(plan.items[0]).toMatchObject({ status: 'refused', folder: null, folderFrom: null })
    expect(plan.typeChoices).toEqual([])
  })

  it('a file in a set takes the console of its sheet, and says it goes with the sheet', () => {
    const cue = 'FILE "track01.bin" BINARY\n'
    const plan = planImport(
      base({
        files: [file('game.cue', 100, { text: cue }), file('track01.bin')],
        choices: { '.cue': 'psx', '.bin': 'psx' }
      })
    )
    expect(plan.items[1]).toMatchObject({ status: 'ready', folder: 'psx', folderFrom: 'same-set' })
    expect(folderReason('same-set', '.bin', 'PlayStation')).toBe('It goes with the game sheet it belongs to.')
    expect(plan.typeChoices.map((t) => t.ext)).not.toContain('.bin')
  })

  it('gives no reason when there is no console', () => {
    expect(folderReason(null, '.zip', 'Amiga')).toBeNull()
  })
})
