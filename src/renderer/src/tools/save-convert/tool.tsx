import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import type { ToolResult } from '../../../../core/tool-types'
import type { Fill } from '../../../../core/save-fill'
import { useHelpLevel } from '../../help-level/useHelpLevel'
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
  /** The save's format, filled in by the handler from data/save-pairs.json, with its reason. */
  format: Fill<{ extension: string }>
}
/** The value the person chose for a row. `none` = do not copy this save. */
type Pick = string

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

/**
 * One save. "Do it for me": the copy name is shown filled in, with its reason and a Change button. "Let me decide": the
 * choices are shown with the same copy checked, and its reason. A choice stays until the list is looked at again.
 * Preview is only offered once a copy is chosen.
 */
function RowItem({
  row,
  auto,
  pick,
  onPick,
  onOffer
}: {
  row: Row
  auto: boolean
  pick: Pick | null
  onPick: (value: Pick) => void
  onOffer: (row: Row, offer: Offer) => void
}) {
  const [changing, setChanging] = useState(false)
  const offer = row.offers[0]
  if (!offer) {
    return (
      <li className="convert-row">
        <div>
          <span className="row-name">{row.title}</span>
          <span className="muted small block">
            {row.consoleName} · {row.fileName} · {formatSize(row.bytes)}
          </span>
        </div>
        <p className="muted small">{row.reason}</p>
      </li>
    )
  }
  // Both ways: the suggested copy is checked, with its reason. "Let me decide" shows the choices; "Do it for me" hides them until Change.
  const filled = row.format.kind === 'filled' ? offer.pairId : null
  const shown = pick ?? filled
  const showChoices = !auto || changing || shown === null
  const group = `convert-${row.key}`
  const copyName = offer.toName
  return (
    <li className="convert-row">
      <div>
        <span className="row-name">{row.title}</span>
        <span className="muted small block">
          {row.consoleName} · {row.fileName} · {formatSize(row.bytes)}
        </span>
      </div>
      {showChoices ? (
        <fieldset className="convert-choice">
          <legend className="small">Copy this save?</legend>
          {filled !== null && <p className="muted small">{offer.reason}</p>}
          <label className="small">
            <input
              type="radio"
              name={group}
              checked={shown === offer.pairId}
              onChange={() => {
                setChanging(false)
                onPick(offer.pairId)
              }}
            />{' '}
            Copy as <span className="mono">{copyName}</span>
          </label>
          <label className="small">
            <input
              type="radio"
              name={group}
              checked={shown === 'none'}
              onChange={() => {
                setChanging(false)
                onPick('none')
              }}
            />{' '}
            Don’t copy this save
          </label>
        </fieldset>
      ) : shown === 'none' ? (
        <p className="small">
          Not copied. <button type="button" className="link" onClick={() => setChanging(true)}>Change</button>
        </p>
      ) : (
        <div className="filled-in">
          <p className="small">
            Copy as <span className="mono">{copyName}</span>
          </p>
          <button type="button" className="link" onClick={() => setChanging(true)}>
            Change
          </button>
        </div>
      )}
      <p className="muted small">{offer.reason}</p>
      <p className="muted small">Not tried on a handheld.</p>
      {shown === offer.pairId && (
        <button type="button" className="outline" onClick={() => onOffer(row, offer)}>
          Preview the copy
        </button>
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
  const { level } = useHelpLevel()
  const auto = level !== 'technical'
  const [picks, setPicks] = useState<Record<string, Pick>>({})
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
            <RowItem
              key={row.key}
              row={row}
              auto={auto}
              pick={picks[row.key] ?? null}
              onPick={(value) => setPicks((prev) => ({ ...prev, [row.key]: value }))}
              onOffer={choose}
            />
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
