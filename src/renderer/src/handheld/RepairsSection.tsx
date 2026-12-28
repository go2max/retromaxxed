import { useEffect } from 'react'
import type { RepairsState } from './useRepairs'
import './handheld.css'

/** The Repairs section at the bottom of the History tab: the ledger as plain text, with copy and open. */
export function RepairsSection({ view }: { view: RepairsState }) {
  const { ensureLoaded } = view
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  const result = view.result
  return (
    <section className="section repairs" aria-labelledby="repairs-title">
      <h2 id="repairs-title">Repairs</h2>
      <p className="muted">Every repair and change this app made to this card. Kept on the card, and a copy on this computer.</p>

      {view.status === 'loading' && <p className="muted">Reading the repair ledger…</p>}
      {view.message && (
        <p className="callout" role="status">
          {view.message}
        </p>
      )}
      {result && (
        <>
          {result.notes.map((note) => (
            <p className="muted small note" key={note}>
              {note}
            </p>
          ))}
          {result.differs && (
            <p className="callout small">The copy on this computer and the one on the card are different. The longer one is shown.</p>
          )}
          {result.entries === 0 ? (
            <p className="muted">No repairs recorded yet.</p>
          ) : (
            <pre className="ledger" tabIndex={0} aria-label="Repair ledger">
              {result.text}
            </pre>
          )}
          <div className="inline-actions">
            <button type="button" className="outline" disabled={result.entries === 0} onClick={view.copy}>
              {view.copied === 'copied' ? 'Copied' : view.copied === 'failed' ? "Couldn't copy" : 'Copy'}
            </button>
            <button type="button" className="outline" onClick={view.openCopy}>
              Open the copy on this computer
            </button>
          </div>
        </>
      )}
    </section>
  )
}
