import { useEffect, useRef } from 'react'
import type { ChangeRecord, UndoOutcome } from '../../core/types'
import { fileCount, formatSize } from './format'
import type { ChangesView } from './useChanges'
import { RepairsSection } from './handheld/RepairsSection'
import type { RepairsState } from './handheld/useRepairs'

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const SHOWN_LEFT = 10

const UNDO_FAILURES: Record<Extract<UndoOutcome, { status: 'failed' }>['reason'], string> = {
  'changed-since-preview': 'Something on the card changed, so nothing was put back.',
  'read-only': 'This card is write-protected, so nothing was put back. Check for a small lock switch on the card adapter.',
  'card-removed': 'The card was unplugged. Plug it back in, then try again.',
  'no-room': 'The card doesn\'t have enough free room, so nothing was put back. Free some space and try again.',
  other: 'Something went wrong. Nothing was put back.'
}

function UndoResult({ result }: { result: { changeId: string; outcome: UndoOutcome } }) {
  const { outcome } = result
  switch (outcome.status) {
    case 'done':
      return <p className="result">{fileCount(outcome.files)} put back.</p>
    case 'partial':
      return (
        <div className="callout result">
          <p>
            {fileCount(outcome.files)} {outcome.files === 1 ? 'was' : 'were'} put back. {outcome.left.length.toLocaleString()} couldn't
            be:
          </p>
          <ul className="missed">
            {outcome.left.slice(0, SHOWN_LEFT).map((item) => (
              <li key={item.path}>
                <code>{item.path}</code>
                <span className="muted block">{item.reason}</span>
              </li>
            ))}
          </ul>
          {outcome.left.length > SHOWN_LEFT && (
            <p className="muted">and {(outcome.left.length - SHOWN_LEFT).toLocaleString()} more</p>
          )}
        </div>
      )
    case 'failed':
      return <p className="result">{UNDO_FAILURES[outcome.reason]}</p>
  }
}

function Row({ change, changes }: { change: ChangeRecord; changes: ChangesView }) {
  const undoButton = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)
  const confirm = changes.confirming === change.id
  const running = changes.undoing === change.id
  const locked = changes.applying || changes.undoing !== null
  const canUndo = change.state === 'done' || change.state === 'interrupted'

  // Once the question closes, focus goes back to the button that asked it.
  useEffect(() => {
    if (wasConfirming.current && !confirm) undoButton.current?.focus()
    wasConfirming.current = confirm
  }, [confirm])

  // A link from another tab asks for this row.
  const { focusChangeId, setFocusChangeId } = changes
  useEffect(() => {
    if (focusChangeId !== change.id) return
    undoButton.current?.focus()
    setFocusChangeId(null)
  }, [focusChangeId, setFocusChangeId, change.id])

  return (
    <li>
      <div>
        <span className="row-name">{change.title}</span>
        <span className="muted small block">
          {WHEN.format(new Date(change.created))} · {fileCount(change.files)} · {formatSize(change.bytes)}
        </span>
        {confirm && (
          <div
            className="confirm"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                changes.setConfirming(null)
              }
            }}
          >
            <p>{change.removes ? `Remove ${fileCount(change.files)}?` : `Put ${fileCount(change.files)} back?`}</p>
            <div className="inline-actions">
              <button type="button" className="primary" autoFocus disabled={locked} onClick={() => changes.undo(change.id)}>
                {change.removes ? 'Remove' : 'Put back'}
              </button>
              <button type="button" className="outline" onClick={() => changes.setConfirming(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {running && (
          <div className="backup-progress">
            {changes.undoProgress ? (
              <progress max={change.files || 1} value={changes.undoProgress.done} aria-label="Putting files back" />
            ) : (
              <progress aria-label="Putting files back" />
            )}
            <p className="muted small">
              {changes.undoProgress
                ? `Putting back ${changes.undoProgress.done.toLocaleString()} of ${changes.undoProgress.total.toLocaleString()} ${changes.undoProgress.total === 1 ? 'file' : 'files'}…`
                : 'Starting…'}
            </p>
          </div>
        )}
      </div>
      <div className="row-side">
        {change.state === 'undone' && <span className="muted figure">Undone</span>}
        {change.state === 'interrupted' && <span className="warn-text figure">Interrupted</span>}
        {canUndo && !confirm && !running && (
          <button
            ref={undoButton}
            type="button"
            className="outline"
            disabled={locked}
            aria-label={`Undo ${change.title}`}
            onClick={() => changes.setConfirming(change.id)}
          >
            Undo
          </button>
        )}
      </div>
    </li>
  )
}

export function HistoryTab({ changes, repairs }: { changes: ChangesView; repairs: RepairsState }) {
  const { ensureHistory, history, undoResult } = changes
  useEffect(() => {
    ensureHistory()
  }, [ensureHistory])

  return (
    <>
      <p>Changes this app made to this card. The list is stored on the card.</p>

      {undoResult && (
        <section className="section" aria-label="Result">
          <UndoResult result={undoResult} />
        </section>
      )}

      <section className="section">
        {!history || history.status === 'loading' ? (
          <p className="muted">Looking for changes…</p>
        ) : history.status === 'error' ? (
          <p className="muted">Couldn't list the changes on this card. Your card wasn't changed.</p>
        ) : history.value.length === 0 ? (
          <p className="muted">No changes yet.</p>
        ) : (
          <ul className="rows history">
            {history.value.map((change) => (
              <Row key={change.id} change={change} changes={changes} />
            ))}
          </ul>
        )}
      </section>

      <RepairsSection view={repairs} />
    </>
  )
}
