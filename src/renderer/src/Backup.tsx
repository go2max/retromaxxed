import { useEffect, useState } from 'react'
import type { BackupCheckRecord, BackupOutcome, BackupPlan, BackupSummary, SettingsArchive, SettingsGroup } from '../../core/types'
import { formatSize } from './format'
import './backup-settings.css'
import type { CheckState, ChecksView } from './useChecks'
import type { BackupView, Loaded } from './useBackup'
import { BackupRestorePanel } from './BackupRestore'
import { StartUpRestorePanel } from './StartUpRestore'
import { BackupPlace, useBackupPlace } from './BackupPlace'

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const SHOWN_MISSED = 10
const SHOWN_PROBLEMS = 5

function files(count: number): string {
  return count === 1 ? '1 file' : `${count.toLocaleString()} files`
}

/** What the earlier-backups row says about BIOS files. An unreadable manifest is said so, not shown as none. */
function biosLine(bios: BackupSummary['bios']): string {
  if (bios === undefined) return ''
  if (bios === 'unreadable') return "BIOS files: couldn't be read from this backup."
  if (bios.files === 0) return 'BIOS files: none.'
  return `BIOS files: ${files(bios.files)}, ${formatSize(bios.bytes)}.`
}

type FailureReason = Extract<BackupOutcome, { status: 'failed' }>['reason']

const FAILURES: Record<FailureReason, string> = {
  'card-removed': 'The card was unplugged, so no backup was saved. Plug it back in and try again.',
  'disk-full': 'This computer ran out of space, so no backup was saved.',
  'unsafe-folder': 'The backup folder is on the card itself, so nothing was saved. A backup needs to be on your computer.',
  'only-damaged-settings':
    'The only thing on this card to back up was a damaged settings backup, which was left out. Nothing was saved. Make a new settings backup on the handheld.',
  'place-missing':
    "The backup folder isn't there, so nothing was saved and nothing was put in another folder. Plug the disk in or let the synced folder come back, then look again, or use the old place for now.",
  'place-unusable': "The backup folder can't be used right now, so nothing was saved. Check where backups are kept above.",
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
    case 'incomplete': {
      const settingsDamaged = outcome.missed.some((name) => name.startsWith('settings/'))
      return (
        <div className="callout result" role="status">
          <p>Some files couldn't be read, so this backup is incomplete.</p>
          {settingsDamaged && (
            <p>
              The handheld settings on this card are damaged or cut off. They were left out, so they are not in this backup.
              Make a new settings backup on the handheld.
            </p>
          )}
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
    }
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
          <span className="row-name">BIOS files</span>
          <span className="figure">{files(plan.bios.files)}</span>
        </li>
        <li>
          <span className="row-name">Start-up and hardware files</span>
          <span className="figure">{files(plan.boot.files)}</span>
        </li>
        <li>
          <span className="row-name">Handheld settings</span>
          <span className="figure">{files(plan.settings.files)}</span>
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

/** The steps to make a settings backup on the handheld. Menu names are confirmed for ArkOS and dArkOS only. */
function MakeSteps() {
  return (
    <>
      <ol className="steps">
        <li>On the handheld, open Options.</li>
        <li>Choose Advanced.</li>
        <li>
          Choose Backup ArkOS Settings. On dArkOS, the item is called Backup dArkOS Settings.
        </li>
        <li>Wait until it says it has finished. The file is saved as backup/arkosbackup.tar.gz on the games card (EASYROMS).</li>
        <li>Put the card back in this computer, then open this tab again.</li>
      </ol>
      <p className="muted small">
        The menu names are confirmed for ArkOS and dArkOS. They are not confirmed for dArkOSRE, so look for a similar Backup item
        under Advanced there.
      </p>
    </>
  )
}

/** The steps to put the archive back. Restoring an ArkOS archive on dArkOS is not confirmed, so the window says so. */
function RestoreSteps() {
  return (
    <>
      <ol className="steps">
        <li>
          Copy arkosbackup.tar.gz into the backup folder on the games card (EASYROMS, backup). Do not unzip it.
        </li>
        <li>
          Put the card in the handheld. Choose Options, then Advanced, then Restore ArkOS Settings. On dArkOS, the item is called
          Restore dArkOS Settings. Older ArkOS instructions call it Restore Settings.
        </li>
        <li>Follow the screens, and restart the handheld when it asks.</li>
      </ol>
      <p className="muted small">
        Restoring an ArkOS archive on dArkOS is not confirmed. If you are not sure, try it on a spare card first.
      </p>
    </>
  )
}

function GroupsView({ groups }: { groups: SettingsGroup[] }) {
  const withFiles = groups.filter((g) => g.files > 0)
  return (
    <>
      <ul className="rows">
        {groups.map((g) => (
          <li key={g.id}>
            <span className="row-name">{g.label}</span>
            <span className="figure">{g.files === 0 ? 'None found' : `${files(g.files)}, ${formatSize(g.bytes)}`}</span>
          </li>
        ))}
      </ul>
      <details>
        <summary>Show file names</summary>
        {withFiles.map((g) => (
          <div key={g.id} className="settings-names">
            <p className="muted small">{g.label}</p>
            <ul className="names">
              {g.names.map((n, i) => (
                <li key={`${i}-${n.name}`}>
                  <code>{n.name}</code> <span className="muted small">{formatSize(n.size)}</span>
                </li>
              ))}
            </ul>
            {g.files > g.names.length && (
              <p className="muted small">and {(g.files - g.names.length).toLocaleString()} more</p>
            )}
          </div>
        ))}
      </details>
      <p className="muted small">
        The groups are worked out from file names, so they are a best guess. No file's contents are shown.
      </p>
    </>
  )
}

function ArchiveView({ archive }: { archive: SettingsArchive }) {
  const madeOn = WHEN.format(new Date(archive.madeOn))
  const old = archive.oldReasons.length > 0
  if (archive.state === 'unlisted') {
    return (
      <div className="settings-archive">
        <p>
          <span className="row-name">Made on {madeOn}</span> <span className="muted small">(the date of the file on the card)</span>
        </p>
        <div className="callout" role="status">
          <p>We couldn't list what's inside: {archive.listing}</p>
          <p className="muted">The file is copied byte for byte and counted. Only the list of its files is missing.</p>
        </div>
      </div>
    )
  }
  if (archive.state === 'damaged') {
    return (
      <div className="settings-archive">
        <p className="muted">On {archive.label}. The file is dated {madeOn}.</p>
        <div className="callout" role="status">
          <p>This settings backup is damaged or cut off. It isn't counted, and it was left out of the backup.</p>
          <p className="muted">{archive.damage}</p>
        </div>
        <details open>
          <summary>How to make a new one on the handheld</summary>
          <MakeSteps />
        </details>
      </div>
    )
  }
  return (
    <div className="settings-archive">
      <p>
        <span className="row-name">Made on {madeOn}</span> <span className="muted small">(the date of the file on the card)</span>
      </p>
      {old && (
        <div className="callout" role="status">
          <p>This is old.</p>
          <ul>
            {archive.oldReasons.includes('older-than-30-days') && <li>It is more than 30 days old.</li>}
            {archive.oldReasons.includes('older-than-newest-save') && archive.newestSave && (
              <li>It is older than the newest save on this card, which is dated {WHEN.format(new Date(archive.newestSave))}.</li>
            )}
          </ul>
          <p>Make a new one on the handheld before you rely on it.</p>
        </div>
      )}
      <GroupsView groups={archive.groups} />
      <details open={old}>
        <summary>How to make a new one on the handheld</summary>
        <MakeSteps />
      </details>
    </div>
  )
}

function SettingsSection({ plan }: { plan: Loaded<BackupPlan> | null }) {
  const archives = plan?.status === 'ready' ? plan.value.settings.archives : []
  return (
    <section className="section">
      <h3>Handheld settings</h3>
      <p className="muted">
        The settings archive is private. It can hold Wi-Fi names and passwords. Don't share it, and check it before you copy it
        anywhere.
      </p>
      {!plan || plan.status === 'loading' ? (
        <p className="muted">Reading the card…</p>
      ) : plan.status === 'error' ? (
        <p className="muted">Couldn't look for the settings backup on this card.</p>
      ) : archives.length === 0 ? (
        <>
          <p>No settings backup is on this card yet.</p>
          <details open>
            <summary>How to make one on the handheld</summary>
            <MakeSteps />
          </details>
        </>
      ) : (
        archives.map((archive) => <ArchiveView key={archive.label} archive={archive} />)
      )}
      <details>
        <summary>How to put it back on the handheld</summary>
        <RestoreSteps />
      </details>
    </section>
  )
}

function CheckResult({ state }: { state: CheckState | undefined }) {
  if (!state || state.status === 'checking') return null
  if (state.status === 'error') {
    return (
      <p className="muted check-result" role="status">
        Couldn't check this backup. Try again in a moment.
      </p>
    )
  }
  const { result } = state
  if (result.status === 'good') {
    return (
      <p className="muted check-result" role="status">
        {result.files === 1 ? 'The only file is fine.' : `All ${result.files.toLocaleString()} files are fine.`}
      </p>
    )
  }
  if (result.status === 'no-record') {
    return (
      <div className="callout check-result" role="status">
        <p>There is no list inside this backup, so its files can't be checked. It isn't shown as intact.</p>
      </div>
    )
  }
  if (result.status === 'stopped') {
    return (
      <p className="muted check-result" role="status">
        Check stopped. Nothing was changed.
      </p>
    )
  }
  if (result.status === 'damaged') {
    return (
      <div className="callout check-result" role="status">
        <p>This backup is damaged.</p>
        <ul className="problems">
          {result.problems.slice(0, SHOWN_PROBLEMS).map((problem, i) => (
            <li key={i}>{problem}</li>
          ))}
        </ul>
        {result.problems.length > SHOWN_PROBLEMS && (
          <p className="muted">and {(result.problems.length - SHOWN_PROBLEMS).toLocaleString()} more</p>
        )}
      </div>
    )
  }
  // Missing backups leave the list when it reloads, so the note is shown above the list instead.
  return null
}

const LAST_CHECK: Record<BackupCheckRecord['status'], string> = {
  good: 'intact',
  damaged: 'damaged',
  'no-record': 'no record'
}

function Backups({
  driveId,
  list,
  onOpen,
  checks,
  disabled
}: {
  driveId: string
  list: Loaded<BackupSummary[]> | null
  onOpen: () => void
  checks: ChecksView
  disabled: boolean
}) {
  const [restoring, setRestoring] = useState<string | null>(null)
  const [bootRestoring, setBootRestoring] = useState<string | null>(null)
  const shown = list?.status === 'ready' ? list.value : []
  const shownNames = new Set(shown.map((b) => b.name))
  const gone = Object.entries(checks.checks).some(
    ([name, state]) => state.status === 'done' && state.result.status === 'missing' && !shownNames.has(name)
  )
  const { current } = checks
  const checkDisabled = disabled || checks.running

  return (
    <section className="section">
      <h2>Earlier backups</h2>
      {!list || list.status === 'loading' ? (
        <p className="muted">Looking for earlier backups…</p>
      ) : list.status === 'error' ? (
        <p className="muted">Couldn't look for earlier backups.</p>
      ) : shown.length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <>
          <div className="verify-all">
            {checks.running ? (
              <button className="outline" disabled={checks.stopping} onClick={checks.stop}>
                {checks.stopping ? 'Stopping…' : 'Stop'}
              </button>
            ) : (
              <button className="outline" disabled={checkDisabled} onClick={() => checks.checkAll(shown.map((b) => b.name))}>
                Verify all
              </button>
            )}
          </div>
          {current && (
            <div className="backup-progress check-progress">
              {current.progress ? (
                <progress max={current.progress.total || 1} value={current.progress.done} aria-label="Check progress" />
              ) : (
                <progress aria-label="Check progress" />
              )}
              <p className="muted">
                {current.progress
                  ? `Checking ${current.name}: ${formatSize(current.progress.done)} of ${formatSize(current.progress.total)} read.`
                  : `Checking ${current.name}…`}
              </p>
            </div>
          )}
          <ul className="rows">
            {shown.map((b) => {
              const state = checks.checks[b.name]
              const checking = state?.status === 'checking'
              const when = WHEN.format(new Date(b.created))
              const record = checks.last[b.name]
              return (
                <li key={b.name} className="backup-row">
                  <div>
                    <span className="row-name">{when}</span>
                    {!b.complete && <span className="warn-text"> Incomplete</span>}
                    <p className="muted small">{biosLine(b.bios)}</p>
                    {!state && record && (
                      <p className="muted check-result">
                        Last checked {WHEN.format(new Date(record.checkedAt))}: {LAST_CHECK[record.status]}.
                      </p>
                    )}
                    <CheckResult state={state} />
                  </div>
                  <span className="row-side">
                    <span className="figure">{formatSize(b.bytes)}</span>
                    <button
                      className="outline"
                      disabled={checking || checkDisabled}
                      aria-label={`Verify backup from ${when}`}
                      onClick={() => checks.check(b.name)}
                    >
                      {checking ? 'Verifying…' : 'Verify'}
                    </button>
                    <button
                      className="outline"
                      disabled={checking || checkDisabled || restoring !== null}
                      aria-label={`Put saves back from backup of ${when}`}
                      onClick={() => setRestoring(b.name)}
                    >
                      Put saves back
                    </button>
                    <button
                      className="outline"
                      disabled={checking || checkDisabled || restoring !== null || bootRestoring !== null}
                      aria-label={`Put start-up files back from backup of ${when}`}
                      onClick={() => setBootRestoring(b.name)}
                    >
                      Put start-up files back
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
          {bootRestoring && shown.find((b) => b.name === bootRestoring) && (
            <StartUpRestorePanel
              driveId={driveId}
              name={bootRestoring}
              when={WHEN.format(new Date(shown.find((b) => b.name === bootRestoring)!.created))}
              onClose={() => setBootRestoring(null)}
            />
          )}
          {restoring && shown.find((b) => b.name === restoring) && (
            <BackupRestorePanel
              key={`${driveId}|${restoring}`}
              driveId={driveId}
              name={restoring}
              when={WHEN.format(new Date(shown.find((b) => b.name === restoring)!.created))}
              onClose={() => setRestoring(null)}
            />
          )}
        </>
      )}
      {gone && (
        <p className="muted check-result" role="status">
          This backup is no longer in the folder.
        </p>
      )}
      <p>
        <button className="link" onClick={onOpen}>
          Open backup folder
        </button>
      </p>
    </section>
  )
}

export function BackupTab({
  driveId,
  view,
  busy,
  checks
}: {
  driveId: string
  view: BackupView
  busy: boolean
  checks: ChecksView
}) {
  const { ensureLoaded } = view
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  const { plan, backups, running, progress, outcome, announcement, start, openFolder } = view
  const place = useBackupPlace()
  // The sample card keeps its backups in its own temporary folder, so only real cards wait for the chosen place.
  const placeReady = driveId === 'sample' || place.status === null || place.status.kind === 'ok'

  return (
    <>
      <p>
        Copies your saves, BIOS files, settings and start-up files to this computer. Your card isn't changed. Games aren't
        included.
      </p>
      <p className="muted">To see each save, keep its earlier versions or put one back, use the Saves tab.</p>

      <BackupPlace status={place.status} setStatus={place.setStatus} refresh={place.refresh} />

      <section className="section">
        <h2>What will be copied</h2>
        {!plan || plan.status === 'loading' ? (
          <p className="muted">Reading the card…</p>
        ) : plan.status === 'error' ? (
          <p className="muted">Couldn't count the files on this card. Your card wasn't changed.</p>
        ) : (
          <PlanRows plan={plan.value} />
        )}
      </section>

      <SettingsSection plan={plan} />

      <section className="section">
        <div>
          <button className="primary" disabled={running || busy || !placeReady} onClick={() => void start()}>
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

      {placeReady ? (
        <Backups driveId={driveId} list={backups} onOpen={openFolder} checks={checks} disabled={busy} />
      ) : (
        <section className="section">
          <h2>Earlier backups</h2>
          <p className="muted">They can't be listed while the backup folder is not available. Nothing was removed.</p>
        </section>
      )}

      <p className="muted">Backups can include personal details, such as Wi-Fi names or passwords. Check before sharing one.</p>
    </>
  )
}
