import { useCallback, useEffect, useState } from 'react'
import type { KeptReport, KeptRow } from '../../core/kept-backups'
import { checkWordsOf, EMPTY_WORDS, PUT_BACK_LINE } from '../../core/kept-backups'
import { formatSize } from './format'
import { useChecks } from './useChecks'
import './kept-backups.css'

/*
 * "Backups on this computer": every remembered card that has a backup or kept saves here. Reading and checking only.
 * Nothing on this page deletes or writes. A card is named to the main process by its record id, a backup by its number.
 */

function whenWords(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? 'an unknown time' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function KeptCard({ row, onChanged }: { row: KeptRow; onChanged: () => void }) {
  const checks = useChecks(row.id, onChanged, true)
  const [folderNote, setFolderNote] = useState<string | null>(null)
  const headingId = `kept-${row.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  const openFolder = () => {
    setFolderNote(null)
    void window.studio.openKeptFolder(row.id).then(
      (opened) => setFolderNote(opened ? null : "The backup folder isn't there any more."),
      () => setFolderNote("Couldn't open the folder. Try again.")
    )
  }
  const progress = checks.current?.progress ?? null

  return (
    <section className="kept-card" aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1}>
        {row.heading}
      </h2>
      {row.kind === 'not-mine' && row.cardName && <p className="muted">Name on the card: {row.cardName}. It isn't in My cards.</p>}
      {row.kind === 'one-of' && <p className="muted">Backups made before this version don't say which card they are from. They are shown once, here.</p>}
      <p>{row.lastBackup ? `Last backup: ${whenWords(row.lastBackup)}` : 'No backup yet.'}</p>
      {row.backups > 0 && (
        <p>
          {row.backups === 1 ? '1 backup' : `${row.backups} backups`}, {formatSize(row.backupBytes)}
          {row.backupsIncomplete > 0 ? `. ${row.backupsIncomplete} stopped before it finished.` : '.'}
        </p>
      )}
      {row.saves !== null && (
        <p>
          Kept saves: {row.saves === 1 ? '1 save' : `${row.saves} saves`}, {formatSize(row.savesBytes ?? 0)}.
        </p>
      )}
      {row.problems.map((text) => (
        <p className="callout" role="status" key={text}>
          {text}
        </p>
      ))}
      <p className="kept-actions">
        <button className="outline" onClick={openFolder}>
          Open folder
        </button>
      </p>
      {folderNote && <p role="status">{folderNote}</p>}

      {row.items.length > 0 && (
        <div className="kept-backups">
          <h3>Backups</h3>
          <ul>
            {row.items.map((item) => {
              const key = String(item.ref)
              const state = checks.checks[key]
              return (
                <li key={key} className="kept-backup">
                  <p>
                    {whenWords(item.created)}, {formatSize(item.bytes)}
                    {item.complete ? '' : '. Stopped before it finished, so it may not hold everything.'}
                  </p>
                  <p className="kept-actions">
                    <button className="outline" disabled={checks.running} onClick={() => checks.check(key)}>
                      Check this backup
                    </button>
                  </p>
                  {state?.status === 'checking' && (
                    <p role="status">
                      Checking…
                      {progress && (
                        <progress max={progress.total || 1} value={progress.done} aria-label="Check progress" />
                      )}
                    </p>
                  )}
                  {state?.status === 'done' && <p role="status">{checkWordsOf(state.result)}</p>}
                  {state?.status === 'error' && <p role="status">Couldn't check this backup. Try again.</p>}
                </li>
              )
            })}
          </ul>
          {checks.running && (
            <p>
              <button className="outline" disabled={checks.stopping} onClick={checks.stop}>
                {checks.stopping ? 'Stopping…' : 'Stop'}
              </button>
            </p>
          )}
        </div>
      )}

      <p className="muted kept-putback">{PUT_BACK_LINE}</p>
    </section>
  )
}

export function KeptBackups({ onExit }: { onExit: () => void }) {
  const [report, setReport] = useState<KeptReport | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(() => {
    setFailed(false)
    window.studio.keptBackups().then(
      (next) => setReport(next),
      () => setFailed(true)
    )
  }, [])

  useEffect(() => {
    load()
  }, [load])

  return (
    <section className="kept-page" aria-labelledby="kept-title">
      <h1 id="kept-title" tabIndex={-1}>
        Backups on this computer
      </h1>
      <p className="muted">These are the backups and kept saves of the cards in My cards. Looking here changes nothing.</p>

      {report?.notes.map((text) => (
        <p className="callout" role="status" key={text}>
          {text}
        </p>
      ))}

      {failed && (
        <p role="status">
          Couldn't read the list. <button className="link" onClick={load}>Try again</button>
        </p>
      )}
      {!failed && report === null && <p>Reading…</p>}

      {report && !report.noPlace && report.rows.length === 0 && (
        <section className="kept-empty">
          <p>{EMPTY_WORDS.sentence}</p>
          <p>{EMPTY_WORDS.how}</p>
        </section>
      )}

      {report?.rows.map((row) => (
        <KeptCard key={row.id} row={row} onChanged={load} />
      ))}

      <p>
        <button className="outline" onClick={onExit}>
          Back to start
        </button>
      </p>
    </section>
  )
}
