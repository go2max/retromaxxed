import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import { problemText } from '../index'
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

type Outcome = { status: 'refused'; reason: string } | { status: 'failed'; reason: 'busy' | 'card-gone' | 'cancelled' | 'failed' } | { status: 'checked'; report: PortMasterReport }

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
  yes: 'Yes, the menu reads it',
  no: 'No, the menu does not read it',
  'couldnt-tell': "Couldn't tell whether the menu reads it"
}

function Launcher({ launcher, label }: { launcher: LauncherReport; label: string }) {
  return (
    <div className="small">
      <p className="muted small">
        {label}: <span className="block">{launcher.file}</span>
      </p>
      <p className="small">
        Network check: {NETWORK[launcher.network]}. <span className="muted">{launcher.networkNote}</span>
      </p>
      <p className="small">Mentions autoinstall: {AUTOINSTALL[launcher.autoinstall]}</p>
    </div>
  )
}

function FolderRow({ folder }: { folder: AutoinstallFolder }) {
  const shown = folder.zips.length
  return (
    <li>
      <div>
        <span className="row-name">{folder.path}</span>
        <span className="muted small block">
          {folder.readable ? `${folder.zipCount} port zip${folder.zipCount === 1 ? '' : 's'}` : "Couldn't be read"}
          {folder.macFiles > 0 ? ` · ${folder.macFiles} Mac leftover file${folder.macFiles === 1 ? '' : 's'}` : ''}
        </span>
        <span className="muted small block">Read by the menu: {READ[folder.read]}</span>
        {folder.neededIn && (
          <span className="muted small block">Would need to be in: {folder.neededIn}</span>
        )}
        {shown > 0 && (
          <ul className="small">
            {folder.zips.map((name, index) => (
              <li key={`${index}-${name}`}>{name}</li>
            ))}
            {folder.zipCount > shown && <li className="muted">and {(folder.zipCount - shown).toLocaleString()} more</li>}
          </ul>
        )}
      </div>
    </li>
  )
}

function Partition({ part }: { part: PartitionReport }) {
  return (
    <section>
      <h3>{part.name}</h3>
      <p className={part.state === 'look' ? 'callout' : 'muted'}>{part.summary}</p>

      {part.copies.length > 0 && (
        <>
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
        </>
      )}

      {part.copies.length > 0 && (
        <>
          <h3>Which copy the menu runs</h3>
          <p>{part.menuCopy ? `Most likely ${part.menuCopy}.` : 'Not known from the card.'}</p>
          <p className="muted small">{part.menuReason}</p>
        </>
      )}

      {part.looseLauncher && <Launcher launcher={part.looseLauncher} label="Loose launcher next to the folder" />}

      {part.autoinstall.length > 0 && (
        <>
          <h3>Autoinstall folders</h3>
          <ul className="rows">
            {part.autoinstall.map((folder) => (
              <FolderRow key={folder.path} folder={folder} />
            ))}
          </ul>
        </>
      )}

      {part.findings.length > 0 && (
        <>
          <h3>Things to look at</h3>
          <ul>
            {part.findings.map((finding, index) => (
              <li key={index}>{finding}</li>
            ))}
          </ul>
        </>
      )}

      {part.next && <p className="muted small">{part.next}</p>}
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
    <div className="result" aria-live="polite">
      {report.notes.map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
      {report.partitions.length === 0 && <p>Nothing was checked.</p>}
      {report.partitions.map((part) => (
        <Partition key={part.name} part={part} />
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
    setOutcome(value.status === 'refused' ? { status: 'refused', reason: value.reason } : { status: 'checked', report: value.report })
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
