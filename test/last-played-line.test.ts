import { describe, expect, it } from 'vitest'
import { lastPlayedFrom, type PlayRead } from '../src/core/play'
import { factsLine } from '../src/core/facts-line'
import type { Game } from '../src/core/types'

const game: Game = { id: 'gba/Alpha (USA).gba', consoleFolder: 'gba', consoleName: 'Game Boy Advance', fileName: 'Alpha (USA).gba', title: 'Alpha', bytes: 1, hasSave: false }
const now = Date.UTC(2026, 11, 30) / 1000

function read(over: Partial<PlayRead>): PlayRead {
  return { recording: true, unreadable: false, wrongClock: 0, sessions: [], totals: [], outcomes: [], notes: [], ...over }
}

describe('last played on the Games list comes from the play records', () => {
  const day = new Date(2026, 11, 1, 12).getTime() / 1000 // noon here: the line shows the day of this computer

  it('takes the latest play of each game from the records, in milliseconds', () => {
    const map = lastPlayedFrom(
      read({
        sessions: [
          { game: 'gba/Alpha (USA).gba', start: day, seconds: 60, root: undefined },
          { game: 'gba/Alpha (USA).gba', start: day - 86_400, seconds: 60 }
        ],
        totals: [{ game: 'gba/Beta.gba', seconds: 5, sessions: 1, longest: 5, first: day, last: day, root: undefined }]
      }),
      true
    )
    expect(map).toEqual({ 'gba/Alpha (USA).gba': day * 1000, 'gba/Beta.gba': day * 1000 })
  })

  it('has no time for a game with no record, and for a session whose clock was wrong', () => {
    const map = lastPlayedFrom(read({ sessions: [{ game: 'gba/Gamma.gba', start: null, seconds: 30 }] }), true)
    expect(map).toEqual({})
    expect(factsLine(game, { lastPlayed: map[game.id] ?? null, now: now * 1000 })).not.toMatch(/Last played/)
  })

  it('shows no day at all when the handheld clock does not agree with this computer', () => {
    const map = lastPlayedFrom(read({ sessions: [{ game: 'gba/Alpha (USA).gba', start: day, seconds: 60 }] }), false)
    expect(map).toEqual({})
    expect(factsLine(game, { lastPlayed: map[game.id] ?? null, now: now * 1000 })).toBe('Game Boy Advance · Save: no')
  })

  it('shows the day in the search line once the records and the clock agree', () => {
    const map = lastPlayedFrom(read({ sessions: [{ game: 'gba/Alpha (USA).gba', start: day, seconds: 60 }] }), true)
    expect(factsLine(game, { lastPlayed: map[game.id] ?? null, now: now * 1000 })).toBe('Game Boy Advance · Save: no · Last played 01/12/2026')
  })
})
