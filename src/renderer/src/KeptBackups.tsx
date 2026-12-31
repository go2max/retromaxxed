import { useCallback, useEffect, useState } from 'react'
import type { KeptReport, KeptRow, Words } from '../../core/kept-backups'
import { checkWordsOf, EMPTY_WORDS, PUT_BACK_LINE, plainValues } from '../../core/kept-backups'
import { formatDateTime, formatSize } from '../../core/i18n'
import { t } from '../../core/locales'
import { useChecks } from './useChecks'
import { useLanguage } from './i18n'
import './kept-backups.css'

/*
 * "Backups on this computer": every remembered card that has a backup or kept saves here. Reading and checking only.
 * Nothing on this page deletes or writes. A card is named to the main process by its record id, a backup by its number.
 * The core files give keys and values; the words are made here, in the language in use.
 */

export function KeptBackups({ onExit }: { onExit: () => void }) {
  const { lang } = useLanguage()
  const [report, setReport] = useState<KeptReport | null>(null)
  const [failed, setFailed] = useState(false)

  /** The words for one sentence from core, in the language in use. */
  const say = (w: Words): string => t(w.key, plainValues(w.values, lang))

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
        {t('backups.title')}
      </h1>
      <p className="muted">{t('backups.intro')}</p>

      {report?.notes.map((note) => (
        <p className="callout" role="status" key={note.key + JSON.stringify(note.values ?? {})}>
          {say(note)}
        </p>
      ))}

      {failed && (
        <p role="status">
          {t('backups.readFailed')} <button className="link" onClick={load}>{t('backups.tryAgain')}</button>
        </p>
      )}
      {!failed && report === null && <p>{t('backups.reading')}</p>}

      {report && report.notes.length === 0 && report.rows.length === 0 && (
        <section className="kept-empty">
          <p>{say(EMPTY_WORDS.sentence)}</p>
          <p>{say(EMPTY_WORDS.how)}</p>
        </section>
      )}

      {report && report.rows.length > 0 && <p className="muted kept-putback">{say(PUT_BACK_LINE)}</p>}

      {report?.rows.map((row) => (
        <KeptCard key={row.id} row={row} onChanged={load} say={say} />
      ))}

      <p>
        <button className="outline" onClick={onExit}>
          {t('backups.backToStart')}
        </button>
      </p>
    </section>
  )
}

function KeptCard({ row, onChanged, say }: { row: KeptRow; onChanged: () => void; say: (w: Words) => string }) {
  const { lang } = useLanguage()
  const checks = useChecks(row.id, onChanged, true)
  const [folderNote, setFolderNote] = useState<string | null>(null)
  const headingId = `kept-${row.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  const whenWords = (iso: string): string => {
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? t('backups.unknownTime') : formatDateTime(d, lang)
  }
  const openFolder = () => {
    setFolderNote(null)
    void window.studio.openKeptFolder(row.id).then(
      (opened) => setFolderNote(opened ? null : t('backups.folderGone')),
      () => setFolderNote(t('backups.openFailed'))
    )
  }
  const progress = checks.current?.progress ?? null

  return (
    <section className="kept-card" aria-labelledby={headingId}>
      <h2 id={headingId} tabIndex={-1}>
        {say(row.heading)}
      </h2>
      {row.kind === 'not-mine' && row.cardName && <p className="muted">{t('backups.ownName', { name: row.cardName })}</p>}
      <p>{row.lastBackup ? t('backups.lastBackup', { when: whenWords(row.lastBackup) }) : t('backups.noBackupYet')}</p>
      {row.backups > 0 && (
        <p>{t('backups.backupsLine', { count: row.backups, size: formatSize(row.backupBytes, lang) })}</p>
      )}
      {row.backupsIncomplete > 0 && <p>{t('backups.incomplete', { count: row.backupsIncomplete })}</p>}
      {row.saves !== null && (
        <p>{t('backups.savesLine', { count: row.saves, size: formatSize(row.savesBytes ?? 0, lang) })}</p>
      )}
      {row.problems.map((problem) => (
        <p className="callout" role="status" key={problem.key}>
          {say(problem)}
        </p>
      ))}
      <p className="kept-actions">
        <button className="outline" onClick={openFolder}>
          {t('backups.openFolder')}
        </button>
      </p>
      {folderNote && <p role="status">{folderNote}</p>}

      {row.items.length > 0 && (
        <div className="kept-backups">
          <h3>{t('backups.backupsHeading')}</h3>
          <ul>
            {row.items.map((item) => {
              const key = String(item.ref)
              const state = checks.checks[key]
              return (
                <li key={key} className="kept-backup">
                  <p>{t('backups.itemLine', { when: whenWords(item.created), size: formatSize(item.bytes, lang) })}</p>
                  {!item.complete && <p>{t('backups.itemStopped')}</p>}
                  <p className="kept-actions">
                    <button className="outline" disabled={checks.running} onClick={() => checks.check(key)}>
                      {t('backups.checkThis')}
                    </button>
                  </p>
                  {state?.status === 'checking' && (
                    <p role="status">
                      {t('backups.checking')}
                      {progress && (
                        <progress max={progress.total || 1} value={progress.done} aria-label={t('backups.checkProgress')} />
                      )}
                    </p>
                  )}
                  {state?.status === 'done' && <p role="status">{say(checkWordsOf(state.result))}</p>}
                  {state?.status === 'error' && <p role="status">{t('backups.checkFailed')}</p>}
                </li>
              )
            })}
          </ul>
          {checks.running && (
            <p>
              <button className="outline" disabled={checks.stopping} onClick={checks.stop}>
                {checks.stopping ? t('backups.stopping') : t('backups.stop')}
              </button>
            </p>
          )}
        </div>
      )}
    </section>
  )
}
