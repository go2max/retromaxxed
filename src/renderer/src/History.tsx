import { NOT_THIS_CARD } from '../../core/card-messages'
import { useEffect, useRef, useState } from 'react'
import type { ChangeRecord, FreeOutcome, FreePreview, FreePreviewOutcome, UndoOutcome } from '../../core/types'
import { fileCount, formatSize } from './format'
import type { ChangesView } from './useChanges'
import { RepairsSection } from './handheld/RepairsSection'
import type { RepairsState } from './handheld/useRepairs'

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const SHOWN_LEFT = 10

const UNDO_FAILURES: Record<Extract<UndoOutcome, { status: 'failed' }>['reason'], string> = {
  'changed-since-preview': 'Something on the card changed, so nothing was put back.',
  'other-card': NOT_THIS_CARD,
  'card-file-list': 'Nothing was written. This card\'s file list is damaged. Back up this card first.',
  'read-only': 'This card is write-protected, so nothing was put back. Check for a small lock switch on the card adapter.',
  'card-removed': 'The card was unplugged. Plug it back in, then try again.',
  'no-room': 'The card doesn\'t have enough free room, so nothing was put back. Free some space and try again.',
  freed: 'These files were deleted to free space, so they can\'t be put back.',
  freeing: 'Freeing this space stopped part way, so it can\'t be put back. Finish freeing it first.',
  'not-confirmed': 'Nothing was put back.',
  'not-freeable': 'Nothing was put back.',
  other: 'Something went wrong. Nothing was put back.'
}

const FREE_FAILURES: Record<Extract<FreePreviewOutcome, { status: 'failed' }>['reason'], string> = {
  'changed-since-preview': 'Something on the card changed. Nothing was deleted. Look again.',
  'other-card': NOT_THIS_CARD,
  'card-file-list': 'Nothing was written. This card\'s file list is damaged. Back up this card first.',
  'read-only': 'This card is write-protected, so nothing was deleted.',
  'card-removed': 'The card was unplugged. Plug it back in, then try again. Nothing was deleted.',
  'no-room': 'Nothing was deleted.',
  'not-confirmed': 'Type DELETE to confirm. Nothing was deleted.',
  'not-freeable': 'This change can\'t be freed. Nothing was deleted.',
  freed: 'The space for this change was already freed.',
  freeing: 'Freeing this change stopped part way. Nothing more was deleted yet.',
  other: 'Something went wrong. Nothing was deleted.'
}

const SHOWN_FREE = 10

function FreeResult({ result }: { result: { changeId: string; outcome: FreeOutcome } }) {
  const { outcome } = result
  switch (outcome.status) {
    case 'done':
      return (
        <div className="callout result">
          <p>
            {fileCount(outcome.removed.length)} removed, {formatSize(outcome.bytes)} freed.
            {outcome.kept.length > 0 && ` ${outcome.kept.length.toLocaleString()} stayed.`}
          </p>
          <KeptList kept={outcome.kept} />
        </div>
      )
    case 'interrupted':
      return (
        <div className="callout result">
          <p className="warn-text">
            Freeing stopped part way. {fileCount(outcome.removed.length)} removed. The rest is not gone yet: open this change
            and finish freeing it.
          </p>
          <KeptList kept={outcome.kept} />
        </div>
      )
    case 'failed':
      return <p className="result">{FREE_FAILURES[outcome.reason as keyof typeof FREE_FAILURES] ?? FREE_FAILURES.other}</p>
  }
}

function KeptList({ kept }: { kept: { path: string; reason: string }[] }) {
  if (kept.length === 0) return null
  return (
    <>
      <p className="muted">These stayed on the card:</p>
      <ul className="missed">
        {kept.slice(0, SHOWN_FREE).map((item) => (
          <li key={item.path}>
            <code>{item.path}</code>
            <span className="muted block">{item.reason}</span>
          </li>
        ))}
      </ul>
      {kept.length > SHOWN_FREE && <p className="muted">and {(kept.length - SHOWN_FREE).toLocaleString()} more</p>}
    </>
  )
}

/** The free-space question for one change: what goes, what stays, and a typed DELETE before anything is removed. */
function FreePanel({ changeId, changes, onClose }: { changeId: string; changes: ChangesView; onClose: () => void }) {
  const [loaded, setLoaded] = useState<FreePreviewOutcome | null>(null)
  const [typed, setTyped] = useState('')
  const [copiesOk, setCopiesOk] = useState(false)
  const busy = changes.freeing !== null || changes.applying || changes.undoing !== null

  useEffect(() => {
    let alive = true
    void changes.previewFree(changeId).then((outcome) => {
      if (alive) setLoaded(outcome)
    })
    return () => {
      alive = false
    }
    // Load once for this row; the hook's preview function is stable for this drive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeId])

  if (loaded === null) return <p className="muted">Looking at what would be removed…</p>
  if (loaded.status === 'failed') {
    return (
      <div className="confirm">
        <p>{FREE_FAILURES[loaded.reason as keyof typeof FREE_FAILURES] ?? FREE_FAILURES.other}</p>
        <button type="button" className="outline" onClick={onClose}>
          Close
        </button>
      </div>
    )
  }
  const preview: FreePreview = loaded.preview
  return (
    <div
      className="confirm"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <p>
        Free {formatSize(preview.bytes)} by deleting {fileCount(preview.files.length)} from this change.
      </p>
      <p className="warn-text">Undo won't be possible for this change afterwards.</p>
      {preview.resuming && <p className="muted">An earlier try stopped part way. Finishing it removes the rest.</p>}
      {preview.files.length > 0 && (
        <>
          <p className="muted small">To delete:</p>
          <ul className="missed">
            {preview.files.slice(0, SHOWN_FREE).map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>
                <span className="muted block">{formatSize(file.bytes)}</span>
              </li>
            ))}
          </ul>
          {preview.files.length > SHOWN_FREE && (
            <p className="muted">and {(preview.files.length - SHOWN_FREE).toLocaleString()} more</p>
          )}
        </>
      )}
      <KeptList kept={preview.kept} />
      {preview.onlyCopies.length > 0 && (
        <div className="block">
          <p>This is the only copy on the card of:</p>
          <ul className="missed">
            {preview.onlyCopies.slice(0, SHOWN_FREE).map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>
                <span className="muted block">{formatSize(file.bytes)}</span>
              </li>
            ))}
          </ul>
          {preview.onlyCopies.length > SHOWN_FREE && (
            <p className="muted">and {(preview.onlyCopies.length - SHOWN_FREE).toLocaleString()} more</p>
          )}
          <label className="block">
            <input type="checkbox" checked={copiesOk} onChange={(event) => setCopiesOk(event.target.checked)} /> Delete these too
          </label>
          <p className="muted small">Left unticked, they stay on the card and are named.</p>
        </div>
      )}
      <label className="block">
        Type DELETE to confirm{' '}
        <input
          type="text"
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
          aria-describedby={`free-hint-${changeId}`}
        />
      </label>
      <p className="muted small" id={`free-hint-${changeId}`}>
        Only the files listed above are deleted. Nothing else on the card changes.
      </p>
      <div className="inline-actions">
        <button
          type="button"
          className="primary"
          disabled={busy || typed !== 'DELETE' || (preview.files.length === 0 && !(copiesOk && preview.onlyCopies.length > 0))}
          onClick={() => {
            void changes.free(changeId, copiesOk && preview.onlyCopies.length > 0 ? { word: 'DELETE', confirmed: preview.onlyCopies.map((f) => f.path) } : 'DELETE')
            onClose()
          }}
        >
          Free space
        </button>
        <button type="button" className="outline" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function UndoResult({ result, onAnyway }: { result: { changeId: string; outcome: UndoOutcome }; onAnyway: (key: string) => void }) {
  const { outcome } = result
  switch (outcome.status) {
    case 'done':
      return <p className="result">{fileCount(outcome.files)} put back.</p>
    case 'partial':
      return (
        <div className="callout result">
          {outcome.files === 0 ? (
            <p>Nothing was put back. These couldn't be undone yet:</p>
          ) : (
            <p>
              {fileCount(outcome.files)} {outcome.files === 1 ? 'was' : 'were'} put back. {outcome.left.length.toLocaleString()} couldn't
              be:
            </p>
          )}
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
          {outcome.blockedByDamaged === true && (
            <>
              <p className="muted small">
                Not checked: the changes made after this one, because a damaged record can't be read. Put back anyway checks that each file of
                this change is exactly as it was left, and puts it back. Nothing else is checked.
              </p>
              <div className="inline-actions">
                <button type="button" className="outline" onClick={() => onAnyway(result.changeId)}>
                  Put back anyway
                </button>
              </div>
            </>
          )}
        </div>
      )
    case 'failed':
      return <p className="result">{UNDO_FAILURES[outcome.reason]}</p>
  }
}

/** A History entry: one change, or one whole group (its parts are shown folded inside, with one Undo). */
type HistoryEntry =
  | { kind: 'single'; change: ChangeRecord }
  | { kind: 'group'; id: string; title: string; created: string; parts: ChangeRecord[] }

function historyEntries(list: ChangeRecord[]): HistoryEntry[] {
  const out: HistoryEntry[] = []
  const groups = new Map<string, Extract<HistoryEntry, { kind: 'group' }>>()
  for (const change of list) {
    if (!change.group) {
      out.push({ kind: 'single', change })
      continue
    }
    let entry = groups.get(change.group.id)
    if (!entry) {
      entry = { kind: 'group', id: change.group.id, title: change.group.title, created: change.created, parts: [] }
      groups.set(change.group.id, entry)
      out.push(entry)
    }
    entry.parts.push(change)
  }
  // The parts read in the order they were made.
  for (const entry of groups.values()) entry.parts.sort((a, b) => a.group!.index - b.group!.index)
  return out
}

function GroupRow({ group, changes }: { group: Extract<HistoryEntry, { kind: 'group' }>; changes: ChangesView }) {
  const [asking, setAsking] = useState(false)
  const key = `group:${group.id}`
  const running = changes.undoing === key
  const locked = changes.applying || changes.undoing !== null || changes.freeing !== null
  const files = group.parts.reduce((n, p) => n + p.files, 0)
  const bytes = group.parts.reduce((n, p) => n + p.bytes, 0)
  const state = group.parts.some((p) => p.state === 'interrupted')
    ? 'interrupted'
    : group.parts.every((p) => p.state === 'undone')
      ? 'undone'
      : 'done'
  return (
    <li>
      <div>
        <span className="row-name">{group.title}</span>
        <span className="muted small block">
          {WHEN.format(new Date(group.created))} · {fileCount(files)} · {formatSize(bytes)}
        </span>
        {asking && (
          <div
            className="confirm"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                setAsking(false)
              }
            }}
          >
            <p>{`Put ${fileCount(files)} back?`}</p>
            <div className="inline-actions">
              <button type="button" className="outline" autoFocus onClick={() => setAsking(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={locked}
                onClick={() => {
                  setAsking(false)
                  changes.undoGroup(group.id, group.title)
                }}
              >
                Put back
              </button>
            </div>
          </div>
        )}
        {running && (
          <div className="backup-progress">
            {changes.undoProgress ? (
              <progress max={group.parts.length} value={changes.undoProgress.done} aria-label="Putting files back" />
            ) : (
              <progress aria-label="Putting files back" />
            )}
            <p className="muted small">{changes.undoProgress ? 'Putting back the parts…' : 'Starting…'}</p>
          </div>
        )}
        <details className="group-parts">
          <summary>{`${group.parts.length} parts`}</summary>
          <ul className="rows history">
            {group.parts.map((part) => (
              <Row key={part.id} change={part} changes={changes} folded />
            ))}
          </ul>
        </details>
      </div>
      <div className="row-side">
        {state === 'undone' && <span className="muted figure">Undone</span>}
        {state === 'interrupted' && <span className="warn-text figure">Interrupted</span>}
        {state !== 'undone' && !asking && !running && (
          <button
            type="button"
            className="outline"
            disabled={locked}
            aria-label={`Undo ${group.title}`}
            onClick={() => setAsking(true)}
          >
            Undo
          </button>
        )}
      </div>
    </li>
  )
}

function Row({ change, changes, folded = false }: { change: ChangeRecord; changes: ChangesView; folded?: boolean }) {
  const undoButton = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)
  const confirm = changes.confirming === change.id
  const running = changes.undoing === change.id
  const locked = changes.applying || changes.undoing !== null || changes.freeing !== null
  // A part of a group is undone with its group, never by itself.
  const canUndo = !folded && (change.state === 'done' || change.state === 'interrupted')
  const [freeOpen, setFreeOpen] = useState(false)
  const canFree = change.freeable === true && !running && !confirm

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
        {change.undoStopped === true && (
          <span className="muted small block">Some files went back before it stopped. Try again puts the rest back.</span>
        )}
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
            <p>
              {change.undoStopped === true
                ? 'Put the rest back?'
                : change.removes
                  ? `Remove ${fileCount(change.files)}?`
                  : `Put ${fileCount(change.files)} back?`}
            </p>
            <div className="inline-actions">
              <button type="button" className="outline" autoFocus onClick={() => changes.setConfirming(null)}>
                Cancel
              </button>
              <button type="button" className="primary" disabled={locked} onClick={() => changes.undo(change.id)}>
                {change.removes ? 'Remove' : 'Put back'}
              </button>
            </div>
          </div>
        )}
        {freeOpen && <FreePanel changeId={change.id} changes={changes} onClose={() => setFreeOpen(false)} />}
        {changes.freeing === change.id && <p className="muted">Deleting…</p>}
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
        {change.state === 'freed' && <span className="muted figure">Space freed</span>}
        {change.state === 'freeing' && <span className="warn-text figure">Freeing stopped</span>}
        {change.undoStopped === true && <span className="warn-text figure">The undo stopped part way</span>}
        {canFree && !freeOpen && (
          <button
            type="button"
            className="outline"
            disabled={locked}
            aria-label={change.state === 'freeing' ? `Finish freeing ${change.title}` : `Free space from ${change.title}`}
            onClick={() => setFreeOpen(true)}
          >
            {change.state === 'freeing' ? 'Finish freeing' : 'Free space'}
          </button>
        )}
        {canUndo && !confirm && !running && !freeOpen && (
          <button
            ref={undoButton}
            type="button"
            className="outline"
            disabled={locked}
            aria-label={change.undoStopped === true ? `Try again to undo ${change.title}` : `Undo ${change.title}`}
            onClick={() => changes.setConfirming(change.id)}
          >
            {change.undoStopped === true ? 'Try again' : 'Undo'}
          </button>
        )}
      </div>
    </li>
  )
}

export function HistoryTab({ changes, repairs }: { changes: ChangesView; repairs: RepairsState }) {
  const { ensureHistory, history, undoResult, freeResult } = changes
  const { reload: reloadRepairs } = repairs
  useEffect(() => {
    ensureHistory()
  }, [ensureHistory])

  // Freeing writes a repair entry, so the repairs text it shows is re-read.
  useEffect(() => {
    if (freeResult) reloadRepairs()
  }, [freeResult, reloadRepairs])

  return (
    <>
      <p>Changes this app made to this card. The list is stored on the card.</p>

      {undoResult && (
        <section className="section" aria-label="Result">
          <UndoResult
            result={undoResult}
            onAnyway={(key) => {
              if (!key.startsWith('group:')) {
                changes.undo(key, true)
                return
              }
              const groupId = key.slice('group:'.length)
              const title = (history?.status === 'ready' ? history.value : []).find((c) => c.group?.id === groupId)?.group?.title ?? 'a group'
              changes.undoGroup(groupId, title, true)
            }}
          />
        </section>
      )}

      {changes.freeResult && (
        <section className="section" aria-label="Result">
          <FreeResult result={changes.freeResult} />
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
            {historyEntries(history.value).map((entry) =>
              entry.kind === 'single' ? (
                <Row key={entry.change.id} change={entry.change} changes={changes} />
              ) : (
                <GroupRow key={`group:${entry.id}`} group={entry} changes={changes} />
              )
            )}
          </ul>
        )}
      </section>

      <RepairsSection view={repairs} />
    </>
  )
}
