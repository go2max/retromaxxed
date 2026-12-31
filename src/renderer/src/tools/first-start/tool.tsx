import { useEffect, useState } from 'react'
import type { FirstStartDetection, FirstStartPlan, FirstStartSource } from '../../../../core/first-start'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import './tool.css'

interface Choice {
  id: string
  name: string
}

interface Loaded {
  detection: FirstStartDetection
  choices: Choice[]
  plans: FirstStartPlan[]
  kept: 'ok' | 'no-key'
  saved: { state: { system: string; ticks: string[] } | null; damaged: boolean }
}

const sourceText = (sources: FirstStartSource[]): string =>
  sources.length === 0 ? 'Not given' : sources.map((s) => `${s.title}, checked ${s.checked}`).join('; ')

/** The checklist for one system, with ticks kept in this window only. */
function Plan({ plan, ticks, toggle }: { plan: FirstStartPlan; ticks: Record<string, boolean>; toggle: (key: string) => void }) {
  const tickKey = (key: string) => `${plan.id}/${key}`
  const done = plan.steps.filter((s) => ticks[tickKey(s.key)]).length
  return (
    <div className="first-start-sheet">
      <h3>{plan.general ? 'General steps' : `Steps for ${plan.name}`}</h3>
      {plan.general ? (
        <p className="muted small">These are general steps. They are not from any project's guide. Check your system's guide when it says something different.</p>
      ) : (
        <p className="muted small">Each step says where it comes from. Where this system's guide does not say, the general advice is shown, marked as not known.</p>
      )}
      <p className="muted small" aria-live="polite">
        {done} of {plan.steps.length} ticked
      </p>
      <ol className="fs-steps">
        {plan.steps.map((step) => (
          <li key={step.key}>
            <label className="fs-tick">
              <input type="checkbox" checked={!!ticks[tickKey(step.key)]} onChange={() => toggle(tickKey(step.key))} />
              <span className="fs-title">{step.title}</span>
            </label>
            <p className="fs-text">{step.text}</p>
            <p className="muted small">Source: {sourceText(step.sources)}</p>
          </li>
        ))}
      </ol>

      <h3>It didn't work</h3>
      {plan.troubles.map((trouble) => (
        <section key={trouble.key} className="fs-trouble">
          <h4>{trouble.title}</h4>
          <p>{trouble.text}</p>
          {trouble.links.map((link) => (
            <p key={link.url} className="muted small">
              {link.title}: <span className="break">{link.url}</span>
            </p>
          ))}
          {trouble.notes.map((note) => (
            <p key={note.text}>
              {note.text} <span className="muted small">({sourceText(note.sources)})</span>
            </p>
          ))}
        </section>
      ))}

      {plan.notes.length > 0 && (
        <>
          <h3>Notes</h3>
          {plan.notes.map((note) => (
            <p key={note.text}>
              {note.text} <span className="muted small">({sourceText(note.sources)})</span>
            </p>
          ))}
        </>
      )}

      <h3>Sources</h3>
      <ul className="fs-sources muted small">
        {plan.sources.map((src) => (
          <li key={src.id}>
            {src.title}, checked {src.checked}
            {src.url && (
              <>
                : <span className="break">{src.url}</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function FirstStartScreen({ run }: ToolScreenProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [choice, setChoice] = useState<string | null>(null)
  const [ticks, setTicks] = useState<Record<string, boolean>>({})
  const [message, setMessage] = useState<string | null>(null)
  const [keptNote, setKeptNote] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void run('load').then((result) => {
      if (cancelled) return
      if (!result.ok) {
        setError(problemText(result))
        return
      }
      const value = result.value as Loaded
      setLoaded(value)
      // The person's own earlier choice for this card wins over the suggestion.
      const earlier = value.saved.state
      setChoice(earlier?.system ?? value.detection.suggested)
      setTicks(Object.fromEntries((earlier?.ticks ?? []).map((t) => [t, true])))
      if (value.saved.damaged) setKeptNote('The saved ticks for this card could not be read. The old file was kept aside on this computer, and the list starts empty.')
      else if (value.kept === 'no-key') setKeptNote("This card can't be told apart from others on this computer, so its ticks are kept for this window only.")
    })
    return () => {
      cancelled = true
    }
    // Loads once when the screen opens. `run` is new on every render of the Tools tab, so it is left out.
  }, [])

  const plan = loaded && choice ? loaded.plans.find((p) => p.id === choice) ?? null : null

  // Keeps the chosen system and the ticks on this computer, for this card. The window sends names only.
  const keep = async (system: string | null, next: Record<string, boolean>) => {
    if (system === null) return
    const names = Object.keys(next).filter((k) => next[k])
    const result = await run('setState', { system, ticks: names })
    if (!result.ok) setMessage(problemText(result))
  }
  const toggle = (key: string) => {
    const next = { ...ticks, [key]: !ticks[key] }
    setTicks(next)
    void keep(choice, next)
  }
  const pickSystem = (id: string) => {
    setChoice(id)
    void keep(id, ticks)
  }
  const startOver = async () => {
    const result = await run('startOver')
    if (!result.ok) {
      setMessage(problemText(result))
      return
    }
    setTicks({})
    setChoice(loaded?.detection.suggested ?? null)
    setKeptNote(null)
    setMessage('Started over. Nothing is ticked.')
  }

  const save = async (format: 'text' | 'page') => {
    if (!choice) return
    setMessage(null)
    const result = await run('save', { id: choice, format })
    if (!result.ok) {
      setMessage(problemText(result))
      return
    }
    const saved = typeof result.value === 'object' && result.value !== null && (result.value as { saved?: unknown }).saved === true
    setMessage(saved ? 'Saved.' : 'Not saved.')
  }

  if (error) return <p role="alert">{error}</p>
  if (!loaded) return <p className="muted">Looking at the card…</p>

  return (
    <>
      <section className="fs-choose">
        <p className="muted small">{loaded.detection.evidence.join(' ')}</p>
        <fieldset>
          <legend>Which system is on the card?</legend>
          {loaded.choices.map((c) => (
            <label key={c.id} className="fs-radio">
              <input
                type="radio"
                name="first-start-system"
                value={c.id}
                checked={choice === c.id}
                onChange={() => pickSystem(c.id)}
              />{' '}
              {c.id === 'general' ? 'Not listed: general steps' : c.name}
            </label>
          ))}
        </fieldset>
        {!choice && <p>Choose a system above to see its steps.</p>}
        {keptNote && <p role="status" className="muted small">{keptNote}</p>}
        <p>
          <button type="button" className="outline" onClick={() => void startOver()}>
            Start over
          </button>
        </p>
      </section>

      {plan && (
        <>
          <p className="no-print fs-actions">
            <button type="button" className="outline" onClick={() => void save('text')}>
              Save as text
            </button>{' '}
            <button type="button" className="outline" onClick={() => void save('page')}>
              Save as a page
            </button>{' '}
            <button type="button" className="outline" onClick={() => window.print()}>
              Print
            </button>
          </p>
          {message && (
            <p role="status" className="muted small no-print">
              {message}
            </p>
          )}
          <Plan plan={plan} ticks={ticks} toggle={toggle} />
        </>
      )}
    </>
  )
}

export const tool: ToolScreen = {
  id: 'first-start',
  title: 'First start checklist',
  summary: 'What to do, and what to expect, the first time a freshly flashed card starts.',
  group: 'Handheld',
  Screen: FirstStartScreen
}
