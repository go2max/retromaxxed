import { NOT_THIS_CARD } from '../../core/card-messages'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ApplyOutcome, ChangeFailure, Library } from '../../core/types'
import { fileCount, formatSize } from './format'
import type { ChangesView } from './useChanges'

/** Files shown per console before "Show all". */
const FILE_LIMIT = 50

const FAILURES: Record<ChangeFailure, string> = {
  'changed-since-preview': 'Something on the card changed since this preview, so nothing was moved. Make a new preview.',
  'other-card': NOT_THIS_CARD,
  'card-file-list': 'Nothing was written. This card\'s file list is damaged. Back up this card first.',
  'read-only': 'This card is write-protected, so nothing was moved. Check for a small lock switch on the card adapter.',
  'card-removed': 'The card was unplugged. Plug it back in, then check History.',
  'no-room': 'The card doesn\'t have enough free room for this, so nothing was changed. Free some space and try again.',
  'not-confirmed': 'Nothing was moved.',
  'not-freeable': 'Nothing was moved.',
  freed: 'Nothing was moved.',
  freeing: 'Nothing was moved.',
  other: 'Something went wrong. Nothing was moved.'
}

interface SectionFiles {
  folder: string
  name: string
  bytes: number
  files: { path: string; bytes: number }[]
}

/**
 * Groups the planned moves by console folder, the same way the Games tab does. The console folder is
 * the first path part that matches a console in the library. Paths from the plan are relative to the games partition.
 */
function groupSteps(steps: { from: string; bytes: number }[], library: Library | null): SectionFiles[] {
  const names = new Map<string, string>()
  for (const game of library?.games ?? []) names.set(game.consoleFolder, game.consoleName)
  const byFolder = new Map<string, SectionFiles>()
  for (const step of steps) {
    const parts = step.from.split('/')
    const at = parts.findIndex((part) => names.has(part))
    const folder = at === -1 ? (parts[0] ?? '') : parts[at]!
    const name = names.get(folder) ?? folder
    const path = at === -1 ? parts.slice(1).join('/') : parts.slice(at + 1).join('/')
    let section = byFolder.get(folder)
    if (!section) {
      section = { folder, name, bytes: 0, files: [] }
      byFolder.set(folder, section)
    }
    section.bytes += step.bytes
    section.files.push({ path, bytes: step.bytes })
  }
  return [...byFolder.values()]
}

function Result({ outcome, onShowHistory }: { outcome: ApplyOutcome; onShowHistory: (changeId: string) => void }) {
  if (outcome.status === 'interrupted') {
    return (
      <p className="callout">
        {outcome.moved !== undefined && outcome.planned !== undefined
          ? `The move was interrupted. ${outcome.moved} of ${outcome.planned} files were set aside.${outcome.planned > outcome.moved ? ` The other ${outcome.planned - outcome.moved} are where they were.` : ''} `
          : "The move was interrupted, so some files are set aside and some aren't. "}
        Open History and choose Undo to put them back.{' '}
        <button type="button" className="link" onClick={() => onShowHistory(outcome.changeId)}>
          Open History
        </button>
      </p>
    )
  }
  if (outcome.status === 'failed') return <p className="result">{FAILURES[outcome.reason]}</p>
  return null
}

export function Preview({
  changes,
  library,
  onOpenBackup,
  onShowHistory
}: {
  changes: ChangesView
  library: Library | null
  onOpenBackup: () => void
  onShowHistory: (changeId: string | null) => void
}) {
  const { preview, applying, progress, outcome, apply, backToDuplicates, openPreview } = changes
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  // Focus moves to the heading when the preview opens.
  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  const plan = preview?.status === 'ready' ? preview.plan : null
  const sections = useMemo(() => (plan ? groupSteps(plan.steps, library) : []), [plan, library])
  const count = plan?.steps.length ?? 0

  return (
    <section className="preview">
      <p>
        <button type="button" className="link" onClick={backToDuplicates} disabled={applying}>
          Back
        </button>
      </p>
      <h2 ref={headingRef} tabIndex={-1}>
        {plan ? plan.title : 'Preview'}
      </h2>

      {preview?.status === 'loading' && <p className="muted">Making a preview…</p>}
      {preview?.status === 'error' && <p className="callout problem" role="alert">{preview.message}</p>}

      {plan && preview?.status === 'ready' && (
        <>
          <p>
            These files move to a hidden folder on the card, so they no longer show up on the handheld. Nothing is deleted, and you can
            undo this in History. It doesn't free up space.
          </p>
          {count > 0 && (
            <p className="muted">
              {fileCount(count)}, {formatSize(plan.bytes)}. Saves stay where they are.
            </p>
          )}
          {count === 0 && <p className="muted">Saves stay where they are.</p>}
          {preview.backedUp === false && (
            <p className="callout">
              You haven't backed up your saves with this app yet.{' '}
              <button type="button" className="link" onClick={onOpenBackup}>
                Open the Backup tab
              </button>
            </p>
          )}

          {count === 0 ? (
            <p className="muted">None of the selected copies can be set aside.</p>
          ) : (
            <section className="section">
              <div className="preview-groups">
                {sections.map((section) => {
                  const showAll = expanded[section.folder] === true
                  const shown = showAll ? section.files : section.files.slice(0, FILE_LIMIT)
                  return (
                    <section key={section.folder} className="console-section">
                      <h3 className="console-title">
                        <span className="row-name">{section.name}</span>
                        <span className="muted figure">
                          {fileCount(section.files.length)} · {formatSize(section.bytes)}
                        </span>
                      </h3>
                      <ul className="rows">
                        {shown.map((file) => (
                          <li key={file.path}>
                            <span className="row-name">{file.path}</span>
                            <span className="figure muted">{formatSize(file.bytes)}</span>
                          </li>
                        ))}
                      </ul>
                      {!showAll && section.files.length > FILE_LIMIT && (
                        <p className="show-all">
                          <button
                            type="button"
                            className="link"
                            onClick={() => setExpanded((current) => ({ ...current, [section.folder]: true }))}
                          >
                            Show all {section.files.length.toLocaleString()}
                          </button>
                        </p>
                      )}
                    </section>
                  )
                })}
              </div>
            </section>
          )}

          {plan.skipped.length > 0 && (
            <section className="section">
              <h3>Left out</h3>
              <ul className="muted">
                {plan.skipped.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="section">
            {applying && (
              <div className="backup-progress">
                {progress ? (
                  <progress max={progress.total || 1} value={progress.done} aria-label="Moving files" />
                ) : (
                  <progress aria-label="Moving files" />
                )}
                <p className="muted">
                  {progress
                    ? `Moving ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} ${progress.total === 1 ? 'file' : 'files'}… Keep the card plugged in.`
                    : 'Starting… Keep the card plugged in.'}
                </p>
              </div>
            )}
            {outcome && <Result outcome={outcome} onShowHistory={onShowHistory} />}
            <div className="inline-actions">
              {count > 0 && outcome?.status !== 'interrupted' && (
                outcome?.status === 'failed' ? (
                  <button type="button" className="primary" disabled={applying} onClick={openPreview}>
                    Make a new preview
                  </button>
                ) : (
                  <button type="button" className="primary" disabled={applying} onClick={apply}>
                    Set aside {fileCount(count)}
                  </button>
                )
              )}
              <button type="button" className="outline" disabled={applying} onClick={backToDuplicates}>
                Cancel
              </button>
            </div>
          </section>
        </>
      )}
    </section>
  )
}
