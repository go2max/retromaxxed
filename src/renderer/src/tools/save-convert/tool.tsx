import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import type { ToolResult } from '../../../../core/tool-types'
import { formatSize } from '../../format'
import './tool.css'

/** What the window gets from `rows`. Keys and words only. */
interface Offer {
  pairId: string
  toName: string
  status: string
  source: string
  reason: string
}
interface Row {
  key: string
  title: string
  consoleName: string
  fileName: string
  bytes: number
  offers: Offer[]
  reason: string | null
}
interface Preview {
  planId: string
  title: string
  fromName: string
  toName: string
  bytes: number
  status: string
  source: string
  sourceSays: string
}
interface Done {
  status: 'done' | 'interrupted' | 'failed'
  text: string
}

const PROBLEMS: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

function problem(result: Exclude<ToolResult, { ok: true }>): string {
  return PROBLEMS[result.reason]
}

function isRefusal(value: unknown): value is { refused: string } {
  return typeof value === 'object' && value !== null && typeof (value as { refused?: unknown }).refused === 'string'
}

function Explain() {
  return (
    <div className="explain">
      <p>
        A save is the game's own save file. A save state is a snapshot one emulator made, and only that emulator can read
        it, so save states are never copied to another emulator.
      </p>
      <p className="muted small">
        A copy is made beside the old save, under the name the other emulator reads. The old save stays. Nothing is
        replaced: if the new name is already taken, the copy is refused.
      </p>
    </div>
  )
}

function RowItem({ row, onOffer }: { row: Row; onOffer: (row: Row, offer: Offer) => void }) {
  return (
    <li className="convert-row">
      <div>
        <span className="row-name">{row.title}</span>
        <span className="muted small block">
          {row.consoleName} · {row.fileName} · {formatSize(row.bytes)}
        </span>
      </div>
      {row.offers.length > 0 ? (
        row.offers.map((offer) => (
          <div key={offer.pairId} className="offer">
            <p className="small">
              Copy as <span className="mono">{offer.toName}</span>
            </p>
            <p className="muted small">{offer.reason}</p>
            <p className="muted small">Not tried on a handheld.</p>
            <button type="button" className="outline" onClick={() => onOffer(row, offer)}>
              Preview the copy
            </button>
          </div>
        ))
      ) : (
        <p className="muted small">{row.reason}</p>
      )}
    </li>
  )
}

function PreviewBox({
  preview,
  busy,
  onApply,
  onCancel
}: {
  preview: Preview
  busy: boolean
  onApply: () => void
  onCancel: () => void
}) {
  return (
    <section className="preview" aria-live="polite">
      <h3>Preview</h3>
      <p>
        Copy <span className="mono">{preview.fromName}</span> to <span className="mono">{preview.toName}</span> in the same
        folder. The old save stays. The copy is {formatSize(preview.bytes)}.
      </p>
      <p className="muted small">
        Not tried on a handheld. Whether the game then loads with the same progress is not known.
      </p>
      <p className="muted small">Source: {preview.source}</p>
      <p className="muted small">{preview.sourceSays}</p>
      <div className="actions">
        <button type="button" onClick={onApply} disabled={busy}>
          Make the copy
        </button>
        <button type="button" className="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </section>
  )
}

function ConvertScreen({ run }: ToolScreenProps) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [busy, setBusy] = useState(false)

  const look = async () => {
    setBusy(true)
    setNotice(null)
    setDone(null)
    const result = await run('rows')
    setBusy(false)
    if (!result.ok) return setNotice(problem(result))
    const value = result.value
    if (isRefusal(value)) return setNotice(value.refused)
    setRows(value as Row[])
  }

  const choose = async (row: Row, offer: Offer) => {
    setBusy(true)
    setNotice(null)
    setDone(null)
    const result = await run('preview', { key: row.key, pairId: offer.pairId })
    setBusy(false)
    if (!result.ok) return setNotice(problem(result))
    if (isRefusal(result.value)) return setNotice(result.value.refused)
    setPreview(result.value as Preview)
  }

  const apply = async () => {
    if (!preview) return
    setBusy(true)
    const result = await run('apply', { planId: preview.planId })
    setBusy(false)
    setPreview(null)
    if (!result.ok) return setNotice(problem(result))
    if (isRefusal(result.value)) return setNotice(result.value.refused)
    setDone(result.value as Done)
    setRows(null)
  }

  return (
    <div className="convert-screen">
      <Explain />
      <div className="actions">
        <button type="button" onClick={look} disabled={busy}>
          {rows === null ? 'Look at the saves' : 'Look again'}
        </button>
      </div>

      {notice && (
        <p className="callout" role="status">
          {notice}
        </p>
      )}
      {done && (
        <p className={done.status === 'done' ? 'callout' : 'callout warn-text'} role="status">
          {done.text}
        </p>
      )}
      {preview && <PreviewBox preview={preview} busy={busy} onApply={apply} onCancel={() => setPreview(null)} />}

      {rows !== null && rows.length === 0 && <p className="muted">No Game Boy Advance saves were found on the card.</p>}
      {rows !== null && rows.length > 0 && (
        <ul className="convert-list">
          {rows.map((row) => (
            <RowItem key={row.key} row={row} onOffer={choose} />
          ))}
        </ul>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'save-convert',
  title: 'Use this save in another emulator',
  summary: 'Copy a save under the name another emulator reads. The old save stays.',
  group: 'Games',
  Screen: ConvertScreen
}
