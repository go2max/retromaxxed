import { describe, expect, it } from 'vitest'
import {
  CHOICE_ID_ALLOWANCE,
  CHOICES_ALLOWANCE,
  CONSOLE_ALLOWANCE,
  checkSet,
  countedOf,
  pickGames,
  ratingText,
  type Candidate,
  type Choices
} from '../src/core/picker-select'

/** A made-up game. Each file is 100 bytes unless said otherwise. */
function game(id: string, extra: Partial<Candidate> = {}): Candidate {
  const folder = id.split('/')[0]!
  return {
    id,
    title: id.split('/').pop()!.replace(/\.[^.]+$/, ''),
    consoleFolder: folder,
    consoleName: folder.toUpperCase(),
    arcade: false,
    favourite: false,
    rating: null,
    genre: null,
    hasSave: false,
    files: [{ key: id, size: 100 }],
    entryBytes: 0,
    group: null,
    rank: 0,
    ...extra
  }
}

const base: Choices = { totalBytes: null, perConsole: null, consoles: null, oneVersion: true, always: [], never: [], seed: 1 }
const ids = (picks: { id: string }[]) => picks.map((p) => p.id)

describe('pickGames: limits', () => {
  const many: Candidate[] = []
  for (let c = 0; c < 4; c++) {
    for (let i = 0; i < 60; i++) {
      many.push(game(`c${c}/Game ${i}.zip`, { files: [{ key: `c${c}/Game ${i}.zip`, size: 1000 + ((i * 97) % 5000) }], entryBytes: 120 }))
    }
  }

  it('never goes over the size limit, counting every file, for many limits and seeds', () => {
    for (const limit of [20_000, 60_000, 150_000, 400_000]) {
      for (let seed = 1; seed <= 6; seed++) {
        const proposal = pickGames(many, { ...base, totalBytes: limit, seed })
        expect(proposal.counted).toBeLessThanOrEqual(limit)
        expect(checkSet(many, { ...base, totalBytes: limit, seed }, ids(proposal.picks)).ok).toBe(true)
      }
    }
  })

  it('counts a set the same way when it is checked as when it is picked', () => {
    const proposal = pickGames(many, { ...base, totalBytes: 150_000, seed: 3 })
    expect(checkSet(many, base, ids(proposal.picks)).counted).toBe(proposal.counted)
    expect(countedOf(proposal.picks.map((p) => many.find((c) => c.id === p.id)!))).toBe(proposal.counted)
  })

  it('counts art and the other files of a game, not only the game itself', () => {
    const withArt = game('gba/Art Game.gba', { files: [{ key: 'gba/Art Game.gba', size: 100 }, { key: 'gba/images/Art Game-image.png', size: 900 }] })
    const plain = game('gba/Plain.gba', { files: [{ key: 'gba/Plain.gba', size: 100 }] })
    const limit = countedOf([withArt]) - 1
    const proposal = pickGames([withArt, plain], { ...base, totalBytes: limit })
    expect(ids(proposal.picks)).not.toContain('gba/Art Game.gba')
    expect(proposal.counted).toBeLessThanOrEqual(limit)
  })

  it('counts a shared file once', () => {
    const a = game('gba/A.gba', { files: [{ key: 'gba/A.gba', size: 100 }, { key: 'gba/images/shared.png', size: 5000 }] })
    const b = game('gba/B.gba', { files: [{ key: 'gba/B.gba', size: 100 }, { key: 'gba/images/shared.png', size: 5000 }] })
    // Two games in one console: the allowance once, an id allowance each, and the shared picture once.
    expect(countedOf([a, b])).toBe(CHOICES_ALLOWANCE + 2 * CHOICE_ID_ALLOWANCE + CONSOLE_ALLOWANCE + 100 + 100 + 5000)
    const proposal = pickGames([a, b], { ...base, totalBytes: null })
    expect(ids(proposal.picks)).toEqual(['gba/A.gba', 'gba/B.gba'])
    expect(proposal.counted).toBe(countedOf([a, b]))
  })

  it('limits games per console', () => {
    const proposal = pickGames(many, { ...base, perConsole: 5 })
    for (const folder of ['c0', 'c1', 'c2', 'c3']) {
      expect(ids(proposal.picks).filter((id) => id.startsWith(folder + '/'))).toHaveLength(5)
    }
  })

  it('only picks from the consoles chosen', () => {
    const proposal = pickGames(many, { ...base, consoles: ['c1', 'C3'] })
    expect(new Set(proposal.picks.map((p) => p.consoleFolder))).toEqual(new Set(['c1', 'c3']))
  })

  it('spreads the picks across consoles', () => {
    const proposal = pickGames(many, { ...base, totalBytes: 100_000, seed: 9 })
    const counts = new Map<string, number>()
    for (const p of proposal.picks) counts.set(p.consoleFolder, (counts.get(p.consoleFolder) ?? 0) + 1)
    const values = [...counts.values()]
    expect(counts.size).toBe(4)
    // A game too big for what is left is skipped, so consoles can differ by a few games; none is left out.
    expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(3)
  })
})

describe('pickGames: one version per title', () => {
  const usa = game('gba/Alpha (USA).gba', { group: 'g1', rank: 0 })
  const europe = game('gba/Alpha (Europe).gba', { group: 'g1', rank: 1 })
  const beta = game('gba/Beta.gba')

  it('keeps one version when two versions of a title are on the card', () => {
    const proposal = pickGames([europe, usa, beta], base)
    const picked = ids(proposal.picks).filter((id) => id.includes('Alpha'))
    expect(picked).toEqual(['gba/Alpha (USA).gba'])
    expect(proposal.leftOut).toContainEqual(expect.objectContaining({ id: 'gba/Alpha (Europe).gba' }))
  })

  it('lets both versions through when one version is not wanted', () => {
    const proposal = pickGames([usa, europe], { ...base, oneVersion: false })
    expect(proposal.picks).toHaveLength(2)
  })

  it('keeps the always-included version of a title', () => {
    const proposal = pickGames([usa, europe], { ...base, always: ['gba/Alpha (Europe).gba'] })
    expect(ids(proposal.picks)).toEqual(['gba/Alpha (Europe).gba'])
  })

  it('falls back to the next version when the best one is never-included', () => {
    const proposal = pickGames([usa, europe], { ...base, never: ['gba/Alpha (USA).gba'] })
    expect(ids(proposal.picks)).toEqual(['gba/Alpha (Europe).gba'])
  })

  it('checkSet refuses two versions of one title', () => {
    const check = checkSet([usa, europe], base, ['gba/Alpha (USA).gba', 'gba/Alpha (Europe).gba'])
    expect(check.ok).toBe(false)
    expect(check.problems.join(' ')).toMatch(/versions of one title/)
  })
})

describe('pickGames: always and never lists', () => {
  const all = Array.from({ length: 30 }, (_, i) => game(`gb/Game ${i}.gb`))

  it('never includes a never-listed game, even when it is also always-listed', () => {
    const proposal = pickGames(all, { ...base, always: ['gb/Game 1.gb'], never: ['gb/Game 1.gb'] })
    expect(ids(proposal.picks)).not.toContain('gb/Game 1.gb')
    expect(proposal.notes.join(' ')).toMatch(/both lists/)
  })

  it('never includes a never-listed game in any set', () => {
    for (let seed = 0; seed < 8; seed++) {
      const proposal = pickGames(all, { ...base, never: ['gb/Game 4.gb', 'gb/Game 9.gb'], seed })
      expect(ids(proposal.picks)).not.toContain('gb/Game 4.gb')
      expect(ids(proposal.picks)).not.toContain('gb/Game 9.gb')
    }
    expect(checkSet(all, { ...base, never: ['gb/Game 4.gb'] }, ['gb/Game 4.gb']).ok).toBe(false)
  })

  it('always includes an always-listed game, with its reason', () => {
    const proposal = pickGames(all, { ...base, always: ['gb/Game 20.gb'], totalBytes: 1_000_000 })
    expect(proposal.picks.find((p) => p.id === 'gb/Game 20.gb')?.reason).toBe('Always included')
    // Too small for anything: the always-listed game is reported, not silently dropped.
    const tiny = pickGames(all, { ...base, always: ['gb/Game 20.gb'], totalBytes: 1_000 })
    expect(tiny.picks).toHaveLength(0)
    expect(tiny.leftOut).toContainEqual(expect.objectContaining({ id: 'gb/Game 20.gb', reason: 'Over the size limit' }))
  })

  it('says when an always-listed game is not on the card', () => {
    const proposal = pickGames(all, { ...base, always: ['gb/Missing.gb'] })
    expect(proposal.notes.join(' ')).toMatch(/not on this card/)
  })
})

describe('pickGames: seed and reasons', () => {
  const many = Array.from({ length: 200 }, (_, i) => game(`gb/Game ${i}.gb`))

  it('gives the same set for the same choices', () => {
    const a = pickGames(many, { ...base, totalBytes: 30_000, perConsole: 20, seed: 42 })
    const b = pickGames(many, { ...base, totalBytes: 30_000, perConsole: 20, seed: 42 })
    expect(ids(a.picks)).toEqual(ids(b.picks))
    expect(a.counted).toBe(b.counted)
  })

  it('gives a different set when the seed changes', () => {
    const a = pickGames(many, { ...base, totalBytes: 30_000, seed: 1 })
    const b = pickGames(many, { ...base, totalBytes: 30_000, seed: 2 })
    expect(ids(a.picks)).not.toEqual(ids(b.picks))
  })

  it('gives each game one plain reason', () => {
    const mixed = [
      game('gb/Fav.gb', { favourite: true }),
      game('gb/Rated.gb', { rating: 0.9 }),
      ...Array.from({ length: 12 }, (_, i) => game(`gb/Plain ${i}.gb`))
    ]
    const proposal = pickGames(mixed, { ...base, perConsole: 10, seed: 5 })
    const reason = (id: string) => proposal.picks.find((p) => p.id === id)?.reason
    expect(reason('gb/Fav.gb')).toBe('Favourite')
    expect(reason('gb/Rated.gb')).toBe('Rated 4.5')
    expect(proposal.picks.some((p) => p.reason === 'Fills your 10 for GB')).toBe(true)
    for (const p of proposal.picks) expect(p.reason.length).toBeGreaterThan(0)
  })

  it('formats ratings as half stars', () => {
    expect(ratingText(0.9)).toBe('4.5')
    expect(ratingText(1)).toBe('5')
    expect(ratingText(0.6)).toBe('3')
  })

  it('favourites come before rated and unrated games in a console', () => {
    const mixed = [game('gb/A.gb'), game('gb/B.gb', { rating: 1 }), game('gb/C.gb', { favourite: true })]
    const proposal = pickGames(mixed, { ...base, perConsole: 1 })
    expect(ids(proposal.picks)).toEqual(['gb/C.gb'])
  })
})

describe('checkSet', () => {
  const all = [game('gb/One.gb'), game('gb/Two.gb'), game('gba/Three.gba')]

  it('passes a set within the limits', () => {
    expect(checkSet(all, base, ['gb/One.gb', 'gba/Three.gba']).ok).toBe(true)
  })

  it('refuses a game that is not on the card', () => {
    const check = checkSet(all, base, ['gb/Gone.gb'])
    expect(check.ok).toBe(false)
    expect(check.problems[0]).toMatch(/not on this card/)
  })

  it('refuses more than the per-console limit', () => {
    const check = checkSet(all, { ...base, perConsole: 1 }, ['gb/One.gb', 'gb/Two.gb'])
    expect(check.ok).toBe(false)
  })

  it('refuses a set over the size limit', () => {
    const check = checkSet(all, { ...base, totalBytes: 1000 }, ['gb/One.gb', 'gba/Three.gba'])
    expect(check.ok).toBe(false)
    expect(check.problems.join(' ')).toMatch(/size limit/)
  })

  it('refuses a console that was not chosen', () => {
    const check = checkSet(all, { ...base, consoles: ['gb'] }, ['gba/Three.gba'])
    expect(check.ok).toBe(false)
  })
})

describe('pickGames at 10,000 games', () => {
  it('finishes, and keeps every rule', () => {
    const big: Candidate[] = []
    for (let i = 0; i < 10_000; i++) {
      const folder = ['gb', 'gba', 'snes', 'psx', 'n64'][i % 5]!
      big.push(
        game(`${folder}/Title ${Math.floor(i / 2)} (USA${i % 2 ? '' : ', Europe'}).zip`, {
          consoleFolder: folder,
          consoleName: folder.toUpperCase(),
          files: [{ key: `${folder}/${i}`, size: 1000 + (i % 700) }],
          entryBytes: 150,
          favourite: i % 97 === 0,
          rating: i % 3 === 0 ? 0.7 : null,
          genre: i % 4 === 0 ? 'Action' : 'Platform',
          group: `t${Math.floor(i / 2)}`,
          rank: i % 2
        })
      )
    }
    const started = Date.now()
    const proposal = pickGames(big, { ...base, totalBytes: 5_000_000, perConsole: 800, oneVersion: true, seed: 7, never: ['gb/Title 0 (USA, Europe).zip'] })
    expect(Date.now() - started).toBeLessThan(20_000)
    expect(proposal.counted).toBeLessThanOrEqual(5_000_000)
    expect(proposal.picks.length).toBeGreaterThan(0)
    expect(ids(proposal.picks)).not.toContain('gb/Title 0 (USA, Europe).zip')
    const titles = proposal.picks.map((p) => p.id.replace(/ \(USA.*$/, ''))
    expect(new Set(titles).size).toBe(titles.length)
  })
})
