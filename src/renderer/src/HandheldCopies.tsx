import { BLOCK_SENTENCE } from '../../core/write-gate'
import { useEffect, useState } from 'react'
import type { CopyApplyOutcome, CopyPreview, HandheldCopiesView, HandheldCopyGame } from '../../core/handheld-copies'
import { formatSize } from './format'

/*
 * The handheld's save copies on this card. Shown from the card and checked against each copy's record. A copy that
 * does not match is shown as damaged and can't be put back. Putting one back is a preview first, then one press, and
 * History has the Undo. Times are "about": the handheld's clock may be wrong.
 */

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

const STATUS_WORDS: Record<string, string> = {
  ok: 'Good',
  damaged: 'Damaged: it does not match its record, so it can\'t be put back',
  'no-record': 'No record to check it against, so it can\'t be put back',
  'too-big': 'Too big to put back here'
}

function aboutOf(iso: string | null): string {
  return iso === null ? 'time not known' : `about ${WHEN.format(new Date(iso))}`
}

export function HandheldCopies({ driveId, onOpenHistory }: { driveId: string; onOpenHistory: () => void }) {
  const [view, setView] = useState<HandheldCopiesView | null | 'loading' | 'error'>('loading')
  const [open, setOpen] = useState<string | null>(null)
  const [preview, setPreview] = useState<CopyPreview | null>(null)
  const [result, setResult] = useState<CopyApplyOutcome | 'busy' | null>(null)
  const [busy, setBusy] = useState(false)

  const load = () => {
    setView('loading')
    window.studio
      .copiesView(driveId)
      .then((v) => setView(v ?? 'error'))
      .catch(() => setView('error'))
  }
  useEffect(load, [driveId])

  if (view === 'loading') return <p className="muted">Reading the handheld's copies…</p>
  if (view === 'error' || view === null) return <p className="callout">Couldn't read the handheld's copies on this card. Your card wasn't changed.</p>
  if (view.games.length === 0) {
    return (
      <section className="section" aria-labelledby="hh-copies">
        <h2 id="hh-copies">Kept on the card by the handheld</h2>
        <p className="muted">None yet. Turn on Save copies in the handheld settings, then play a game.</p>
      </section>
    )
  }

  const putBack = async (game: HandheldCopyGame, counter: number, id: number, store: string) => {
    setBusy(true)
    setResult(null)
    const p = await window.studio.copiesPlan(driveId, [{ store, id, counter }])
    setBusy(false)
    setPreview(p)
    setOpen(game.path)
  }

  const confirm = async () => {
    if (!preview || busy) return
    setBusy(true)
    const out = await window.studio.copiesApply(driveId, preview.planId)
    setBusy(false)
    setPreview(null)
    setResult(out === null ? 'busy' : 'status' in out ? 'busy' : out)
    load()
  }

  return (
    <section className="section" aria-labelledby="hh-copies">
      <h2 id="hh-copies">Kept on the card by the handheld</h2>
      <p className="muted small">
        Copies the handheld made of its saves. Each one is checked against its record. Put a copy back and the save that is
        there now is kept as a copy first. Times are only estimates: the handheld's clock may be wrong.
      </p>
      {view.status.map((line, i) => (
        <p key={i} className="muted small">
          {line}
        </p>
      ))}
      {view.skipped > 0 && <p className="muted small">{view.skipped.toLocaleString()} copies could not be shown.</p>}

      {preview && (
        <div className="callout" role="status">
          {preview.items.length === 0 ? (
            <p>Nothing to put back.</p>
          ) : (
            <>
              <p>
                Put back {preview.items.length === 1 ? preview.items[0]!.title : `${preview.items.length} saves`}? The save that is
                there now is kept as a copy first.
              </p>
              <ul>
                {preview.items.map((item) => (
                  <li key={`${item.source}|${item.path}`}>
                    {item.title}, {formatSize(item.bytes)}, {aboutOf(item.modified)}
                    {item.replaces ? '' : ' (nothing there now)'}
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.refused.map((r, i) => (
            <p key={i} className="muted">
              {r.title}: {r.reason}
            </p>
          ))}
          <p>
            {preview.items.length > 0 && (
              <button className="primary" onClick={confirm} disabled={busy}>
                Put it back
              </button>
            )}{' '}
            <button className="outline" onClick={() => setPreview(null)}>
              Cancel
            </button>
          </p>
        </div>
      )}

      {result && result !== 'busy' && result.failure === 'card-file-list' && (
        <p className="callout" role="status">
          {BLOCK_SENTENCE}{' '}
          <button className="link" onClick={() => window.dispatchEvent(new CustomEvent('studio:show-backup'))}>
            Back up this card
          </button>
        </p>
      )}
      {result && result !== 'busy' && result.failure !== 'card-file-list' && (
        <p className="callout" role="status">
          {result.parts.length === 0
            ? "Nothing was put back. The card wasn't changed."
            : result.parts.every((p) => p.outcome.status === 'done')
              ? 'Put back. You can undo this in History.'
              : 'Some of it could not be put back. Check History.'}{' '}
          <button className="link" onClick={onOpenHistory}>
            Open History
          </button>
        </p>
      )}
      {result === 'busy' && <p className="callout">Another job is using the card. Try again when it has finished.</p>}

      <ul className="copies-list">
        {view.games.map((game) => {
          const expanded = open === game.path
          const newest = game.copies[0]
          return (
            <li key={`${game.source}|${game.path}`} className="copies-row">
              <div>
                <strong>{game.title}</strong>
                <div className="muted small">
                  {game.consoleName} · {game.copies.length} {game.copies.length === 1 ? 'copy' : 'copies'}
                  {newest ? ` · ${formatSize(newest.bytes)} · ${aboutOf(newest.modified)}` : ''}
                  {game.copies.some((c) => c.status === 'damaged') ? ' · some damaged' : ''}
                  {game.copies.some((c) => c.status === 'no-record') ? ' · some with no record' : ''}
                </div>
              </div>
              <p>
                <button className="outline" onClick={() => setOpen(expanded ? null : game.path)} aria-expanded={expanded}>
                  {expanded ? 'Hide copies' : 'Show copies'}
                </button>
              </p>
              {expanded && (
                <ul className="copies-list">
                  {game.copies.map((copy) => (
                    <li key={`${copy.store}|${copy.id}|${copy.counter}`} className="copies-row">
                      <span>
                        Copy {copy.counter}, {formatSize(copy.bytes)}, {aboutOf(copy.modified)}.{' '}
                        <span className="muted small">{STATUS_WORDS[copy.status] ?? copy.status}</span>
                      </span>
                      <button
                        className="outline"
                        disabled={copy.status !== 'ok' || busy}
                        onClick={() => putBack(game, copy.counter, copy.id, copy.store)}
                      >
                        Bring back
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
