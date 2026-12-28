import { useEffect, useState } from 'react'
import type { BackupRestoreOutcome, BackupRestorePreview } from '../../core/backup-restore'
import { formatSize } from './format'

/*
 * Putting saves back from one backup. Shows what would change first. Saves are ticked by default, except those the card
 * changed after the backup was made. Nothing is written until the person presses the button.
 */

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; preview: BackupRestorePreview; picked: Set<string> }
  | { status: 'applying'; preview: BackupRestorePreview; picked: Set<string> }
  | { status: 'done'; outcome: BackupRestoreOutcome }

const WORDS = { add: 'Add', replace: 'Replace', same: 'Already the same' } as const

export function BackupRestorePanel({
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
  const [assign, setAssign] = useState<{ from: number; to: number }[]>([])

  useEffect(() => {
    let live = true
    window.studio
      .planBackupRestore(driveId, name, assign)
      .then((preview) => {
        if (!live) return
        if (!preview) return setState({ status: 'error', message: "Couldn't read the card. Nothing was changed." })
        const picked = new Set(preview.items.filter((i) => !i.newer && !i.unchanged).map((i) => i.key))
        setState({ status: 'ready', preview, picked })
      })
      .catch(() => live && setState({ status: 'error', message: "Couldn't check this backup. Nothing was changed." }))
    return () => {
      live = false
    }
  }, [driveId, name, assign])

  if (state.status === 'loading') {
    return (
      <section className="section callout" role="status">
        <p>Checking this backup and the card…</p>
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
    const { parts, failure, skipped } = state.outcome
    const done = parts.every((p) => p.outcome.status === 'done')
    return (
      <section className="section callout" role="status">
        <p>
          {failure
            ? "Nothing was put back. The card wasn't changed."
            : done
              ? 'The saves are back. Eject the card safely before you take it out.'
              : 'Some saves were not put back, or only part of the work finished. Check the History tab before you take the card out.'}
        </p>
        {skipped.length > 0 && <p className="muted">Some saves were left alone, because their current copy couldn't be kept first.</p>}
        <p>
          <button className="link" onClick={onClose}>
            Close
          </button>
        </p>
      </section>
    )
  }

  const { preview, picked } = state
  const busy = state.status === 'applying'
  const count = picked.size
  const toggle = (key: string) => {
    const next = new Set(picked)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setState({ ...state, picked: next })
  }
  const apply = async () => {
    setState({ status: 'applying', preview, picked })
    const outcome = await window.studio.applyBackupRestore(driveId, preview.planId, [...picked])
    setState(outcome && 'parts' in outcome ? { status: 'done', outcome } : { status: 'error', message: 'Nothing was put back. The card wasn\'t changed.' })
  }

  return (
    <section className="section saves-preview" aria-labelledby="backup-restore-title">
      <h3 id="backup-restore-title">Put saves back from {when}</h3>
      {preview.empty && <p role="status" className="warn-text">This backup holds no saves at all.</p>}
      {preview.mappings.map((m) =>
        m.from === m.to ? null : (
          <p key={m.from} className="callout">
            These saves come from {m.from}. They will go to {m.to}.
          </p>
        )
      )}
      {preview.choices.length > 0 && (
        <div className="callout">
          {preview.choices.map((c) => (
            <label key={c.label} className="block">
              {c.saves === 1 ? '1 save' : `${c.saves} saves`} came from {c.label}. Put them on:{' '}
              <select
                value=""
                onChange={(e) => {
                  const to = Number(e.target.value)
                  setAssign([...assign.filter((a) => a.from !== c.index), { from: c.index, to }])
                }}
              >
                <option value="" disabled>
                  Choose a games partition
                </option>
                {preview.cardPartitions.map((p) => (
                  <option key={p.index} value={p.index}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {preview.notPlanned.length > 0 && (
        <p className="muted">
          Not planned yet: {preview.notPlanned.map((n) => `${n.saves} from ${n.label}`).join(', ')}. Choose where they go, or they are left out.
        </p>
      )}
      {preview.blocked ? (
        <p role="status">{preview.blocked}</p>
      ) : preview.items.length === 0 ? (
        <p className="muted">Nothing here can be put back. Nothing would change.</p>
      ) : (
        <>
          <p>Tick the saves to put back. Nothing is written until you press the button.</p>
          <p className="muted">The card's current saves are kept first, so each change can be undone in History.</p>
          <ul className="rows">
            {preview.items.map((item) => (
              <li key={item.key}>
                <label className="switch-row">
                  <input
                    type="checkbox"
                    checked={picked.has(item.key)}
                    disabled={busy || item.unchanged}
                    onChange={() => toggle(item.key)}
                  />
                  <span>
                    <span className="row-name">{item.title}</span>
                    <span className="muted block">
                      {item.consoleName} · {item.partition}
                      {item.from !== item.partition ? ` (from ${item.from})` : ''}
                    </span>
                    {item.newer && !item.unchanged && (
                      <span className="warn-text block">The card's copy is newer than this backup. It is unticked. Tick it to replace the newer save.</span>
                    )}
                    {item.unchanged ? (
                      <span className="muted block">Already the same as the card.</span>
                    ) : (
                      <ul className="file-lines">
                        {item.files
                          .filter((f) => f.action !== 'same')
                          .map((f) => (
                            <li key={f.path} className="muted">
                              <span>{WORDS[f.action]}: </span>
                              <code>{f.path}</code>
                              <span> ({formatSize(f.bytes)})</span>
                            </li>
                          ))}
                      </ul>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.refused.length > 0 && (
        <div className="callout">
          <p>{preview.refused.length === 1 ? '1 save was left out:' : `${preview.refused.length} saves were left out:`}</p>
          <ul className="rows">
            {preview.refused.map((r) => (
              <li key={r.key}>
                <span className="row-name">{r.title}</span>
                <span className="muted block">{r.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      <p className="actions">
        {!preview.blocked && preview.items.length > 0 && (
          <button className="primary" disabled={busy || count === 0} onClick={() => void apply()}>
            {busy ? 'Putting back…' : `Put back ${count} ${count === 1 ? 'save' : 'saves'}`}
          </button>
        )}
        <button className="outline" disabled={busy} onClick={onClose}>
          Close
        </button>
      </p>
    </section>
  )
}
