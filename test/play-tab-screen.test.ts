import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PlayReport } from '../src/core/handheld-types'
import type { PlayQuestion } from '../src/preload/handheld-api'
import { PlayTab } from '../src/renderer/src/handheld/PlayTab'
import type { PlayState } from '../src/renderer/src/handheld/usePlay'

/* The Play tab's words for each state. Static markup only: no display is needed. */

const noop = () => undefined
const asyncNoop = async () => undefined

function report(over: Partial<PlayReport>): PlayReport {
  return {
    recording: true,
    totalSeconds: 0,
    boards: [],
    badges: [],
    games: [],
    clock: 'trusted',
    appOnCard: true,
    notRecorded: { count: 0, reason: null, games: [] },
    unreadable: false,
    notes: [],
    ...over
  }
}

function view(over: Partial<PlayState>): PlayState {
  return {
    report: null,
    status: 'ready',
    suggestion: null,
    noSuggestion: false,
    suggesting: false,
    menu: null,
    menuStatus: 'loading',
    ensureLoaded: noop,
    anotherOne: noop,
    saveMenu: async () => null,
    question: null,
    answerQuestion: asyncNoop,
    setQuestionsOn: asyncNoop,
    ...over
  }
}

function html(v: PlayState): string {
  return renderToStaticMarkup(createElement(PlayTab, { view: v, onGoTo: noop, onSetAside: noop, onMove: noop }))
}

describe('the Play tab words', () => {
  it("a card that couldn't be read says so, and never says nothing was recorded", () => {
    const text = html(view({ report: report({ recording: true, unreadable: true, notes: ["plays.jsonl on the card couldn't be read, so it was skipped."] }) }))
    expect(text).toMatch(/Couldn&#x27;t read the play times on this card/)
    expect(text).not.toMatch(/Nothing recorded yet/)
    expect(text).toMatch(/plays\.jsonl on the card couldn&#x27;t be read/)
  })

  it('a card with nothing recorded says that, with no 0 minutes', () => {
    const text = html(view({ report: report({ recording: false }) }))
    expect(text).toMatch(/Nothing recorded yet/)
    expect(text).not.toMatch(/0 min|0 s\b/)
  })

  it('shows the new-game question as one line, with the four answers and the switch', () => {
    const question: PlayQuestion = { status: 'ask', game: 'gba/New.gba', title: 'New', console: 'Game Boy Advance' }
    const text = html(view({ report: report({ totalSeconds: 600 }), question }))
    expect(text).toMatch(/New game:/)
    for (const label of ['Keep it', 'Set it aside', 'Put it in a collection', 'Close', "Don&#x27;t ask about new games"]) {
      expect(text).toContain(label)
    }
    // One paragraph, not a window or a dialog.
    expect(text).not.toMatch(/role="dialog"|aria-modal/)
  })

  it('when the questions are off, says so once, with a way back', () => {
    const text = html(view({ report: report({ totalSeconds: 600 }), question: { status: 'off' } }))
    expect(text).toMatch(/Questions about new games are off/)
    expect(text).toMatch(/Turn them on/)
    expect(text).not.toMatch(/Keep it/)
  })

  it('shows no question when there is none to ask', () => {
    const text = html(view({ report: report({ totalSeconds: 600 }), question: { status: 'none' } }))
    expect(text).not.toMatch(/New game:/)
  })
})
