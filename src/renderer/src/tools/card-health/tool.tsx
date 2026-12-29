import { useEffect, useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import { timeWords } from '../../../../core/job-time'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/** What the main process sends. Numbers and words only; no computer paths. */
interface Row {
  date: string
  kind: 'speed' | 'check' | 'capacity' | 'fill' | 'format' | 'month'
  summary: string
  reader: string | null
  writeMBps: number | null
  readMBps: number | null
  error: boolean
  clockBack: boolean
  count: number | null
  errors: number | null
  seconds: number | null
}
interface Card {
  slot: number
  label: string | null
  names: string[]
  middleWriteMBps: number | null
  warnings: { kind: 'error' | 'slow' | 'small'; text: string }[]
  /** One plain sentence about a real change in writing speed, or null. */
  changeNote: string | null
  rows: Row[]
}
interface Choice {
  slot: number
  label: string | null
  names: string[]
}
interface Question {
  name: string
  reason: 'name' | 'fit'
  suggestedSlot: number | null
  candidates: Choice[]
  summary: string
  date: string
}
interface View {
  state: 'none' | 'ok' | 'unreadable' | 'unknown'
  message: string | null
  cards: Card[]
  question: Question | null
  heldWarnings: { kind: 'error' | 'slow' | 'small'; text: string }[]
  setAside: string[]
  /** A format left this card's history under an old fingerprint. Null when there is nothing to ask. */
  carry: { oldKey: string; date: string } | null
}

const KIND_WORD: Record<Row['kind'], string> = {
  speed: 'Speed test',
  check: 'File check',
  capacity: 'Real-size test',
  fill: 'Filled from a folder',
  format: 'Made ready for games',
  month: 'Earlier results'
}


const NAME_LIMIT = 60

/** Points of the write-speed line: order over value. The table beside it carries the same numbers. */
function Chart({ rows, label }: { rows: Row[]; label: string }) {
  const points = rows.map((row, index) => ({ index, row })).filter((p) => p.row.writeMBps !== null)
  if (points.length === 0) return <p className="muted">No write speeds yet. The line appears after a speed test.</p>
  const width = 600
  const height = 180
  const pad = 28
  const top = Math.max(...points.map((p) => p.row.writeMBps as number), 1) * 1.1
  const x = (i: number) => (points.length === 1 ? width / 2 : pad + (i * (width - pad * 2)) / (points.length - 1))
  const y = (v: number) => height - pad - (v / top) * (height - pad * 2)
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.row.writeMBps as number).toFixed(1)}`).join(' ')
  return (
    <figure className="health-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Write speed over time for ${label}. The numbers are in the table below.`}>
        <line x1={pad} x2={width - pad} y1={height - pad} y2={height - pad} className="health-axis" />
        <line x1={pad} x2={pad} y1={pad} y2={height - pad} className="health-axis" />
        <text x={pad - 6} y={pad + 4} className="health-tick" textAnchor="end">
          {Math.round(top / 1.1)}
        </text>
        <text x={pad - 6} y={height - pad} className="health-tick" textAnchor="end">
          0
        </text>
        {points.length > 1 && <polyline points={line} className="health-line" fill="none" />}
        {points.map((p, i) => (
          <circle key={p.index} cx={x(i)} cy={y(p.row.writeMBps as number)} r={3.5} className={p.row.error ? 'health-dot error' : 'health-dot'}>
            <title>{`${p.row.date}: ${(p.row.writeMBps as number).toFixed(1)} MB per second`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="muted">Write speed, MB per second, oldest to newest.</figcaption>
    </figure>
  )
}

/** Newest first. Every number is written out as text here, so the chart above is never the only copy. */
function HistoryTable({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return <p className="muted">No results kept for this card yet.</p>
  const newest = [...rows].reverse()
  // One reader name for the whole list, shown once above. A row shows its own reader only when it differs.
  const readers = new Set(rows.map((r) => r.reader ?? ''))
  const shared = readers.size === 1 ? (rows[0]!.reader ?? null) : null
  return (
    <div className="health-table-wrap">
      {shared !== null && <p className="muted health-reader">Reader: {shared}</p>}
      <table className="health-table">
        <caption className="sr-only">Results, newest first</caption>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">What</th>
            <th scope="col">Speed, MB per second (write, read)</th>
            <th scope="col">Time taken</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {newest.map((row, i) => (
            <tr key={`${row.date}-${i}`} className={row.error ? 'health-bad' : undefined}>
              <td>
                {row.date}
                {row.clockBack && <span className="muted"> (clock went back)</span>}
              </td>
              <td>
                {KIND_WORD[row.kind]}
                {row.reader && shared === null && <span className="muted"> · {row.reader}</span>}
              </td>
              <td className="num">
                {row.writeMBps === null && row.readMBps === null ? '—' : `${row.writeMBps === null ? '—' : row.writeMBps.toFixed(1)}, ${row.readMBps === null ? '—' : row.readMBps.toFixed(1)}`}
              </td>
              <td className="num">{timeWords(row.seconds)}</td>
              <td>{row.summary}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CardBlock({ card, run, busy, onChanged }: { card: Card; run: ToolScreenProps['run']; busy: boolean; onChanged: (view: View) => void }) {
  const [label, setLabel] = useState(card.label ?? '')
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const title = card.label ?? `Card ${card.slot}`
  // Both mean "copy your saves off now", so both get the Backup button.
  const errors = card.warnings.filter((w) => w.kind !== 'slow')
  const slow = card.warnings.filter((w) => w.kind === 'slow')

  const split = async () => {
    const result = await run('split', { slot: card.slot, confirm: true })
    setNote(resultNote(result))
    if (result.ok) onChanged((result.value as { view: View }).view)
  }
  const save = async () => {
    const result = await run('rename', { slot: card.slot, label: label.trim() })
    setNote(resultNote(result))
    if (result.ok) onChanged((result.value as { view: View }).view)
  }
  const remove = async () => {
    const result = await run('remove', { slot: card.slot, confirm: true })
    if (result.ok) onChanged((result.value as { view: View }).view)
    else setNote(resultNote(result))
    setConfirming(false)
  }

  return (
    <section className="health-card" aria-labelledby={`health-${card.slot}`}>
      <h3 id={`health-${card.slot}`}>{title}</h3>
      <p className="muted">
        Seen as: {card.names.join(', ')}
        {card.middleWriteMBps !== null && ` · Usual write speed: ${card.middleWriteMBps.toFixed(1)} MB per second`}
      </p>

      {errors.map((w) => (
        <div key={w.text} className="health-warn" role="alert">
          <p>{w.text}</p>
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('studio:open-tab', { detail: 'backup' }))}>
            Go to Backup
          </button>
        </div>
      ))}
      {slow.map((w) => (
        <p key={w.text} className="health-slow" role="status">
          {w.text}
        </p>
      ))}

      <p className="muted">Results named {card.names.join(', ')} are saved to {title}.</p>
      {card.changeNote && <p className="health-change" role="note">{card.changeNote}</p>}
      <Chart rows={card.rows} label={title} />
      <HistoryTable rows={card.rows} />

      <div className="health-actions">
        <label className="health-name">
          <span>Name this card</span>
          <input value={label} maxLength={NAME_LIMIT} onChange={(e) => setLabel(e.target.value)} disabled={busy} />
        </label>
        <button type="button" onClick={save} disabled={busy}>
          Save name
        </button>
      </div>

      <div className="health-actions">
        <button type="button" onClick={() => void split()} disabled={busy}>
          This is a different card
        </button>
        <span className="muted">Moves this card's latest result to a new card. Later results with this name go there.</span>
      </div>

      <div className="health-actions">
        <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('studio:open-tab', { detail: 'backup' }))}>
          Back up this card
        </button>
        <span className="muted">Copying to a new card is not in this version yet.</span>
      </div>

      <div className="health-actions">
        {!confirming ? (
          <button type="button" onClick={() => setConfirming(true)} disabled={busy}>
            Delete this card's history
          </button>
        ) : (
          <>
            <p>Delete the history for {title}? Only its record on this computer is removed. The card is not touched.</p>
            <button type="button" onClick={remove} disabled={busy}>
              Yes, delete it
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              Keep it
            </button>
          </>
        )}
      </div>
      {note && <p className="muted" role="status">{note}</p>}
    </section>
  )
}

function resultNote(result: ToolResult): string {
  if (!result.ok) return 'That did not work. Try again.'
  const value = result.value as { status?: string; message?: string }
  return value.message ?? (value.status === 'done' ? 'Done.' : 'Nothing changed.')
}

function QuestionBox({ question, run, busy, onChanged }: { question: Question; run: ToolScreenProps['run']; busy: boolean; onChanged: (view: View) => void }) {
  const answer = async (choice: { slot: number } | 'new') => {
    const result = await run('answer', { choice: choice === 'new' ? 'new' : choice.slot })
    if (result.ok) onChanged((result.value as { view: View }).view)
  }
  const why =
    question.reason === 'fit'
      ? `This result (${question.summary}) is far from this card's usual speed.`
      : 'This card has not been seen under this name before.'
  return (
    <section className="health-question" role="group" aria-labelledby="health-question-title">
      <h2 id="health-question-title">Is this the card you called "{question.name}"?</h2>
      <p>{why} The card has the same size and layout as the cards below. The result is kept until you answer.</p>
      <div className="health-actions">
        {question.candidates.map((c) => (
          <button key={c.slot} type="button" onClick={() => answer({ slot: c.slot })} disabled={busy}>
            {c.slot === question.suggestedSlot ? 'Yes, the same card: ' : 'Yes, the card called: '}
            {c.label ?? `Card ${c.slot}`} ({c.names.join(', ')})
          </button>
        ))}
        <button type="button" onClick={() => answer('new')} disabled={busy}>
          No, it is a different card
        </button>
      </div>
    </section>
  )
}

/** Asked once, on the card's page, after a format changed the card's fingerprint. Only a yes moves the history. */
function CarryAsk({ carry, run, busy, onChanged }: { carry: { oldKey: string; date: string }; run: ToolScreenProps['run']; busy: boolean; onChanged: (view: View) => void }) {
  const [note, setNote] = useState<string | null>(null)
  const answer = async (action: 'carryYes' | 'carryNo') => {
    const result = await run(action, { oldKey: carry.oldKey, confirm: true })
    setNote(resultNote(result))
    if (result.ok) onChanged((result.value as { view: View }).view)
  }
  return (
    <section className="health-question" aria-label="Is this the same card?">
      <p>
        This card was made ready for games on {carry.date}. Is it the same card with a new life? If yes, its earlier results go on here. If no, it starts a new history.
      </p>
      <div className="health-actions">
        <button type="button" onClick={() => void answer('carryYes')} disabled={busy}>
          Yes, the same card
        </button>
        <button type="button" onClick={() => void answer('carryNo')} disabled={busy}>
          No, it is a different card
        </button>
      </div>
      {note && <p className="muted" role="status">{note}</p>}
    </section>
  )
}

function HealthScreen({ run }: ToolScreenProps) {
  const [view, setView] = useState<View | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const load = async () => {
    setBusy(true)
    const result = await run('status')
    setBusy(false)
    if (!result.ok) {
      setProblem('The history could not be opened. Try again.')
      return
    }
    setProblem(null)
    setView(result.value as View)
  }

  useEffect(() => {
    void load()
    // Load once when the screen opens; the card's own actions refresh it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!view && problem) return <p className="health-problem" role="alert">{problem}</p>
  if (!view) return <p className="muted">Reading the history…</p>
  const changed = (next: View) => setView(next)

  return (
    <div className="health-screen">
      {view.state === 'unreadable' && (
        <p className="health-problem" role="alert">
          {view.message}
        </p>
      )}
      {view.state === 'unknown' && <p className="muted">{view.message}</p>}
      {view.message && view.state !== 'unreadable' && <p className="muted">{view.message}</p>}

      {view.heldWarnings.map((w) => (
        <div key={w.text} className="health-warn" role="alert">
          <p>{w.text}</p>
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('studio:open-tab', { detail: 'backup' }))}>
            Go to Backup
          </button>
        </div>
      ))}

      {view.question && (
        <QuestionBox question={view.question} run={run} busy={busy} onChanged={changed} />
      )}

      {view.carry && <CarryAsk carry={view.carry} run={run} busy={busy} onChanged={changed} />}

      {view.state === 'none' && !view.question && (
        <p className="muted">
          No results are kept for this card yet. Run the speed test, the file check or the real-size test. Each finished test adds a line here.
        </p>
      )}

      {view.cards.map((card) => (
        <CardBlock key={card.slot} card={card} run={run} busy={busy} onChanged={changed} />
      ))}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'card-health',
  title: 'Card health history',
  summary: 'See how this card has done in the speed, file and size tests over time, and get a warning when it looks worse.',
  group: 'Check and repair',
  Screen: HealthScreen
}
