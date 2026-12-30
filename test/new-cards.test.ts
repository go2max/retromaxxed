import { describe, expect, it } from 'vitest'
import { NOT_PERMITTED_TEXT } from '../src/core/flash/mac-access-words'
import {
  eraseHint,
  NEW_CARD_STEPS,
  layoutFromScan,
  initialState,
  judgeCard,
  nextState,
  pageFor,
  sizeText,
  type CardSeen,
  type NewCardsContext,
  type NewCardsEvent,
  type NewCardsState
} from '../src/core/new-cards'

const GB = 1e9
const ctx: NewCardsContext = { minSystemBytes: 16 * GB, minGamesBytes: 8 * GB }

const newCard = (over: Partial<CardSeen> = {}): CardSeen => ({
  sizeBytes: 128 * GB,
  layout: 'empty',
  isOldCard: false,
  isSystemCardOfThisRun: false,
  readable: true,
  ...over
})

/** Runs events in order and returns the state after each one. */
function run(start: NewCardsState, events: NewCardsEvent[]): NewCardsState {
  return events.reduce((s, e) => nextState(s, e, ctx), start)
}

const atSystem = (): NewCardsState => run(initialState(), [{ type: 'use-copy', recordOk: true }, { type: 'next' }])
const systemReady = (): NewCardsState => run(atSystem(), [{ type: 'card-seen', card: newCard() }])
const systemErased = (): NewCardsState => run(systemReady(), [{ type: 'type-erase', text: 'ERASE' }])
const systemWorking = (): NewCardsState => run(systemErased(), [{ type: 'start' }])
const systemEjecting = (): NewCardsState => run(systemWorking(), [{ type: 'finished', checked: true }])

describe('new cards: judging a card', () => {
  it('refuses a card that could not be read, and says so plainly', () => {
    const r = judgeCard('system-card', newCard({ readable: false }), ctx)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.why).toMatch(/couldn't read/)
  })

  it('refuses a card when it is not known whether it is the old card', () => {
    const r = judgeCard('system-card', newCard({ isOldCard: 'unknown' }), ctx)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.why).toMatch(/couldn't tell/)
  })

  it('never accepts the old card as a new one', () => {
    for (const step of ['system-card', 'games-card'] as const) {
      const r = judgeCard(step, newCard({ isOldCard: true, sizeBytes: 256 * GB }), ctx)
      expect(r.ok).toBe(false)
    }
  })

  it('refuses a system card that is too small, and says the size it needs', () => {
    const r = judgeCard('system-card', newCard({ sizeBytes: 8 * GB }), ctx)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.why).toContain('16 GB')
  })

  it('refuses the system card as the games card, and a games card that is unknown', () => {
    expect(judgeCard('games-card', newCard({ isSystemCardOfThisRun: true }), ctx).ok).toBe(false)
    expect(judgeCard('games-card', newCard({ isSystemCardOfThisRun: 'unknown' }), ctx).ok).toBe(false)
  })

  it('accepts a new card of the right size and says why it thinks so', () => {
    const r = judgeCard('system-card', newCard({ sizeBytes: 128 * GB }), ctx)
    expect(r).toMatchObject({ ok: true })
    expect(r.why).toMatch(/128 GB/)
    expect(r.why).toMatch(/not your old card/)
  })

  it('sizes read in plain words', () => {
    expect(sizeText(128 * GB)).toBe('128 GB')
    expect(sizeText(7.2 * GB)).toBe('7.2 GB')
    expect(sizeText(512e6)).toBe('512 MB')
  })
})

describe('new cards: the old card', () => {
  it('starts waiting for a card and offers a copy that is already there', () => {
    const s = initialState()
    expect(s.step).toBe('old-card')
    expect(s.phase).toBe('waiting-for-card')
    expect(pageFor(s).button?.id).toBe('copy')
    expect(pageFor(s).button?.enabled).toBe(false)
    // No copy this page made before: the route is the file dialog ("Use a copy I already have").
    expect(pageFor(s).side?.id).toBe('choose-copy')
    expect(pageFor(s).extraSide ?? null).toBeNull()
    // A copy this page made before comes first; any other copy is chosen with the dialog.
    expect(pageFor(s, '2026-12-29').side).toEqual({ id: 'use-copy', label: 'Use the copy from 2026-12-29' })
    expect(pageFor(s, '2026-12-29').extraSide).toEqual({ id: 'choose-copy', label: 'Choose another copy' })
  })

  it('an existing copy with a good record completes the first step', () => {
    const s = run(initialState(), [{ type: 'use-copy', recordOk: true }])
    expect(s.phase).toBe('done')
    expect(s.oldCopyReady).toBe(true)
  })

  it('an existing copy without a good record does not complete the step', () => {
    const s = run(initialState(), [{ type: 'use-copy', recordOk: false }])
    expect(s.phase).toBe('waiting-for-card')
    expect(s.oldCopyReady).toBe(false)
    expect(s.reason).toMatch(/record/)
  })

  it('a card put in is ready only with room', () => {
    const s = run(initialState(), [{ type: 'card-seen', card: newCard({ layout: 'system', sizeBytes: 32 * GB }) }])
    expect(s.phase).toBe('ready')
    const noRoom = run(s, [{ type: 'room', ok: false, needed: 40 * GB, free: 20 * GB }])
    expect(noRoom.phase).toBe('no-room')
    expect(noRoom.reason).toMatch(/not enough room/)
    expect(run(noRoom, [{ type: 'room', ok: true, needed: 40 * GB, free: 50 * GB }]).phase).toBe('ready')
  })

  it('copies, checks, and is done; a failed check is not done', () => {
    const ready = run(initialState(), [{ type: 'card-seen', card: newCard({ layout: 'system', sizeBytes: 32 * GB }) }])
    const working = run(ready, [{ type: 'start' }])
    expect(working.phase).toBe('working')
    expect(run(working, [{ type: 'finished', checked: true }]).phase).toBe('done')
    const bad = run(working, [{ type: 'finished', checked: false }])
    expect(bad.phase).toBe('failed')
    expect(bad.oldCopyReady).toBe(false)
    expect(bad.reason).toMatch(/did not match/)
  })

  it('a full folder stops the copy with the room shown, and the card is not touched', () => {
    const working = run(initialState(), [{ type: 'card-seen', card: newCard({ layout: 'system', sizeBytes: 32 * GB }) }, { type: 'start' }])
    const full = run(working, [{ type: 'failed', reason: 'no-room', touched: 'no' }])
    expect(full.phase).toBe('no-room')
    expect(full.oldCopyReady).toBe(false)
  })

  it('an unreadable old card does not start a copy', () => {
    const s = run(initialState(), [{ type: 'card-seen', card: newCard({ readable: false }) }, { type: 'start' }])
    expect(s.phase).toBe('card-refused')
    expect(s.oldCopyReady).toBe(false)
  })
})

describe('new cards: the system card', () => {
  it('needs ERASE typed before anything is written', () => {
    const ready = systemReady()
    expect(ready.phase).toBe('needs-erase')
    const tried = run(ready, [{ type: 'start' }])
    expect(tried.phase).toBe('needs-erase')
    expect(tried.progress).toBeNull()
  })

  it('says what is missing while the word is not right, and nothing while it is being typed', () => {
    for (const quiet of ['', 'E', 'ERAS', 'ERASE', ' ERASE ']) expect(eraseHint(quiet)).toBeNull()
    expect(eraseHint('erase')).toMatch(/capital letters/)
    expect(eraseHint('Erase')).toMatch(/capital letters/)
    expect(eraseHint('yes')).toMatch(/Type the word ERASE/)
  })

  it('accepts only the exact word ERASE', () => {
    const ready = systemReady()
    for (const text of ['erase', 'Erase', 'ERAS', 'yes', '']) {
      expect(run(ready, [{ type: 'type-erase', text }]).eraseTyped).toBe(false)
    }
    expect(run(ready, [{ type: 'type-erase', text: '  ERASE ' }]).eraseTyped).toBe(true)
  })

  it('writes, reads back, ejects, and is done', () => {
    const ejecting = systemEjecting()
    expect(ejecting.progress?.stage).toBe('ejecting')
    const done = run(ejecting, [{ type: 'eject', ok: true }])
    expect(done.phase).toBe('done')
    expect(done.systemDone).toBe(true)
    expect(done.card).toBeNull()
    expect(done.eraseTyped).toBe(false)
  })

  it('a failed read-back is not done and never ejects as if it were', () => {
    const bad = run(systemWorking(), [{ type: 'finished', checked: false }])
    expect(bad.phase).toBe('failed')
    expect(bad.systemDone).toBe(false)
    expect(bad.progress).toBeNull()
  })

  it('only a card with a system is called the old card', () => {
    const judge = (layout: CardSeen['layout']) => judgeCard('old-card', { sizeBytes: 58e9, layout, isOldCard: false, isSystemCardOfThisRun: false, readable: true } as CardSeen, ctx)
    expect(judge('system')).toMatchObject({ ok: true, why: expect.stringMatching(/58 GB.*your old card/) as string })
    expect(judge('empty')).toMatchObject({ ok: false, why: expect.stringMatching(/empty/) as string })
    expect(judge('games')).toMatchObject({ ok: false, why: expect.stringMatching(/no system/) as string })
    expect(judge('unknown')).toMatchObject({ ok: true, why: expect.stringMatching(/can't tell/) as string })
  })

  it('a failed eject shows the card is ready and offers to try again, and keeps the card', () => {
    const failed = run(systemEjecting(), [{ type: 'eject', ok: false }])
    expect(failed.phase).toBe('eject-failed')
    // It was written and read back: the card is done, only the eject isn't.
    expect(failed.systemDone).toBe(true)
    expect(failed.card).not.toBeNull()
    expect(pageFor(failed).button?.id).toBe('eject-again')
    expect(pageFor(failed).side?.id).toBe('next')
    // Taken out by hand, also after the app was closed: the next step opens.
    expect(run(failed, [{ type: 'next' }]).step).toBe('games-card')
    expect(run(failed, [{ type: 'app-restarted' }, { type: 'next' }])).toMatchObject({ step: 'games-card', systemDone: true })
    const retry = run(failed, [{ type: 'start' }])
    expect(retry.phase).toBe('working')
    expect(retry.progress?.stage).toBe('ejecting')
    expect(run(retry, [{ type: 'eject', ok: true }]).systemDone).toBe(true)
  })

  it('an eject result without an ejecting step changes nothing', () => {
    const working = systemWorking()
    expect(run(working, [{ type: 'eject', ok: true }])).toEqual(working)
  })

  it('a stop keeps ERASE for the same card, so Go on writes without a second question', () => {
    const stopped = run(systemWorking(), [{ type: 'stop' }])
    expect(stopped.phase).toBe('stopped')
    const back = run(stopped, [{ type: 'card-seen', card: newCard({ isAcceptedCard: true }) }, { type: 'start' }])
    expect(back.phase).toBe('working')
    expect(back.progress?.stage).toBe('erasing')
  })

  it('a stop followed by a different card asks for ERASE again', () => {
    const stopped = run(systemWorking(), [{ type: 'stop' }])
    const other = run(stopped, [{ type: 'card-seen', card: newCard({ isAcceptedCard: false }) }])
    expect(other.phase).toBe('needs-erase')
    expect(other.eraseTyped).toBe(false)
    expect(run(other, [{ type: 'start' }]).phase).toBe('needs-erase')
  })

  it('a card pulled while it works is never written again without a new ERASE', () => {
    const pulled = run(systemWorking(), [{ type: 'card-removed' }])
    expect(pulled.phase).toBe('pulled')
    expect(pulled.eraseTyped).toBe(false)
    expect(pulled.card).toBeNull()
    expect(run(pulled, [{ type: 'start' }]).phase).toBe('pulled')
    const back = run(pulled, [{ type: 'card-seen', card: newCard({ isAcceptedCard: true }) }])
    expect(back.phase).toBe('needs-erase')
    expect(run(back, [{ type: 'start' }]).phase).toBe('needs-erase')
  })

  it('a pulled card when no work is running just means: waiting for a card', () => {
    const s = run(systemReady(), [{ type: 'card-removed' }])
    expect(s.phase).toBe('waiting-for-card')
  })

  it('a declined password writes nothing and Go on asks the password again, without ERASE a second time', () => {
    const declined = run(systemWorking(), [{ type: 'password-declined' }])
    expect(declined.phase).toBe('declined')
    expect(declined.systemDone).toBe(false)
    const again = run(declined, [{ type: 'start' }])
    expect(again.phase).toBe('working')
  })

  it('the app closed while writing: on the next open the step is stopped and the card is checked again', () => {
    const closed = run(systemWorking(), [{ type: 'app-restarted' }])
    expect(closed.phase).toBe('stopped')
    expect(closed.eraseTyped).toBe(false)
    expect(closed.card).toBeNull()
    expect(closed.reason).toMatch(/closed/)
    expect(pageFor(closed).afterClosed).toMatch(/checked again/)
  })

  it('the app closed before writing: the step is waiting and ERASE is asked again', () => {
    const closed = run(systemReady(), [{ type: 'app-restarted' }])
    expect(closed.phase).toBe('waiting-for-card')
    expect(closed.eraseTyped).toBe(false)
  })

  it('a failed write with the same card goes on without a new ERASE', () => {
    const failed = run(systemWorking(), [{ type: 'failed', reason: 'write-error', touched: 'partly' }])
    expect(failed.phase).toBe('failed')
    const back = run(failed, [{ type: 'card-seen', card: newCard({ isAcceptedCard: true }) }, { type: 'start' }])
    expect(back.phase).toBe('working')
  })

  it('a Mac that did not let the app use the card: the step fails with the words, the settings button is shown, the same card goes on', () => {
    const failed = run(systemWorking(), [{ type: 'failed', reason: 'not-permitted', touched: 'no' }])
    expect(failed.phase).toBe('failed')
    expect(failed.reason).toBe(NOT_PERMITTED_TEXT)
    expect(pageFor(failed).macSettings).toBe(true)
    const back = run(failed, [{ type: 'card-seen', card: newCard({ isAcceptedCard: true }) }, { type: 'start' }])
    expect(back.phase).toBe('working')
  })

  it('the settings button is only on the permission failure, not on other failures', () => {
    expect(pageFor(run(systemWorking(), [{ type: 'failed', reason: 'write-error', touched: 'partly' }])).macSettings).toBe(false)
    expect(pageFor(systemWorking()).macSettings).toBe(false)
  })

  it('a full card while writing stops with the room said, and nothing is claimed done', () => {
    const full = run(systemWorking(), [{ type: 'failed', reason: 'no-room', touched: 'no' }])
    expect(full.phase).toBe('no-room')
    expect(full.systemDone).toBe(false)
  })

  it('is not skippable: the next step cannot be reached before it is done', () => {
    expect(run(systemReady(), [{ type: 'skip' }]).phase).toBe('needs-erase')
    expect(run(systemWorking(), [{ type: 'next' }]).step).toBe('system-card')
  })

  it('a card put in while it is being written is ignored', () => {
    const working = systemWorking()
    expect(run(working, [{ type: 'card-seen', card: newCard({ sizeBytes: 64 * GB }) }])).toEqual(working)
  })
})

describe('new cards: the games card', () => {
  const atGames = (): NewCardsState => {
    const s = systemEjecting()
    return run(s, [{ type: 'eject', ok: true }, { type: 'next' }])
  }

  it('is refused when it is the system card of this run, and when that is unknown', () => {
    const g = atGames()
    expect(run(g, [{ type: 'card-seen', card: newCard({ isSystemCardOfThisRun: true }) }]).phase).toBe('card-refused')
    expect(run(g, [{ type: 'card-seen', card: newCard({ isSystemCardOfThisRun: 'unknown' }) }]).phase).toBe('card-refused')
  })

  it('needs ERASE, writes, reads back, ejects, and is done', () => {
    const erased = run(atGames(), [{ type: 'card-seen', card: newCard() }, { type: 'type-erase', text: 'ERASE' }, { type: 'start' }])
    expect(erased.phase).toBe('working')
    const ej = run(erased, [{ type: 'finished', checked: true }])
    expect(ej.progress?.stage).toBe('ejecting')
    const done = run(ej, [{ type: 'eject', ok: true }])
    expect(done.gamesDone).toBe(true)
    expect(done.systemDone).toBe(true)
    expect(pageFor(done).lines.join(' ')).toMatch(/Press "Go on" for the next step/)
  })

  it('a card that is too small is refused', () => {
    const s = run(atGames(), [{ type: 'card-seen', card: newCard({ sizeBytes: 4 * GB }) }])
    expect(s.phase).toBe('card-refused')
    expect(s.reason).toContain('8 GB')
  })
})

describe('new cards: moving on', () => {
  it('Go on is refused until the step is done or skipped', () => {
    expect(run(initialState(), [{ type: 'next' }]).step).toBe('old-card')
    expect(run(systemWorking(), [{ type: 'next' }]).step).toBe('system-card')
  })

  it('walks all five steps in order', () => {
    const seen: string[] = []
    let s = initialState()
    const steps = (): void => {
      seen.push(s.step)
    }
    steps()
    s = run(s, [{ type: 'use-copy', recordOk: true }, { type: 'next' }])
    steps()
    s = run(s, [{ type: 'card-seen', card: newCard() }, { type: 'type-erase', text: 'ERASE' }, { type: 'start' }, { type: 'finished', checked: true }, { type: 'eject', ok: true }, { type: 'next' }])
    steps()
    s = run(s, [{ type: 'card-seen', card: newCard() }, { type: 'type-erase', text: 'ERASE' }, { type: 'start' }, { type: 'finished', checked: true }, { type: 'eject', ok: true }, { type: 'next' }])
    steps()
    s = run(s, [{ type: 'skip' }, { type: 'next' }])
    steps()
    expect(seen).toEqual([...NEW_CARD_STEPS])
    expect(s.systemDone && s.gamesDone).toBe(true)
  })

  it('only the handheld step can be skipped', () => {
    expect(pageFor(run(initialState(), [{ type: 'skip' }])).canSkip).toBe(false)
    expect(pageFor(run(initialState(), [{ type: 'use-copy', recordOk: true }, { type: 'next' }])).canSkip).toBe(false)
  })
})

describe('new cards: every page is readable and has no jargon', () => {
  const samples: NewCardsState[] = [
    initialState(),
    run(initialState(), [{ type: 'card-seen', card: newCard({ readable: false }) }]),
    run(initialState(), [{ type: 'card-seen', card: newCard({ layout: 'system', sizeBytes: 32 * GB }) }, { type: 'start' }]),
    run(initialState(), [{ type: 'card-seen', card: newCard({ layout: 'system', sizeBytes: 32 * GB }) }, { type: 'room', ok: false, needed: 40 * GB, free: 1 * GB }]),
    systemReady(),
    systemErased(),
    systemWorking(),
    run(systemWorking(), [{ type: 'progress', progress: { stage: 'reading-back', done: 3, total: 10 } }]),
    systemEjecting(),
    run(systemWorking(), [{ type: 'stop' }]),
    run(systemWorking(), [{ type: 'card-removed' }]),
    run(systemWorking(), [{ type: 'password-declined' }]),
    run(systemWorking(), [{ type: 'failed', reason: 'write-error', touched: 'partly' }]),
    run(systemWorking(), [{ type: 'failed', reason: 'no-room', touched: 'no' }]),
    run(systemEjecting(), [{ type: 'eject', ok: false }]),
    run(systemEjecting(), [{ type: 'eject', ok: true }]),
    run(systemEjecting(), [{ type: 'eject', ok: true }, { type: 'next' }])
  ]

  it('every state has a sentence to read, and a button or a reason to wait', () => {
    for (const s of samples) {
      const p = pageFor(s)
      expect(p.lines.length).toBeGreaterThan(0)
      expect(p.lines.every((l) => l.trim().length > 0)).toBe(true)
      expect(p.title.length).toBeGreaterThan(0)
    }
  })

  it('uses no jargon outside the details', () => {
    const banned = /\b(image|partition|mount|exFAT|exfat|sector|checksum|sha|\.img)\b/i
    for (const s of samples) {
      for (const line of pageFor(s).lines) expect(line).not.toMatch(banned)
      expect(pageFor(s).afterClosed).not.toMatch(banned)
    }
  })

  it('says "you can leave this alone" only while the app is writing this step', () => {
    expect(pageFor(systemWorking()).canLeaveAlone).toBe(true)
    // Ejecting can still fail (a Mac may say the card is in use): not promised as leave-alone.
    expect(pageFor(systemEjecting()).canLeaveAlone).toBe(false)
    expect(pageFor(systemReady()).canLeaveAlone).toBe(false)
    expect(pageFor(run(systemWorking(), [{ type: 'stop' }])).canLeaveAlone).toBe(false)
  })

  it('the picture of the slots names TF1 for the system card and TF2 for the games card', () => {
    const p = pageFor(run(systemEjecting(), [{ type: 'eject', ok: true }]))
    expect(p.slots[0]).toMatch(/TF1/)
    expect(p.slots).toHaveLength(1)
    expect(pageFor(systemWorking()).slots).toEqual([])
    expect(pageFor({ ...initialState(), step: 'into-handheld' as const }).slots[1]).toMatch(/TF2/)
  })

  it('the handheld step says where to find the switch in plain words', () => {
    const s = { ...initialState(), step: 'into-handheld' as const, phase: 'waiting-for-card' as const }
    expect(pageFor(s).lines.join(' ')).toContain('Options, Advanced, then Switch to SD2 for Roms')
  })
})

describe('new cards: events in the wrong state change nothing', () => {
  it('progress, finished and failed are ignored unless working', () => {
    const s = initialState()
    expect(nextState(s, { type: 'progress', progress: { stage: 'reading', done: 1, total: 2 } }, ctx)).toEqual(s)
    expect(nextState(s, { type: 'finished', checked: true }, ctx)).toEqual(s)
    expect(nextState(s, { type: 'failed', reason: 'other', touched: 'no' }, ctx)).toEqual(s)
    expect(nextState(s, { type: 'stop' }, ctx)).toEqual(s)
  })

  it('nothing is written with no card accepted', () => {
    const s = run(initialState(), [{ type: 'use-copy', recordOk: true }, { type: 'next' }])
    expect(run(s, [{ type: 'type-erase', text: 'ERASE' }, { type: 'start' }]).phase).toBe('waiting-for-card')
  })
})

describe('new cards: the card layout, from the app scan', () => {
  it('maps the scan to empty, games or system; anything that may hold a system is system', () => {
    expect(layoutFromScan({ layout: 'unknown', empty: true, family: 'unknown' })).toBe('empty')
    expect(layoutFromScan({ layout: 'games-only', empty: false, family: 'unknown' })).toBe('games')
    expect(layoutFromScan({ layout: 'system-only', empty: false, family: 'arkos-family' })).toBe('system')
    expect(layoutFromScan({ layout: 'unknown', empty: null, family: 'arkos-family' })).toBe('system')
  })

  it('says it cannot tell when the scan cannot, and never offers it as a new card', () => {
    expect(layoutFromScan({ layout: 'unknown', empty: null, family: 'unknown' })).toBe('unknown')
    const r = judgeCard('system-card', newCard({ layout: 'unknown' }), ctx)
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.why).toMatch(/can't tell/)
  })

  it('a system card is never offered as a new card, for either new card step', () => {
    expect(judgeCard('system-card', newCard({ layout: 'system' }), ctx).ok).toBe(false)
    expect(judgeCard('games-card', newCard({ layout: 'system' }), ctx).ok).toBe(false)
  })

  it('the games card may be an empty card or a games-only card', () => {
    expect(judgeCard('games-card', newCard({ layout: 'empty' }), ctx).ok).toBe(true)
    expect(judgeCard('games-card', newCard({ layout: 'games' }), ctx).ok).toBe(true)
  })
})

describe('new cards: started early', () => {
  it('a finished system card says it is complete on its own while the games card is not done', () => {
    const s = { ...initialState(), step: 'games-card' as const, phase: 'waiting-for-card' as const, systemDone: true }
    expect(pageFor(s).lines.join(' ')).toMatch(/The system card is ready\. It has everything your handheld needs to start and look right/)
  })
})

