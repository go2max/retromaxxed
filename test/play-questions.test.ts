import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { PlayRead } from '../src/core/play'
import {
  emptyState, nextQuestion, parseQuestions, playedGames, readQuestions, recordAnswer, serialiseQuestions, withCard, withSwitch, writeQuestions,
  type CardQuestions, type QuestionState
} from '../src/core/play-questions'

/* The new-game questions: which game to ask about, what is remembered, and how the answers file is kept. */

const roots: string[] = []
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true })
})
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'studio-questions-'))
  roots.push(dir)
  return dir
}

const CARD_A = 'aaaaaaaaaaaa'
const CARD_B = 'bbbbbbbbbbbb'

/** A read with sessions for the given games, in the order given (the last one is the most recently played). */
function readOf(games: string[]): PlayRead {
  return {
    recording: true,
    unreadable: false,
    wrongClock: 0,
    sessions: games.map((game, i) => ({ game, start: 1_700_000_000 + i * 60, seconds: 300 })),
    totals: [],
    outcomes: [],
    notes: []
  }
}

describe('the answers file', () => {
  it('a missing file is an empty state, not damage', async () => {
    const dir = await scratch()
    const read = await readQuestions(join(dir, 'play-questions.json'))
    expect(read.damaged).toBe(false)
    expect(read.state).toEqual(emptyState())
  })

  it('reads back what it wrote, and leaves no temporary file behind', async () => {
    const dir = await scratch()
    const file = join(dir, 'play-questions.json')
    const state = withSwitch(withCard(emptyState(), CARD_A, { baseline: true, seen: ['gba/A.gba'] }), true)
    await writeQuestions(file, state)
    expect((await readQuestions(file)).state).toEqual(state)
    expect((await readdir(dir)).sort()).toEqual(['play-questions.json'])
  })

  it('a damaged file is set aside with a dated name, never deleted, and counts as nothing asked yet', async () => {
    const dir = await scratch()
    const file = join(dir, 'play-questions.json')
    await writeFile(file, '{"format": 1, "off": tru')
    const read = await readQuestions(file, 1_700_000_000_000)
    expect(read.damaged).toBe(true)
    expect(read.state).toEqual(emptyState())
    const names = await readdir(dir)
    expect(names).toEqual([expect.stringMatching(/^play-questions\.json\.damaged-1700000000000$/)])
    expect(await readFile(join(dir, names[0]!), 'utf8')).toBe('{"format": 1, "off": tru')
  })

  it.each([
    ['not JSON', 'nope'],
    ['wrong format', '{"format": 2, "off": false, "cards": {}}'],
    ['a card name that is not a fingerprint', '{"format": 1, "off": false, "cards": {"../x": {"baseline": true, "seen": []}}}'],
    ['a game id with a control character', `{"format": 1, "off": false, "cards": {"${CARD_A}": {"baseline": true, "seen": ["a\\u0007b"]}}}`],
    ['a missing switch', '{"format": 1, "cards": {}}']
  ])('treats a file with %s as damaged', (_label, text) => {
    expect(parseQuestions(text)).toBeNull()
  })

  it('keeps a long list of answers and reads it quickly', () => {
    const seen = Array.from({ length: 10_000 }, (_, i) => `snes/Game ${i}.sfc`)
    const text = serialiseQuestions({ off: false, cards: { [CARD_A]: { baseline: true, seen } } })
    const started = performance.now()
    const parsed = parseQuestions(text)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(parsed?.cards[CARD_A]?.seen).toHaveLength(10_000)
  })
})

describe('which game to ask about', () => {
  it('the first look at a card asks nothing and marks the games already there as seen', () => {
    const next = nextQuestion(readOf(['gba/A.gba', 'snes/B.sfc']), undefined)
    expect(next.game).toBeNull()
    expect(next.changed).toBe(true)
    expect(next.card).toEqual({ baseline: true, seen: ['gba/A.gba', 'snes/B.sfc'] })
  })

  it('asks about a game played after the first look, once', () => {
    const card: CardQuestions = { baseline: true, seen: ['gba/A.gba'] }
    const asked = nextQuestion(readOf(['gba/A.gba', 'gba/New.gba']), card)
    expect(asked.game).toBe('gba/New.gba')
    const after = recordAnswer({ off: false, cards: { [CARD_A]: card } }, CARD_A, 'gba/New.gba', card)
    const again = nextQuestion(readOf(['gba/A.gba', 'gba/New.gba']), after.cards[CARD_A])
    expect(again.game).toBeNull()
  })

  it('closing a question also means it never comes back', () => {
    const card: CardQuestions = { baseline: true, seen: [] }
    const closed = recordAnswer(emptyState(), CARD_A, 'gba/New.gba', card)
    expect(nextQuestion(readOf(['gba/New.gba']), closed.cards[CARD_A]).game).toBeNull()
  })

  it('asks about one game at a time, the most recently played first', () => {
    const card: CardQuestions = { baseline: true, seen: [] }
    const read = readOf(['gba/Old.gba', 'gba/Newer.gba', 'gba/Newest.gba'])
    expect(nextQuestion(read, card).game).toBe('gba/Newest.gba')
  })

  it('keeps the same game apart on two cards: an answer on one card does not hide it on the other', () => {
    const shared = 'gba/Same.gba'
    const state: QuestionState = recordAnswer(emptyState(), CARD_A, shared, { baseline: true, seen: [] })
    expect(nextQuestion(readOf([shared]), state.cards[CARD_A]).game).toBeNull()
    // Card B has its own look: the game is new there, so it is asked about.
    const seenOnB = nextQuestion(readOf(['gba/Old.gba']), { baseline: true, seen: ['gba/Old.gba'] })
    expect(seenOnB.game).toBeNull()
    expect(nextQuestion(readOf(['gba/Old.gba', shared]), { baseline: true, seen: ['gba/Old.gba'] }).game).toBe(shared)
    expect(state.cards[CARD_B]).toBeUndefined()
  })

  it('switching the questions off is kept, and turning them back on keeps the answers', () => {
    const off = withSwitch(emptyState(), true)
    expect(off.off).toBe(true)
    const on = withSwitch(off, false)
    expect(on.off).toBe(false)
  })

  it('lists only games with a session or a total, in the order they were last played', () => {
    const read: PlayRead = {
      ...readOf(['gba/A.gba', 'gba/B.gba', 'gba/A.gba']),
      totals: [{ game: 'snes/Total.sfc', seconds: 900, sessions: 3, longest: 300, first: null, last: null }]
    }
    expect(playedGames(read)).toEqual(['gba/B.gba', 'gba/A.gba', 'snes/Total.sfc'])
  })

  it('handles 10,000 games quickly', () => {
    const games = Array.from({ length: 10_000 }, (_, i) => `gba/Game ${i}.gba`)
    const started = performance.now()
    const next = nextQuestion(readOf(games), { baseline: true, seen: games.slice(0, 9_999) })
    expect(next.game).toBe('gba/Game 9999.gba')
    expect(performance.now() - started).toBeLessThan(10_000)
  })
})

describe('answers in memory', () => {
  it('a second card keeps the first card\'s answers', () => {
    const one = recordAnswer(emptyState(), CARD_A, 'gba/A.gba', undefined)
    const two = recordAnswer(one, CARD_B, 'gba/B.gba', undefined)
    expect(two.cards[CARD_A]?.seen).toEqual(['gba/A.gba'])
    expect(two.cards[CARD_B]?.seen).toEqual(['gba/B.gba'])
  })

  it('an answer does not repeat a game already in the list', () => {
    const base: CardQuestions = { baseline: true, seen: ['gba/A.gba'] }
    const once = recordAnswer(emptyState(), CARD_A, 'gba/A.gba', base)
    expect(once.cards[CARD_A]?.seen).toEqual(['gba/A.gba'])
  })
})
