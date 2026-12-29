import { useEffect, useRef, useState } from 'react'
import { KEEP_NOTICE, keptSentence, lastRunSentence, missingSentence, noRoomSentence, unreadableSentence } from '../../core/keep-copy-words'

interface ChoiceState {
  remembered: boolean
  off: boolean
  told: boolean
  lastAt?: string | null
  lastAdded?: number | null
}
interface RunResult {
  status: string
  added: number
  missing: number
  unreadable: number
  incomplete: boolean
  neededBytes?: number
}

/**
 * On by default: after a card's report opens, new and changed saves are copied to this computer. The Overview shows one
 * calm line the first time, and one line after a run. It only reads the card. Nothing is shown in a pop-up.
 */
export function KeepSavesAsk({
  driveId,
  isSample,
  hasSaves,
  busy,
  onOpenSaves
}: {
  driveId: string
  isSample: boolean
  hasSaves: boolean
  /** A job is running on the card: nothing is copied then. */
  busy: boolean
  onOpenSaves: () => void
}) {
  const [state, setState] = useState<ChoiceState | null>(null)
  const [result, setResult] = useState<RunResult | null>(null)
  const ran = useRef<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    setResult(null)
    ran.current = null
    if (isSample) return
    void window.studio.keepChoiceGet(driveId).then(
      (value) => mounted.current && setState(value),
      () => mounted.current && setState(null)
    )
  }, [driveId, isSample])

  // Copies run each time the card's report is opened while copying is on. Skipped while a job runs.
  useEffect(() => {
    if (isSample || busy || !state?.remembered || state.off || ran.current === driveId) return
    ran.current = driveId
    void window.studio.keepSaves(driveId).then(
      (outcome) => {
        if (mounted.current && outcome) setResult(outcome)
      },
      () => {
        if (mounted.current) setResult({ status: 'failed', added: 0, missing: 0, unreadable: 0, incomplete: true })
      }
    )
  }, [driveId, isSample, busy, state])

  // The one line is shown once for a card; showing it is recorded so it doesn't come back.
  const showNotice = !isSample && !busy && state?.remembered === true && !state.told && hasSaves
  useEffect(() => {
    if (!showNotice) return
    void window.studio.keepTold(driveId).catch(() => undefined)
    setState((s) => (s ? { ...s, told: true } : s))
  }, [showNotice, driveId])

  async function turnOff() {
    try {
      await window.studio.keepChoiceSet(driveId, true)
      if (mounted.current) setState((s) => (s ? { ...s, off: true } : s))
    } catch {
      /* Not changed: copying stays as it was. */
    }
  }

  if (isSample || busy || !state?.remembered) return null

  if (showNotice) {
    return (
      <section className="section keep-ask" aria-label="Copies on this computer">
        <p>{KEEP_NOTICE}</p>
        <div className="keep-ask-buttons">
          <button type="button" className="button" onClick={onOpenSaves}>
            See the saves
          </button>
          <button type="button" className="button" onClick={() => void turnOff()}>
            Turn off for this card
          </button>
        </div>
      </section>
    )
  }

  if (state.off || result === null) return null
  const lines = [
    result.status === 'failed' || result.status === 'interrupted' ? "The copy of saves didn't finish. Nothing on the card was changed." : null,
    result.status === 'no-room' && typeof result.neededBytes === 'number' ? noRoomSentence(result.neededBytes) : null,
    keptSentence(result.added),
    unreadableSentence(result.unreadable),
    missingSentence(result.missing)
  ].filter((line): line is string => line !== null)
  if (lines.length === 0) return null
  return (
    <section className="section keep-result" aria-label="Copy of saves">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {missingSentence(result.missing) !== null && (
        <p>
          <button type="button" className="button" onClick={onOpenSaves}>
            See the saves
          </button>
        </p>
      )}
    </section>
  )
}

/** The Saves tab's line for this card: on or off, the last run and how many were kept. Changing it copies nothing by itself. */
export function KeepChoiceLine({ driveId }: { driveId: string }) {
  const [state, setState] = useState<ChoiceState | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    void window.studio.keepChoiceGet(driveId).then(
      (value) => mounted.current && setState(value),
      () => mounted.current && setState(null)
    )
  }, [driveId])

  if (!state?.remembered) return null
  const last = lastRunSentence(state.lastAt, state.lastAdded)
  async function set(off: boolean) {
    try {
      await window.studio.keepChoiceSet(driveId, off)
      if (mounted.current) setState((s) => (s ? { ...s, off } : s))
    } catch {
      /* Not changed. The setting stays as it was. */
    }
  }
  return (
    <section className="section keep-choice" aria-labelledby="keep-choice-title">
      <h2 id="keep-choice-title">Copies on this computer</h2>
      <p>{state.off ? 'Copies are off for this card.' : 'Copies of this card’s saves are kept on this computer each time you open it.'}</p>
      {last !== null && <p className="muted">{last}</p>}
      <div className="keep-ask-buttons">
        {state.off ? (
          <button type="button" className="button" onClick={() => void set(false)}>
            Turn copies on
          </button>
        ) : (
          <button type="button" className="button" onClick={() => void set(true)}>
            Turn copies off for this card
          </button>
        )}
      </div>
    </section>
  )
}
