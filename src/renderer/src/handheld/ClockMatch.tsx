import { useEffect, useState } from 'react'
import { askSentence, clockAsk, computerZone, knownZones } from '../../../core/clock-match'
import type { HandheldState } from './useHandheld'
import { AutosaveFill } from './AutosaveFill'

const GAMES_LABELS = new Set(['EASYROMS', 'EEROMS'])

/** One calm line on the card's Overview. Never a pop-up. Nothing is changed here: "Yes" opens the Handheld page's warning. */
export function ClockMatch({
  partitions,
  isSample,
  view,
  busy,
  onGoHandheld
}: {
  partitions: { label: string | null; mountPath: string | null }[]
  isSample: boolean
  view: HandheldState
  /** A job is running on the card: nothing is asked then. */
  busy: boolean
  onGoHandheld: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  const { ensureAsk, setDontAsk, startMatch } = view

  // Keeps the time right while the window stays open over a minute change.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  // Only looks at the card: opening a card never writes to it.
  useEffect(() => {
    if (!isSample) ensureAsk()
  }, [ensureAsk, isSample])

  const hasGames = partitions.some((p) => p.mountPath && GAMES_LABELS.has((p.label ?? '').toUpperCase()))
  const helperOnCard = view.read.status === 'ready' ? view.read.value.helper !== 'not-installed' : view.clockCard?.helperOnCard
  const settings = view.draft ?? view.clockCard
  if (isSample || !hasGames || busy || !settings || helperOnCard === undefined) return null
  if (view.askState !== 'ask' || view.helperBusy === 'removing' || view.saving || view.notNow) return null

  const computer = computerZone()
  const state = clockAsk({
    now,
    computer,
    known: knownZones(),
    setClock: settings.setClock,
    cardZone: settings.timeZone,
    helperOnCard
  })
  if (!state.ask) return null

  return (
    <section className="section clock-match" aria-label="Match the handheld's clock">
      <p>{askSentence(state, computer, now)}</p>
      {state.needsApp && (
        <>
          <p>
            This needs our small handheld app on the card. It is free and open source, and you can remove it at any time. Do you want to add it?
          </p>
          {view.helperNote?.tone === 'warn' && <p role="alert">{view.helperNote.text}</p>}
          <AutosaveFill view={view} />
        </>
      )}
      <p className="clock-match-buttons">
        {!state.needsApp && (
          <>
            <button
              type="button"
              className="primary"
              onClick={() => {
                startMatch(state.zoneMatch && computer !== null ? computer : null)
                onGoHandheld()
              }}
            >
              Yes, match it
            </button>{' '}
          </>
        )}
        {state.needsApp && (
          <>
            <button type="button" className="primary" disabled={view.helperBusy !== null} onClick={view.installHelper}>
              {view.helperBusy === 'installing' ? 'Adding it…' : 'Yes, add it'}
            </button>{' '}
            <button type="button" className="outline" onClick={() => void window.studio.openHandheldSource()}>
              See it on GitHub
            </button>{' '}
          </>
        )}
        <button type="button" className="outline" onClick={view.sayNotNow}>
          Not now
        </button>{' '}
        <button type="button" className="link" onClick={() => setDontAsk(true)}>
          Don&apos;t ask for this card
        </button>
      </p>
    </section>
  )
}
