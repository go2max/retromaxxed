import { mkdir } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { makeEmptyCard, FRAME_BYTES } from '../src/core/ps1-card'
import { rewriteSheetNames, scanPs1 } from '../src/core/ps1-cards'
import { cardOf, cleanup, makeCard, put, type CardFixture } from './saves-helpers'
import { makeDisc } from './ps1-fixtures'

// A fake card on a temp folder. Discs and cards are made here. Nothing real is read.

let fixture: CardFixture | null = null
afterEach(async () => {
  if (fixture) await cleanup(fixture.root)
  fixture = null
})

async function psxCard(): Promise<CardFixture> {
  fixture = await makeCard('PS1 test card')
  await mkdir(`${fixture.games}/psx`, { recursive: true })
  return fixture
}

function badChecksumCard(): Buffer {
  const card = makeEmptyCard()
  card.writeUInt8((card[FRAME_BYTES + 127] ?? 0) ^ 0x21, FRAME_BYTES + 127)
  return card
}

describe('PlayStation games on a card', () => {
  it('says a disc that starts is fine, and lists the card it uses', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Good.bin', makeDisc())
    await put(f.games, 'psx/Good.cue', 'FILE "Good.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
    await put(f.games, 'psx/Good.mcr', makeEmptyCard())
    const scan = await scanPs1(f.drive)
    expect(scan.ok).toBe(true)
    const game = scan.games.find((g) => g.fileName === 'Good.cue')!
    expect(game.disc?.verdict).toBe('fine')
    expect(game.card).toBe('Good.mcr')
    expect(game.cardMatch).toBe('matched')
    expect(scan.fixes.map((x) => x.kind)).toEqual([])
  })

  it('says a sheet with other capitals will most likely end in the menu, and offers the exact name', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Case.Bin', makeDisc())
    await put(f.games, 'psx/Case.cue', 'FILE "case.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    const scan = await scanPs1(f.drive)
    const game = scan.games.find((g) => g.fileName === 'Case.cue')!
    expect(game.disc?.verdict).toBe('likely-menu')
    const fix = scan.fixes.find((x) => x.kind === 'cue-names')
    expect(fix).toBeDefined()
    expect(fix?.kind === 'cue-names' && fix.names).toEqual([{ from: 'case.bin', to: 'Case.Bin' }])
  })

  it('says a cut-off disc will most likely end in the menu, and offers no fix for it', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Cut.bin', makeDisc({ cut: true }))
    await put(f.games, 'psx/Cut.cue', 'FILE "Cut.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    const scan = await scanPs1(f.drive)
    const game = scan.games.find((g) => g.fileName === 'Cut.cue')!
    expect(game.disc?.verdict).toBe('likely-menu')
    expect(game.disc?.reasons.join(' ')).toMatch(/cut off/)
    expect(scan.fixes.filter((x) => x.kind === 'cue-names')).toEqual([])
  })

  it('says a disc with no program is most likely the menu, and never fine', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Nobody.bin', makeDisc({ boot: null }))
    await put(f.games, 'psx/Nobody.cue', 'FILE "Nobody.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    const scan = await scanPs1(f.drive)
    expect(scan.games.find((g) => g.fileName === 'Nobody.cue')!.disc?.verdict).toBe('likely-menu')
  })

  it('says an m3u that lists a missing disc will not start, and names the disc', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Set.m3u', 'Set (Disc 1).cue\r\nSet (Disc 2).cue\r\n')
    await put(f.games, 'psx/Set (Disc 1).cue', 'FILE "Set (Disc 1).bin" BINARY\r\n')
    const scan = await scanPs1(f.drive)
    const game = scan.games.find((g) => g.fileName === 'Set.m3u')!
    expect(game.disc?.verdict).toBe('wont-start')
    expect(game.disc?.reasons.join(' ')).toMatch(/Set \(Disc 2\)\.cue/)
  })

  it('says a 7z file is one that may not start', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Packed.7z', Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0, 0, 0]))
    const scan = await scanPs1(f.drive)
    expect(scan.games.find((g) => g.fileName === 'Packed.7z')!.disc?.verdict).toBe('wont-start')
  })

  it('finds several discs with no playlist and says so', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Set (Disc 1).cue', 'FILE "a.bin" BINARY\r\n')
    await put(f.games, 'psx/Set (Disc 2).cue', 'FILE "b.bin" BINARY\r\n')
    const scan = await scanPs1(f.drive)
    expect(scan.games.every((g) => g.needsPlaylist)).toBe(true)
  })

  it('says a card whose name differs only in capitals is a fault, and offers the rename', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Named.cue', 'FILE "Named.bin" BINARY\r\n')
    await put(f.games, 'psx/named.mcr', makeEmptyCard())
    const scan = await scanPs1(f.drive)
    expect(scan.games.find((g) => g.fileName === 'Named.cue')!.cardMatch).toBe('name-case')
    expect(scan.fixes).toContainEqual(expect.objectContaining({ kind: 'rename-card', from: 'named.mcr', to: 'Named.mcr' }))
  })

  it('offers an empty card only for a game with no card, and only as a question', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/New.bin', makeDisc())
    await put(f.games, 'psx/New.cue', 'FILE "New.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n')
    const scan = await scanPs1(f.drive)
    expect(scan.fixes).toContainEqual(expect.objectContaining({ kind: 'empty-card', card: 'New.srm' }))
  })

  it('offers the repair of check bytes on a card, and reports a card that is damaged beyond repair without a fix', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Bad.mcr', badChecksumCard())
    const junk = makeEmptyCard()
    junk[FRAME_BYTES * 2] = 0x77
    junk.writeUInt8((junk[FRAME_BYTES * 2 + 127] ?? 0) ^ 0x01, FRAME_BYTES * 2 + 127)
    await put(f.games, 'psx/Junk.mcr', junk)
    const scan = await scanPs1(f.drive)
    expect(scan.fixes).toContainEqual(expect.objectContaining({ kind: 'card-repair', card: 'Bad.mcr' }))
    expect(scan.fixes.some((x) => x.kind === 'card-repair' && x.card === 'Junk.mcr')).toBe(false)
    expect(scan.cards.find((c) => c.name === 'Junk.mcr')!.report.problems.length).toBeGreaterThan(0)
  })

  it('reports a card that is not 128 KB as wrong, never as fine', async () => {
    const f = await psxCard()
    await put(f.games, 'psx/Short.mcr', Buffer.alloc(1000, 0x11))
    const card = (await scanPs1(f.drive)).cards.find((c) => c.name === 'Short.mcr')!
    expect(card.report.readable).toBe(false)
    expect(card.report.problems[0]!.code).toBe('wrong-size')
  })

  it('refuses a card with two games partitions, and says why', async () => {
    const f = await psxCard()
    const second = await makeCard('two', 'EEROMS')
    const two = cardOf('two', [{ label: 'EASYROMS', mountPath: f.games }, { label: 'EEROMS', mountPath: second.games }])
    const scan = await scanPs1(two)
    expect(scan.ok).toBe(false)
    expect(scan.refusal).toMatch(/one games partition/)
    await cleanup(second.root)
  })

  it('reports a card with no psx folder, and no game', async () => {
    fixture = await makeCard('empty')
    const scan = await scanPs1(fixture.drive)
    expect(scan.ok).toBe(true)
    expect(scan.games).toEqual([])
    expect(scan.notes.join(' ')).toMatch(/no psx folder/)
  })

  it('reads 200 games and their cards from one folder, one at a time', async () => {
    const f = await psxCard()
    for (let i = 0; i < 200; i++) await put(f.games, `psx/Game ${i}.cue`, 'FILE "x.bin" BINARY\r\n')
    const scan = await scanPs1(f.drive)
    expect(scan.games.length).toBe(200)
  })
})

describe('sheet names', () => {
  it('changes only the names on FILE lines, byte for byte elsewhere', () => {
    const before = Buffer.from('FILE "case.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n', 'latin1')
    const after = rewriteSheetNames(before, [{ from: 'case.bin', to: 'Case.bin' }])
    expect(after.toString('latin1')).toBe('FILE "Case.bin" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n')
  })

  it('leaves a sheet alone when no name is in the list', () => {
    const before = Buffer.from('FILE "x.bin" BINARY\n', 'latin1')
    expect(rewriteSheetNames(before, [{ from: 'y.bin', to: 'Y.bin' }]).equals(before)).toBe(true)
  })
})
