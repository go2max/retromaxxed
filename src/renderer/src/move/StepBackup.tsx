import { useEffect, useState } from 'react'
import { move, type BackupOutcomeView, type BackupPreviewView, type BackupsView } from './useMove'

/**
 * Step 5, second source: the person's own backup of the old card's start-up files. Shown when the new system has no
 * folder for the board, or when the person asks for it. Nothing is changed until Put back is chosen. A backup from
 * another card, or with other screen file names, needs a second, plain confirmation. "I don't know" changes nothing.
 */
export function StepBackup({ driveId, onApplied }: { driveId: string; onApplied: () => void }) {
  const [list, setList] = useState<BackupsView | null>(null)
  const [unsure, setUnsure] = useState(false)
  const [preview, setPreview] = useState<BackupPreviewView | null>(null)
  const [sure, setSure] = useState(false)
  const [outcome, setOutcome] = useState<BackupOutcomeView | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void move.backups(driveId).then((r) => alive && setList(r))
    return () => {
      alive = false
    }
  }, [driveId])

  const pick = async (name: string) => {
    setPreview(null)
    setOutcome(null)
    setSure(false)
    setPreview(await move.backupPlan(driveId, name))
  }

  const putBack = async () => {
    if (!preview) return
    setBusy(true)
    try {
      const result = await move.backupApply(driveId, preview.planId, sure)
      setOutcome(result ?? { status: 'failed', reason: 'Nothing was put back. The card wasn\u2019t changed.' })
      if (result?.status === 'done') onApplied()
    } finally {
      setBusy(false)
    }
  }

  if (unsure) {
    return (
      <section className="section" aria-labelledby="backup-unsure">
        <h3 id="backup-unsure">Not sure which handheld it is?</h3>
        <p>Nothing has been changed. To find the right screen files by hand:</p>
        <ol className="muted">
          <li>Look at the label on the back of your handheld, or its box, for the model name.</li>
          <li>On the new card, open the BOOT part and the dtb folder, and find the folder with that model name.</li>
          <li>Copy the files in that folder to the top of BOOT, as its own install guide says.</li>
        </ol>
        <p>
          <button className="link" onClick={() => setUnsure(false)}>
            Back
          </button>
        </p>
      </section>
    )
  }

  if (list === null) return <p>Looking for your backups…</p>
  if (list.status === 'no-vault' || list.backups.length === 0) {
    return (
      <section className="section">
        <p className="callout">There is no backup of your old card's start-up files on this computer, so there is nothing to put back.</p>
        <p>
          <button className="link" onClick={() => setUnsure(true)}>
            I don't know which handheld it is
          </button>
        </p>
      </section>
    )
  }

  const needsSure = preview !== null && preview.blocked === null && (!preview.sameCard || preview.sameBoard !== true)

  return (
    <section className="section" aria-labelledby="backup-title">
      <h3 id="backup-title">Use a backup of your old card's start-up files</h3>
      <p className="muted small">
        A backup can be from an older system. Old screen files may not suit a newer system, and a wrong one can stop the handheld starting.
      </p>
      <fieldset className="move-models">
        <legend className="muted">Backups on this computer</legend>
        <ul className="move-options">
          {list.backups.map((b) => (
            <li key={b.name} className="move-option">
              <label className="check">
                <input type="radio" name="backup" value={b.name} checked={preview?.backupName === b.name} onChange={() => void pick(b.name)} />
                <span className="row-name">{b.created ? new Date(b.created).toLocaleString() : b.name}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      {preview && preview.blocked && <p className="callout" role="status">{preview.blocked}</p>}
      {preview && preview.blocked === null && (
        <section className="section">
          <h4>What will change on the new card</h4>
          {!preview.sameCard && <p className="warn-text">This backup was made from another card.</p>}
          {preview.sameBoard === false && (
            <p className="warn-text">The screen files in this backup are not the same names as this card's. They may be for another board or system.</p>
          )}
          {preview.sameBoard === null && <p className="warn-text">This card has no screen file to compare with, so it can't be told whether this backup is for it.</p>}
          <ul className="rows">
            {preview.files.map((f) => (
              <li key={f.name}>
                <span className="row-name">{f.name}</span>
                <span className="figure">{f.action === 'add' ? 'Added' : f.action === 'replace' ? 'Replaced' : 'Same, not changed'}</span>
              </li>
            ))}
          </ul>
          {preview.refused.map((r) => (
            <p key={r.name} className="muted small">
              {r.name}: {r.reason}
            </p>
          ))}
          <p className="muted small">The files replaced are copied first. One Undo in History gives back the exact originals.</p>
          {needsSure && (
            <label className="check">
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
              <span>I understand this backup may be for another board or system, and I want to put these files on the card anyway.</span>
            </label>
          )}
          {outcome === null && (
            <p>
              <button className="primary" disabled={busy || preview.files.length === 0 || (needsSure && !sure)} onClick={() => void putBack()}>
                Put back these start-up files
              </button>
            </p>
          )}
        </section>
      )}

      {outcome?.status === 'done' && (
        <p role="status">
          Put back {outcome.files} start-up {outcome.files === 1 ? 'file' : 'files'}. {outcome.check?.lines.join(' ')}
        </p>
      )}
      {outcome && outcome.status !== 'done' && (
        <p className="callout" role="status">
          {'reason' in outcome && outcome.reason ? outcome.reason : 'Nothing was put back. The card wasn\u2019t changed.'}
        </p>
      )}

      <p>
        <button className="link" onClick={() => setUnsure(true)}>
          I don't know which handheld it is
        </button>
      </p>
    </section>
  )
}
