import { describe, expect, it } from 'vitest'
import { extrasOf, findDuplicates, REGIONS } from '../src/core/duplicates'
import type { Game } from '../src/core/types'

const NAMES: Record<string, string> = { gba: 'Game Boy Advance', gb: 'Game Boy', psx: 'PlayStation', mame: 'MAME', ports: 'Ports', nes: 'Nintendo (NES)' }

function game(consoleFolder: string, fileName: string, hasSave = false): Game {
  return {
    id: `${consoleFolder}/${fileName}`,
    consoleFolder,
    consoleName: NAMES[consoleFolder] ?? consoleFolder,
    fileName,
    title: fileName.replace(/\.[^.]+$/, ''),
    bytes: 1,
    hasSave
  }
}

/** The file names of each group's copies, kept copy first. */
function groupsOf(games: Game[], preferredRegion?: string): string[][] {
  return findDuplicates(games, preferredRegion).map((g) => g.copies.map((c) => c.game.fileName))
}

describe('what makes two copies the same game', () => {
  it('groups copies that differ only by region', () => {
    // No region is preferred, so the order is the file-name order: the app does not rank regions on its own.
    expect(groupsOf([game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Europe).gb')])).toEqual([
      ['Tetra (Europe).gb', 'Tetra (USA).gb']
    ])
  })

  it('ignores region codes, language lists, revisions and good-dump marks', () => {
    const games = [
      game('gb', 'Tetra.gb'),
      game('gb', 'Tetra (U).gb'),
      game('gb', 'Tetra (UE).gb'),
      game('gb', 'Tetra (JU) (Rev A).gb'),
      game('gb', 'Tetra (Japan) (En,Fr,De) (v1.1) [!].gb'),
      game('gb', 'Tetra (Europe) (Rev 1).gb')
    ]
    expect(groupsOf(games)).toHaveLength(1)
    expect(findDuplicates(games)[0]!.copies).toHaveLength(6)
  })

  it('does not group a copy with a disc, beta, prototype, demo, hack, translation or bad dump', () => {
    for (const tag of ['(Disc 1)', '(Beta)', '(Proto)', '(Demo)', '(Sample)', '(Hack)', '[T+Eng]', '(Unl)', '(Pirate)', '(Aftermarket)', '[b]', '(Something Odd)']) {
      const games = [game('gb', 'Tetra (USA).gb'), game('gb', `Tetra (USA) ${tag}.gb`)]
      expect(groupsOf(games), tag).toEqual([])
    }
  })

  it('keeps two different discs apart', () => {
    const games = [game('psx', 'Quest (Disc 1).zip'), game('psx', 'Quest (Disc 2).zip')]
    expect(groupsOf(games)).toEqual([])
  })

  it('groups a disc with the same disc from another region', () => {
    const games = [game('psx', 'Quest (Disc 1) (USA).zip'), game('psx', 'Quest (Disc 1) (Europe).zip')]
    expect(groupsOf(games)).toEqual([['Quest (Disc 1) (Europe).zip', 'Quest (Disc 1) (USA).zip']])
  })

  it('does not group a hack with the original', () => {
    expect(groupsOf([game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (USA) (Hack).gb')])).toEqual([])
  })

  it('does not group a file in a hacks folder with the original', () => {
    const hack = { ...game('gb', 'Tetra (USA).gb'), id: 'gb/hacks/Tetra (USA).gb' }
    expect(groupsOf([game('gb', 'Tetra (USA).gb'), hack])).toEqual([])
  })

  it('does not group the same title on two consoles', () => {
    expect(groupsOf([game('gb', 'Tetra (USA).gb'), game('gba', 'Tetra (USA).gb')])).toEqual([])
  })

  it('skips arcade consoles and ports', () => {
    const arcade = [game('mame', 'pacman.zip'), game('mame', 'pacman (USA).zip')]
    const ports = [game('ports', 'Tool.sh'), game('ports', 'Tool (USA).sh')]
    expect(groupsOf(arcade)).toEqual([])
    expect(groupsOf(ports)).toEqual([])
  })

  it('ignores stock numbers in front of the title, but only when a title remains', () => {
    const games = [game('gb', '001 - Tetra (USA).gb'), game('gb', '0123. Tetra (Europe).gb')]
    expect(groupsOf(games)).toHaveLength(1)
  })

  it('moves a trailing ", The" to the front before comparing', () => {
    const games = [game('nes', 'Legend of Zelda, The (USA).zip'), game('nes', 'The Legend of Zelda (Europe).zip')]
    expect(groupsOf(games)).toHaveLength(1)
  })

  it('treats accents and punctuation as the same', () => {
    const games = [game('gb', 'Pokémon Red (USA).gb'), game('gb', 'Pokemon Red (Europe).gb')]
    expect(groupsOf(games)).toHaveLength(1)
  })

  it('needs at least two copies', () => {
    expect(groupsOf([game('gb', 'Tetra (USA).gb')])).toEqual([])
  })

  it('does not group a name with nothing left once the tags are removed', () => {
    expect(groupsOf([game('gb', '(USA).gb'), game('gb', '(Europe).gb')])).toEqual([])
  })
})

describe('which copy to keep', () => {
  it('keeps the copy with a save, even when another region comes first', () => {
    const games = [game('gba', 'Racer (USA).zip'), game('gba', 'Racer (Europe).zip', true)]
    const group = findDuplicates(games)[0]!
    expect(group.copies.find((c) => c.suggestedKeep)!.game.fileName).toBe('Racer (Europe).zip')
  })

  it('keeps the preferred region when one is given', () => {
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Japan).gb')]
    expect(findDuplicates(games, 'Japan')[0]!.copies[0]!.game.fileName).toBe('Tetra (Japan).gb')
    // With no region given, USA and Japan are a tie: nothing is suggested.
    expect(findDuplicates(games)[0]!.copies.some((c) => c.suggestedKeep)).toBe(false)
  })

  it('does not rank regions by a built-in order, so a tie is asked', () => {
    const games = [
      game('gb', 'Tetra (Japan).gb'),
      game('gb', 'Tetra (Sweden).gb'),
      game('gb', 'Tetra (Europe).gb'),
      game('gb', 'Tetra.gb')
    ]
    const group = findDuplicates(games)[0]!
    expect(group.copies.some((c) => c.suggestedKeep)).toBe(false)
    expect(group.keepReason).toMatch(/Couldn.t tell which copy to keep/)
    expect(group.copies.map((c) => c.region)).toEqual(['Europe', 'Japan', 'Sweden', null])
    // With a region chosen, that copy is suggested and says why.
    expect(findDuplicates(games, 'Sweden')[0]!.copies[0]!.game.fileName).toBe('Tetra (Sweden).gb')
  })

  it('prefers the higher revision of the same region', () => {
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (USA) (Rev 2).gb'), game('gb', 'Tetra (USA) (Rev 1).gb')]
    expect(findDuplicates(games)[0]!.copies[0]!.game.fileName).toBe('Tetra (USA) (Rev 2).gb')
  })

  it('prefers a verified good dump of the same region and revision', () => {
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (USA) [!].gb')]
    expect(findDuplicates(games)[0]!.copies[0]!.game.fileName).toBe('Tetra (USA) [!].gb')
  })

  it('asks, and suggests nothing, when nothing tells the copies apart', () => {
    // Same title and region. The stock number is only a file name difference, so the app can't tell which to keep.
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', '2 - Tetra (USA).gb'), game('gb', '10 - Tetra (USA).gb')]
    const group = findDuplicates(games)[0]!
    expect(group.copies.filter((c) => c.suggestedKeep)).toHaveLength(0)
    expect(group.keepReason).toMatch(/Pick one to keep/)
  })

  it('marks exactly one copy to keep in each group, and lists it first', () => {
    const games = [game('gb', 'Tetra (Europe).gb'), game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Japan).gb')]
    const copies = findDuplicates(games, 'USA')[0]!.copies
    expect(copies.filter((c) => c.suggestedKeep)).toHaveLength(1)
    expect(copies[0]!.suggestedKeep).toBe(true)
    expect(copies.slice(1).map((c) => c.game.fileName)).toEqual(['Tetra (Europe).gb', 'Tetra (Japan).gb'])
  })
})

describe('region names', () => {
  it('exports the default order, starting with USA, World, Europe and Japan', () => {
    expect(REGIONS.slice(0, 4)).toEqual(['USA', 'World', 'Europe', 'Japan'])
    expect(REGIONS.length).toBeGreaterThan(4)
  })

  it('reads the first region tag as the readable name', () => {
    const copies = findDuplicates([game('gb', 'Tetra (E).gb'), game('gb', 'Tetra (USA, Europe).gb')])[0]!.copies
    // Tied on every rule, so the order is the file-name order: "(E)" sorts before "(USA, Europe)".
    expect(copies.map((c) => c.region)).toEqual(['Europe', 'USA'])
  })
})

describe('order of groups', () => {
  it('sorts groups by console name, then by title', () => {
    const games = [
      game('nes', 'Zed (USA).zip'), game('nes', 'Zed (Japan).zip'),
      game('gb', 'Alpha (USA).gb'), game('gb', 'Alpha (Japan).gb'),
      game('nes', 'Beta (USA).zip'), game('nes', 'Beta (Japan).zip')
    ]
    expect(findDuplicates(games).map((g) => [g.consoleName, g.title])).toEqual([
      ['Game Boy', 'Alpha'],
      ['Nintendo (NES)', 'Beta'],
      ['Nintendo (NES)', 'Zed']
    ])
  })
})

describe('why the copy is kept', () => {
  it('gives the reason in plain words for a save, a region and a revision', () => {
    expect(findDuplicates([game('gba', 'Racer (USA).zip'), game('gba', 'Racer (Europe).zip', true)])[0]!.keepReason).toBe(
      'It has your save, so it stays.'
    )
    expect(findDuplicates([game('gb', 'Tetra (Japan).gb'), game('gb', 'Tetra (USA).gb')], 'Japan')[0]!.keepReason).toBe(
      'It is from Japan, the region you prefer.'
    )
    expect(findDuplicates([game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (USA) (Rev 2).gb')])[0]!.keepReason).toBe(
      'It is a newer revision of the game.'
    )
  })

  it('never suggests a copy with a save for putting away, even when it is the only copy with a save', () => {
    const games = [game('gb', 'Tetra (Europe).gb', true), game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Japan).gb')]
    const group = findDuplicates(games)[0]!
    const kept = group.copies.find((c) => c.suggestedKeep)!
    expect(kept.game.hasSave).toBe(true)
    expect(group.copies.filter((c) => !c.suggestedKeep).every((c) => !c.game.hasSave)).toBe(true)
  })

  it('treats two copies with saves as a tie, so neither is suggested for putting away', () => {
    const games = [game('gb', 'Tetra (USA).gb', true), game('gb', '2 - Tetra (USA).gb', true)]
    const group = findDuplicates(games)[0]!
    expect(group.copies.some((c) => c.suggestedKeep)).toBe(false)
  })

  it('keeps the only whole copy over an empty file of the same name', () => {
    const empty = { ...game('gb', 'Tetra (USA).gb'), bytes: 0 }
    const whole = game('gb', 'Tetra (Japan).gb')
    const group = findDuplicates([empty, whole])[0]!
    expect(group.copies[0]!.game.fileName).toBe('Tetra (Japan).gb')
    expect(group.keepReason).toBe('It is the only whole copy here. The others are empty files.')
  })
})

describe('which copies may be set aside', () => {
  it('suggests the copies that are not kept and have no save', () => {
    const games = [game('gb', 'Tetra (USA).gb'), game('gb', 'Tetra (Europe).gb'), game('gb', 'Tetra (Japan).gb', true)]
    const group = findDuplicates(games)[0]!
    // The copy with a save is kept, so the other two are the extras. The save-holder is never one of them.
    expect(extrasOf(group).map((c) => c.game.fileName).sort()).toEqual(['Tetra (Europe).gb', 'Tetra (USA).gb'])
  })

  it('suggests nothing for a tie, so a guess never sets copies aside', () => {
    const group = findDuplicates([game('gb', 'Tetra (USA).gb'), game('gb', '2 - Tetra (USA).gb')])[0]!
    expect(extrasOf(group)).toEqual([])
  })
})
