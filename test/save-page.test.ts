import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatFor, newerCopy, shownValue, type FillState, type SaveTime } from '../src/core/save-fill'
import { convertRows, planConvert, SAVE_PAIRS } from '../src/core/save-convert'
import { cleanup, makeCard, put, type CardFixture } from './saves-helpers'

/*
 * The save pages' filled-in values (issue #350). Pure rules are tested with made-up data; the card rows use a fake card
 * in a temp folder. Names avoid characters Windows forbids.
 */

const NOW = Date.UTC(2026, 11, 29, 12)
const DAY = 24 * 60 * 60 * 1000
const card = (savedAt: number | null, clock: SaveTime['clock'] = 'handheld'): SaveTime => ({ fileName: 'card', savedAt, clock })
const kept = (savedAt: number | null): SaveTime => ({ fileName: 'kept', savedAt, clock: 'computer' })

describe('which copy is newer', () => {
  it('asks, with both dates, when the card date comes from the handheld clock with no proof', () => {
    const fill = newerCopy(card(Date.UTC(2021, 4, 1)), kept(Date.UTC(2025, 4, 1)), NOW, null)
    expect(fill.kind).toBe('ask')
    expect(fill.reason).toContain("The handheld's clock may be wrong")
    expect(fill.reason).toContain('2021-05-01')
    expect(fill.reason).toContain('2025-05-01')
  })

  it('calls one newer only when both dates are trusted, and says why', () => {
    const fill = newerCopy(card(NOW - 3 * DAY, 'computer'), kept(NOW - 10 * DAY), NOW, null)
    expect(fill).toMatchObject({ kind: 'filled', value: 'card' })
    expect(fill.kind === 'filled' && fill.reason).toContain('The dates on the card say card is newer')
  })

  it('asks when two saves are about the same time', () => {
    const fill = newerCopy(card(NOW - DAY, 'computer'), kept(NOW - DAY + 5000), NOW, null)
    expect(fill.kind).toBe('ask')
  })

  it('fills only the one copy that has a save, and says so', () => {
    expect(newerCopy(card(null), kept(NOW), NOW, null)).toMatchObject({ kind: 'filled', value: 'kept' })
  })

  it('does not trust a handheld date from 1970 or far in the future', () => {
    expect(newerCopy(card(0), kept(NOW), NOW, NOW).kind).toBe('ask')
    expect(newerCopy(card(NOW + 400 * DAY), kept(NOW), NOW, NOW).kind).toBe('ask')
  })

  it('says nothing is newer when neither copy has a save', () => {
    expect(newerCopy(card(null), kept(null), NOW, null).kind).toBe('unknown')
  })
})

describe('format of a save', () => {
  it('fills the right format for a GBA save, with the reason from the pairs data', () => {
    const fill = formatFor('gba', 'Zelda.srm', SAVE_PAIRS)
    expect(fill.kind).toBe('filled')
    expect(fill.kind === 'filled' && fill.value).toEqual({ extension: '.srm' })
    expect(fill.kind === 'filled' && fill.reason).toContain('.sav or .srm')
  })

  it("stays unknown for a console or an ending that isn't listed", () => {
    expect(formatFor('nes', 'Zelda.srm', SAVE_PAIRS).kind).toBe('unknown')
    expect(formatFor('gba', 'Zelda.state1', SAVE_PAIRS).kind).toBe('unknown')
  })
})

describe('the typed choice', () => {
  it('keeps what the person chose while the card and game stay the same', () => {
    const first = shownValue<string>(null, 'card1|zelda', 'card')
    const chosen = { ...first.state, typed: 'kept' }
    const later = shownValue<string>(chosen as FillState<string>, 'card1|zelda', 'card')
    expect(later.shown).toBe('kept')
  })

  it('clears the choice when the card or the game changes', () => {
    const chosen: FillState<string> = { key: 'card1|zelda', typed: 'kept' }
    expect(shownValue<string>(chosen, 'card1|mario', 'card').shown).toBe('card')
    expect(shownValue<string>(chosen, 'card2|zelda', 'card').shown).toBe('card')
  })
})

describe('save-convert rows on a card', () => {
  let fx: CardFixture
  beforeEach(async () => {
    fx = await makeCard('Fill card')
    await put(fx.games, 'gba/Zelda.gba', 'rom')
  })
  afterEach(async () => {
    await cleanup(fx.root)
  })

  it('gives the right format for a GBA save and a reason for a damaged one', async () => {
    await put(fx.games, 'gba/Zelda.srm', Buffer.alloc(32768, 0x5a))
    await put(fx.games, 'gba/Mario.srm', Buffer.alloc(7, 0x01))
    const rows = await convertRows(fx.drive)
    const zelda = rows!.find((r) => r.fileName === 'Zelda.srm')!
    expect(zelda.format.kind).toBe('filled')
    expect(zelda.offers).toHaveLength(1)
    const mario = rows!.find((r) => r.fileName === 'Mario.srm')!
    expect(mario.offers).toHaveLength(0)
    expect(mario.reason).toMatch(/bytes/)
  })

  it('refuses a copy whose pair is not the one offered for the save', async () => {
    await put(fx.games, 'gba/Zelda.srm', Buffer.alloc(32768, 0x5a))
    const rows = await convertRows(fx.drive)
    const key = rows!.find((r) => r.fileName === 'Zelda.srm')!.key
    const result = await planConvert(fx.drive, key, 'not-a-pair')
    expect(result).toEqual({ refused: expect.stringContaining('not offered') })
  })
})
