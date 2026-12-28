import { useEffect, useState } from 'react'
import type { BootRestoreOutcome, BootRestorePreview } from '../../core/boot-restore'
import { formatSize } from './format'

/*
 * Putting the start-up files (the screen file and boot.ini) back from one backup. Shows every file first, with its size
 * and date now and in the backup. Warnings are plain sentences. A different card or board needs a second, clear yes.
 * Nothing is written until the person presses the button. After it, the start-up check's answer is shown, and Undo.
 */

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; preview: BootRestorePreview; sure: boolean }
  | { status: 'applying'; preview: BootRestorePreview }
  | { status: 'done'; outcome: BootRestoreOutcome; undo: string | null }

const WORDS = { add: 'Add', replace: 'Replace', same: 'Already the same' } as const
const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function dateOf(iso: string | null): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return 'date not known'
  return WHEN.format(new Date(iso))
}

export function StartUpRestorePanel({
  driveId,
  name,
  when,
  onClose
}: {
  driveId: string
  name: string
  when: string
  onClose: () => void
}) {
  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    let live = true
    window.studio
      .planBootRestore(driveId, name)
      .then((preview) => {
        if (!live) return
        if (!preview) return setState({ status: 'error', message: "Couldn't read the card. Nothing was changed." })
        setState({ status: 'ready', preview, sure: false })
      })
      .catch(() => live && setState({ status: 'error', message: "Couldn't check this backup. Nothing was changed." }))
    return () => {
      live = false
    }
  }, [driveId, name])

  if (state.status === 'loading') {
    return (
      <section className="section callout" role="status">
        <p>Checking the start-up files in this backup and on the card…</p>
      </section>
    )
  }
  if (state.status === 'error') {
    return (
      <section className="section callout" role="status">
        <p>{state.message}</p>
        <p>
          <button className="link" onClick={onClose}>
            Close
          </button>
        </p>
      </section>
    )
  }

  if (state.status === 'done') {
    const { outcome, undo } = state
    let text: string
    if (outcome.status === 'done') text = outcome.files === 0 ? 'The start-up files were already the same. Nothing changed.' : 'The start-up files are back. Eject the card safely before you take it out.'
    else if (outcome.status === 'interrupted') text = 'Not finished: put the card back in and press Undo or try again.'
    else if (outcome.status === 'refused') text = outcome.reason
    else text = "Nothing was put back. The card wasn't changed."
    return (
      <section className="section callout" role="status">
        <p>{text}</p>
        {outcome.status === 'done' && outcome.check && (
          <div>
            <p className="muted">Start-up check:</p>
            {outcome.check.lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        )}
        {(outcome.status === 'done' || outcome.status === 'interrupted') && outcome.changeId && undo === null && (
          <p>
            <button className="outline" onClick={() => void undoIt(outcome.changeId!)}>
              Undo
            </button>
          </p>
        )}
        {undo !== null && <p role="status">{undo}</p>}
        <p>
          <button className="link" onClick={onClose}>
            Close
          </button>
        </p>
      </section>
    )
  }

  const { preview } = state
  const busy = state.status === 'applying'
  const needsSure = preview.blocked === null && (!preview.sameCard || preview.sameBoard !== true)
  const sure = state.status === 'ready' && state.sure

  async function undoIt(changeId: string) {
    const outcome = await window.studio.undoChange(driveId, changeId)
    const text =
      outcome && outcome.status === 'done'
        ? 'Undone. The start-up files are as they were.'
        : 'Not all of it could be undone. Check the History tab before you take the card out.'
    setState((s) => (s.status === 'done' ? { ...s, undo: text } : s))
  }

  const apply = async () => {
    setState({ status: 'applying', preview })
    const outcome = await window.studio.applyBootRestore(driveId, preview.planId, sure)
    if (!outcome || outcome.status === 'busy') return setState({ status: 'error', message: "Nothing was put back. The card wasn't changed." })
    setState({ status: 'done', outcome, undo: null })
  }

  return (
    <section className="section saves-preview" aria-labelledby="start-up-restore-title">
      <h3 id="start-up-restore-title">Put start-up files back from {when}</h3>
      {preview.blocked ? (
        <p role="status">{preview.blocked}</p>
      ) : (
        <>
          {!preview.sameCard && <p className="warn-text">This backup was made from another card.</p>}
          {preview.sameBoard === false && <p className="warn-text">The screen files in this backup are not the same names as this card's. They may be for another board or system.</p>}
          {preview.sameBoard === null && <p className="warn-text">This card has no screen file to compare with, so it can't be told whether this backup is for it.</p>}
          {preview.overLimit > 0 && <p className="warn-text">This backup has more start-up files than can be put back at once. {preview.overLimit} were left out.</p>}
          <p>Nothing is written until you press the button. The card's files are copied first, so Undo can put them back.</p>
          <ul className="rows">
            {preview.files.map((f) => (
              <li key={f.name}>
                <span className="row-name">
                  <code>{f.name}</code>
                </span>
                <span className="muted block">
                  {WORDS[f.action]}
                  {f.card ? ` · card now ${formatSize(f.card.bytes)}, ${dateOf(f.card.modified)}` : ' · no file on the card now'}
                  {` · backup ${formatSize(f.backup.bytes)}, ${dateOf(f.backup.created)}`}
                </span>
              </li>
            ))}
          </ul>
          {preview.refused.length > 0 && (
            <div className="callout">
              {preview.refused.map((r) => (
                <p key={r.name} className="muted">
                  <code>{r.name}</code>: {r.reason}
                </p>
              ))}
            </div>
          )}
          {needsSure && (
            <label className="switch-row">
              <input type="checkbox" checked={sure} disabled={busy} onChange={(e) => setState({ status: 'ready', preview, sure: e.target.checked })} />
              <span>I understand this may be for another card or board, and I want to put these files back anyway.</span>
            </label>
          )}
        </>
      )}
      {preview.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      <div className="inline-actions">
        {!preview.blocked && preview.files.some((f) => f.action !== 'same') && (
          <button className="primary" disabled={busy || (needsSure && !sure)} onClick={() => void apply()}>
            {busy ? 'Putting back…' : 'Put start-up files back'}
          </button>
        )}
        <button className="outline" disabled={busy} onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  )
}
