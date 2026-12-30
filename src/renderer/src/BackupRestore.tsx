import { SavePlaceLine } from './SavePlaceLine'
import { useEffect, useState } from 'react'
import type { BackupRestoreOutcome, BackupRestorePreview, PartitionMapping } from '../../core/backup-restore'
import { formatSize } from './format'
import { useHelpLevel } from './help-level/useHelpLevel'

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

/** One games partition the backup's saves go to. Filled in with its reason and a Change button, or open in "Let me decide". */
function MappingLine({
  mapping,
  partitions,
  open,
  canChange,
  busy,
  onChoose,
  onChange
}: {
  mapping: PartitionMapping
  partitions: { index: number; label: string }[]
  open: boolean
  canChange: boolean
  busy: boolean
  onChoose: (to: number) => void
  onChange: () => void
}) {
  const choose = (
    <label className="block">
      Put these saves on:{' '}
      <select value={mapping.toIndex} disabled={busy} onChange={(event) => onChoose(Number(event.target.value))}>
        {partitions.map((p) => (
          <option key={p.index} value={p.index}>
            {p.label}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <div className="callout">
      <p>
        These saves come from <strong>{mapping.from}</strong>. They will go to <strong>{mapping.to}</strong>.
      </p>
      {mapping.reason && <p className="muted">{mapping.reason}</p>}
      {open && canChange ? choose : canChange && <button className="link" disabled={busy} onClick={onChange}>Change</button>}
    </div>
  )
}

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
  // The person's Change for a games partition. Numbers from the last preview, never paths.
  const [pick, setPick] = useState<{ from: number; to: number }[]>([])
  // Which partition lines have their choice open in "Do it for me". Technical choices are always open.
  const [changing, setChanging] = useState<Set<number>>(new Set())
  const help = useHelpLevel()
  const technical = help.level !== 'auto'

  useEffect(() => {
    let live = true
    window.studio
      .planBackupRestore(driveId, name, assign, pick)
      .then((preview) => {
        if (!live) return
        if (!preview) return setState({ status: 'error', message: "Couldn't read the card. Nothing was changed." })
        setState((prev) => {
          // Ticks the person made stay while the same saves are still listed. New saves start as the app says.
          const keys = new Set(preview.items.map((i) => i.key))
          const picked =
            prev.status === 'ready'
              ? new Set([...prev.picked].filter((k) => keys.has(k)))
              : new Set(preview.items.filter((i) => !i.newer && !i.unchanged).map((i) => i.key))
          return { status: 'ready', preview, picked }
        })
      })
      .catch(() => live && setState({ status: 'error', message: "Couldn't check this backup. Nothing was changed." }))
    return () => {
      live = false
    }
  }, [driveId, name, assign, pick])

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
        <SavePlaceLine driveId={driveId} />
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
  const choosePartition = (from: number, to: number) => {
    setPick((current) => [...current.filter((c) => c.from !== from), { from, to }])
    setChanging((current) => new Set([...current].filter((index) => index !== from)))
  }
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
      {preview.mappings.map((m) => (
        <MappingLine
          key={m.from}
          mapping={m}
          partitions={preview.cardPartitions}
          open={technical || changing.has(m.fromIndex)}
          canChange={preview.cardPartitions.length > 1}
          busy={busy}
          onChoose={(to) => choosePartition(m.fromIndex, to)}
          onChange={() => setChanging((current) => new Set([...current, m.fromIndex]))}
        />
      ))}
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
                    {item.newer && !item.unchanged && item.copies && item.newerVerdict === 'ask' && (
                      <span className="warn-text block">
                        This save is on the card too. The backup is dated {item.copies.backup}, the card's copy {item.copies.card}. The handheld's clock may be
                        wrong, so the app can't tell which is newer, and it didn't tick this one for you. Check both, then choose.
                      </span>
                    )}
                    {item.newer && !item.unchanged && item.copies && item.newerVerdict === 'card' && (
                      <span className="warn-text block">
                        The card's copy ({item.copies.card}) is newer than this backup ({item.copies.backup}). It is unticked. Tick it to replace the newer
                        save.
                      </span>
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
