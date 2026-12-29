import { useCallback, useEffect, useRef, useState } from 'react'
import type { NewCardsView } from '../../../main/new-cards'
import type { CompareView } from '../../../core/new-cards-compare'
import type { NewCardStep, PageView } from '../../../core/new-cards'
import { LABEL, NEW_CARD_STEPS, PRACTICE_CARDS, sizeText } from '../../../core/new-cards'
import { HelpWord } from '../help/HelpWord'
import { useHelpLevel } from '../help-level/useHelpLevel'
import './new-cards.css'

/** A card in the reader, as the set-up start already lists it. The id is the app's own; the page never shows it. */
export interface NewCardsCard {
  id: string
  name: string
  size: number | null
}

/** Short names for the line of steps. One line on a wide window. */
const SHORT: Record<NewCardStep, string> = {
  'old-card': 'Old card',
  'system-card': 'System',
  'games-card': 'Games',
  'into-handheld': 'Handheld',
  compare: 'Compare'
}

const STAGE_WORDS: Record<string, string> = {
  reading: 'Copying the old card',
  checking: 'Checking the copy',
  writing: 'Copying the system',
  erasing: 'Preparing the card',
  'reading-back': 'Reading everything back',
  look: 'Copying the look of the menu',
  ejecting: 'Ejecting the card'
}

/** The speed of the old and new cards, in words and bars. Numbers are text; the bars are a second cue. */
function CompareSection({ compare }: { compare: CompareView | null }) {
  if (!compare) {
    return (
      <div className="new-cards-compare">
        <p>There are no speed results for these two cards yet. They appear here once the speed test has run on both.</p>
      </div>
    )
  }
  return (
    <div className="new-cards-compare">
      {compare.cardSentences.map((s) => (
        <p key={s}>{s}</p>
      ))}
      {compare.sentences.map((s) => (
        <p key={s}>{s}</p>
      ))}
      {compare.bars.map((b) => (
        <div className="compare-row" key={b.label}>
          <p className="compare-label">{b.label}</p>
          <div className="compare-bar">
            <span className="compare-name">Old</span>
            <span className="compare-track" aria-hidden="true">
              <span className="compare-fill old" style={{ width: `${b.oldWidth}%` }} />
            </span>
            <span className="compare-number">{b.oldText}</span>
          </div>
          <div className="compare-bar">
            <span className="compare-name">New</span>
            <span className="compare-track" aria-hidden="true">
              <span className="compare-fill new" style={{ width: `${b.newWidth}%` }} />
            </span>
            <span className="compare-number">{b.newText}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * "Set up my new cards". One step at a time: the current step large, the others as one short line.
 * Exactly one main button per step. "Leave for now" is the only other control: the steps are saved.
 * The window sends a card id from the list it was given, or a choice. No paths, no formats, no jargon.
 */
export function NewCardsPage({ cards, onLeave, practice = false }: { cards: NewCardsCard[]; onLeave: () => void; practice?: boolean }) {
  // Practice only: which made-up cards are taken out of the pretend reader. The main process keeps the same list.
  const [out, setOut] = useState<Record<string, boolean>>({})
  const shownCards: NewCardsCard[] = practice ? PRACTICE_CARDS.map((c) => ({ id: c.id, name: c.name, size: c.bytes })) : cards
  const [view, setView] = useState<NewCardsView | null>(null)
  const [failed, setFailed] = useState(false)
  const [erase, setErase] = useState('')
  const [busy, setBusy] = useState(false)
  // The card the person chose last: a turned-away card gets its reason right beside it.
  const [tried, setTried] = useState<string | null>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const { level } = useHelpLevel()
  const technical = level === 'technical'

  const load = useCallback(async () => {
    try {
      setView(await window.studio.newCards.view(practice))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [practice])

  useEffect(() => {
    void load()
  }, [load])

  // While a step runs, the page asks again every half second, so the bar moves.
  // The send for a step returns only when the step ends, so the local flag polls too.
  useEffect(() => {
    if (!view?.busy && !busy) return
    const timer = window.setInterval(() => void load(), 500)
    return () => window.clearInterval(timer)
  }, [view?.busy, busy, load])

  // Keyboard: when a new step opens, focus goes to its heading, so the next Tab is the first thing in it.
  const stepNow = view?.page.step
  useEffect(() => {
    if (stepNow) headingRef.current?.focus()
  }, [stepNow])

  const send = async (event: Record<string, unknown>) => {
    setBusy(true)
    try {
      setView(await window.studio.newCards.event({ ...event, practice }))
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
      setErase('')
      // The button pressed may have gone (a card list, a Start again). Focus goes to the heading, not to nothing.
      headingRef.current?.focus()
    }
  }

  if (failed && !view) {
    return (
      <section className="new-cards" aria-labelledby="new-cards-title">
        <h2 id="new-cards-title">Set up my new cards</h2>
        <p className="callout problem" role="alert">
          The steps couldn't be opened. Nothing was changed. Try again in a moment.
        </p>
        <p>
          <button className="outline" onClick={() => void load()}>
            Try again
          </button>
        </p>
      </section>
    )
  }
  if (!view) return <section className="new-cards" aria-busy="true"><p className="muted">Opening…</p></section>

  const page: PageView = view.page
  const stepIndex = NEW_CARD_STEPS.indexOf(page.step)
  const main = page.button

  return (
    <section className="new-cards" aria-labelledby="new-cards-title">
      <h2 id="new-cards-title"><HelpWord id="set-up-new-cards">Set up my new cards</HelpWord></h2>

      {practice && <p className="callout">Practice: made-up cards in a temporary folder. No real card is used.</p>}

      <ol className="new-cards-steps" aria-label="The steps">
        {NEW_CARD_STEPS.map((step, i) => (
          <li key={step} aria-current={i === stepIndex ? 'step' : undefined} className={i === stepIndex ? 'current' : 'folded'}>
            {i + 1}. {i === stepIndex ? <strong>{SHORT[step]}</strong> : <span className="muted">{SHORT[step]}</span>}
          </li>
        ))}
      </ol>

      <h3 className="new-cards-current" ref={headingRef} tabIndex={-1}>{page.title}</h3>

      {view.damaged && (
        <p className="callout problem" role="alert">
          The saved steps couldn't be read, so they start again from the beginning. Nothing on a card was changed.
        </p>
      )}
      {view.notice && <p className="callout" role="status">{view.notice}</p>}

      {page.timing && <p className="new-cards-timing">{page.timing}</p>}

      {page.lines.filter(Boolean).map((line) => (
        <p key={line}>{line}</p>
      ))}

      {view.progress && (
        <div className="new-cards-progress">
          <p>
            {STAGE_WORDS[view.progress.stage] ?? 'Working'}
            {view.progress.total > 0 ? `: ${Math.round((view.progress.done / view.progress.total) * 100)} %` : ''}
          </p>
          {view.progress.total > 0 && <progress value={view.progress.done} max={view.progress.total} aria-label="Progress" />}
        </div>
      )}

      {page.canLeaveAlone && <p className="new-cards-leave">You can leave this alone now. The app will say when it is done.</p>}

      {technical && page.details.length > 0 && (
        <div className="new-cards-details">
          <p className="muted small">How it works</p>
          <ul>
            {page.details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      {practice && view.busy && (
        <div className="new-cards-practice">
          <p className="muted small">Practice: take a made-up card out while this runs, to see what the page says.</p>
          <ul className="new-cards-chips">
            {shownCards.map((c) => (
              <li key={c.id}>
                <button
                  className="outline"
                  onClick={() => {
                    setOut((o) => ({ ...o, [c.id]: !o[c.id] }))
                    void send({ type: 'practice-pull', driveId: c.id })
                  }}
                >
                  {out[c.id] ? `Put back ${c.name}` : `Take out ${c.name}`}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {page.needsCard && shownCards.length > 0 && (
        <div className="new-cards-cards">
          <p className="muted">Which card is in the reader?</p>
          <ul className="rows">
            {shownCards.map((card) => (
              <li key={card.id}>
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => {
                    setTried(card.id)
                    void send({ type: 'check-card', driveId: card.id })
                  }}
                >
                  {card.name}
                  {card.size ? `, ${sizeText(card.size)}` : ''}
                </button>
                {page.refused && tried === card.id && (
                  <p className="new-cards-card-reason" role="alert">
                    Not this card. {page.reason}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {main?.id === 'erase' && main.enabled && (
        <div className="new-cards-erase">
          <label htmlFor="new-cards-erase">Type ERASE to confirm. Everything on this card will be removed.</label>
          <input id="new-cards-erase" value={erase} onChange={(e) => setErase(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
      )}

      {main && (
        <p className="new-cards-action">
          <button
            className={main.id === 'stop' ? 'outline' : 'primary'}
            // Stop stays enabled while a step runs: it is the one thing that must always work.
            disabled={(busy && main.id !== 'stop') || !main.enabled || (main.id === 'erase' && erase.trim() !== 'ERASE')}
            onClick={() => {
              switch (main.id) {
                case 'copy':
                  return void send({ type: 'start' })
                case 'start':
                  return void send({ type: 'start' })
                case 'erase':
                  return void send({ type: 'type-erase', text: erase }).then(() => send({ type: 'start' }))
                case 'stop':
                  return void send({ type: 'stop' })
                case 'next':
                  // The last step ends here: the page goes back to the start, where the steps stay saved.
                  if (page.step === 'compare') return onLeave()
                  return void send({ type: 'next' })
                case 'eject-again':
                  return void send({ type: 'start' })
                case 'use-copy':
                  return void send({ type: 'use-copy' })
                case 'skip':
                  return void send({ type: 'skip' })
              }
            }}
          >
            {main.label}
          </button>
          {page.side && (
            <>
              {' '}
              <button className="link" disabled={busy} onClick={() => void send({ type: 'use-copy' })}>
                {page.side.label}
              </button>
            </>
          )}
        </p>
      )}

      {page.step === 'compare' && <CompareSection compare={view.compare} />}

      {page.slots.length > 0 && (
        <div className="new-cards-slots" aria-label="The two slots">
          <ul>
            {page.slots.map((slot) => (
              <li key={slot}>{slot}</li>
            ))}
          </ul>
        </div>
      )}

      <p className="muted small">{page.afterClosed}</p>

      <p className="new-cards-other">
        <button className="outline" onClick={onLeave}>
          {LABEL.leave}
        </button>
      </p>
    </section>
  )
}
