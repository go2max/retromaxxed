import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import type { CheckStep, CheckUpResult, Verdict } from '../../../../core/check-up-types'
import { GENUINE_NOTE, HANDHELD_CHECKS, VERDICT_WORD } from '../../../../core/check-up-types'
import './check-up.css'

type Ticks = Partial<Record<string, boolean>>

const SAVED_TEXT: Record<string, string> = {
  saved: 'Report saved.',
  cancelled: 'Saving was stopped. Nothing was saved.'
}

function verdictClass(verdict: Verdict): string {
  return verdict === 'look' ? 'check-verdict check-verdict-look' : 'check-verdict'
}

function StepRow({ step }: { step: CheckStep }) {
  return (
    <li className="check-step">
      <div>
        <span className="row-name">{step.title}</span>
        <span className={verdictClass(step.verdict)}>{VERDICT_WORD[step.verdict]}</span>
        <p className="check-sentence">{step.sentence}</p>
        {step.action && <p className="check-action">{step.action}</p>}
        {step.details.length > 0 && (
          <ul className="check-details muted small">
            {step.details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </div>
    </li>
  )
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [result, setResult] = useState<CheckUpResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [ticks, setTicks] = useState<Ticks>({})
  const [saved, setSaved] = useState<string | null>(null)

  const start = async () => {
    setBusy(true)
    setProblem(null)
    setSaved(null)
    const outcome = await run('run')
    setBusy(false)
    if (outcome.ok) setResult(outcome.value as CheckUpResult)
    else setProblem(outcome.reason === 'cancelled' ? 'Stopped. Nothing was checked.' : problemFor(outcome.reason))
  }

  const save = async () => {
    setProblem(null)
    setSaved(null)
    const outcome = await run('save', { ticks })
    if (outcome.ok) setSaved(SAVED_TEXT[(outcome.value as { status: string }).status] ?? null)
    else setProblem(problemFor(outcome.reason))
  }

  if (busy) {
    const done = progress?.done ?? 0
    const total = progress?.total ?? 11
    return (
      <section aria-live="polite">
        <p>
          Checking the card… {done} of {total}
        </p>
        <progress value={done} max={total} aria-label="Check-up progress" />
        <p>
          <button type="button" className="outline" onClick={cancel}>
            Cancel
          </button>
        </p>
      </section>
    )
  }

  if (!result) {
    return (
      <section>
        <p>
          Plug in the stock card and leave it as it is. If Windows offers to format it, do not click Format.
        </p>
        <p className="muted">This check only reads the card. Nothing on it is changed.</p>
        {problem && <p role="alert">{problem}</p>}
        <p>
          <button type="button" className="primary" onClick={start}>
            Start the check
          </button>
        </p>
      </section>
    )
  }

  const tickedCount = HANDHELD_CHECKS.filter((c) => ticks[c] === true).length
  return (
    <section>
      {result.warning && (
        <p className="check-warning" role="alert">
          {result.warning}
        </p>
      )}
      <ul className="rows check-steps">
        {result.steps.map((step) => (
          <StepRow key={step.id} step={step} />
        ))}
      </ul>

      <p className="muted small check-genuine">{GENUINE_NOTE}</p>

      <h3>On the handheld</h3>
      <p className="muted small">
        Try each one yourself and tick it when it works. Ticks stay in this window and go into the saved report.
      </p>
      <div className="check-ticks">
        {HANDHELD_CHECKS.map((check) => (
          <label key={check} className="check">
            <input
              type="checkbox"
              checked={ticks[check] === true}
              onChange={(event) => setTicks({ ...ticks, [check]: event.target.checked })}
            />
            <span>{check}</span>
          </label>
        ))}
      </div>
      <p className="muted small">{tickedCount} of {HANDHELD_CHECKS.length} ticked.</p>

      {problem && <p role="alert">{problem}</p>}
      {saved && <p role="status">{saved}</p>}
      <p className="check-actions">
        <button type="button" className="primary" onClick={save}>
          Save the report
        </button>{' '}
        <button type="button" className="outline" onClick={start}>
          Check again
        </button>
      </p>
    </section>
  )
}

function problemFor(reason: string): string {
  if (reason === 'card-gone') return 'The card was taken out. Put it back in and try again.'
  if (reason === 'busy') return 'Something else is using the card. Wait for it to finish, then try again.'
  return "That didn't work. Check the card is still in, then try again."
}

export const tool: ToolScreen = {
  id: 'check-up',
  title: "Check a new handheld's card",
  summary: 'A read-only first-day check of the card, ending in a short report you can save.',
  group: 'Check and repair',
  Screen
}
