import { useState } from 'react'
import './tool.css'
import type { Finding, NotChecked, RefState, StartUpOutcome, StartUpReport } from '../../../../core/start-up-check'
import type { ToolScreen, ToolScreenProps } from '../index'

const LINE_ENDINGS = { lf: 'Linux (LF)', crlf: 'Windows (CRLF)', mixed: 'Mixed', none: 'Empty' } as const

const STATE_TEXT: Record<RefState, string> = {
  found: 'Found',
  missing: 'Not found',
  empty: 'Empty',
  folder: 'A folder',
  link: 'A link, not checked',
  'not-a-file': 'Not a plain file',
  'not-hardware': 'Not a hardware file',
  'not-checked': 'Not checked'
}

const SEVERITY_TEXT: Record<Finding['severity'], string> = { error: 'Error', warning: 'Warning', note: 'Note' }

/** What the screen shows: a choice that was cancelled shows nothing. */
type Shown = Exclude<StartUpOutcome, { status: 'cancelled' }>

/** The report's headings and rows. Every name and line is card text, so it is shown as plain text only. */
function Results({ outcome }: { outcome: Shown }) {
  if (outcome.status === 'refused') return <p role="status">{outcome.reason}</p>
  if (outcome.status === 'no-partition') {
    return <p role="status">The start-up partition isn&apos;t open on this computer, so it can&apos;t be read. Put the card back in and try again.</p>
  }
  const { report, source } = outcome
  const errors = report.findings.filter((f) => f.severity === 'error').length
  const warnings = report.findings.filter((f) => f.severity === 'warning').length
  const verdict =
    errors > 0
      ? `${errors} ${errors === 1 ? 'error' : 'errors'} found${warnings ? ` and ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : ''}.`
      : warnings > 0
        ? `No errors. ${warnings} ${warnings === 1 ? 'warning' : 'warnings'} to look at.`
        : 'No errors or warnings in the files that were checked.'

  return (
    <div className="start-up-results" aria-live="polite">
      <h3>{source}</h3>
      <p>{verdict}</p>
      <p className="muted small">This checks the text only. It can&apos;t say for certain that the handheld will start.</p>

      <h3>Files</h3>
      <FilesList report={report} />

      <h3>Problems</h3>
      <FindingsList findings={report.findings} />

      {report.references.length > 0 && (
        <>
          <h3>Files it loads</h3>
          <ul className="rows">
            {report.references.map((ref, i) => (
              <li key={`${ref.file}-${ref.line}-${i}`}>
                <div>
                  <span className="row-name">{ref.name}</span>
                  <span className="muted small block">
                    {ref.file}, line {ref.line}
                  </span>
                </div>
                <span className="muted small">{STATE_TEXT[ref.state]}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      <NotCheckedList items={report.notChecked} />
    </div>
  )
}

function FilesList({ report }: { report: StartUpReport }) {
  if (report.files.length === 0) return <p className="muted">No start-up files were found.</p>
  return (
    <ul className="rows">
      {report.files.map((file, i) => (
        <li key={`${file.name}-${i}`}>
          <div>
            <span className="row-name">{file.name}</span>
            <span className="muted small block">
              {file.checked ? `${file.bytes} bytes` : `${file.bytes} bytes · not read`}
              {file.lineEndings && ` · ${LINE_ENDINGS[file.lineEndings]} line endings`}
            </span>
          </div>
          <span className="muted small">{file.checked ? 'Checked' : 'Not checked'}</span>
        </li>
      ))}
    </ul>
  )
}

function FindingsList({ findings }: { findings: Finding[] }) {
  if (findings.length === 0) return <p className="muted">Nothing to report.</p>
  return (
    <ul className="rows">
      {findings.map((finding, i) => (
        <li key={i}>
          <div>
            <span className="row-name">
              {SEVERITY_TEXT[finding.severity]}
              {finding.line !== null && `, line ${finding.line}`}
              {finding.file && ` · ${finding.file}`}
            </span>
            <span className="small block">{finding.message}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}

function NotCheckedList({ items }: { items: NotChecked[] }) {
  if (items.length === 0) return null
  return (
    <>
      <h3>Not checked</h3>
      <p className="muted small">These lines or files were not checked, because the checker does not know them.</p>
      <ul className="rows">
        {items.map((item, i) => (
          <li key={i}>
            <div>
              <span className="small block">
                {item.line !== null && <span className="muted">Line {item.line}: </span>}
                {item.text}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </>
  )
}

function StartUpScreen({ run, cancel, progress }: ToolScreenProps) {
  const [outcome, setOutcome] = useState<Shown | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const check = async (action: 'check-card' | 'check-file' | 'check-folder') => {
    setBusy(true)
    setProblem(null)
    const result = await run(action)
    setBusy(false)
    if (!result.ok) {
      if (result.reason === 'cancelled') {
        setOutcome(null)
        return
      }
      setProblem(
        result.reason === 'busy'
          ? 'Something else is using the card. Wait for it to finish, then try again.'
          : result.reason === 'card-gone'
            ? 'The card was taken out. Put it back in and try again.'
            : "That didn't work. Try again, and check the card is still in."
      )
      return
    }
    const value = result.value as StartUpOutcome
    setOutcome(value.status === 'cancelled' ? null : value)
  }

  return (
    <div className="start-up-check">
      <p className="row-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => void check('check-card')}>
          Check the card
        </button>{' '}
        <button type="button" className="outline" disabled={busy} onClick={() => void check('check-file')}>
          Check a file…
        </button>{' '}
        <button type="button" className="outline" disabled={busy} onClick={() => void check('check-folder')}>
          Check a folder…
        </button>
      </p>
      {busy && (
        <p className="muted small" role="status">
          Checking…{' '}
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
          {progress && progress.total > 0 && ` ${progress.done} of ${progress.total}`}
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
      {outcome && !busy && <Results outcome={outcome} />}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'start-up-check',
  title: 'Start-up files',
  summary: 'Checks the boot files for missing files, empty files and wrong line endings. It changes nothing.',
  group: 'Check and repair',
  Screen: StartUpScreen
}
