import { useCallback, useEffect, useRef, useState } from 'react'
import type { NewCardsView, PairCardInfo } from '../../../main/new-cards'
import type { CompareView } from '../../../core/new-cards-compare'
import type { PlaceStatus } from '../../../core/types'
import type { NewCardStep, PageView } from '../../../core/new-cards'
import { eraseHint, LABEL, NUMBERED_STEPS, PRACTICE_CARDS, sizeText } from '../../../core/new-cards'
import { HelpWord } from '../help/HelpWord'
import { useHelpLevel } from '../help-level/useHelpLevel'
import { MacSettingsButton } from '../move/MacSettingsButton'
import { STAGE_WORDS } from './stage-words'
import { PairPage } from './PairPage'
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
  compare: 'Ready'
}

/** The speed of the old and new cards, in words and bars. Numbers are text; the bars are a second cue. */
function CompareSection({ compare }: { compare: CompareView }) {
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
export function NewCardsPage({
  cards,
  onLeave,
  practice = false,
  presetCardId
}: {
  cards: NewCardsCard[]
  onLeave: () => void
  practice?: boolean
  /** A card chosen for the first step by the person (from its own page). It is put in the first step once, at the start. */
  presetCardId?: string
}) {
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
  // The backup place, by its name and free room (never its path). Read only; the page asks for a change itself.
  const [place, setPlace] = useState<PlaceStatus | null>(null)
  const [placeNote, setPlaceNote] = useState<string | null>(null)
  const presetSent = useRef(false)
  // Two cards at once: offered on the system-card step only, when the look finds two proven, empty cards. Null otherwise.
  const [offer, setOffer] = useState<PairCardInfo[] | null>(null)
  const [pairOpen, setPairOpen] = useState(false)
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

  const loadPlace = useCallback(() => {
    window.studio
      .backupPlaceStatus()
      .then(setPlace)
      .catch(() => setPlace(null))
  }, [])
  useEffect(() => {
    if (!practice) loadPlace()
  }, [practice, loadPlace])

  // While a step runs, the page asks again every half second, so the bar moves.
  // The send for a step returns only when the step ends, so the local flag polls too.
  useEffect(() => {
    if (!view?.busy && !busy) return
    const timer = window.setInterval(() => void load(), 500)
    return () => window.clearInterval(timer)
  }, [view?.busy, busy, load])

  const onSystemStep = !practice && view?.page.step === 'system-card' && !view.busy
  useEffect(() => {
    if (!onSystemStep) {
      setOffer(null)
      return
    }
    void window.studio.newCards.pairLook().then(setOffer).catch(() => setOffer(null))
  }, [onSystemStep])

  // The card chosen on its own page goes in the first step once, when the steps are at their beginning.
  useEffect(() => {
    if (!presetCardId || presetSent.current || !view) return
    if (view.page.step !== 'old-card' || !view.page.needsCard) return
    presetSent.current = true
    void send({ type: 'check-card', driveId: presetCardId })
  }, [presetCardId, view])

  const choosePlace = async () => {
    setPlaceNote(null)
    try {
      await window.studio.backupPlaceChoose()
      loadPlace()
      await send({ type: 'recheck-room' })
    } catch {
      setPlaceNote("Couldn't change the place. It stays as it was.")
    }
  }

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

  if (pairOpen && offer) {
    return (
      <PairPage
        offered={offer}
        onBack={() => setPairOpen(false)}
        onDone={() => {
          setPairOpen(false)
          setOffer(null)
          void load()
        }}
      />
    )
  }

  const page: PageView = view.page
  const stepIndex = NUMBERED_STEPS.indexOf(page.step)
  const main = page.button

  return (
    <section className="new-cards" aria-labelledby="new-cards-title">
      <h2 id="new-cards-title"><HelpWord id="set-up-new-cards">Set up my new cards</HelpWord></h2>

      {practice && <p className="callout">Practice: made-up cards in a temporary folder. No real card is used.</p>}
      {!practice && (
        <p className="callout">
          This is new and has not been tried on real cards yet. The old card is only read, never changed.
        </p>
      )}

      <ol className="new-cards-steps" aria-label="The steps">
        {NUMBERED_STEPS.map((step, i) => (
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

      {!practice && page.step === 'old-card' && page.needsCard && (
        <div className="new-cards-needs">
          <p>You need: the old card, two new cards (one for the system, one for games), a card reader, and free room on this computer about the size of the old card.</p>
          <p className="muted">About an hour and a half in all.</p>
        </div>
      )}

      {page.lines.filter(Boolean).map((line) => (
        <p key={line}>{line}</p>
      ))}
      {page.macSettings && <MacSettingsButton />}

      {!practice && page.step === 'old-card' && (
        <div className="new-cards-place">
          <h4>Where the copy goes</h4>
          {place?.kind === 'ok' ? (
            <p>
              The backup place is <strong>{place.name}</strong>
              {place.isDefault ? ', the usual place' : ''}.
            </p>
          ) : (
            <p className="callout problem" role="alert">
              The backup place isn't ready{place?.name ? ` (${place.name})` : ''}. Choose another place.
            </p>
          )}
          {view.room && (
            <p>
              The copy needs about {sizeText(view.room.neededBytes)}. {sizeText(view.room.freeBytes)} is free there.
            </p>
          )}
          <p className="card-actions">
            <button className="outline" disabled={busy} onClick={() => void choosePlace()}>
              Choose another place
            </button>
            <button className="link" disabled={busy} onClick={() => void send({ type: 'recheck-room' }).then(loadPlace)}>
              Check again
            </button>
          </p>
          {placeNote && <p className="callout problem" role="alert">{placeNote}</p>}
        </div>
      )}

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

      {page.needsCard && !practice && shownCards.length === 0 && <p className="muted">Plug in the card. It shows here by itself.</p>}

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
          <input id="new-cards-erase" value={erase} onChange={(e) => setErase(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-describedby="new-cards-erase-hint" />
          <p id="new-cards-erase-hint" role="status" className="muted">{eraseHint(erase)}</p>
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
                  // The end: the steps start fresh for the next pair of cards, and the page goes back to the start.
                  if (page.step === 'compare') return void send({ type: 'finish' }).then(() => onLeave())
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
              <button className="link" disabled={busy} onClick={() => { if (page.side) void send({ type: page.side.id }) }}>
                {page.side.label}
              </button>
            </>
          )}
          {page.extraSide && (
            <>
              {' '}
              <button className="link" disabled={busy} onClick={() => void send({ type: 'choose-copy' })}>
                {page.extraSide.label}
              </button>
            </>
          )}
        </p>
      )}

      {offer && page.step === 'system-card' && (
        <p className="new-cards-pair-offer">
          <button className="link" onClick={() => setPairOpen(true)}>
            Write both cards now
          </button>
        </p>
      )}

      {page.step === 'compare' && view.compare && <CompareSection compare={view.compare} />}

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
