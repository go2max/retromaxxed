import { useEffect, useState } from 'react'
import { choiceView, type ButtonSheet, type SheetFormat, type SheetSummary } from '../../../../core/hotkey-sheet'
import type { ToolResult } from '../../../../core/tool-types'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

const FORMAT_LABEL: Record<SheetFormat, string> = {
  print: 'Print on one page',
  phone: 'Phone or web page'
}

const SHEET_FORMATS: SheetFormat[] = ['print', 'phone']

const PROBLEM = 'That did not work. Check the card is still in, then try again.'

function failure(result: ToolResult): string | null {
  if (result.ok) return null
  if (result.reason === 'busy') return 'Something else is using the card. Wait for it to finish, then try again.'
  if (result.reason === 'card-gone') return 'The card was taken out. Put it back in and try again.'
  if (result.reason === 'cancelled') return 'Stopped.'
  return PROBLEM
}

function Preview({ sheet }: { sheet: ButtonSheet }) {
  const twoKeys = sheet.shortcuts.some((s) => s.keysWithoutFunction !== null)
  const groups = ['System', 'In game', 'Speed'].filter((g) => sheet.shortcuts.some((s) => s.group === g))
  return (
    <div className="shortcut-preview">
      <p className="shortcut-hotkey">{sheet.hotkey}</p>
      <p className="muted small">{sheet.forHandhelds}</p>
      <p className="small">
        {sheet.tested ? 'Tested on a handheld.' : 'Not tested on a handheld yet. Each shortcut comes from the source named below.'}
      </p>
      {groups.map((group) => (
        <section key={group}>
          <h3>{group}</h3>
          <table className="shortcut-table">
            <thead>
              <tr>
                <th>Action</th>
                <th>{twoKeys ? 'With a Function button' : 'Keys'}</th>
                {twoKeys && <th>Without a Function button</th>}
              </tr>
            </thead>
            <tbody>
              {sheet.shortcuts
                .filter((s) => s.group === group)
                .map((s, i) => (
                  <tr key={`${group}-${i}`}>
                    <td>{s.action}</td>
                    <td className="shortcut-keys">{s.keys}</td>
                    {twoKeys && <td className="shortcut-keys">{s.keysWithoutFunction ?? 'Same'}</td>}
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      ))}
      {sheet.notes.length > 0 && (
        <ul className="small muted">
          {sheet.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <p className="small muted">Sources: {sheet.sources.map((s) => `${s.title}, read ${s.checked}`).join('; ')}</p>
    </div>
  )
}

function ButtonShortcuts({ run }: ToolScreenProps) {
  const [sheets, setSheets] = useState<SheetSummary[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [sheet, setSheet] = useState<ButtonSheet | null>(null)
  const [format, setFormat] = useState<SheetFormat>('print')
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void run('list').then((result) => {
      if (result.ok) setSheets(result.value as SheetSummary[])
      else setMessage(failure(result))
    })
  }, [run])

  useEffect(() => {
    setSheet(null)
    setMessage(null)
    if (!chosen) return
    // A reply for an earlier choice is dropped, so the preview always matches what Save will write.
    let current = true
    void run('show', { id: chosen }).then((result) => {
      if (!current) return
      if (result.ok && result.value) setSheet(result.value as ButtonSheet)
      else setMessage(failure(result) ?? PROBLEM)
    })
    return () => {
      current = false
    }
  }, [chosen, run])

  const view = choiceView(chosen, sheet)

  const save = async () => {
    if (!view.canSave || !chosen) return
    setBusy(true)
    setMessage(null)
    const result = await run('save', { id: chosen, format })
    setBusy(false)
    if (!result.ok) setMessage(failure(result))
    else if ((result.value as { saved?: boolean }).saved)
      setMessage('Saved. Open the web page in a browser to print it or to look at it on a phone. Nothing on the card changed.')
  }

  if (!sheets) return <p className="muted">{message ?? 'Loading…'}</p>

  return (
    <div className="shortcut-tool">
      <fieldset className="shortcut-choice">
        <legend>Which firmware does the handheld run?</legend>
        <p className="muted small">The app cannot tell yet, so pick the one you know. Nothing is guessed.</p>
        {sheets.map((item) => (
          <label key={item.id} className="shortcut-option">
            <input type="radio" name="firmware" value={item.id} checked={chosen === item.id} onChange={() => setChosen(item.id)} />
            <span>
              <span className="row-name">{item.firmware}</span>
              <span className="muted small block">{item.forHandhelds}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {view.preview && <Preview sheet={view.preview} />}

      {view.canSave && (
        <div className="shortcut-save">
          <fieldset className="shortcut-choice">
            <legend>Layout</legend>
            {SHEET_FORMATS.map((item) => (
              <label key={item} className="shortcut-option">
                <input type="radio" name="layout" value={item} checked={format === item} onChange={() => setFormat(item)} />
                <span>{FORMAT_LABEL[item]}</span>
              </label>
            ))}
          </fieldset>
          <button type="button" onClick={() => void save()} disabled={busy}>
            Save as a web page
          </button>
        </div>
      )}
      {message && (
        <p role="status" className="small">
          {message}
        </p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'hotkey-card',
  title: 'Button shortcuts',
  summary: 'Make a printable or phone-friendly sheet of the button shortcuts for your firmware.',
  group: 'Handheld',
  Screen: ButtonShortcuts
}
