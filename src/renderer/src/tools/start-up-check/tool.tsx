import { useState } from 'react'
import './tool.css'
import type { BootRestoreOutcome } from '../../../../core/boot-restore'
import type { Finding, NotChecked, RefState, StartUpOutcome, StartUpReport } from '../../../../core/start-up-check'
import type { RepairReport } from '../../../../core/system-repair'
import type { ToolCopyReport } from '../../../../core/tools-from-copy'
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

/** Offers for damaged start-up files. Shown only as text and buttons; nothing is written until "Yes" is pressed. */
type RepairShown = { report: RepairReport; sure: boolean } | { problem: string }
type RepairDone = { outcome: BootRestoreOutcome; undo: string | null }

function RepairPanel({ driveId, run, busyNow }: { driveId: string; run: ToolScreenProps['run']; busyNow: boolean }) {
  const [shown, setShown] = useState<RepairShown | null>(null)
  const [done, setDone] = useState<RepairDone | null>(null)
  const [working, setWorking] = useState(false)

  const look = async () => {
    setWorking(true)
    setDone(null)
    const result = await run('repair-offers')
    setWorking(false)
    if (!result.ok) return setShown({ problem: result.message ?? "That didn't work. Check the card is still in, then try again." })
    const value = result.value as { status: 'offers'; report: RepairReport } | { status: 'refused'; reason: string }
    setShown(value.status === 'offers' ? { report: value.report, sure: false } : { problem: value.reason })
  }

  const apply = async (planId: string) => {
    setWorking(true)
    const result = await run('repair-apply', { planId })
    setWorking(false)
    setShown(null)
    if (!result.ok) return setDone({ outcome: { status: 'refused', reason: result.message ?? "Nothing was put back. The card wasn't changed." }, undo: null })
    setDone({ outcome: result.value as BootRestoreOutcome, undo: null })
  }

  const undo = async (changeId: string) => {
    const outcome = await window.studio.undoChange(driveId, changeId)
    const text =
      outcome && outcome.status === 'done'
        ? 'Undone. The start-up files are as they were.'
        : 'Not all of it could be undone. Check the History tab before you take the card out.'
    setDone((d) => (d ? { ...d, undo: text } : d))
  }

  return (
    <section className="repair" aria-labelledby="repair-title">
      <h3 id="repair-title">Damaged start-up files</h3>
      <p className="muted small">
        A damaged start-up file can stop the handheld from starting. Each offer is only from a copy of this card that was checked. Nothing is put back unless you say yes.
      </p>
      <p>
        <button type="button" className="outline" disabled={working || busyNow} onClick={() => void look()}>
          Look for damaged start-up files
        </button>
      </p>
      {working && (
        <p className="muted small" role="status">
          Working…
        </p>
      )}
      {shown && 'problem' in shown && <p role="alert">{shown.problem}</p>}
      {shown && 'report' in shown && <RepairResults report={shown.report} onYes={apply} busy={working} />}
      {done && <RepairDoneText done={done} onUndo={undo} onClose={() => setDone(null)} />}
      <ToolCopyPart driveId={driveId} run={run} busy={working || busyNow} />
    </section>
  )
}

type ToolCopyShown = { report: ToolCopyReport } | { problem: string }

/** Missing or cut-off tools, from one whole-card copy the person chooses. Nothing is written until Yes. */
function ToolCopyPart({ driveId, run, busy }: { driveId: string; run: ToolScreenProps['run']; busy: boolean }) {
  const [shown, setShown] = useState<ToolCopyShown | null>(null)
  const [done, setDone] = useState<RepairDone | null>(null)
  const [working, setWorking] = useState(false)
  const [tick, setTick] = useState(false)

  const pick = async () => {
    setWorking(true)
    setDone(null)
    setTick(false)
    const result = await run('tools-pick-copy')
    setWorking(false)
    if (!result.ok) return setShown({ problem: result.message ?? "That didn't work. Check the card is still in, then try again." })
    const value = result.value as { status: 'report'; report: ToolCopyReport } | { status: 'refused'; reason: string } | { status: 'cancelled' }
    if (value.status === 'cancelled') return setShown(null)
    setShown(value.status === 'report' ? { report: value.report } : { problem: value.reason })
  }

  const apply = async (planId: string, madeFromThisCard: boolean) => {
    setWorking(true)
    const result = await run('tools-apply', { planId, madeFromThisCard })
    setWorking(false)
    setShown(null)
    if (!result.ok) return setDone({ outcome: { status: 'refused', reason: result.message ?? "Nothing was put back. The card wasn't changed." }, undo: null })
    setDone({ outcome: result.value as BootRestoreOutcome, undo: null })
  }

  const undo = async (changeId: string) => {
    const outcome = await window.studio.undoChange(driveId, changeId)
    const text = outcome && outcome.status === 'done' ? 'Undone. The tools are as they were.' : 'Not all of it could be undone. Check the History tab before you take the card out.'
    setDone((d) => (d ? { ...d, undo: text } : d))
  }

  return (
    <section className="repair repair-tools" aria-labelledby="repair-tools-title">
      <h3 id="repair-tools-title">Missing or cut-off tools</h3>
      <p className="muted small">
        Tools are put back only from a whole copy of this card that you choose. Nothing is put back unless you say yes.
      </p>
      <p>
        <button type="button" className="outline" disabled={working || busy} onClick={() => void pick()}>
          Choose a card copy to compare tools
        </button>
      </p>
      {working && (
        <p className="muted small" role="status">
          Working…
        </p>
      )}
      {shown && 'problem' in shown && <p role="alert">{shown.problem}</p>}
      {shown && 'report' in shown && (
        <div className="repair-results" aria-live="polite">
          {shown.report.copy && <p className="muted small">Compared with {shown.report.copy}.</p>}
          {shown.report.notes.map((note) => (
            <p key={note} className="small">
              {note}
            </p>
          ))}
          {shown.report.offers.length > 0 && (
            <>
              <h3>Offers</h3>
              <ul className="rows">
                {shown.report.offers.map((offer) => (
                  <li key={offer.name}>
                    <div>
                      <span className="row-name">{offer.action === 'add' ? 'Put back' : 'Replace'} {offer.name}</span>
                      <span className="small block">{offer.why}</span>
                    </div>
                  </li>
                ))}
              </ul>
              {shown.report.planId && (
                <>
                  {shown.report.identity === 'unknown' && (
                    <>
                      <p className="small">{shown.report.identityNote}</p>
                      <p>
                        <label>
                          <input type="checkbox" checked={tick} onChange={(e) => setTick(e.target.checked)} /> This copy was made from this card.
                        </label>
                      </p>
                    </>
                  )}
                  <p className="warn-text">Nothing is written until you press Yes. The card's file is copied first, so Undo can put it back.</p>
                  <p>
                    <button
                      type="button"
                      className="primary"
                      disabled={working || busy || (shown.report.identity === 'unknown' && !tick)}
                      onClick={() => void apply(shown.report.planId!, tick)}
                    >
                      Yes, put these back
                    </button>
                  </p>
                </>
              )}
            </>
          )}
          {shown.report.changed.length > 0 && (
            <>
              <h3>Different from the copy</h3>
              <p className="muted small">These are not selected and are not put back.</p>
              <ul className="rows">
                {shown.report.changed.map((item) => (
                  <li key={item.name}>
                    <div>
                      <span className="row-name">{item.name}</span>
                      <span className="small block">{item.why}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {shown.report.named.length > 0 && (
            <>
              <h3>Only named</h3>
              <ul className="rows">
                {shown.report.named.map((item) => (
                  <li key={item.name}>
                    <div>
                      <span className="row-name">{item.name}</span>
                      <span className="small block">{item.why}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {done && <RepairDoneText done={done} onUndo={undo} onClose={() => setDone(null)} what="tools" />}
    </section>
  )
}

function RepairResults({ report, onYes, busy }: { report: RepairReport; onYes: (planId: string) => void; busy: boolean }) {
  return (
    <div className="repair-results" aria-live="polite">
      {report.copy && <p className="muted small">Compared with a checked copy of this card.</p>}
      {report.notes.map((note) => (
        <p key={note} className="small">
          {note}
        </p>
      ))}
      {report.tools.length > 0 && (
        <>
          <h3>Tools folder</h3>
          <p className="muted small">These are only named. Nothing is put back from the tools folder.</p>
          <ul className="rows">
            {report.tools.map((tool) => (
              <li key={tool.name}>
                <div>
                  <span className="row-name">{tool.name}</span>
                  <span className="small block">{tool.why}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {report.offers.length > 0 && (
        <>
          <h3>Offers</h3>
          <ul className="rows">
            {report.offers.map((offer) => (
              <li key={offer.name}>
                <div>
                  <span className="row-name">{offer.action === 'add' ? 'Put back' : 'Replace'} {offer.name}</span>
                  <span className="small block">{offer.why}</span>
                </div>
              </li>
            ))}
          </ul>
          {report.planId && (
            <p className="warn-text">
              Nothing is written until you press Yes. The card's files are copied first, so Undo can put them back.
            </p>
          )}
          {report.planId && (
            <p>
              <button type="button" className="primary" disabled={busy} onClick={() => onYes(report.planId!)}>
                Yes, put these back
              </button>
            </p>
          )}
        </>
      )}
      {report.named.length > 0 && (
        <>
          <h3>Only named</h3>
          <p className="muted small">These are not put back. The app can't tell which copy is right for them.</p>
          <ul className="rows">
            {report.named.map((item, i) => (
              <li key={`${item.name}-${i}`}>
                <div>
                  <span className="row-name">{item.name}</span>
                  <span className="small block">{item.why}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function RepairDoneText({ done, onUndo, onClose, what = 'start-up' }: { done: RepairDone; onUndo: (changeId: string) => void; onClose: () => void; what?: 'start-up' | 'tools' }) {
  const { outcome, undo } = done
  let text: string
  const noun = what === 'tools' ? 'The tools' : 'The start-up files'
  if (outcome.status === 'done') text = outcome.files === 0 ? `${noun} were already the same. Nothing changed.` : `${noun} are back. Eject the card safely before you take it out.`
  else if (outcome.status === 'interrupted') text = 'Not finished: put the card back in and press Undo or try again.'
  else if (outcome.status === 'refused') text = outcome.reason
  else text = "Nothing was put back. The card wasn't changed."
  return (
    <div className="repair-done" role="status">
      <p>{text}</p>
      {outcome.status === 'done' && outcome.check && outcome.check.lines.map((l) => <p key={l}>{l}</p>)}
      {(outcome.status === 'done' || outcome.status === 'interrupted') && outcome.changeId && undo === null && (
        <p>
          <button type="button" className="outline" onClick={() => onUndo(outcome.changeId!)}>
            Undo
          </button>
        </p>
      )}
      {undo !== null && <p role="status">{undo}</p>}
      <p>
        <button type="button" className="link" onClick={onClose}>
          Close
        </button>
      </p>
    </div>
  )
}

function StartUpScreen({ driveId, run, cancel, progress }: ToolScreenProps) {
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
      <RepairPanel driveId={driveId} run={run} busyNow={busy} />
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
