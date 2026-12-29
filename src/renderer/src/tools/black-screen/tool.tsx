import { useId, useState, type FormEvent } from 'react'
import type { Diagnosis, RecentChange, Symptom } from '../../../../core/black-screen'
import type { ToolScreen, ToolScreenProps } from '../index'
import './black-screen.css'

/** Options are listed here, not imported from core, because core reads files and the window must not load it. */
const SYMPTOM_OPTIONS: { value: Symptom; label: string }[] = [
  { value: 'nothing', label: 'Nothing at all' },
  { value: 'logo-then-black', label: 'The logo, then black' },
  { value: 'sound-only', label: 'Sound, but no picture' },
  { value: 'blinking-light', label: 'A blinking light' }
]

const RECENT_OPTIONS: { value: RecentChange; label: string }[] = [
  { value: 'copied-files', label: 'I copied files onto the card' },
  { value: 'new-image', label: 'I put a new image on the card' },
  { value: 'nothing', label: 'Nothing that I know of' },
  { value: 'not-sure', label: "I'm not sure" }
]

const SURE: Record<Diagnosis['sureness'], string> = {
  sure: 'Sure: the card itself shows this.',
  likely: 'Likely, but not certain.',
  possible: 'Possible. The card alone does not settle it.'
}

const SCREEN_NAME: Record<'files' | 'backup' | 'logs', string> = {
  files: 'Hardware tab',
  backup: 'Backup tab',
  logs: 'Logs tab'
}

type Outcome = { diagnosis: Diagnosis } | { refused: string }

function Choices<T extends string>({
  legend,
  name,
  options,
  value,
  onChange
}: {
  legend: string
  name: string
  options: { value: T; label: string }[]
  value: T | null
  onChange: (value: T) => void
}) {
  return (
    <fieldset className="bs-choices">
      <legend>{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="bs-choice">
          <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  )
}

function Result({ outcome, openTool }: { outcome: Outcome; openTool?: (id: string) => void }) {
  if ('refused' in outcome) return <p className="bs-note" role="status">{outcome.refused}</p>
  const d = outcome.diagnosis
  return (
    <section className="bs-result" aria-live="polite" aria-label="Result">
      <h3>{d.headline}</h3>
      <p className="muted small">{SURE[d.sureness]}</p>
      {d.explanation.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      <h4>What to do</h4>
      <ol className="bs-steps">
        {d.steps.map((step, i) => (
          <li key={i}>
            {step.text}
            {step.screen && <span className="muted small"> ({SCREEN_NAME[step.screen]})</span>}
          </li>
        ))}
      </ol>
      <ul className="bs-warnings muted small">
        {d.warnings.map((warning, i) => (
          <li key={i}>{warning}</li>
        ))}
      </ul>
      {d.helpBundle && (
        <div className="bs-help">
          <p>Nothing above fits this card. A help bundle gathers the technical details for a report. Nothing is sent anywhere.</p>
          {openTool && (
            <p>
              <button type="button" onClick={() => openTool('help-bundle')}>
                Make a help bundle
              </button>
            </p>
          )}
        </div>
      )}
      <p className="muted small">Nothing on the card was changed.</p>
    </section>
  )
}

function BlackScreenScreen({ run, progress, openTool }: ToolScreenProps) {
  const [symptom, setSymptom] = useState<Symptom | null>(null)
  const [recent, setRecent] = useState<RecentChange | null>(null)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const formId = useId()

  const check = async (event: FormEvent) => {
    event.preventDefault()
    if (!symptom || !recent) {
      setProblem('Choose what you see and what changed, then check again.')
      return
    }
    setBusy(true)
    setProblem(null)
    const result = await run('check', { symptom, recent })
    setBusy(false)
    if (!result.ok) {
      setOutcome(null)
      setProblem(result.reason === 'busy' ? 'Something else is using the card. Wait for it to finish, then try again.' : "That didn't work. Try again, and check the card is still in.")
      return
    }
    setOutcome(result.value as Outcome)
  }

  return (
    <div className="bs">
      <form onSubmit={check} className="bs-form">
        <Choices legend="What do you see and hear?" name={`${formId}-symptom`} options={SYMPTOM_OPTIONS} value={symptom} onChange={setSymptom} />
        <Choices legend="What changed just before it stopped?" name={`${formId}-recent`} options={RECENT_OPTIONS} value={recent} onChange={setRecent} />
        <p>
          <button type="submit" disabled={busy}>
            {busy ? 'Checking…' : 'Check the card'}
          </button>
          {busy && progress && <span className="muted small"> {progress.done.toLocaleString()} of {progress.total.toLocaleString()}</span>}
        </p>
      </form>
      {problem && <p className="bs-note" role="alert">{problem}</p>}
      {outcome && <Result outcome={outcome} openTool={openTool} />}
      <p className="muted small">
        Some faults need a new battery, a new screen or a new card. Software can't fix those. Never format the card to try a fix.
      </p>
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'black-screen',
  title: 'Black screen helper',
  summary: 'Answer two questions, and it checks the card and says what is most likely wrong. It changes nothing.',
  group: 'Check and repair',
  Screen: BlackScreenScreen
}
