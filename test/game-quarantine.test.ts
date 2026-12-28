import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { undoChange } from '../src/core/changes'
import { checkGames, CARD_FAULT_READ_ERRORS } from '../src/core/game-check'
import { applyGameFix } from '../src/core/game-fix'
import type { Drive } from '../src/core/types'

/*
 * Which problems are "certainly broken", how set-aside works with undo, and what happens when the card gives read errors.
 * The file system is wrapped so that names containing "bad-read" fail like a dying card (EIO). Other files are real.
 */

/** `open` fails for bad-read files (found by the listing, then unreadable when checked). `stat` fails them in the listing. */
const failing = vi.hoisted(() => ({ on: false, stat: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const broken = (p: unknown) => failing.on && typeof p === 'string' && p.includes('bad-read')
  const eio = () => Object.assign(new Error('EIO: input/output error'), { code: 'EIO' })
  return {
    ...actual,
    stat: (p: never, ...rest: never[]) => (failing.stat && broken(p) ? Promise.reject(eio()) : actual.stat(p, ...rest)),
    open: (p: never, ...rest: never[]) => (broken(p) ? Promise.reject(eio()) : actual.open(p, ...rest))
  } as typeof actual
})

let root: string
let games: string
let drive: Drive

beforeEach(async () => {
  failing.on = false
  failing.stat = false
  root = await mkdtemp(join(tmpdir(), 'studio-quar-'))
  games = join(root, 'EASYROMS')
  await mkdir(games, { recursive: true })
  drive = {
    id: 'test-card',
    name: 'Test card',
    size: 32_000_000_000,
    bus: 'usb',
    removable: true,
    system: false,
    partitions: [{ label: 'EASYROMS', filesystem: 'exFAT', size: 32_000_000_000, mountPath: games }]
  }
})

afterEach(async () => {
  failing.on = false
  await rm(root, { recursive: true, force: true })
})

function noise(length: number, seed = 1): Buffer {
  const out = Buffer.alloc(length)
  let x = seed * 2654435761 + 7
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    out[i] = 1 + (x % 254)
  }
  return out
}

async function put(rel: string, data: Buffer | string): Promise<void> {
  await mkdir(join(games, rel, '..'), { recursive: true })
  await writeFile(join(games, rel), data)
}

async function problemFor(gameId: string) {
  const report = await checkGames(drive)
  return { report, problem: report.problems.find((p) => p.gameId === gameId) }
}

describe('certainly broken or only odd', () => {
  it('marks a zero-byte file and a cue with a missing track as certainly broken', async () => {
    await put('nes/Empty.nes', '')
    await put('dreamcast/Lost.cue', 'FILE "Lost.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    expect((await problemFor('nes/Empty.nes')).problem?.sure).toBe(true)
    expect((await problemFor('dreamcast/Lost.cue')).problem?.sure).toBe(true)
  })

  it('marks a file that is all zeros at both ends as only odd, and offers it no default', async () => {
    await put('nes/Blank.nes', Buffer.alloc(20000))
    const { problem } = await problemFor('nes/Blank.nes')
    expect(problem?.kinds).toEqual(['empty'])
    expect(problem?.sure).toBe(false)
  })

  it('marks a zip with no end record as certainly broken', async () => {
    await put('nes/Cut.zip', Buffer.concat([Buffer.from('PK\x03\x04'), noise(300, 3)]))
    const { problem } = await problemFor('nes/Cut.zip')
    expect(problem?.kinds).toEqual(['damaged-archive'])
    expect(problem?.sure).toBe(true)
  })

  it('reports nothing for a healthy game', async () => {
    await put('nes/Good.nes', noise(20000, 5))
    expect((await checkGames(drive)).problems).toEqual([])
  })
})

describe('set aside and undo', () => {
  it('sets a zero-byte file aside, and undo gives back the same empty file', async () => {
    await put('nes/Empty.nes', '')
    const { problem } = await problemFor('nes/Empty.nes')
    const fix = problem?.fixes.find((f) => f.kind === 'set-aside')
    expect(fix).toBeDefined()
    const outcome = await applyGameFix(drive, 'nes/Empty.nes', fix!)
    expect(outcome.status).toBe('done')
    await expect(stat(join(games, 'nes', 'Empty.nes'))).rejects.toThrow()
    const undo = await undoChange(drive, (outcome as { undoId: string }).undoId)
    expect(undo.status).toBe('done')
    expect((await stat(join(games, 'nes', 'Empty.nes'))).size).toBe(0)
    expect(await readFile(join(games, 'nes', 'Empty.nes'))).toEqual(Buffer.alloc(0))
  })
})

describe('card read errors', () => {
  it(`stops after ${CARD_FAULT_READ_ERRORS} read errors, offers nothing to set aside, and says the card may be failing`, async () => {
    await put('nes/Empty.nes', '')
    for (let i = 0; i < CARD_FAULT_READ_ERRORS; i++) await put(`nes/bad-read-${i}.nes`, noise(20000, i + 9))
    failing.on = true
    const report = await checkGames(drive)
    expect(report.cardFault).toBe(true)
    const offered = report.problems.flatMap((p) => p.fixes.map((f) => f.kind))
    expect(offered).not.toContain('set-aside')
    expect(report.notes.join(' ')).toMatch(/card may be failing/)
    expect(report.notes.join(' ')).toMatch(/Back up/)
    // Nothing on the card was moved: the empty file is still there.
    expect((await stat(join(games, 'nes', 'Empty.nes'))).size).toBe(0)
  })

  it('says a file the listing cannot size is left out and reported, never shown as fine or missing', async () => {
    await put('nes/bad-read-only.nes', noise(20000, 4))
    failing.on = true
    failing.stat = true
    const report = await checkGames(drive)
    expect(report.problems).toEqual([])
    expect(report.cardFault).toBe(false)
    expect(report.notes.join(' ')).toMatch(/1 file in .* couldn't be read, so it is left out/)
  })

  it('reads a file that opens with an error as "couldn\'t be read", never as fine', async () => {
    await put('nes/bad-read-only.nes', noise(20000, 4))
    failing.on = true
    const { problem } = await problemFor('nes/bad-read-only.nes')
    expect(problem?.kinds).toEqual(['unreadable'])
    expect(problem?.sure).toBe(false)
    expect(problem?.fixes).toEqual([])
  })

  it('keeps the set-aside offer when only a few reads fail below the limit', async () => {
    await put('nes/Empty.nes', '')
    for (let i = 0; i < CARD_FAULT_READ_ERRORS - 1; i++) await put(`nes/bad-read-${i}.nes`, noise(20000, i + 2))
    failing.on = true
    const report = await checkGames(drive)
    expect(report.cardFault).toBe(false)
    const empty = report.problems.find((p) => p.gameId === 'nes/Empty.nes')
    expect(empty?.fixes.map((f) => f.kind)).toContain('set-aside')
  })
})
