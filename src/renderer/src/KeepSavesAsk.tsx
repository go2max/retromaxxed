import { useEffect, useRef, useState } from 'react'
import { KEEP_ASK_QUESTION, keptSentence, lastRunSentence, missingSentence, unreadableSentence } from '../../core/keep-copy-words'

type Choice = 'yes' | 'off' | null
interface ChoiceState {
  remembered: boolean
  choice: Choice
  lastAt?: string | null
  lastAdded?: number | null
}
interface RunResult {
  status: string
  added: number
  missing: number
  unreadable: number
  incomplete: boolean
}

/**
 * The one question on the Overview, shown only when the card has saves, and the one calm line after a copy run.
 * It only reads the card. The copy goes to this computer's vault, never to the card. Nothing is shown in a pop-up.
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
  /** A job is running on the card: nothing is asked and nothing is copied then. */
  busy: boolean
  onOpenSaves: () => void
}) {
  const [state, setState] = useState<ChoiceState | null>(null)
  const [notNow, setNotNow] = useState(false)
  const [result, setResult] = useState<RunResult | null>(null)
  const [saving, setSaving] = useState(false)
  const ran = useRef<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    setNotNow(false)
    setResult(null)
    ran.current = null
    if (isSample) return
    void window.studio.keepChoiceGet(driveId).then(
      (value) => mounted.current && setState(value),
      () => mounted.current && setState(null)
    )
  }, [driveId, isSample])

  // After a yes: one copy run each time the card is opened while the choice is on. Skipped while a job runs.
  useEffect(() => {
    if (isSample || busy || state?.choice !== 'yes' || ran.current === driveId) return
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

  async function choose(choice: 'yes' | 'off') {
    setSaving(true)
    try {
      await window.studio.keepChoiceSet(driveId, choice)
      if (mounted.current) setState((s) => ({ remembered: true, choice, lastAt: s?.lastAt ?? null, lastAdded: s?.lastAdded ?? null }))
    } catch {
      /* A choice that couldn't be saved is asked again next time. Nothing else changes. */
    } finally {
      if (mounted.current) setSaving(false)
    }
  }

  if (isSample || busy) return null

  const asking = state?.remembered && state.choice === null && hasSaves && !notNow
  if (asking) {
    return (
      <section className="section keep-ask" aria-label="Keep a copy of this card's saves">
        <p>{KEEP_ASK_QUESTION}</p>
        <div className="keep-ask-buttons">
          <button type="button" className="button" disabled={saving} onClick={() => void choose('yes')}>
            Yes
          </button>
          <button type="button" className="button" onClick={() => setNotNow(true)}>
            Not now
          </button>
          <button type="button" className="button" disabled={saving} onClick={() => void choose('off')}>
            Don&apos;t ask for this card
          </button>
        </div>
      </section>
    )
  }

  if (state?.choice !== 'yes' || result === null) return null
  const lines = [
    result.status === 'failed' || result.status === 'interrupted' ? "The copy of saves didn't finish. Nothing on the card was changed." : null,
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

/** The Saves tab's line for this card's choice, with the last run and how many were kept. Changing it never copies anything by itself. */
export function KeepChoiceLine({ driveId, isSample }: { driveId: string; isSample: boolean }) {
  const [state, setState] = useState<ChoiceState | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (isSample) return
    void window.studio.keepChoiceGet(driveId).then(
      (value) => mounted.current && setState(value),
      () => mounted.current && setState(null)
    )
  }, [driveId, isSample])

  if (isSample || !state?.remembered) return null
  const last = lastRunSentence(state.lastAt, state.lastAdded)
  async function set(choice: 'yes' | 'off') {
    try {
      await window.studio.keepChoiceSet(driveId, choice)
      if (mounted.current) setState((s) => ({ remembered: true, choice, lastAt: s?.lastAt ?? null, lastAdded: s?.lastAdded ?? null }))
    } catch {
      /* Not changed. The choice stays as it was. */
    }
  }
  return (
    <section className="section keep-choice" aria-labelledby="keep-choice-title">
      <h2 id="keep-choice-title">Copies on this computer</h2>
      <p>
        {state.choice === 'yes'
          ? 'Copies of this card’s saves are kept on this computer each time you put it in.'
          : state.choice === 'off'
            ? 'Copies are not kept for this card.'
            : 'You have not chosen yet whether to keep copies for this card.'}
      </p>
      {last !== null && <p className="muted">{last}</p>}
      <div className="keep-ask-buttons">
        {state.choice !== 'yes' && (
          <button type="button" className="button" onClick={() => void set('yes')}>
            Keep copies each time
          </button>
        )}
        {state.choice !== 'off' && (
          <button type="button" className="button" onClick={() => void set('off')}>
            Don&apos;t keep copies
          </button>
        )}
      </div>
    </section>
  )
}
