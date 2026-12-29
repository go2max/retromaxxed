import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { problemText } from '../index'
import './tool.css'
import type {
  AutoinstallFolder,
  AutoinstallStep,
  CheckResult,
  LauncherReport,
  NetworkAnswer,
  PartitionReport,
  PortMasterReport
} from '../../../../core/portmaster-check'
import type { ToolResult } from '../../../../core/tool-types'

/** A port script or folder that is not complete, from the bytes on the card. Plain sentences only. */
interface PortFinding {
  file: string
  problems: { code: string; text: string; hint: boolean }[]
}

type Outcome = { status: 'refused'; reason: string } | { status: 'failed'; reason: 'busy' | 'card-gone' | 'cancelled' | 'failed' } | { status: 'checked'; report: PortMasterReport; portFiles: PortFinding[] }

const NETWORK: Record<NetworkAnswer, string> = {
  'needs-wifi': 'Needs Wi-Fi',
  'no-check-found': 'No network check found',
  'couldnt-tell': "Couldn't tell"
}

const AUTOINSTALL: Record<AutoinstallStep, string> = {
  yes: 'Yes',
  no: 'No',
  'couldnt-tell': "Couldn't tell"
}

const READ: Record<AutoinstallStep, string> = {
  yes: 'Most likely read by the menu',
  no: 'Most likely not read by the menu',
  'couldnt-tell': "Couldn't tell whether the menu reads it"
}

function Launcher({ launcher, label }: { launcher: LauncherReport; label: string }) {
  return (
    <div className="small">
      <p className="muted small">
        {label}: {launcher.file}
      </p>
      <p className="small">
        Network check: {NETWORK[launcher.network]}. <span className="muted">{launcher.networkNote}</span>
      </p>
      <p className="small">
        Autoinstall: {AUTOINSTALL[launcher.autoinstall]}. <span className="muted">{launcher.autoinstallNote}</span>
      </p>
      {launcher.incomplete && <p className="small warn-text">This PortMaster looks incomplete.</p>}
    </div>
  )
}

function NameList({ names, count, noun }: { names: string[]; count: number; noun: string }) {
  if (count === 0) return null
  return (
    <details className="small">
      <summary>
        {count.toLocaleString()} {noun}
        {count === 1 ? '' : 's'}: show names
      </summary>
      <ul>
        {names.map((name, index) => (
          <li key={`${index}-${name}`}>{name}</li>
        ))}
        {count > names.length && <li className="muted">and {(count - names.length).toLocaleString()} more</li>}
      </ul>
    </details>
  )
}

function FolderRow({ folder }: { folder: AutoinstallFolder }) {
  const parts = [
    folder.readable ? `${folder.zipCount} port zip${folder.zipCount === 1 ? '' : 's'}` : "Couldn't be read",
    folder.runtimeCount > 0 ? `${folder.runtimeCount} runtime file${folder.runtimeCount === 1 ? '' : 's'} (.squashfs)` : null,
    folder.macFiles > 0 ? `${folder.macFiles} Mac leftover file${folder.macFiles === 1 ? '' : 's'}` : null
  ].filter(Boolean)
  return (
    <li>
      <div>
        <span className="row-name">{folder.path}</span>
        <span className="muted small block">{parts.join(' · ')}</span>
        <span className="muted small block">{READ[folder.read]}</span>
        {folder.neededIn && <span className="muted small block">Would need to be in: {folder.neededIn}</span>}
        <NameList names={folder.zips} count={folder.zipCount} noun="port zip" />
        <NameList names={folder.runtimes} count={folder.runtimeCount} noun="runtime file" />
      </div>
    </li>
  )
}

function Partition({ part, named }: { part: PartitionReport; named: boolean }) {
  const hasDetails = part.copies.length > 0 || part.looseLauncher !== null || part.autoinstall.length > 0
  return (
    <section className="pm-part">
      {named && <h3>{part.name}</h3>}
      <p className={part.state === 'look' ? 'callout' : undefined}>{part.summary}</p>

      {part.findings.length > 0 && (
        <div>
          <h3>Things to look at</h3>
          <ul className="rows pm-findings">
            {part.findings.map((finding, index) => (
              <li key={index}>{finding}</li>
            ))}
          </ul>
        </div>
      )}
      {part.next && <p className="muted">{part.next}</p>}

      {hasDetails && (
        <details className="pm-details">
          <summary>What was read</summary>
          {part.copies.length > 0 && (
            <div>
              <h3>Which copy the menu runs</h3>
              <p>{part.menuCopy ?? 'Not known from the card.'}</p>
              <p className="muted small">{part.menuReason}</p>
            </div>
          )}
          {part.copies.length > 0 && (
            <div>
              <h3>Copies on the card</h3>
              <ul className="rows">
                {part.copies.map((copy) => (
                  <li key={copy.path}>
                    <div>
                      <span className="row-name">{copy.path}</span>
                      <span className="muted small block">{copy.version ? `Version ${copy.version}` : 'Version unknown'}</span>
                      <Launcher launcher={copy.launcher} label="Launcher" />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {part.looseLauncher && <Launcher launcher={part.looseLauncher} label="Loose launcher next to the folder" />}
          {part.autoinstall.length > 0 && (
            <div>
              <h3>Autoinstall folders</h3>
              <ul className="rows">
                {part.autoinstall.map((folder) => (
                  <FolderRow key={folder.path} folder={folder} />
                ))}
              </ul>
            </div>
          )}
        </details>
      )}
    </section>
  )
}

function Result({ outcome, onAgain }: { outcome: Outcome; onAgain: () => void }) {
  if (outcome.status === 'refused' || outcome.status === 'failed') {
    const text = outcome.status === 'refused' ? outcome.reason : problemText({ ok: false, reason: outcome.reason })
    return (
      <div className="callout result" role="status">
        <p>{text}</p>
        <p>
          <button type="button" className="outline" onClick={onAgain}>
            Check again
          </button>
        </p>
      </div>
    )
  }
  const { report } = outcome
  return (
    <div className="result pm-result" aria-live="polite">
      {outcome.portFiles.length > 0 && (
        <section aria-labelledby="pm-incomplete">
          <h3 id="pm-incomplete">Ports that are not complete</h3>
          {outcome.portFiles.map((finding) => (
            <article key={finding.file} className="pm-finding">
              <p>{finding.file}</p>
              {finding.problems.map((p) => (
                <p key={p.text} className="small">
                  {p.hint ? <span className="muted">Hint only: </span> : null}
                  {p.text}
                </p>
              ))}
            </article>
          ))}
          <p className="muted small">The app does not download anything. The black screen can also be looked at with the Black screen tool.</p>
        </section>
      )}
      {report.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {report.partitions.length === 0 && <p>Nothing was checked.</p>}
      {report.partitions.map((part) => (
        <Partition key={part.name} part={part} named={report.partitions.length > 1} />
      ))}
      <p>
        <button type="button" className="outline" onClick={onAgain}>
          Check again
        </button>
      </p>
    </div>
  )
}

function Screen({ run, cancel }: ToolScreenProps) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const check = async () => {
    setBusy(true)
    setOutcome(null)
    let result: ToolResult
    try {
      result = await run('check')
    } catch {
      result = { ok: false, reason: 'failed' }
    }
    setBusy(false)
    if (!result.ok) {
      setOutcome({ status: 'failed', reason: result.reason })
      return
    }
    const value = result.value as CheckResult
    setOutcome(
      value.status === 'refused'
        ? { status: 'refused', reason: value.reason }
        : { status: 'checked', report: value.report, portFiles: (value as { portFiles?: PortFinding[] }).portFiles ?? [] }
    )
  }

  return (
    <div>
      {!outcome && !busy && (
        <p>
          <button type="button" className="primary" onClick={() => void check()}>
            Check PortMaster
          </button>
        </p>
      )}
      {busy && (
        <p>
          <span className="muted small">Looking at the card. Nothing is changed. </span>
          <button type="button" className="outline" onClick={cancel}>
            Stop
          </button>
        </p>
      )}
      {outcome && <Result outcome={outcome} onAgain={() => void check()} />}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'portmaster-check',
  title: 'Check PortMaster',
  summary: 'Only reads the card. Shows which PortMaster copy the menu most likely runs, and what might stop its autoinstall.',
  group: 'Check and repair',
  Screen
}
