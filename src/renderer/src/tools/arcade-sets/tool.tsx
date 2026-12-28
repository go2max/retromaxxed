import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import type { SetReport, SetRow, SetStatus } from '../../../../core/arcade-sets'
import './tool.css'

interface ListSummary {
  listId: string
  name: string | null
  version: string | null
  format: string
  entries: number
  duplicates?: number
}

const FAILED = "That didn't work. Try again, and check the card is still in."

const SECTIONS: { status: SetStatus; title: string }[] = [
  { status: 'needs-file', title: 'Needs another file' },
  { status: 'wrong-version', title: 'Wrong version for this list' },
  { status: 'not-on-list', title: 'Not on this list' },
  { status: 'unreadable', title: "Couldn't be read" },
  { status: 'unjudged', title: "Can't be judged without a list" },
  { status: 'complete', title: 'Complete for this list' }
]

const FORMAT: Record<string, string> = { logiqx: 'Logiqx XML', mame: 'MAME XML', clrmamepro: 'clrmamepro text' }

function listText(list: ListSummary): string {
  const name = [list.name, list.version].filter(Boolean).join(' ') || 'A list with no name'
  const copies = list.duplicates ? ` ${list.duplicates} repeated entries were skipped.` : ''
  return `${name}, ${FORMAT[list.format] ?? 'game list'}, ${list.entries.toLocaleString()} games.${copies}`
}

function Row({ row }: { row: SetRow }) {
  return (
    <li>
      <div>
        <span className="row-name">{row.file}</span>
        <span className="muted small block">
          {row.consoleName}
          {row.core ? `, core ${row.core}` : ''}
        </span>
        {row.lines.map((line, i) => (
          <span key={i} className={i === 0 ? 'small block' : 'muted small block'}>
            {line}
          </span>
        ))}
      </div>
    </li>
  )
}

function Results({ report }: { report: SetReport }) {
  const used = report.list
    ? `Checked against ${listText({ listId: '', ...report.list })} A mismatch may only mean the list is for a different version of the emulator.`
    : 'No list was used. Only damaged zips can be reported. The rest can\u2019t be judged.'
  const folders = report.folders.map((f) => `${f.name} (${f.zips.toLocaleString()})`).join(', ')
  return (
    <div>
      {report.notice && <p role="status">{report.notice}</p>}
      <p className="muted small">{used}</p>
      <p className="small">
        {report.total.toLocaleString()} sets in {folders || 'no arcade folders'}.
      </p>
      {report.notes.map((note, i) => (
        <p key={i} className="muted small">
          {note}
        </p>
      ))}
      {SECTIONS.map(({ status, title }) => {
        const count = report.counts[status]
        if (count === 0) return null
        const rows = report.rows.filter((row) => row.status === status)
        return (
          <section key={status}>
            <h3>
              {title} <span className="muted small">{count.toLocaleString()}</span>
            </h3>
            <ul className="rows">
              {rows.map((row) => (
                <Row key={`${row.folder}/${row.file}`} row={row} />
              ))}
            </ul>
            {count > rows.length && (
              <p className="muted small">
                Showing {rows.length.toLocaleString()} of {count.toLocaleString()}.
              </p>
            )}
          </section>
        )
      })}
      <p className="muted small">Only reads the card. Nothing on it was changed.</p>
    </div>
  )
}

function ArcadeSetsScreen({ run, cancel, progress }: ToolScreenProps) {
  const [list, setList] = useState<ListSummary | null>(null)
  const [report, setReport] = useState<SetReport | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const choose = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await run('chooseList')
      if (!result.ok) return setMessage(FAILED)
      const value = result.value as { status: string; message?: string } & Partial<ListSummary>
      if (value.status === 'ok' && value.listId) {
        setList(value as ListSummary)
        setReport(null)
      } else if (value.status === 'error') setMessage(value.message ?? "That didn't work.")
    } finally {
      setBusy(false)
    }
  }

  const check = async () => {
    if (!list) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await run('check', { listId: list.listId })
      if (!result.ok) return setMessage(FAILED)
      const value = result.value as { status: string; message?: string; report?: SetReport }
      if (value.status === 'ok' && value.report) setReport(value.report)
      else setMessage(value.message ?? "That didn't work.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="arcade-sets">
      <section>
        <h3>1. The list for your emulator</h3>
        <p className="muted small">
          Pick the game list made for your emulator&rsquo;s exact version, as an XML or text file. A list only matches the
          version it was made for.
        </p>
        {list ? <p className="small">{listText(list)}</p> : <p className="muted small">No list chosen. Only damaged zips can be reported.</p>}
        <p>
          <button type="button" className="outline" onClick={choose} disabled={busy}>
            {list ? 'Choose another list' : 'Choose a list'}
          </button>
        </p>
      </section>

      <section>
        <h3>2. Check the arcade folders</h3>
        <p className="muted small">Looks at each zip&rsquo;s file names, sizes and checksums. Nothing is unpacked or changed.</p>
        <p>
          <button type="button" className="outline" onClick={check} disabled={busy}>
            Check the sets
          </button>{' '}
          {busy && (
            <button type="button" className="link" onClick={cancel}>
              Stop
            </button>
          )}
        </p>
        {busy && progress && (
          <p className="muted small" role="status">
            Checked {progress.done.toLocaleString()} of {progress.total.toLocaleString()}.
          </p>
        )}
        {message && (
          <p className="small" role="alert">
            {message}
          </p>
        )}
      </section>

      {report && <Results report={report} />}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'arcade-sets',
  title: 'Check arcade games',
  summary: 'Explains why an arcade or Neo Geo game may not start: a missing parent or BIOS file, or files from another version.',
  group: 'Check and repair',
  Screen: ArcadeSetsScreen
}
