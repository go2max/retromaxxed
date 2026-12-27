import { useEffect } from 'react'
import type { BackupOutcome, BackupPlan, BackupSummary } from '../../core/types'
import { formatSize } from './format'
import type { BackupView, Loaded } from './useBackup'

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const SHOWN_MISSED = 10

function files(count: number): string {
  return count === 1 ? '1 file' : `${count.toLocaleString()} files`
}

type FailureReason = Extract<BackupOutcome, { status: 'failed' }>['reason']

const FAILURES: Record<FailureReason, string> = {
  'card-removed': 'The card was unplugged, so no backup was saved. Plug it back in and try again.',
  'disk-full': 'This computer ran out of space, so no backup was saved.',
  'unsafe-folder': 'The backup folder is on the card itself, so nothing was saved. A backup needs to be on your computer.',
  other: "Something went wrong and no backup was saved. Your card wasn't changed."
}

function Result({ outcome }: { outcome: BackupOutcome }) {
  switch (outcome.status) {
    case 'complete':
      return (
        <p className="result">
          Backup finished and checked. {files(outcome.files)}, {formatSize(outcome.bytes)}.
        </p>
      )
    case 'incomplete':
      return (
        <div className="callout result" role="status">
          <p>Some files couldn't be read, so this backup is incomplete.</p>
          <ul className="missed">
            {outcome.missed.slice(0, SHOWN_MISSED).map((name) => (
              <li key={name}>
                <code>{name}</code>
              </li>
            ))}
          </ul>
          {outcome.missed.length > SHOWN_MISSED && (
            <p className="muted">and {(outcome.missed.length - SHOWN_MISSED).toLocaleString()} more</p>
          )}
        </div>
      )
    case 'nothing':
      return <p className="result">There was nothing to back up on this card.</p>
    case 'failed':
      return <p className="result">{FAILURES[outcome.reason]}</p>
  }
}

function PlanRows({ plan }: { plan: BackupPlan }) {
  return (
    <>
      <ul className="rows">
        <li>
          <span className="row-name">Saves</span>
          <span className="figure">{files(plan.saves.files)}</span>
        </li>
        <li>
          <span className="row-name">Start-up and hardware files</span>
          <span className="figure">{files(plan.boot.files)}</span>
        </li>
      </ul>
      {plan.notes.map((note) => (
        <p className="muted note" key={note}>
          {note}
        </p>
      ))}
    </>
  )
}

function Backups({ list, onOpen }: { list: Loaded<BackupSummary[]> | null; onOpen: () => void }) {
  return (
    <section className="section">
      <h3>Earlier backups</h3>
      {!list || list.status === 'loading' ? (
        <p className="muted">Looking for earlier backups…</p>
      ) : list.status === 'error' ? (
        <p className="muted">Couldn't look for earlier backups.</p>
      ) : list.value.length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <ul className="rows">
          {list.value.map((b) => (
            <li key={b.name}>
              <div>
                <span className="row-name">{WHEN.format(new Date(b.created))}</span>
                {!b.complete && <span className="warn-text"> Incomplete</span>}
              </div>
              <span className="figure">{formatSize(b.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
      <p>
        <button className="link" onClick={onOpen}>
          Open backup folder
        </button>
      </p>
    </section>
  )
}

export function BackupTab({ view, busy }: { view: BackupView; busy: boolean }) {
  const { ensureLoaded } = view
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  const { plan, backups, running, progress, outcome, announcement, start, openFolder } = view

  return (
    <>
      <p>Copies your saves and start-up files to this computer. Your card isn't changed.</p>

      <section className="section">
        <h3>What will be copied</h3>
        {!plan || plan.status === 'loading' ? (
          <p className="muted">Reading the card…</p>
        ) : plan.status === 'error' ? (
          <p className="muted">Couldn't count the files on this card. Your card wasn't changed.</p>
        ) : (
          <PlanRows plan={plan.value} />
        )}
      </section>

      <section className="section">
        <div>
          <button className="primary" disabled={running || busy} onClick={() => void start()}>
            Back up now
          </button>
        </div>
        {running && (
          <div className="backup-progress">
            {progress ? (
              <progress max={progress.total || 1} value={progress.done} aria-label="Backup progress" />
            ) : (
              <progress aria-label="Backup progress" />
            )}
            <p className="muted">
              {progress ? `Copying ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} files…` : 'Starting…'}
            </p>
          </div>
        )}
        {outcome && <Result outcome={outcome} />}
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>
      </section>

      <Backups list={backups} onOpen={openFolder} />

      <p className="muted">Backups can include personal details, such as Wi-Fi names or passwords. Check before sharing one.</p>
    </>
  )
}
