import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkSavePlace, judgeSave, savePlaceLine, type SavePlaceReport } from '../src/core/save-place'
import type { SavePair } from '../src/core/save-convert'
import type { SaveEntry } from '../src/core/save-list'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'

/*
 * "Does the emulator load this save?" Every case uses a fake card in a temp folder, or a made-up SaveEntry.
 * The GBA sizes are the real ones from data/save-pairs.json. Names avoid characters Windows forbids.
 */

const GBA_PAIR: SavePair = {
  id: 'test-gba',
  folder: 'gba',
  extensions: ['.sav', '.srm'],
  sizes: [512, 8192, 32768, 65536, 131072],
  how: '',
  source: '',
  sourceSays: '',
  sizesSource: '',
  sizesSays: '',
  status: ''
} as SavePair

function entry(over: Partial<SaveEntry> & { bytes?: number } = {}): SaveEntry {
  const bytes = over.bytes ?? 32768
  const name = over.group ?? 'Zelda'
  return {
    key: `k|${name}`,
    partition: 'EASYROMS',
    folder: 'gba',
    consoleName: 'Game Boy Advance',
    group: name,
    kind: 'in-game',
    game: 'Zelda',
    files: [{ rel: `${name}.srm`, bytes, sha256: 'x', zero: false, tooBig: false, modifiedMs: 0 }],
    bytes,
    modifiedMs: 0,
    state: 'ok',
    ...over
  } as SaveEntry
}

describe('judgeSave (pure rules)', () => {
  it('says a save beside its game most likely loads, and names the size as not checked when no rule is known', () => {
    const j = judgeSave(entry({ folder: 'nes', group: 'Mario' }), [GBA_PAIR])
    expect(j.verdict).toBe('fits')
    expect(j.reason).toContain('size is not checked')
  })

  it('checks the size where the pair lists sizes, and says the size fits', () => {
    const j = judgeSave(entry(), [GBA_PAIR])
    expect(j.verdict).toBe('fits')
    expect(j.reason).toContain('the size fits')
  })

  it('reports a size no save chip uses, with the list of sizes', () => {
    const j = judgeSave(entry({ bytes: 1000 }), [GBA_PAIR])
    expect(j.verdict).toBe('problem')
    expect(j.reason).toContain('1,000 bytes')
    expect(j.reason).toContain('512, 8192')
  })

  it('reports a save with no game beside it as most likely not used', () => {
    const j = judgeSave(entry({ game: null }), [GBA_PAIR])
    expect(j.verdict).toBe('problem')
    expect(j.reason).toContain('most likely looks beside the game')
  })

  it('reports a save whose files are all empty as having nothing to load', () => {
    const j = judgeSave(entry({ state: 'empty' }))
    expect(j.verdict).toBe('problem')
  })

  it('never says fine for a save that could not be read', () => {
    const j = judgeSave(entry({ state: 'unreadable' }))
    expect(j.verdict).toBe('not-known')
    expect(j.reason).toContain("couldn't be read")
  })

  it('accepts the two known PSP places and calls any other SAVEDATA place not known', () => {
    const psp = (group: string) => entry({ folder: 'psp', kind: 'psp-save', game: 'Game', group })
    expect(judgeSave(psp('PSP/SAVEDATA/ULUS10001')).verdict).toBe('fits')
    expect(judgeSave(psp('ppsspp/PSP/SAVEDATA/ULUS10001')).verdict).toBe('fits')
    expect(judgeSave(psp('other/SAVEDATA/ULUS10001')).verdict).toBe('not-known')
  })

  it('calls memory-card files not known rather than fine', () => {
    const j = judgeSave(entry({ kind: 'memory-card', group: 'card1', folder: 'psx' }))
    expect(j.verdict).toBe('not-known')
  })
})

describe('savePlaceLine (the one line on the result page)', () => {
  const base = { status: 'checked' as const, counted: 0, fits: 0, notKnown: 0, problems: [] }

  it('says so when there are no saves', () => {
    expect(savePlaceLine(base)).toBe('No saves on this card to check.')
  })

  it('never says all saves are fine when some could not be checked', () => {
    const line = savePlaceLine({ ...base, counted: 3, fits: 2, notKnown: 1 })
    expect(line).not.toMatch(/All/)
    expect(line).toContain('could not be fully checked')
  })

  it('says it could not check when the listing failed', () => {
    expect(savePlaceLine({ ...base, status: 'unreadable' })).toContain("Couldn't check")
  })

  it('names up to three problems and counts the rest', () => {
    const problems = [1, 2, 3, 4].map((n) => ({ name: `G${n}`, reason: 'r' }))
    const line = savePlaceLine({ ...base, counted: 4, problems })
    expect(line).toContain('G3: r')
    expect(line).not.toContain('G4')
    expect(line).toContain('And 1 more.')
  })
})

describe('checkSavePlace on a fake card', () => {
  let fx: CardFixture
  let report: SavePlaceReport

  beforeEach(async () => {
    fx = await makeCard('Place card')
  })
  afterEach(async () => {
    await cleanup(fx.root)
  })

  it('reports an empty card as having no saves to check', async () => {
    await put(fx.games, 'gba/Zelda.gba', 'rom')
    report = await checkSavePlace(fx.drive)
    expect(report.status).toBe('checked')
    expect(report.line).toBe('No saves on this card to check.')
  })

  it('judges a save beside its game and names a save with no game', async () => {
    await put(fx.games, 'gba/Zelda.gba', 'rom')
    await put(fx.games, 'gba/Zelda.srm', Buffer.alloc(32768, 0x5a))
    await put(fx.games, 'gba/Lost.srm', Buffer.alloc(32768, 0x5a))
    report = await checkSavePlace(fx.drive)
    expect(report.counted).toBe(2)
    expect(report.problems.map((p) => p.name)).toEqual(['Lost'])
    expect(report.line).toContain('may not load')
    expect(report.line).toContain('Lost:')
  })

  it('leaves the card unchanged by looking', async () => {
    await put(fx.games, 'gba/Zelda.gba', 'rom')
    await put(fx.games, 'gba/Zelda.srm', Buffer.alloc(32768, 0x5a))
    const before = JSON.stringify(await listTree(join(fx.games, 'gba')))
    await checkSavePlace(fx.drive)
    expect(JSON.stringify(await listTree(join(fx.games, 'gba')))).toBe(before)
  })
})

async function listTree(dir: string): Promise<string[]> {
  const { readdir, stat } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const out: string[] = []
  for (const name of (await readdir(dir)).sort()) {
    const abs = join(dir, name)
    out.push(`${name}:${(await stat(abs)).size}`)
  }
  return out
}
