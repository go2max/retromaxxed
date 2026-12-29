import { useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'

/*
 * The card's one list of problems (#356), at the top of the Check-up page. The main process builds it from the checks
 * that exist; this part only shows it. Problems first, worst first. "Couldn't check" is a separate part and never
 * reads as fine. Names and paths never come here: only words, counts and the id of a tool to open.
 */

interface ProblemItem {
  id: string
  status: 'problem' | 'unknown'
  title: string
  sentence: string
  count: number | null
  what: string
  link: { toolId: string; label: string } | null
}

interface ListValue {
  status: string
  items?: ProblemItem[]
  ok?: string[]
  notes?: string[]
}

export function ProblemList({
  run,
  cancel,
  progress,
  openTool,
}: {
  run: (action: string, args?: unknown) => Promise<ToolResult>
  cancel: () => void
  progress: { done: number; total: number } | null
  openTool?: (id: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [value, setValue] = useState<ListValue | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const look = async () => {
    setBusy(true)
    setMessage(null)
    const outcome = await run('problems')
    setBusy(false)
    if (!outcome.ok) {
      setMessage(outcome.reason === 'cancelled' ? 'Stopped. Nothing was changed.' : "Couldn't make the list. Nothing was changed.")
      return
    }
    const v = outcome.value as ListValue
    if (v.status === 'stopped') {
      setMessage('Stopped. Nothing was changed.')
      return
    }
    if (v.status !== 'done') {
      setMessage('Put the card in again and try once more. Nothing was changed.')
      return
    }
    setValue(v)
  }

  if (busy) {
    const done = progress?.done ?? 0
    return (
      <section className="problem-list" aria-live="polite">
        <h3>Problems on this card</h3>
        <p>Looking at the card. This only reads. Files looked at so far: {done}.</p>
        <p>
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      </section>
    )
  }

  if (!value) {
    return (
      <section className="problem-list">
        <h3>Problems on this card</h3>
        <p className="muted small">One list, worst first. It only reads; nothing on the card is changed.</p>
        {message && <p role="alert">{message}</p>}
        <p>
          <button type="button" className="primary" onClick={look}>
            Look for problems
          </button>
        </p>
      </section>
    )
  }

  const problems = (value.items ?? []).filter((i) => i.status === 'problem')
  const unknown = (value.items ?? []).filter((i) => i.status === 'unknown')
  const nothing = problems.length === 0 && unknown.length === 0
  return (
    <section className="problem-list">
      <div className="problem-head">
        <h3>Problems on this card</h3>
        <button type="button" className="outline" onClick={look}>
          Look again
        </button>
      </div>
      {nothing ? (
        <p className="problem-none">Nothing found in what could be read.</p>
      ) : null}
      {problems.length > 0 && (
        <ol className="problem-items">
          {problems.map((item) => (
            <ProblemRow key={item.id} item={item} openTool={openTool} />
          ))}
        </ol>
      )}
      {unknown.length > 0 && (
        <>
          <h4 className="problem-unknown-head">Couldn't check (not known to be fine)</h4>
          <ul className="problem-items problem-unknown">
            {unknown.map((item, i) => (
              <ProblemRow key={`${item.id}-${i}`} item={item} openTool={openTool} />
            ))}
          </ul>
        </>
      )}
      {value.ok && value.ok.length > 0 && (
        <p className="muted small">Checked, nothing found: {value.ok.join(', ')}.</p>
      )}
      {(value.notes ?? []).map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
    </section>
  )
}

function ProblemRow({ item, openTool }: { item: ProblemItem; openTool?: (id: string) => void }) {
  return (
    <li className="problem-item">
      <div>
        <span className="row-name">{item.title}</span>
        {item.count !== null && <span className="muted small"> · {item.count.toLocaleString('en-US')}</span>}
      </div>
      <p className="problem-sentence">{item.sentence}</p>
      <p className="problem-what">{item.what}</p>
      {item.link && item.link.toolId && openTool && (
        <p>
          <button type="button" className="outline" onClick={() => openTool(item.link!.toolId)}>
            Open {item.link.label}
          </button>
        </p>
      )}
    </li>
  )
}
