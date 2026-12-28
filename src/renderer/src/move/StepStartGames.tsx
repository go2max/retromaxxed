import { useEffect, useState } from 'react'
import { formatSize, fileCount } from '../format'
import { chargerText, copyOutcomeText, readyText, secondsLeft, timeLeftText } from './text'
import { move, useSystemOptions, type BringPlanView } from './useMove'
import { JobProgress, NextStep, type StepProps } from './MoveFlow'
import type { ReadyState } from '../../../core/bring-over'

/** Step 6: the first start in the handheld. The practice card's start is simulated when the box is ticked. */
export function StepStart(props: StepProps) {
  const { driveId, view, apply, goTo } = props
  const { chosen } = useSystemOptions(driveId, view.systemId)
  const [ejected, setEjected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const eject = async () => {
    setBusy(true)
    try {
      const outcome = await move.ejectNew(driveId)
      setEjected(outcome.status === 'done' ? 'It\u2019s safe to take the card out.' : 'The card couldn\u2019t be ejected. Use your computer\u2019s own eject option.')
    } finally {
      setBusy(false)
    }
  }

  // The box shows the tick at once; the main process keeps it, and the view is read back.
  const [ticked, setTicked] = useState(view.started)
  useEffect(() => setTicked(view.started), [view.started])
  const started = async (value: boolean) => {
    setTicked(value)
    setBusy(true)
    try {
      apply(await move.started(driveId, value))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="move-step-body">
      <ol className="problems">
        <li>
          Eject the new card.{' '}
          <button className="outline" disabled={busy} onClick={() => void eject()}>
            Eject the new card
          </button>
          {ejected && <span className="block muted small" role="status">{ejected}</span>}
        </li>
        <li>Take out the second card, if you have one with games on it.</li>
        <li>
          {chargerText(chosen?.system.warnings ?? [])}
        </li>
        <li>Put the new card in your handheld, and switch it on. Wait up to 10 minutes.</li>
        <li>Shut it down from its own menu.</li>
        <li>Take the new card out, and bring it back here.</li>
      </ol>
      <label className="check">
        <input type="checkbox" checked={ticked} disabled={busy} onChange={(e) => void started(e.target.checked)} />
        <span>It started and reached its menu.</span>
      </label>
      {view.practice && <p className="muted small">In practice, ticking this pretends the first start has happened.</p>}
      <section className="section">
        <h3>If the screen stays black</h3>
        <p className="muted">
          Switch the handheld off. Then either choose another handheld, or put your old card back in and start the handheld with it. Your old card is unchanged.
        </p>
        <p className="card-actions">
          <button className="outline" onClick={() => goTo(5)}>
            Choose another handheld
          </button>
        </p>
      </section>
      <p className="muted small">Want more detail? Open your card, then Tools, then First start checklist. It has steps for each system, and help if something goes wrong.</p>
      <NextStep props={props} step={6} />
    </div>
  )
}

/** Step 7: copy the games and saves to the new card, once it has finished its first start. */
export function StepGames(props: StepProps) {
  const { driveId, view, apply, progressFor, clearProgress } = props
  const [ready, setReady] = useState<ReadyState | null | 'checking'>('checking')
  const [plan, setPlan] = useState<BringPlanView | null>(null)
  const [note, setNote] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const copying = progressFor('bring')

  const check = async () => {
    setReady('checking')
    const state = await move.ready(driveId)
    setReady(state)
    if (state === 'ready') setPlan(await move.bringPlan(driveId))
  }

  useEffect(() => {
    void check()
    // Checked once when the step opens; "Check again" repeats it.
  }, [driveId])

  const start = async () => {
    setBusy(true)
    setNote(null)
    try {
      const result = await move.bringStart(driveId)
      if ('why' in result) {
        setNote({ tone: 'bad', text: 'The copy could not start. Nothing was changed on the new card.' })
      } else if ('ready' in result) {
        setReady(result.ready)
      } else {
        apply(result)
        const bring = result.bring
        if (bring) {
          const text = copyOutcomeText({ status: 'done', copied: bring.copied, skipped: bring.skipped, bytes: bring.bytes, problems: bring.problems })
          setNote({ tone: 'good', text: text.body })
        } else {
          setNote({ tone: 'bad', text: 'Paused. Carry on when you are ready. Files already copied are kept, and nothing is copied twice.' })
        }
      }
    } finally {
      setBusy(false)
      clearProgress('bring')
    }
  }

  const seconds = copying ? secondsLeft(copying.samples, Date.now()) : null

  if (ready === 'checking') return <p>Checking the new card…</p>

  if (view.bring) {
    return (
      <div className="move-step-body">
        <p role="status">
          <strong>Games and saves are on the new card.</strong> {fileCount(view.bring.copied)} copied, {view.bring.skipped ? `${view.bring.skipped} already there` : 'none already there'}.
        </p>
        {view.bring.problems.length > 0 && (
          <details>
            <summary>{view.bring.problems.length} problem{view.bring.problems.length === 1 ? '' : 's'}</summary>
            <ul className="problems">
              {view.bring.problems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </details>
        )}
        <p className="callout">Keep your old card somewhere safe until you're happy.</p>
      </div>
    )
  }

  if (ready !== 'ready') {
    return (
      <div className="move-step-body">
        <p className={ready === 'is-old-card' || ready === 'not-a-new-system' ? 'callout' : ''}>{readyText(ready ?? 'unknown')}</p>
        <p>
          <button className="outline" onClick={() => void check()}>
            Check again
          </button>
        </p>
      </div>
    )
  }

  return (
    <div className="move-step-body">
      <p>The new card is ready for games.</p>
      {plan?.status === 'ok' && (
        <>
          <ul className="rows">
            <li>
              <span className="row-name">Copying from</span>
              <span className="figure">{plan.from === 'folder' ? 'the folder on this computer' : 'the old card'}</span>
            </li>
            <li>
              <span className="row-name">Files to add</span>
              <span className="figure">{fileCount(plan.files ?? 0)}</span>
            </li>
            <li>
              <span className="row-name">Size</span>
              <span className="figure">{formatSize(plan.bytes ?? 0)}</span>
            </li>
            <li>
              <span className="row-name">Already on the card</span>
              <span className="figure">{fileCount(plan.existing ?? 0)}, left alone</span>
            </li>
          </ul>
          {plan.refusal && <p className="callout">{plan.refusal}</p>}
          {plan.problems && plan.problems.length > 0 && (
            <ul className="problems">
              {plan.problems.map((p, i) => (
                <li key={i} className="muted">
                  {p}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {plan?.status === 'no-source' && <p className="callout">Plug in the old card, or copy its games to this computer in step 1, then check again.</p>}
      <p className="card-actions">
        {copying ? (
          <button className="outline" onClick={() => void move.pause()}>
            Pause
          </button>
        ) : (
          <button className="primary" disabled={busy || !plan || plan.status !== 'ok' || plan.refusal !== null} onClick={() => void start()}>
            {view.bring === null ? 'Copy games and saves to the new card' : 'Carry on'}
          </button>
        )}
      </p>
      <JobProgress progress={copying} label="Copying to the new card" />
      {copying && <p className="muted small">{timeLeftText(seconds)}</p>}
      {note && (
        <p className={note.tone === 'bad' ? 'callout' : 'muted'} role="status">
          {note.text}
        </p>
      )}
    </div>
  )
}
