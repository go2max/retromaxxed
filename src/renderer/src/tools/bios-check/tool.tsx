import { useState } from 'react'
import type { BiosConsoleResult, BiosReport, BiosSlotResult, BiosStatus } from '../../../../core/bios-check'
import type { ToolScreen, ToolScreenProps } from '../index'

const LABEL: Record<BiosStatus, string> = {
  correct: 'Correct',
  unrecognised: 'Version not on the list',
  present: 'Present',
  unreadable: 'Could not read',
  'wrong-name': 'Wrong name',
  'wrong-folder': 'Wrong folder',
  missing: 'Missing',
  'not-there': 'Not there'
}

function Slot({ slot }: { slot: BiosSlotResult }) {
  return (
    <li>
      <div>
        <span className="row-name">{slot.expected}</span>{' '}
        <span className="muted small">{LABEL[slot.status]}</span>
        <span className="muted small block">{slot.message}</span>
      </div>
    </li>
  )
}

function ConsoleBlock({ console: entry }: { console: BiosConsoleResult }) {
  // Optional files that aren't there are not errors. They are listed on one line, not one row each.
  const shown = entry.slots.filter((slot) => slot.status !== 'not-there')
  const absent = entry.slots.filter((slot) => slot.status === 'not-there').map((slot) => slot.expected)
  return (
    <section aria-label={entry.name}>
      <h3>{entry.name}</h3>
      <p className="muted small">Used by: {entry.cores.join(', ')}.</p>
      <p className="muted small">Affects: {entry.affects}</p>
      {shown.length > 0 && (
        <ul className="rows">
          {shown.map((slot) => (
            <Slot key={slot.expected} slot={slot} />
          ))}
        </ul>
      )}
      {absent.length > 0 && <p className="muted small">Optional, not there: {absent.join('; ')}.</p>}
    </section>
  )
}

function summary(report: BiosReport): string {
  const problems = report.consoles.reduce((n, c) => n + c.slots.filter((s) => s.level === 'problem').length, 0)
  const notes = report.consoles.reduce((n, c) => n + c.slots.filter((s) => s.level === 'note').length, 0)
  if (problems === 0 && notes === 0) return 'No problems found.'
  const parts = []
  if (problems > 0) parts.push(`${problems} ${problems === 1 ? 'problem' : 'problems'}`)
  if (notes > 0) parts.push(`${notes} ${notes === 1 ? 'note' : 'notes'} to look at`)
  return `${parts.join(', ')}.`
}

function BiosCheck({ driveId, run }: ToolScreenProps) {
  const [report, setReport] = useState<BiosReport | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const check = async () => {
    setBusy(true)
    setFailure(null)
    const result = await run('check')
    setBusy(false)
    if (result.ok) {
      setReport(result.value as BiosReport)
    } else {
      setFailure(
        result.reason === 'busy'
          ? 'Something else is using the card. Wait for it to finish, then try again.'
          : result.reason === 'card-gone'
            ? 'The card was taken out. Put it back in and try again.'
            : "That didn't work. Try again, and check the card is still in."
      )
    }
  }

  return (
    <div data-drive={driveId}>
      <p className="muted">Looks at the bios folder on the games partition. It only reads. Nothing on the card is changed.</p>
      <p>
        <button type="button" className="outline" onClick={() => void check()} disabled={busy}>
          {busy ? 'Checking...' : report ? 'Check again' : 'Check the BIOS files'}
        </button>
      </p>
      {failure && <p role="alert">{failure}</p>}
      {report && (
        <>
          <p aria-live="polite">{summary(report)}</p>
          {!report.hasBiosFolder && <p className="muted">There is no bios folder on this card.</p>}
          {report.notes.map((note) => (
            <p key={note} className="muted small">
              {note}
            </p>
          ))}
          {report.consoles.length === 0 && report.hasBiosFolder && <p className="muted">No consoles on this card need a BIOS file that was checked.</p>}
          {report.consoles.map((entry) => (
            <ConsoleBlock key={entry.folder} console={entry} />
          ))}
        </>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'bios-check',
  title: 'BIOS files',
  summary: 'Checks the BIOS start-up files that some consoles need, and says which are missing or wrong.',
  group: 'Check and repair',
  Screen: BiosCheck
}
