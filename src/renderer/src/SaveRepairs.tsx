import { useEffect, useState, type ReactElement } from 'react'

interface Row {
  key: string
  title: string
  fromName: string
  toName: string | null
  reason: string
}
interface Preview {
  planId: string
  title: string
  fromName: string
  toName: string
  reason: string
}

/**
 * "Saves that could be put right". One at a time: preview first (old name, new name, reason), then "Put right".
 * Each rename is one change that History can undo. Rows with no offer show why, and no button.
 */
export function SaveRepairs({ driveId }: { driveId: string }): ReactElement | null {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const result = await window.studio.runTool(driveId, 'save-place', 'repairs')
    setRows(result.ok && Array.isArray(result.value) ? (result.value as Row[]) : [])
  }
  useEffect(() => {
    void load()
    // Reload only when the card changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driveId])

  if (rows === null || rows.length === 0) return null

  const choose = async (row: Row) => {
    setBusy(true)
    setNote(null)
    const result = await window.studio.runTool(driveId, 'save-place', 'repairPreview', { key: row.key })
    setBusy(false)
    const value = result.ok ? (result.value as Preview | { refused: string }) : null
    if (value && 'planId' in value) setPreview(value)
    else setNote(value && 'refused' in value ? value.refused : 'Nothing was changed. Look at the list again.')
  }

  const apply = async () => {
    if (!preview) return
    setBusy(true)
    const result = await window.studio.runTool(driveId, 'save-place', 'repairApply', { planId: preview.planId })
    setBusy(false)
    setPreview(null)
    const value = result.ok ? (result.value as { status?: string; refused?: string } | null) : null
    setNote(value?.status === 'done' ? `${preview.fromName} is now ${preview.toName}. You can undo this in History.` : value?.refused ?? 'Nothing was changed.')
    await load()
  }

  return (
    <section className="section" aria-labelledby="save-repairs-title">
      <h2 id="save-repairs-title">Saves that could be put right</h2>
      <p className="muted small">Each one is a rename. Nothing is written over, and you can undo it in History.</p>
      {rows.map((row) => (
        <div key={row.key} className="save-repair-row">
          <p>
            <strong>{row.title}</strong>
            <br />
            <span className="muted small">{row.fromName}</span>
          </p>
          <p className="muted small">{row.reason}</p>
          {row.toName !== null && (
            <p>
              <button className="link" disabled={busy || preview !== null} onClick={() => void choose(row)}>
                Preview
              </button>
            </p>
          )}
        </div>
      ))}
      {preview && (
        <div className="callout" role="status">
          <p>
            Rename <strong>{preview.fromName}</strong> to <strong>{preview.toName}</strong>.
          </p>
          <p className="muted small">{preview.reason}</p>
          <p>
            <button className="primary" disabled={busy} onClick={() => void apply()}>
              Put right
            </button>{' '}
            <button className="link" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </p>
        </div>
      )}
      {note && <p className="muted small" role="status">{note}</p>}
    </section>
  )
}
