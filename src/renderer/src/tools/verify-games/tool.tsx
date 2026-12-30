import { NOT_THIS_CARD } from '../../../../core/card-messages'
import { useEffect, useState } from 'react'
import type { ToolResult } from '../../../../core/tool-types'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import './tool.css'

type Status = 'matches' | 'other-name' | 'not-on-list' | 'unreadable' | 'not-checked'
type Mode = 'quick' | 'full'

interface Inner {
  name: string
  status: Status
  listName?: string
  how?: string
  reason?: string
}

interface FileRow extends Inner {
  id: number
  inner?: Inner[]
}

interface ConsoleOption {
  folder: string
  name: string
}

interface ListSummary {
  listId: string
  fileName: string
  format: string
  source: string
  version: string
  date: string
  entries: number
}

interface CheckValue {
  consoleName: string
  fileName: string
  stopped: boolean
  fellBackToFull: boolean
  incomplete: boolean
  files: FileRow[]
  counts: Record<Status, number>
}

const LABEL: Record<Status, string> = {
  matches: 'Matches the list',
  'other-name': 'Matches, but has another name',
  'not-on-list': 'Not on this list',
  unreadable: 'Could not be read',
  'not-checked': 'Not checked'
}
const ORDER: Status[] = ['matches', 'other-name', 'not-on-list', 'unreadable', 'not-checked']
const PAGE = 100
const COUNT = new Intl.NumberFormat()

/** The value of a tool result, or the plain sentence for why it didn't work. */
function valueOf<T extends { ok: boolean; message?: string }>(result: ToolResult): { value: T } | { problem: string } {
  if (!result.ok) return { problem: problemText(result) }
  const value = result.value as T | undefined
  if (typeof value !== 'object' || value === null) return { problem: "That didn't work. Try again." }
  if (value.ok === false) return { problem: value.message ?? "That didn't work. Try again." }
  return { value }
}

interface RenamePreviewValue {
  previewId: string | null
  refusals: string[]
  notes: string[]
  moves: { from: string; to: string }[]
  edits: string[]
  listName: string
  fileName: string
}

/** Plain words for why a rename was not carried out. Nothing was changed in any of these. */
const RENAME_FAILED: Record<string, string> = {
  'no-room': 'There is not enough free space on the card for the copies, so nothing was changed. Free some space and try again.',
  'changed-since-preview': 'Something on the card changed since this preview, so nothing was changed. Make a new preview.',
  'other-card': NOT_THIS_CARD,
  'card-removed': 'The card was removed, so nothing was changed.'
}

/** Only a whole-file match under another name can be renamed. The window still asks the app to check it. */
function canOfferRename(row: FileRow): boolean {
  return row.status === 'other-name' && !!row.listName && row.how === 'Matches as is.' && !(row.inner && row.inner.length > 0)
}

function Results({ check, onRename, busy }: { check: CheckValue; onRename: (row: FileRow) => void; busy: boolean }) {
  const [shown, setShown] = useState<Partial<Record<Status, number>>>({})
  const total = check.files.length
  return (
    <section className="verify-results" aria-label="Results">
      <h3>Results</h3>
      <p className="muted small">
        {`Checked ${COUNT.format(total)} ${total === 1 ? 'file' : 'files'} in ${check.consoleName} against ${check.fileName}.`}
        {check.stopped ? ' Stopped early, so these are the files checked so far.' : ''}
        {check.incomplete ? ' This folder has more files than this app checks at once, so some were left out.' : ''}
        {check.fellBackToFull ? ' This list has no CRC values, so every file was checked in full.' : ''}
      </p>
      <ul className="verify-counts">
        {ORDER.map((status) => (
          <li key={status}>
            <span>{LABEL[status]}</span>
            <span className="muted">{COUNT.format(check.counts[status])}</span>
          </li>
        ))}
      </ul>
      <p className="muted small">
        Not on this list does not mean bad. Homebrew, translations, hacks and patched copies are never on lists. Could not be
        read can mean a card fault, so check the card if many files show it.
      </p>
      {ORDER.map((status) => {
        const rows = check.files.filter((f) => f.status === status)
        if (rows.length === 0) return null
        const count = shown[status] ?? PAGE
        return (
          <section key={status} className="verify-group" aria-label={LABEL[status]}>
            <h4>{`${LABEL[status]} (${COUNT.format(rows.length)})`}</h4>
            <ul className="rows">
              {rows.slice(0, count).map((row) => (
                <li key={row.id}>
                  <div>
                    <span className="row-name">{row.name}</span>
                    {row.listName && row.status === 'other-name' && (
                      <span className="muted small block">{`The list calls it "${row.listName}".`}</span>
                    )}
                    {row.how && <span className="muted small block">{row.how}</span>}
                    {row.reason && <span className="muted small block">{row.reason}</span>}
                    {canOfferRename(row) && (
                      <span className="block">
                        <button type="button" className="outline" disabled={busy} onClick={() => onRename(row)}>
                          {`Rename to "${row.listName}"…`}
                        </button>
                      </span>
                    )}
                    {row.inner && row.inner.length > 0 && (
                      <ul className="verify-inner">
                        {row.inner.map((inner, i) => (
                          <li key={i}>
                            <span>{inner.name}</span>
                            <span className="muted small">{` · ${LABEL[inner.status]}${inner.listName && inner.status === 'other-name' ? `, listed as "${inner.listName}"` : ''}${inner.reason ? `. ${inner.reason}` : ''}`}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {rows.length > count && (
              <p className="show-more">
                <button type="button" className="outline" onClick={() => setShown({ ...shown, [status]: count + PAGE })}>
                  Show more
                </button>{' '}
                <span className="muted small">{`${COUNT.format(rows.length - count)} more`}</span>
              </p>
            )}
          </section>
        )
      })}
    </section>
  )
}

function VerifyGames({ run, cancel, progress }: ToolScreenProps) {
  const [consoles, setConsoles] = useState<ConsoleOption[] | null>(null)
  const [folder, setFolder] = useState('')
  const [list, setList] = useState<ListSummary | null>(null)
  const [mode, setMode] = useState<Mode>('quick')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [result, setResult] = useState<CheckValue | null>(null)
  const [preview, setPreview] = useState<RenamePreviewValue | null>(null)
  const [renamed, setRenamed] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    run('consoles').then((answer) => {
      if (!alive) return
      const got = valueOf<{ ok: boolean; consoles: ConsoleOption[]; message?: string }>(answer)
      if ('problem' in got) setProblem(got.problem)
      else setConsoles(got.value.consoles)
    })
    return () => {
      alive = false
    }
    // Loaded once when the tool opens. The run function is rebuilt on every render of the Tools tab, so it is not a dependency.
  }, [])

  const chooseList = async () => {
    setProblem(null)
    const got = valueOf<{ ok: boolean; cancelled?: boolean } & Partial<ListSummary> & { source?: string }>(await run('chooseList'))
    if ('problem' in got) return setProblem(got.problem)
    if (got.value.cancelled || !got.value.listId) return
    setList({
      listId: got.value.listId,
      fileName: got.value.fileName ?? '',
      format: got.value.format ?? '',
      source: got.value.source ?? '',
      version: got.value.version ?? '',
      date: got.value.date ?? '',
      entries: got.value.entries ?? 0
    })
    setResult(null)
  }

  const previewRename = async (row: FileRow) => {
    if (!list || !folder) return
    setProblem(null)
    setRenamed(null)
    const got = valueOf<RenamePreviewValue & { ok: boolean }>(await run('renamePreview', { listId: list.listId, folder, fileId: row.id }))
    if ('problem' in got) return setProblem(got.problem)
    setPreview({ ...got.value, fileName: row.name })
  }

  const applyRename = async () => {
    if (!preview?.previewId) return
    setBusy(true)
    setProblem(null)
    const got = valueOf<{ ok: boolean; status: string; reason?: string; toName: string }>(
      await run('renameApply', { previewId: preview.previewId })
    )
    setBusy(false)
    setPreview(null)
    if ('problem' in got) return setProblem(got.problem)
    if (got.value.status === 'done') setRenamed(`Renamed to "${got.value.toName}". The change is in History, where you can undo it.`)
    else if (got.value.status === 'interrupted') setProblem('Some files moved and could not be put back yet. Undo it in History.')
    else setProblem(RENAME_FAILED[got.value.reason ?? ''] ?? 'Nothing was changed. Make a new preview and try again.')
    setResult(null)
  }

  const checkGames = async () => {
    if (!list || !folder) return
    setBusy(true)
    setProblem(null)
    setResult(null)
    setPreview(null)
    setRenamed(null)
    const got = valueOf<CheckValue & { ok: boolean }>(await run('check', { listId: list.listId, folder, mode }))
    setBusy(false)
    if ('problem' in got) return setProblem(got.problem)
    setResult(got.value)
  }

  return (
    <div className="verify">
      <section className="verify-step">
        <h3>1. Choose a console</h3>
        {consoles === null && !problem && <p className="muted">Looking for consoles on the card…</p>}
        {consoles !== null && consoles.length === 0 && <p className="muted">No consoles this app knows are on this card.</p>}
        {consoles !== null && consoles.length > 0 && (
          <label className="verify-field">
            <span className="muted small">Console</span>
            <select value={folder} onChange={(event) => setFolder(event.target.value)} disabled={busy}>
              <option value="">Choose a console</option>
              {consoles.map((c) => (
                <option key={c.folder} value={c.folder}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      <section className="verify-step">
        <h3>2. Choose a checksum list</h3>
        <p className="muted small">
          A checksum list is a file that lists known good copies. This app does not include one, so use a list whose licence
          allows it.
        </p>
        <p>
          <button type="button" className="outline" onClick={chooseList} disabled={busy}>
            Choose list file…
          </button>
        </p>
        {list && (
          <dl className="verify-list">
            <dt>File</dt>
            <dd>{list.fileName}</dd>
            <dt>Format</dt>
            <dd>{list.format}</dd>
            <dt>Source</dt>
            <dd>{list.source || 'Not given in the file'}</dd>
            {list.version && (
              <>
                <dt>Version</dt>
                <dd>{list.version}</dd>
              </>
            )}
            <dt>Date</dt>
            <dd>{list.date || 'Not given'}</dd>
            <dt>Files listed</dt>
            <dd>{COUNT.format(list.entries)}</dd>
          </dl>
        )}
      </section>

      <fieldset className="verify-step verify-mode" disabled={busy}>
        <legend>
          <h3>3. How to check zip files</h3>
        </legend>
        <label>
          <input type="radio" name="verify-mode" checked={mode === 'quick'} onChange={() => setMode('quick')} />{' '}
          Quick: use each zip&apos;s own record. Faster, but it trusts the zip.
        </label>
        <label>
          <input type="radio" name="verify-mode" checked={mode === 'full'} onChange={() => setMode('full')} />{' '}
          Full: unpack each file in memory, in pieces, to check it. Slower.
        </label>
      </fieldset>

      <section className="verify-step">
        <p className="verify-actions">
          <button type="button" className="primary" onClick={checkGames} disabled={busy || !list || !folder}>
            Check games
          </button>
          {busy && (
            <button type="button" className="outline" onClick={cancel}>
              Cancel
            </button>
          )}
        </p>
        {busy && (
          <p className="muted small" aria-live="polite">
            {progress
              ? `${COUNT.format(progress.done)} of ${COUNT.format(progress.total)} ${progress.total === 1 ? 'file' : 'files'}`
              : 'Starting…'}
          </p>
        )}
        {busy && progress && progress.total > 0 && (
          <progress className="verify-progress" value={progress.done} max={progress.total} aria-label="Files checked" />
        )}
        {problem && (
          <p role="alert" className="verify-problem">
            {problem}
          </p>
        )}
      </section>

      {renamed && <p className="verify-done">{renamed}</p>}
      {result && <Results check={result} busy={busy} onRename={previewRename} />}
      {preview && (
        <section className="verify-step verify-rename" aria-label="Rename preview">
          <h3>Rename preview</h3>
          {preview.refusals.length > 0 ? (
            <ul className="rows">
              {preview.refusals.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          ) : (
            <>
              <p className="muted small">{`Nothing is changed until you press Rename. This moves ${preview.moves.length} ${preview.moves.length === 1 ? 'file' : 'files'} and changes ${preview.edits.length} ${preview.edits.length === 1 ? 'list' : 'lists'}, as one change with one Undo.`}</p>
              <ul className="rows">
                {preview.moves.map((m) => (
                  <li key={m.from}>
                    <span className="row-name">{m.from}</span>
                    <span className="muted small block">{`becomes ${m.to}`}</span>
                  </li>
                ))}
                {preview.edits.map((e) => (
                  <li key={e}>
                    <span className="row-name">{e}</span>
                    <span className="muted small block">The entries or lines that name the game are changed.</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.notes.map((n) => (
            <p key={n} className="muted small">
              {n}
            </p>
          ))}
          <p className="verify-actions">
            {preview.previewId && (
              <button type="button" onClick={applyRename} disabled={busy}>
                Rename
              </button>
            )}{' '}
            <button type="button" className="outline" onClick={() => setPreview(null)} disabled={busy}>
              {preview.previewId ? 'Cancel' : 'Close'}
            </button>
          </p>
        </section>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'verify-games',
  title: 'Check game files',
  summary: 'Compare game files with a checksum list you choose, and see which ones match it. Changes nothing on the card.',
  group: 'Check and repair',
  Screen: VerifyGames
}
