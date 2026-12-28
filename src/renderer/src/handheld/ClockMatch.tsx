import { useEffect, useState } from 'react'
import { askSentence, clockAsk, computerZone, knownZones } from '../../../core/clock-match'
import type { HandheldState } from './useHandheld'

/**
 * Cards the person chose "Not now" for. Lasts while the app is open and this card stays in the list: a card that is
 * taken out and put in again is not detected, so it is still "not now" until the app restarts.
 */
const notNowCards = new Set<string>()

const GAMES_LABELS = new Set(['EASYROMS', 'EEROMS'])

/** One calm line on the card's Overview. Never a pop-up. Nothing is changed here: "Yes" opens the Handheld page's warning. */
export function ClockMatch({
  driveId,
  partitions,
  isSample,
  view,
  busy,
  onGoHandheld
}: {
  driveId: string
  partitions: { label: string | null; mountPath: string | null }[]
  isSample: boolean
  view: HandheldState
  /** A job is running on the card: nothing is asked then. */
  busy: boolean
  onGoHandheld: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  const [notNow, setNotNow] = useState(() => notNowCards.has(driveId))
  const { ensureLoaded, setDontAsk, startMatch } = view

  // Keeps the time right while the window stays open over a minute change.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  // Reads the card once, so the question knows the clock and zone. Reading only.
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  const hasGames = partitions.some((p) => p.mountPath && GAMES_LABELS.has((p.label ?? '').toUpperCase()))
  const read = view.read
  if (isSample || !hasGames || busy || read.status !== 'ready' || view.draft === null) return null
  if (view.askState !== 'ask' || view.helperBusy !== null || view.saving || notNow) return null

  const computer = computerZone()
  const state = clockAsk({
    now,
    computer,
    known: knownZones(),
    setClock: view.draft.setClock,
    cardZone: view.draft.timeZone,
    helperOnCard: read.value.helper !== 'not-installed'
  })
  if (!state.ask) return null

  const notNowHere = () => {
    notNowCards.add(driveId)
    setNotNow(true)
  }

  return (
    <section className="section clock-match" aria-label="Match the handheld's clock">
      <p>{askSentence(state, computer, now)}</p>
      {state.needsApp && (
        <p className="muted small">
          The handheld app has to be on this card before the clock can be set. Add it on the Handheld page.
        </p>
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
            <button type="button" className="outline" onClick={onGoHandheld}>
              Go to the Handheld page
            </button>{' '}
          </>
        )}
        <button type="button" className="outline" onClick={notNowHere}>
          Not now
        </button>{' '}
        <button type="button" className="link" onClick={() => setDontAsk(true)}>
          Don&apos;t ask for this card
        </button>
      </p>
    </section>
  )
}
