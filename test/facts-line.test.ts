import { describe, expect, it } from 'vitest'
import { factsLine } from '../src/core/facts-line'
import type { Game } from '../src/core/types'

const game: Game = { id: 'gba/Alpha (USA) (Rev 1).gba', consoleFolder: 'gba', consoleName: 'Game Boy Advance', fileName: 'Alpha (USA) (Rev 1).gba', title: 'Alpha', bytes: 1, hasSave: true }
const now = Date.UTC(2026, 11, 30)

describe('factsLine', () => {
  it('shows console, revision, save and a trusted last-played date', () => {
    expect(factsLine(game, { lastPlayed: new Date(2026, 11, 1, 12).getTime(), now })).toBe('Game Boy Advance · Revision 1 · Save: yes · Last played 01/12/2026')
  })

  it('says no save, and leaves the last-played part out when no record can be trusted', () => {
    const plain = { ...game, fileName: 'Alpha (USA).gba', hasSave: false }
    expect(factsLine(plain, { lastPlayed: 0, now })).toBe('Game Boy Advance · Save: no')
    expect(factsLine(game, { lastPlayed: now + 30 * 86_400_000, now })).toBe('Game Boy Advance · Revision 1 · Save: yes')
    expect(factsLine(game, { lastPlayed: null, now })).toBe('Game Boy Advance · Revision 1 · Save: yes')
    expect(factsLine(game)).not.toMatch(/Last played/)
  })
})
