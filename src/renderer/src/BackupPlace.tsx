import { useCallback, useEffect, useState } from 'react'
import type { PlaceChoice, PlaceMove, PlaceRemoval, PlaceStatus } from '../../core/types'
import { formatSize } from './format'

/** Where backups and save copies are kept. The window gets a name and the free space; paths stay in the app. */

const REFUSED: Record<string, string> = {
  missing: 'That folder is not there. A synced folder may be offline, or a disk may not be plugged in.',
  unreadable: "That folder couldn't be read, so it can't be checked. Nothing was changed.",
  'not-folder': 'That is not a folder.',
  link: 'That folder is a link to another place. Pick the real folder instead.',
  'on-card': 'That folder is on a card or a removable drive. Backups must be kept on this computer.',
  'inside-app': 'That folder is inside the app. Pick a folder outside it.',
  network: 'That is a network place. It is not supported; pick a folder on this computer.',
  'not-writable': "The app can't write to that folder, so it was not chosen.",
  'other-computer': 'That folder was written by another computer. Two computers writing to one synced folder is not supported.',
  'mark-unreadable': "The folder's mark file couldn't be read, so it can't be used safely.",
  overlap: 'That folder is inside the current backup folder, or the current one is inside it. Pick a separate folder.'
}

const PROBLEM_WORDS: Record<string, string> = {
  'disk-full': 'The disk filled up. The old place still counts and nothing was lost. Free some space and run it again; it continues where it stopped.',
  cancelled: 'Stopped. The old place still counts and nothing was lost. Run it again to continue.',
  checks: 'Some files could not be copied and checked, so the folder was not changed. The old place still counts and nothing was lost.',
  other: 'The move did not finish. The old place still counts and nothing was lost.'
}

function files(count: number): string {
  return count === 1 ? '1 file' : `${count.toLocaleString()} files`
}

function placeLine(status: PlaceStatus): string {
  return status.isDefault ? 'The default folder' : 'Your chosen folder'
}

export function useBackupPlace() {
  const [status, setStatus] = useState<PlaceStatus | null>(null)
  // False until the first answer: until then the folder is still being looked at, not unreadable.
  const [failed, setFailed] = useState(false)
  const refresh = useCallback(async () => {
    try {
      setStatus(await window.studio.backupPlaceStatus())
      setFailed(false)
    } catch {
      setStatus(null)
      setFailed(true)
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { status, failed, setStatus, refresh }
}

export function BackupPlace({ status, failed = false, setStatus, refresh }: { status: PlaceStatus | null; failed?: boolean; setStatus: (s: PlaceStatus) => void; refresh: () => Promise<void> }) {
  const [choice, setChoice] = useState<PlaceChoice | null>(null)
  const [moving, setMoving] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<PlaceMove | null>(null)
  const [removal, setRemoval] = useState<PlaceRemoval | null>(null)
  const [working, setWorking] = useState(false)

  const choose = async () => {
    setResult(null)
    setRemoval(null)
    setWorking(true)
    try {
      const picked = await window.studio.backupPlaceChoose()
      setChoice(picked.outcome === 'cancelled' ? null : picked)
    } finally {
      setWorking(false)
    }
  }

  const confirm = async () => {
    setWorking(true)
    setMoving({ done: 0, total: 0 })
    const stop = window.studio.onBackupPlaceProgress((p) => setMoving(p))
    try {
      const outcome = await window.studio.backupPlaceConfirm(true)
      setResult(outcome)
      if (outcome.outcome === 'switched') {
        setChoice(null)
        setStatus(outcome.status)
      }
      if (outcome.outcome === 'stopped') await refresh()
    } catch {
      setResult({ outcome: 'stopped', reason: 'other', copied: 0, kept: 0, problems: [], problemCount: 0 })
    } finally {
      stop()
      setMoving(null)
      setWorking(false)
    }
  }

  const removeOld = async () => {
    setWorking(true)
    try {
      setRemoval(await window.studio.backupPlaceRemoveOld())
      await refresh()
    } finally {
      setWorking(false)
    }
  }

  if (!status) {
    return (
      <section className="section">
        <h2>Where backups are kept</h2>
        <p className="muted">{failed ? "Couldn't read where backups are kept. Nothing was changed." : 'Looking at the backup folder…'}</p>
      </section>
    )
  }

  const pending = choice?.outcome === 'picked' ? choice : null
  return (
    <section className="section place">
      <h2>Where backups are kept</h2>

      {status.kind === 'ok' && (
        <p>
          {placeLine(status)}: <strong>{status.name}</strong>
          {status.freeBytes !== null ? `, ${formatSize(status.freeBytes)} free` : ', free space unknown'}.
        </p>
      )}
      {status.kind === 'missing' && (
        <div className="callout" role="status">
          <p>
            The folder <strong>{status.name}</strong> is not there. A synced folder may be offline, or a disk may not be plugged in.
          </p>
          <p>Nothing was saved, and nothing was put in another folder.</p>
          <div className="place-actions">
            {status.canUsePrevious && (
              <button onClick={() => void window.studio.backupPlaceUsePrevious().then(setStatus)} disabled={working}>
                Use {status.previousName} for now
              </button>
            )}
            <button onClick={() => void window.studio.backupPlaceLookAgain().then(setStatus)} disabled={working}>
              Look again
            </button>
          </div>
        </div>
      )}
      {status.kind === 'unusable' && (
        <div className="callout" role="status">
          <p>{REFUSED[status.reason ?? ''] ?? "The folder can't be used right now. Nothing was saved there."}</p>
          <div className="place-actions">
            {status.canUsePrevious && (
              <button onClick={() => void window.studio.backupPlaceUsePrevious().then(setStatus)} disabled={working}>
                Use {status.previousName} for now
              </button>
            )}
            <button onClick={() => void window.studio.backupPlaceLookAgain().then(setStatus)} disabled={working}>
              Look again
            </button>
          </div>
        </div>
      )}
      {status.kind === 'settings-unreadable' && (
        <p className="callout">
          The app's settings couldn't be read, so backup folders are closed until they can be. Nothing was changed.
        </p>
      )}

      {!pending && status.kind !== 'settings-unreadable' && (
        <div>
          <button onClick={() => void choose()} disabled={working || moving !== null}>
            Choose another folder…
          </button>
        </div>
      )}

      {choice?.outcome === 'refused' && <p className="callout">{REFUSED[choice.reason] ?? "That folder can't be used."}</p>}

      {pending && (
        <div className="callout place-warning" role="region" aria-label="Before you use this folder">
          <p>
            Use <strong>{pending.name}</strong>
            {pending.freeBytes !== null ? `, ${formatSize(pending.freeBytes)} free` : ''}, for backups and save copies?
          </p>
          <p>
            Backups can hold Wi-Fi passwords, account tokens, BIOS files and games. A sync service such as Dropbox, iCloud or
            Google Drive will upload them. Saves can hold a name typed in a game, and whoever can open this folder can read them.
          </p>
          <p>Use this folder from one computer only. Two computers writing to one synced folder isn't supported.</p>
          {pending.viaLink && <p className="muted">The folder you picked is a link. The real folder, {pending.name}, is used.</p>}
          {pending.sameAsNow && <p className="muted">This is already the folder in use.</p>}
          {!pending.sameAsNow && pending.copies > 0 && (
            <p>
              {files(pending.copies)} from the current folder will be copied here. Each copy is checked against its original.
              The old copies stay until you choose to remove them.
            </p>
          )}
          {!pending.sameAsNow && pending.unreadable > 0 && (
            <p>Some files in the current folder couldn't be read, so the move will stop and the current folder stays in use.</p>
          )}
          <div className="place-actions">
            <button className="primary" onClick={() => void confirm()} disabled={working || pending.sameAsNow}>
              Yes, use this folder
            </button>
            <button onClick={() => { setChoice(null); void window.studio.backupPlaceCancelChoice() }} disabled={working}>
              Not now
            </button>
          </div>
        </div>
      )}

      {moving && (
        <div className="backup-progress">
          <progress max={moving.total || 1} value={moving.done} aria-label="Copying backups" />
          <p className="muted">
            {moving.total > 0 ? `Copied ${moving.done.toLocaleString()} of ${moving.total.toLocaleString()} bytes…` : 'Reading the folder…'}
          </p>
          <button onClick={() => void window.studio.backupPlaceStop()}>Stop</button>
        </div>
      )}

      {result?.outcome === 'switched' && (
        <div className="result" role="status">
          <p>
            Now kept in <strong>{status.name}</strong>. {result.copied > 0 ? `${files(result.copied)} copied and checked against the originals (size and content).` : 'No earlier copies needed moving.'}
            {result.kept > 0 ? ` ${files(result.kept)} were already there and matched.` : ''}
          </p>
          {status.canRemoveOld && (
            <div>
              <p className="muted">The old copies are still in the old folder. Remove them only if you no longer need them there.</p>
              <button onClick={() => void removeOld()} disabled={working}>
                Remove the old copies
              </button>
            </div>
          )}
        </div>
      )}
      {result?.outcome === 'stopped' && (
        <div className="callout result" role="status">
          <p>{PROBLEM_WORDS[result.reason] ?? PROBLEM_WORDS.other}</p>
          {result.problems.length > 0 && (
            <ul className="names">
              {result.problems.map((p) => (
                <li key={p.rel}>
                  <code>{p.rel}</code>: {p.why}
                </li>
              ))}
            </ul>
          )}
          {result.problemCount > result.problems.length && <p className="muted">and {(result.problemCount - result.problems.length).toLocaleString()} more</p>}
        </div>
      )}
      {result?.outcome === 'refused' && <p className="callout result">The move didn't start. Nothing was changed.</p>}
      {result?.outcome === 'busy' && <p className="callout result">Another job is moving files. Try again when it has finished.</p>}
      {removal?.outcome === 'done' && (
        <p className="result">
          Removed {files(removal.removed)} from the old folder.
          {removal.failedCount > 0 ? ` ${files(removal.failedCount)} were kept: ${removal.failed.map((f) => f.why).join('; ')}.` : ''}
        </p>
      )}
    </section>
  )
}
