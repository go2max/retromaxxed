import { useEffect, useState } from 'react'
import type { CheckablePartition, CheckAnswer, CheckResult } from '../../../../core/card-errors'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import './tool.css'

interface ListView {
  platform: string
  refusal: string | null
  unavailable: string | null
  partitions: CheckablePartition[]
}

const TONE: Record<CheckAnswer, 'good' | 'bad' | 'unknown'> = {
  'no-errors': 'good',
  'errors-found': 'bad',
  'could-not-check': 'unknown'
}

function size(bytes: number | null): string {
  if (!bytes) return 'size unknown'
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

function Screen({ run, cancel }: ToolScreenProps) {
  const [list, setList] = useState<ListView | null>(null)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<CheckResult | null>(null)
  const [details, setDetails] = useState(false)

  // Loads the list once. `run` changes on each render of the tab, so it is left out on purpose.
  useEffect(() => {
    let alive = true
    void run('list').then((outcome) => {
      if (!alive) return
      if (!outcome.ok) return setLoadProblem(problemText(outcome))
      const view = outcome.value as ListView
      setList(view)
      if (view.partitions.length === 1) setChoice(view.partitions[0]!.index)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const check = async () => {
    if (choice === null) return
    setBusy(true)
    setResult(null)
    setProblem(null)
    setDetails(false)
    const outcome = await run('check', { partition: choice })
    setBusy(false)
    if (outcome.ok) setResult(outcome.value as CheckResult)
    else setProblem(problemText(outcome))
  }

  if (loadProblem) return <p className="muted">{loadProblem}</p>
  if (!list) return <p className="muted">Looking at the card…</p>
  if (list.unavailable) return <p className="muted">{list.unavailable}</p>
  if (list.refusal) return <p className="callout">Could not check. {list.refusal}</p>
  if (list.partitions.length === 0) return <p className="muted">This card has no FAT32 or exFAT partitions to check.</p>

  return (
    <div className="section">
      <fieldset className="card-errors-choices">
        <legend className="muted small">Partition to check. This only reads it.</legend>
        {list.partitions.map((partition) => (
          <label key={partition.index}>
            <input
              type="radio"
              name="card-errors-partition"
              checked={choice === partition.index}
              disabled={busy}
              onChange={() => setChoice(partition.index)}
            />
            <span>
              {partition.label ?? 'No name'} · {partition.filesystem} · {size(partition.size)}
            </span>
          </label>
        ))}
      </fieldset>

      {list.platform === 'win32' && (
        <p className="muted small">If Windows offers to format a drive, click Cancel. Never click Format.</p>
      )}

      {busy ? (
        <div className="status">
          <span className="muted">Checking. This only reads the card.</span>
          <button type="button" className="link" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : (
        <div>
          <button type="button" onClick={() => void check()} disabled={choice === null}>
            Check for errors
          </button>
        </div>
      )}

      {problem && <p className="muted">{problem}</p>}

      {result && (
        <section className="card-errors-result" aria-live="polite">
          <p className="status">
            <span className="dot" data-tone={TONE[result.answer]} aria-hidden="true" />
            <span>{result.message}</span>
          </p>
          {result.command && (
            <pre className="card-errors-command">
              <code>{result.command}</code>
            </pre>
          )}
          <div>
            <button type="button" className="outline" onClick={() => setDetails((open) => !open)} aria-expanded={details}>
              {details ? 'Hide details' : 'Show details'}
            </button>
          </div>
          {details && (
            <>
              <pre className="card-errors-details">{result.output || 'The check printed nothing.'}</pre>
              {result.outputTruncated && <p className="muted small">Only the first 1 MB of output is shown.</p>}
            </>
          )}
        </section>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'card-errors',
  title: 'Check the card for errors',
  summary: 'Checks the FAT32 or exFAT partitions for file system errors. It only reads the card.',
  group: 'Check and repair',
  Screen
}
