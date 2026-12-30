import { useCallback, useEffect, useRef, useState } from 'react'
import type { PairCardInfo, PairReply, PairViews } from '../../../main/new-cards'
import type { SideEnd } from '../../../main/new-cards-pair'
import { sizeText } from '../../../core/new-cards'
import { STAGE_WORDS } from './stage-words'
import './new-cards.css'

type Side = 'system' | 'games'

const SIDE_TITLE: Record<Side, string> = { system: 'System card', games: 'Games card' }

/** One plain line per card at the end. */
const END_LINE: Record<SideEnd, string> = {
  done: 'Written, and read back.',
  failed: "It didn't finish. Nothing more will be done to this card here.",
  stopped: 'Stopped. Nothing more will be written to this card here.',
  pulled: 'The card was taken out while it was working. Put the same card back, and start it again.'
}

function cardLine(c: PairCardInfo): string {
  return `${c.label ? `"${c.label}", ` : ''}${c.name}, ${sizeText(c.size)}`
}

/**
 * "Write both cards now": the two new cards are prepared at the same time, one block for each.
 * The choice of the system card comes first, with nothing picked. Each block has its own ERASE, Write, progress and
 * Stop. Progress never takes the focus. Back is there only before anything was written.
 */
export function PairPage({ offered, onBack, onDone }: { offered: PairCardInfo[]; onBack: () => void; onDone: () => void }) {
  const [views, setViews] = useState<PairViews | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [erase, setErase] = useState<Record<Side, string>>({ system: '', games: '' })
  const [busy, setBusy] = useState<Record<Side, boolean>>({ system: false, games: false })
  const [notice, setNotice] = useState<string | null>(null)
  const [finished, setFinished] = useState<{ system: SideEnd; games: SideEnd } | null>(null)
  // Set once a Write has been sent: from then on the cards are being written, so Back is not offered.
  const [started, setStarted] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)

  const refresh = useCallback(async () => {
    try {
      const v = await window.studio.newCards.pairView()
      if (v) setViews(v)
    } catch {
      setNotice("Couldn't read the two cards just now. Nothing was changed.")
    }
  }, [])

  // A pair left running (the page was left and came back) is shown as it is.
  useEffect(() => {
    void window.studio.newCards.pairView().then((v) => {
      if (v) {
        setViews(v)
        setStarted(true)
      }
    }).catch(() => undefined)
  }, [])

  const running = !!views && (views.system.busy || views.games.busy || busy.system || busy.games)
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => void refresh(), 500)
    return () => window.clearInterval(timer)
  }, [running, refresh])

  // A new phase opens with its heading focused, as on the single flow's page.
  const phase = finished ? 'end' : views ? 'blocks' : 'choice'
  useEffect(() => {
    headingRef.current?.focus()
  }, [phase])

  const send = async (side: Side, event: { type: 'type-erase' | 'start' | 'stop'; text?: string }): Promise<void> => {
    setBusy((b) => ({ ...b, [side]: true }))
    try {
      const reply: PairReply = await window.studio.newCards.pairEvent({ side, ...event })
      setNotice(reply.notice)
      if (reply.views) setViews(reply.views)
      if (reply.finished) {
        setFinished(reply.finished)
        setViews(null)
      }
    } catch {
      setNotice("That didn't work. Nothing was changed.")
    } finally {
      setBusy((b) => ({ ...b, [side]: false }))
    }
  }

  const choose = async () => {
    const other = offered.find((c) => c.id !== chosen)
    if (!chosen || !other) return
    setNotice(null)
    try {
      const r = await window.studio.newCards.pairStart({ systemId: chosen, gamesId: other.id })
      if (r.ok) setViews(r.views)
      else setNotice(r.notice)
    } catch {
      setNotice("Couldn't set up the two cards. Nothing was changed.")
    }
  }

  if (finished) {
    return (
      <section className="new-cards pair" aria-labelledby="pair-title">
        <h2 id="pair-title" tabIndex={-1} ref={headingRef}>Both cards</h2>
        <ul className="pair-ends">
          <li><strong>System card:</strong> {END_LINE[finished.system]}</li>
          <li><strong>Games card:</strong> {END_LINE[finished.games]}</li>
        </ul>
        <p className="new-cards-action">
          <button className="primary" onClick={onDone}>Go on</button>
        </p>
      </section>
    )
  }

  if (!views) {
    const lookAlike = offered.length === 2 && cardLine(offered[0]!) === cardLine(offered[1]!)
    return (
      <section className="new-cards pair" aria-labelledby="pair-title">
        <h2 id="pair-title" tabIndex={-1} ref={headingRef}>Write both cards now</h2>
        <ul className="pair-cards">
          {offered.map((c) => (
            <li key={c.id}>{cardLine(c)}</li>
          ))}
        </ul>
        <fieldset className="pair-choice">
          <legend>Which one becomes the system card?</legend>
          {offered.map((c) => (
            <label key={c.id} className="pair-option">
              <input type="radio" name="pair-system" checked={chosen === c.id} onChange={() => setChosen(c.id)} />
              {cardLine(c)}
            </label>
          ))}
        </fieldset>
        {lookAlike && (
          <p className="callout" role="note">
            These two cards look the same here. Go back, give one of them a name in your computer's file window, and look again. Or write one card at a time.
          </p>
        )}
        <p className="muted small">Not tried with two real readers yet.</p>
        {notice && <p className="callout problem" role="alert">{notice}</p>}
        <p className="new-cards-action">
          <button className="primary" disabled={!chosen || lookAlike} onClick={() => void choose()}>
            Use these cards
          </button>
        </p>
        <p className="new-cards-other">
          <button className="outline" onClick={onBack}>Back</button>
        </p>
      </section>
    )
  }

  const blocks: Side[] = ['system', 'games']
  return (
    <section className="new-cards pair" aria-labelledby="pair-title">
      <h2 id="pair-title" tabIndex={-1} ref={headingRef}>Write both cards now</h2>
      {notice && <p className="callout" role="status">{notice}</p>}
      <div className="pair-blocks">
        {blocks.map((side) => {
          const v = views[side]
          const main = v.page.button
          const info = views.cards[side]
          const writeId = main?.id === 'erase' || main?.id === 'start'
          return (
            <section className="pair-block" key={side} aria-labelledby={`pair-${side}`}>
              <h3 id={`pair-${side}`}>{SIDE_TITLE[side]}</h3>
              <p>{cardLine(info)}</p>
              {v.progress && (
                <div className="new-cards-progress">
                  <p>
                    {STAGE_WORDS[v.progress.stage] ?? 'Working'}
                    {v.progress.total > 0 ? `: ${Math.round((v.progress.done / v.progress.total) * 100)} %` : ''}
                  </p>
                  {v.progress.total > 0 && <progress value={v.progress.done} max={v.progress.total} aria-label={`${SIDE_TITLE[side]} progress`} />}
                </div>
              )}
              {v.notice && <p className="callout" role="status">{v.notice}</p>}
              {main?.id === 'erase' && main.enabled && (
                <>
                  <label htmlFor={`pair-${side}-erase`}>Type ERASE to confirm. Everything on this card will be removed.</label>
                  <input
                    id={`pair-${side}-erase`}
                    value={erase[side]}
                    onChange={(e) => setErase((x) => ({ ...x, [side]: e.target.value }))}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                </>
              )}
              <p className="card-actions">
                {writeId && (
                  <button
                    className="primary"
                    disabled={busy[side] || !main?.enabled || (main?.id === 'erase' && erase[side].trim() !== 'ERASE')}
                    onClick={async () => {
                      setStarted(true)
                      if (main?.id === 'erase') await send(side, { type: 'type-erase', text: erase[side] })
                      setErase((x) => ({ ...x, [side]: '' }))
                      await send(side, { type: 'start' })
                    }}
                  >
                    {main?.label}
                  </button>
                )}
                {v.busy && (
                  <button className="outline" onClick={() => void send(side, { type: 'stop' })}>
                    Stop
                  </button>
                )}
                {started && !v.busy && !busy[side] && writeId && (
                  <button className="link" onClick={() => void send(side, { type: 'stop' })}>
                    Leave this card for now
                  </button>
                )}
              </p>
            </section>
          )
        })}
      </div>
      {!started && (
        <p className="new-cards-other">
          <button className="outline" onClick={onBack}>Back</button>
        </p>
      )}
    </section>
  )
}
