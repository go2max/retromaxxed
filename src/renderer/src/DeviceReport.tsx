import { useEffect, useState } from 'react'
import type { CardReport } from '../../core/types'
import {
  chooseFormFields,
  draftDeviceReport,
  pick,
  browserFallbackNote,
  copyText,
  reportAsText,
  YES_NO_CHOICES,
  type DeviceFields,
  type FormField
} from '../../core/device-report'

const LABELS: Record<FormField, string> = {
  title: 'Title of the issue',
  dtb_files: 'Hardware file names and sizes',
  dtb_sha256: 'SHA-256 of each file',
  extra: 'Screen fingerprint, names inside the file, system, app version',
  seller: 'Where was it bought? (optional)',
  board_marking: 'Name printed on the circuit board (optional)',
  screen_status: 'Does the screen work with this card? (optional)',
  sound_status: 'Does the speaker work? (optional)',
}

// Longest text the window may hold in one field. Matches MAX_FIELD_TEXT in the core module.
const FIELD_MAX = 3000

type Note = { tone: 'good' | 'warn'; text: string } | null

/** The report button, and the review that opens under it. Nothing is sent until the person presses the button in it. */
export function DeviceReportButton({ report }: { report: CardReport }) {
  const [open, setOpen] = useState(false)
  if (open) return <DeviceReport report={report} onClose={() => setOpen(false)} />
  return (
    <button type="button" className="outline" onClick={() => setOpen(true)}>
      Tell the project about this handheld
    </button>
  )
}

function DeviceReport({ report, onClose }: { report: CardReport; onClose: () => void }) {
  const [fields, setFields] = useState<DeviceFields | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note>(null)

  useEffect(() => {
    let live = true
    // The computer's names and the app version come from the main process.
    window.studio
      .deviceContext()
      .then(({ privateWords, appVersion }) => live && setFields(draftDeviceReport({ report, appVersion, privateWords })))
      .catch(() => live && setNote({ tone: 'warn', text: "Couldn't prepare the report. Try again." }))
    return () => {
      live = false
    }
  }, [report])

  if (!fields) {
    return (
      <section className="device-report" aria-labelledby="device-report-title">
        <h4 id="device-report-title">Report for this handheld</h4>
        {note ? <p role="status">{note.text}</p> : <p className="muted">Preparing the report…</p>}
        <button type="button" className="link" onClick={onClose}>
          Close
        </button>
      </section>
    )
  }

  const set = (key: keyof DeviceFields) => (value: string) => setFields((current) => (current ? { ...current, [key]: value } : current))

  async function copy() {
    if (!fields) return
    const copied = await copyText(reportAsText(fields), (text) => navigator.clipboard.writeText(text))
    setNote(
      copied
        ? { tone: 'good', text: 'Copied. Paste it into a GitHub issue or send it to a person.' }
        : { tone: 'warn', text: "Couldn't copy. Select the text in the boxes above and copy it yourself." }
    )
  }

  // The browser did not open: copy the same report so it can be pasted into the form by hand.
  async function browserFallback() {
    if (!fields) return
    const copied = await copyText(reportAsText(fields), (text) => navigator.clipboard.writeText(text))
    setNote({ tone: 'warn', text: browserFallbackNote(copied) })
  }

  async function openForm() {
    if (!fields) return
    const plan = chooseFormFields(fields)
    setBusy(true)
    setNote(null)
    try {
      const result = await window.studio.reportDevice(pick(fields, plan.inUrl) as Record<string, string>)
      if (result.status === 'opened') {
        if (plan.leftOut.length === 0) {
          setNote({ tone: 'good', text: 'The form opened in your browser. Nothing is sent until you press Submit on GitHub.' })
        } else {
          const labels = plan.leftOut.map((key) => LABELS[key]).join('; ')
          let copied = true
          try {
            await navigator.clipboard.writeText(reportAsText(fields))
          } catch {
            copied = false
          }
          setNote({
            tone: 'warn',
            text: `The form opened, but the link was too long for some answers, so they were not filled in: ${labels}. ${
              copied ? 'The whole report is on the clipboard. Paste it into the form.' : "Couldn't copy the report. Select the text above and copy it yourself."
            }`
          })
        }
      } else if (result.status === 'failed') {
        await browserFallback()
      } else {
        setNote({ tone: 'warn', text: "The report is too long to open in the browser. Use Copy instead." })
      }
    } catch {
      await browserFallback()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="device-report" aria-labelledby="device-report-title">
      <h4 id="device-report-title">Report for this handheld</h4>
      <p>
        Check it and change anything you like. This app sends nothing. Posts on GitHub are public, so read the report before you submit it.
      </p>

      <div className="field">
        <label htmlFor="dr-title">Title of the issue</label>
        <input id="dr-title" value={fields.title} maxLength={FIELD_MAX} onChange={(e) => set('title')(e.target.value)} />
      </div>
      <TextField id="dr-dtb_files" label={LABELS.dtb_files} value={fields.dtb_files} onChange={set('dtb_files')} rows={4} />
      <TextField id="dr-dtb_sha256" label={LABELS.dtb_sha256} value={fields.dtb_sha256} onChange={set('dtb_sha256')} rows={4} />
      <TextField id="dr-extra" label={LABELS.extra} value={fields.extra} onChange={set('extra')} rows={8} />

      <h5 className="device-report-sub">Things only you can see. All optional</h5>
      <div className="field">
        <label htmlFor="dr-seller">{LABELS.seller}</label>
        <input id="dr-seller" value={fields.seller} maxLength={FIELD_MAX} onChange={(e) => set('seller')(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="dr-board">{LABELS.board_marking}</label>
        <input id="dr-board" value={fields.board_marking} maxLength={FIELD_MAX} onChange={(e) => set('board_marking')(e.target.value)} />
      </div>
      <ChoiceField id="dr-screen" label={LABELS.screen_status} value={fields.screen_status} onChange={set('screen_status')} />
      <ChoiceField id="dr-sound" label={LABELS.sound_status} value={fields.sound_status} onChange={set('sound_status')} />

      <div className="inline-actions">
        <button type="button" className="outline" disabled={busy} onClick={() => void openForm()}>
          Open the form in the browser
        </button>
        <button type="button" className="outline" disabled={busy} onClick={() => void copy()}>
          Copy
        </button>
        <button type="button" className="link" onClick={onClose}>
          Close
        </button>
      </div>
      {note && (
        <p className={note.tone === 'warn' ? 'callout' : 'muted'} role="status">
          {note.text}
        </p>
      )}
    </section>
  )
}

function TextField({ id, label, value, onChange, rows }: { id: string; label: string; value: string; onChange: (v: string) => void; rows: number }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} rows={rows} value={value} maxLength={FIELD_MAX} onChange={(e) => onChange(e.target.value)} />
    </div>
  )
}

function ChoiceField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Not answered</option>
        {YES_NO_CHOICES.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    </div>
  )
}
