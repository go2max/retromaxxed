import { describe, expect, it } from 'vitest'
import {
  CLOCK_EARLIEST_MS,
  formatFor,
  matchSaveToGame,
  newerCopy,
  saveTargetFree,
  shownValue,
  type FormatPair
} from '../src/core/save-fill'

const NOW = Date.UTC(2026, 11, 29, 12, 0)
const DAY = 24 * 60 * 60 * 1000
const games = [
  { id: 'g1', fileName: 'Pokemon Ruby (USA).gba' },
  { id: 'g2', fileName: 'Zelda (USA).gba' },
  { id: 'g3', fileName: 'Zelda (Europe).gba' },
  { id: 'g4', fileName: 'Metroid Fusion (USA).gba' }
]
const pairs: FormatPair[] = [
  { folder: 'gba', extensions: ['.sav', '.srm'], how: 'Only the name changes.', source: 'https://example.test/gba' }
]

describe('matchSaveToGame', () => {
  it('can tell: one game with the same name is filled in, with the reason', () => {
    const fill = matchSaveToGame('Pokemon Ruby.srm', games)
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') {
      expect(fill.value.id).toBe('g1')
      expect(fill.reason).toContain('Pokemon Ruby (USA).gba')
    }
  })

  it("can't tell: no game has the name, so it asks", () => {
    expect(matchSaveToGame('Kirby.srm', games).kind).toBe('ask')
  })

  it('same game under two names is asked, never filled', () => {
    const fill = matchSaveToGame('Zelda.sav', games)
    expect(fill.kind).toBe('ask')
    expect(fill.reason).toContain('Zelda (USA).gba')
    expect(fill.reason).toContain('Zelda (Europe).gba')
  })

  it('damaged or empty names are asked, not matched to something', () => {
    expect(matchSaveToGame('', games).kind).toBe('ask')
    expect(matchSaveToGame('(USA).srm', games).kind).toBe('ask')
  })
})

describe('formatFor', () => {
  it('fills the format from the pairs data only', () => {
    const fill = formatFor('gba', 'Pokemon Ruby.srm', pairs)
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') expect(fill.value.extension).toBe('.srm')
  })

  it('a console not in the data stays unknown', () => {
    expect(formatFor('snes', 'Game.srm', pairs).kind).toBe('unknown')
  })

  it('an ending the data does not list stays unknown', () => {
    expect(formatFor('gba', 'Game.state', pairs).kind).toBe('unknown')
  })
})

describe('newerCopy', () => {
  it('can tell: both dates are trusted, so the newer is named with the reason', () => {
    const fill = newerCopy(
      { fileName: 'a.srm', savedAt: NOW - 5 * DAY, clock: 'computer' },
      { fileName: 'b.srm', savedAt: NOW - 1 * DAY, clock: 'computer' },
      NOW
    )
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') expect(fill.value).toBe('b.srm')
  })

  it('wrong clock: a save dated 1970 or in the far future is never called newer; both dates are shown', () => {
    const fill = newerCopy({ fileName: 'a.srm', savedAt: 0, clock: 'handheld' }, { fileName: 'b.srm', savedAt: NOW - DAY, clock: 'computer' }, NOW)
    expect(fill.kind).toBe('ask')
    expect(fill.reason).toContain('a.srm')
    expect(fill.reason).toContain('b.srm')
    const future = newerCopy({ fileName: 'a.srm', savedAt: NOW + 10 * DAY, clock: 'handheld' }, { fileName: 'b.srm', savedAt: NOW - DAY, clock: 'computer' }, NOW)
    expect(future.kind).toBe('ask')
  })

  it('a reset clock at the earliest trusted date is still asked', () => {
    const fill = newerCopy({ fileName: 'a.srm', savedAt: CLOCK_EARLIEST_MS - 1, clock: 'handheld' }, { fileName: 'b.srm', savedAt: NOW - DAY, clock: 'computer' }, NOW)
    expect(fill.kind).toBe('ask')
  })

  it('a plausible handheld date that is years off is asked: saves from 2019 and 2021 with a 2025 clock proof', () => {
    const proof = Date.UTC(2025, 5, 1)
    const a = { fileName: 'a.srm', savedAt: Date.UTC(2019, 3, 1), clock: 'handheld' as const }
    const b = { fileName: 'b.srm', savedAt: Date.UTC(2021, 3, 1), clock: 'handheld' as const }
    const fill = newerCopy(a, b, NOW, proof)
    expect(fill.kind).toBe('ask')
    expect(fill.reason).toContain("The handheld's clock may be wrong")
    expect(fill.reason).toContain('a.srm')
    expect(fill.reason).toContain('b.srm')
  })

  it('a handheld date with no clock proof on the card is asked', () => {
    const fill = newerCopy({ fileName: 'a.srm', savedAt: NOW - 5 * DAY, clock: 'handheld' }, { fileName: 'b.srm', savedAt: NOW - DAY, clock: 'handheld' }, NOW)
    expect(fill.kind).toBe('ask')
  })

  it('handheld dates later than the clock proof are trusted', () => {
    const proof = Date.UTC(2025, 5, 1)
    const fill = newerCopy({ fileName: 'a.srm', savedAt: Date.UTC(2025, 6, 1), clock: 'handheld' }, { fileName: 'b.srm', savedAt: Date.UTC(2025, 8, 1), clock: 'handheld' }, NOW, proof)
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') expect(fill.value).toBe('b.srm')
  })

  it('computer dates are trusted without a clock proof', () => {
    const fill = newerCopy({ fileName: 'a.srm', savedAt: NOW - 5 * DAY, clock: 'computer' }, { fileName: 'b.srm', savedAt: NOW - DAY, clock: 'computer' }, NOW)
    expect(fill.kind).toBe('filled')
  })

  it('only one copy has a save: that one is kept, with the reason', () => {
    const fill = newerCopy({ fileName: 'a.srm', savedAt: null, clock: 'handheld' }, { fileName: 'b.srm', savedAt: NOW - DAY, clock: 'computer' }, NOW)
    expect(fill.kind).toBe('filled')
    if (fill.kind === 'filled') expect(fill.value).toBe('b.srm')
  })

  it('neither copy has a save: unknown', () => {
    expect(newerCopy({ fileName: 'a', savedAt: null, clock: 'handheld' }, { fileName: 'b', savedAt: null, clock: 'handheld' }, NOW).kind).toBe('unknown')
  })

  it('saves within a minute of each other are asked', () => {
    const fill = newerCopy({ fileName: 'a.srm', savedAt: NOW - DAY, clock: 'computer' }, { fileName: 'b.srm', savedAt: NOW - DAY + 1000, clock: 'computer' }, NOW)
    expect(fill.kind).toBe('ask')
  })
})

describe('saveTargetFree', () => {
  it('a free name is allowed', () => {
    expect(saveTargetFree(null).ok).toBe(true)
  })

  it('a taken name is refused, even an empty file: nothing is replaced', () => {
    expect(saveTargetFree({ bytes: 0 }).ok).toBe(false)
    expect(saveTargetFree({ bytes: 8192 }).ok).toBe(false)
  })
})

describe("the person's choice", () => {
  it('a typed choice is kept over a filled value while the card and game stay', () => {
    const first = shownValue<string>(null, 'card1|g1', 'Pokemon Ruby.srm')
    const typed = { state: { key: 'card1|g1', typed: 'mine.srm' }, shown: 'mine.srm' }
    const again = shownValue<string>(typed.state, 'card1|g1', 'Pokemon Ruby.srm')
    expect(first.shown).toBe('Pokemon Ruby.srm')
    expect(again.shown).toBe('mine.srm')
  })

  it('a changed game clears the choice and uses the new fill', () => {
    const typed = { key: 'card1|g1', typed: 'mine.srm' }
    expect(shownValue<string>(typed, 'card1|g2', 'Zelda.srm').shown).toBe('Zelda.srm')
  })

  it('a changed card clears the choice too', () => {
    const typed = { key: 'card1|g1', typed: 'mine.srm' }
    expect(shownValue<string>(typed, 'card2|g1', 'Pokemon Ruby.srm').shown).toBe('Pokemon Ruby.srm')
  })
})
