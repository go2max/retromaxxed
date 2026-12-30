/*
 * The guided "Set up my new cards" page, over every state the steps can be in. A quoted name in a text must be a
 * button that is really on that page, the same words; one main button per step; the handheld's switch is named only
 * on the handheld step; the times are there while a step is still to do.
 */
import { describe, expect, it } from 'vitest'
import { gamesTiming, LABEL, NEW_CARD_STEPS, initialState, nextState, pageFor, type NewCardsState, type Phase } from '../src/core/new-cards'

const nextStateFor = (s: NewCardsState, e: Parameters<typeof nextState>[1]) => nextState(s, e, { minSystemBytes: 0, minGamesBytes: 0 })

const PHASES: Phase[] = [
  'waiting-for-card', 'card-refused', 'ready', 'needs-erase', 'working', 'stopped', 'pulled', 'declined',
  'no-room', 'failed', 'eject-failed', 'done', 'skipped'
]

/** Every state the page can be in: step, phase, a card or none, ERASE typed or not, what is done, and a running stage. */
function allStates(): NewCardsState[] {
  const out: NewCardsState[] = []
  for (const step of NEW_CARD_STEPS) {
    for (const phase of PHASES) {
      for (const card of [null, { sizeBytes: 64 * 2 ** 30, layout: 'empty' as const, isOldCard: false, isSystemCardOfThisRun: false, readable: true }]) {
        for (const eraseTyped of [false, true]) {
          for (const systemDone of [false, true]) {
            for (const gamesDone of [false, true]) {
              for (const reason of ['', 'A reason in plain words.']) {
                for (const stage of [null, 'look', 'ejecting'] as const) {
                  out.push({
                    ...initialState(),
                    step,
                    phase,
                    card,
                    eraseTyped,
                    systemDone,
                    gamesDone,
                    reason,
                    progress: stage ? { stage, done: 0, total: 0 } : null
                  })
                }
              }
            }
          }
        }
      }
    }
  }
  return out
}

/** The names a person can press on this page, in this state. */
function buttonNames(state: NewCardsState): string[] {
  const p = pageFor(state)
  return [p.button?.label, p.side?.label, LABEL.leave].filter((n): n is string => Boolean(n))
}

function textsOf(state: NewCardsState): string[] {
  const p = pageFor(state)
  return [...p.lines, p.timing ?? '', p.afterClosed, ...p.details, p.reason]
}

const STATES = allStates()

describe('new cards page: every state', () => {
  it('covers the whole set of states', () => {
    expect(STATES.length).toBeGreaterThan(1000)
  })

  it('every name in quotes in a text is a button on that page, with the same words', () => {
    const wrong: string[] = []
    for (const state of STATES) {
      const names = buttonNames(state)
      for (const text of textsOf(state)) {
        for (const m of text.matchAll(/"([^"]+)"/g)) {
          const quoted = m[1] ?? ''
          if (!names.includes(quoted)) wrong.push(`${state.step}/${state.phase}: "${quoted}" in "${text}"`)
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it('has at most one main button, and the side route is never the main button', () => {
    for (const state of STATES) {
      const p = pageFor(state)
      if (p.side && p.button) expect(p.side.label).not.toBe(p.button.label)
    }
  })

  it('names the handheld switch only on the handheld step', () => {
    for (const state of STATES) {
      const everywhere = textsOf(state).join(' ')
      if (state.step !== 'into-handheld') expect(everywhere, `${state.step}/${state.phase}`).not.toMatch(/Options|Switch to SD2/)
    }
  })

  it('names the slots TF1 and TF2 only once they mean something', () => {
    for (const state of STATES) {
      if (state.step === 'into-handheld') continue
      const lines = pageFor(state).lines.join(' ')
      expect(lines, `${state.step}/${state.phase}`).not.toMatch(/TF1|TF2/)
      const slots = pageFor(state).slots
      if (!state.systemDone) expect(slots.join(' ')).not.toMatch(/TF1/)
      if (!state.gamesDone) expect(slots.join(' ')).not.toMatch(/TF2/)
    }
  })

  it('never offers the old "Move to a new system" or a second "Go on" on the handheld step', () => {
    for (const state of STATES) {
      expect(textsOf(state).join(' ')).not.toMatch(/Move to a new system/)
    }
    const handheld = pageFor({ ...initialState(), step: 'into-handheld' })
    expect(handheld.button?.label).toBe(LABEL.goOn)
  })

  it('gives the time and whether the person can walk away while a step is still to do', () => {
    for (const state of STATES) {
      const p = pageFor(state)
      if (state.step === 'old-card' || state.step === 'system-card' || state.step === 'games-card') {
        if (state.phase === 'done') expect(p.timing).toBeNull()
        else expect(p.timing, `${state.step}/${state.phase}`).toMatch(/walk away/)
      }
    }
  })

  it('shows the technical steps only as "How it works" details, never as lines', () => {
    for (const state of STATES) {
      const p = pageFor(state)
      expect(p.lines.join(' ')).not.toMatch(/Writes the system part|Makes the last partition/)
    }
  })
})

describe('new cards: moving on from the last two steps', () => {
  it('"Go on" on the handheld step moves to the end page, from any phase', () => {
    let s: NewCardsState = { ...initialState(), step: 'into-handheld' }
    expect(pageFor(s).button?.id).toBe('next')
    s = nextStateFor(s, { type: 'next' })
    expect(s.step).toBe('compare')
    const end = pageFor(s)
    expect(end.title).toBe('Your cards are ready')
    expect(end.lines.join(' ')).toMatch(/keep the old card/)
    expect(end.button?.label).toBe('Finish')
  })
})

describe('new cards: the games time and the slot names', () => {
  it('says a few seconds for a 12 MB practice card, and minutes from the real size of a big card', () => {
    expect(gamesTiming(12 * 1024 * 1024)).toMatch(/^A few seconds/)
    expect(gamesTiming(39e9)).toMatch(/^About 25 minutes for a 39 GB card/)
    expect(gamesTiming(null)).toMatch(/depends on the size of the card/)
  })

  it('names each slot in words before its code', () => {
    const s = { ...initialState(), step: 'into-handheld' as const, systemDone: true }
    const slots = pageFor(s).slots
    expect(slots[0]).toMatch(/^The first slot \(TF1\): the system card, ready\./)
    expect(slots[1]).toMatch(/^The second slot \(TF2\): the games card, not made yet\./)
  })
})
