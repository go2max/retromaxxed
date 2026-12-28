import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Difference, FileView, Summary, ViewRow } from '../../../../core/dtb-inspect'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/** The window's view of the main process's answers. Only names, text and handles cross over. */
type LoadProblem =
  | 'missing'
  | 'too-big'
  | 'unreadable'
  | 'not-a-file'
  | 'cut-off'
  | 'not-a-device-tree'
  | 'cancelled'
  | 'on-card'
type LoadResult = { ok: true; file: FileView } | { ok: false; reason: LoadProblem }
interface Sources {
  startUp: string[]
  backups: { name: string; created: string; complete: boolean }[]
}
interface Compared {
  same: number
  total: number
  differences: Difference[]
}

type Slot = 'first' | 'second'

interface ScreenLine {
  name: string
  status: 'known' | 'unknown' | 'unreadable'
  board?: string
  screen?: string
}
type ScreenCheck = { state: 'checking' } | { state: 'done'; lines: ScreenLine[] } | { state: 'problem'; text: string }
const SCREEN_PROBLEM: Record<string, string> = {
  database: 'The community list could not be read, so these files are not checked.',
  'card-unreadable': 'The start-up partition could not be read. Put the card back in and try again.'
}
const SLOT_TITLE: Record<Slot, string> = { first: 'First file', second: 'Second file' }

const LOAD_TEXT: Record<LoadProblem, string> = {
  missing: 'That file is not there any more. Look again and pick it.',
  'too-big': 'This file is too large to be a hardware file, so it was not read.',
  unreadable: "This file couldn't be read.",
  'not-a-file': 'Only a plain file can be opened. Links and folders are not read.',
  'cut-off': 'This file is cut off: it is shorter than its header says. It was not read.',
  'not-a-device-tree': 'This is not a hardware file, or its start is damaged. It was not read.',
  cancelled: '',
  'on-card': 'Save the report somewhere off the card.'
}

const RESULT_TEXT: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

const ROW = 24
const DIFF_ROW = 60
const OVERSCAN = 8
/** Tallest a long list is shown, in pixels. Longer lists scroll inside this box. */
const VIEW_MAX = 480

/** A list that only builds the rows on screen. Keeps long files smooth. */
function Windowed<T>({
  items,
  rowHeight,
  label,
  render
}: {
  items: T[]
  rowHeight: number
  label: string
  render: (item: T, index: number) => ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  // The box is as tall as its rows, up to VIEW_MAX, so a short list has no empty space under it.
  const view = Math.min(items.length * rowHeight, VIEW_MAX)

  // A new list starts at the top, so the browser never keeps a scroll position from the old one.
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0
    setTop(0)
  }, [items])

  const first = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN)
  const last = Math.min(items.length, Math.ceil((top + view) / rowHeight) + OVERSCAN)
  return (
    <div
      ref={box}
      className="hc-window"
      role="region"
      aria-label={label}
      tabIndex={0}
      style={{ height: view }}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)}
    >
      <div className="hc-window-body" style={{ height: items.length * rowHeight }}>
        {items.slice(first, last).map((item, i) => (
          <div key={first + i} className="hc-window-row" style={{ top: (first + i) * rowHeight, height: rowHeight }}>
            {render(item, first + i)}
          </div>
        ))}
      </div>
    </div>
  )
}

type Line = { kind: 'path'; path: string } | { kind: 'entry'; row: ViewRow; key: number }

/** The rows of a file that match the search, with a heading line each time the node path changes. */
function linesFor(rows: ViewRow[], query: string): Line[] {
  const needle = query.trim().toLowerCase()
  const out: Line[] = []
  let lastPath: string | null = null
  rows.forEach((row, key) => {
    if (needle && !`${row.path} ${row.name} ${row.text}`.toLowerCase().includes(needle)) return
    if (row.path !== lastPath) out.push({ kind: 'path', path: row.path })
    lastPath = row.path
    out.push({ kind: 'entry', row, key })
  })
  return out
}

function displayName(row: { name: string; index: number }): string {
  return row.index > 0 ? `${row.name} #${row.index + 1}` : row.name
}

function FileHead({ file }: { file: FileView }) {
  return (
    <div className="hc-head">
      <p className="hc-label">{file.label}</p>
      <p className="muted small">
        {file.size.toLocaleString()} bytes · SHA-256 <span title={file.sha256}>{file.sha256.slice(0, 16)}…</span>
      </p>
      <p className="small">
        <span className="muted">Model:</span> {file.summary.model ?? 'not named in the file'}
      </p>
      <p className="small">
        <span className="muted">Hardware names:</span>{' '}
        {file.summary.compatible.length > 0 ? file.summary.compatible.join(', ') : 'none'}
      </p>
      {!file.complete && (
        <p className="callout small">
          This file is damaged or cut short. Only the entries before the damage are shown.
        </p>
      )}
    </div>
  )
}

function SummaryTable({ files }: { files: FileView[] }) {
  const summaries: Summary[] = files.map((f) => f.summary)
  const titles = summaries[0]?.groups.map((g) => ({ id: g.id, title: g.title })) ?? []
  return (
    <table className="hc-summary">
      <thead>
        <tr>
          <th scope="col">Part</th>
          {files.map((f, i) => (
            <th scope="col" key={f.handle}>
              {files.length > 1 ? (i === 0 ? 'First file' : 'Second file') : 'This file'}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {titles.map((t, row) => (
          <tr key={t.id}>
            <th scope="row">{t.title}</th>
            {summaries.map((s, i) => {
              const group = s.groups[row]!
              return (
                <td key={i}>
                  {group.found ? (
                    <ul className="hc-lines">
                      {group.lines.map((line, n) => (
                        <li key={n}>{line}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="muted">Unrecognised</span>
                  )}
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function EntryBrowser({ file }: { file: FileView }) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const lines = useMemo(() => linesFor(file.rows, query), [file, query])
  const chosen = selected === null ? null : file.rows[selected] ?? null

  useEffect(() => {
    setSelected(null)
  }, [file.handle])

  return (
    <div className="hc-browser">
      <label className="hc-search">
        <span className="muted small">Search names and values</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="For example: panel, button, battery"
        />
      </label>
      <p className="muted small" aria-live="polite">
        {query.trim()
          ? `${lines.filter((l) => l.kind === 'entry').length.toLocaleString()} of ${file.rows.length.toLocaleString()} entries match`
          : `${file.rows.length.toLocaleString()} entries`}
      </p>
      {lines.length === 0 ? (
        <p className="muted">No entries match.</p>
      ) : (
        <Windowed
          items={lines}
          rowHeight={ROW}
          label="Entries"
          render={(line) =>
            line.kind === 'path' ? (
              <div className="hc-path">{line.path}</div>
            ) : (
              <button
                type="button"
                className="hc-row"
                aria-pressed={selected === line.key}
                onClick={() => setSelected(line.key)}
              >
                <span className="hc-name">{displayName(line.row)}</span>
                <span className="hc-value">{line.row.text}</span>
              </button>
            )
          }
        />
      )}
      {chosen && (
        <div className="hc-detail" aria-label="Selected entry">
          <p className="muted small">{chosen.path}</p>
          <p>
            <strong>{displayName(chosen)}</strong> = {chosen.text}
          </p>
        </div>
      )}
    </div>
  )
}

function DifferenceList({ differences, showInternal }: { differences: Difference[]; showInternal: boolean }) {
  const shown = useMemo(() => differences.filter((d) => showInternal || !d.internalOnly), [differences, showInternal])
  if (shown.length === 0) return <p className="muted">No differences to show.</p>
  return (
    <Windowed
      items={shown}
      rowHeight={DIFF_ROW}
      label="Differences"
      render={(d) => (
        <div className="hc-diff">
          <div className="hc-path">
            {d.path} · {displayName(d)}
            {d.internalOnly ? ' · internal number' : ''}
          </div>
          {d.kind === 'added' && <div className="hc-value">Only in the second file: {d.second}</div>}
          {d.kind === 'removed' && <div className="hc-value">Only in the first file: {d.first}</div>}
          {d.kind === 'changed' && (
            <>
              <div className="hc-value">First: {d.first}</div>
              <div className="hc-value">Second: {d.second}</div>
            </>
          )}
        </div>
      )}
    />
  )
}

function HardwareCompare({ run }: ToolScreenProps) {
  const [files, setFiles] = useState<Record<Slot, FileView | null>>({ first: null, second: null })
  const [notes, setNotes] = useState<Record<Slot, string | null>>({ first: null, second: null })
  const [picker, setPicker] = useState<{ slot: Slot; mode: 'startup' | 'backups' } | null>(null)
  const [sources, setSources] = useState<Sources | null>(null)
  const [backupChoice, setBackupChoice] = useState<{ slot: Slot; backup: string; files: { name: string; size: number }[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [screenCheck, setScreenCheck] = useState<ScreenCheck>({ state: 'checking' })
  const [reportNote, setReportNote] = useState<string | null>(null)
  const [compared, setCompared] = useState<Compared | null>(null)
  const [showInternal, setShowInternal] = useState(false)
  const [browse, setBrowse] = useState<Slot>('first')

  const first = files.first
  const second = files.second
  const bothLoaded = first !== null && second !== null

  // One short check when the tab opens. It reads the start-up files one at a time and does not use the busy flag.
  useEffect(() => {
    let alive = true
    void run('screenFiles').then((result) => {
      if (!alive) return
      const value = (result.ok ? result.value : undefined) as { ok?: boolean; lines?: ScreenLine[]; reason?: string } | undefined
      if (value?.ok && value.lines) setScreenCheck({ state: 'done', lines: value.lines })
      else setScreenCheck({ state: 'problem', text: SCREEN_PROBLEM[value?.reason ?? ''] ?? RESULT_TEXT.failed })
    })
    return () => {
      alive = false
    }
  }, [])

  // The comparison is made in the main process, from handles, once both files are loaded.
  useEffect(() => {
    if (!first || !second) {
      setCompared(null)
      return
    }
    let alive = true
    void run('compare', { a: first.handle, b: second.handle }).then((result) => {
      if (!alive) return
      setCompared(result.ok ? (result.value as Compared) : null)
    })
    return () => {
      alive = false
    }
    // run is re-created on every render of the tab; the comparison only depends on the two files.
  }, [first, second])

  const act = async (action: string, args?: unknown) => {
    setBusy(true)
    try {
      return await run(action, args)
    } catch {
      return { ok: false, reason: 'failed' } as const
    } finally {
      setBusy(false)
    }
  }

  const failureText = (result: { ok: false; reason: string }): string => {
    const text = (LOAD_TEXT as Record<string, string>)[result.reason] ?? RESULT_TEXT.failed
    return text || ''
  }

  const put = (slot: Slot, result: { ok: true; value: unknown } | { ok: false; reason: 'busy' | 'card-gone' | 'cancelled' | 'failed' }) => {
    if (!result.ok) {
      const note = failureText(result)
      setNotes((n) => ({ ...n, [slot]: note || null }))
      return
    }
    const value = result.value as LoadResult
    if (value.ok) {
      setFiles((f) => ({ ...f, [slot]: value.file }))
      setNotes((n) => ({ ...n, [slot]: null }))
      setPicker(null)
      setBackupChoice(null)
    } else {
      const note = failureText(value)
      setNotes((n) => ({ ...n, [slot]: note || null }))
    }
  }

  const openPicker = async (slot: Slot, mode: 'startup' | 'backups') => {
    setBackupChoice(null)
    setNotes((n) => ({ ...n, [slot]: null }))
    const result = await act('sources')
    if (!result.ok) {
      setNotes((n) => ({ ...n, [slot]: RESULT_TEXT[result.reason as 'busy'] ?? RESULT_TEXT.failed }))
      return
    }
    setSources(result.value as Sources)
    setPicker({ slot, mode })
  }

  const chooseBackup = async (slot: Slot, backup: string) => {
    const result = await act('backupFiles', { backup })
    if (!result.ok) {
      setNotes((n) => ({ ...n, [slot]: RESULT_TEXT.failed }))
      return
    }
    const value = result.value as { ok: true; files: { name: string; size: number }[] } | { ok: false; reason: LoadProblem }
    if (!value.ok) {
      setNotes((n) => ({ ...n, [slot]: failureText({ ok: false, reason: value.reason }) || null }))
      return
    }
    setBackupChoice({ slot, backup, files: value.files })
  }

  const chooseFromBackup = async (slot: Slot, backup: string, file: string) => {
    put(slot, await act('loadBackupFile', { backup, file }))
  }

  const clear = (slot: Slot) => {
    setFiles((f) => ({ ...f, [slot]: null }))
    setNotes((n) => ({ ...n, [slot]: null }))
    setCompared(null)
    if (picker?.slot === slot) setPicker(null)
  }

  const save = async () => {
    if (!first) return
    setReportNote(null)
    const args = second ? { a: first.handle, b: second.handle } : { a: first.handle }
    const result = await act('save', args)
    if (!result.ok) {
      setReportNote(RESULT_TEXT.failed)
      return
    }
    const value = result.value as { ok: true } | { ok: false; reason: LoadProblem }
    if (value.ok) setReportNote('Report saved.')
    else if (value.reason === 'cancelled') setReportNote(null)
    else setReportNote(LOAD_TEXT[value.reason] || RESULT_TEXT.failed)
  }

  const slotPanel = (slot: Slot) => {
    const file = files[slot]
    const open = picker?.slot === slot ? picker : null
    return (
      <section className="hc-slot" aria-label={SLOT_TITLE[slot]}>
        <h3>{SLOT_TITLE[slot]}</h3>
        {file ? <FileHead file={file} /> : <p className="muted">Nothing chosen yet.</p>}
        <p className="hc-actions">
          <button type="button" className="outline" disabled={busy} onClick={() => openPicker(slot, 'startup')}>
            Start-up partition
          </button>
          <button type="button" className="outline" disabled={busy} onClick={() => openPicker(slot, 'backups')}>
            From a backup
          </button>
          <button
            type="button"
            className="outline"
            disabled={busy}
            onClick={async () => {
              setNotes((n) => ({ ...n, [slot]: null }))
              put(slot, await act('chooseFile'))
            }}
          >
            Choose a file…
          </button>
          {file && (
            <button type="button" className="link" onClick={() => clear(slot)}>
              Clear
            </button>
          )}
        </p>
        {open?.mode === 'startup' && sources && (
          <div className="hc-picker">
            {sources.startUp.length === 0 ? (
              <p className="muted small">No hardware files on the start-up partition.</p>
            ) : (
              <ul className="rows">
                {sources.startUp.map((name) => (
                  <li key={name}>
                    <button type="button" className="link" onClick={async () => put(slot, await act('loadStartUp', { name }))}>
                      {name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {open?.mode === 'backups' && sources && (
          <div className="hc-picker">
            {sources.backups.length === 0 ? (
              <p className="muted small">No backups in the Backups folder yet.</p>
            ) : backupChoice?.slot === slot ? (
              <>
                <p className="small">
                  <button type="button" className="link" onClick={() => setBackupChoice(null)}>
                    Back to backups
                  </button>
                </p>
                {backupChoice.files.length === 0 ? (
                  <p className="muted small">This backup holds no hardware files.</p>
                ) : (
                  <ul className="rows">
                    {backupChoice.files.map((f) => (
                      <li key={f.name}>
                        <button
                          type="button"
                          className="link"
                          onClick={() => chooseFromBackup(slot, backupChoice.backup, f.name)}
                        >
                          {f.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <ul className="rows">
                {sources.backups.map((b) => (
                  <li key={b.name}>
                    <button type="button" className="link" onClick={() => chooseBackup(slot, b.name)}>
                      {b.name}
                    </button>
                    {!b.complete && <span className="muted small"> · incomplete</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {notes[slot] && (
          <p className="callout small" role="status">
            {notes[slot]}
          </p>
        )}
      </section>
    )
  }

  const loaded = [first, second].filter((f): f is FileView => f !== null)
  const realCount = compared ? compared.differences.filter((d) => !d.internalOnly).length : 0
  const hiddenCount = compared ? compared.differences.length - realCount : 0
  const browsed = browse === 'second' && second ? second : first ?? second

  return (
    <div className="hc">
      <p className="muted">
        Open one hardware file to read it, or two to compare them. Nothing on the card or in the backups is changed.
      </p>
      <div className="hc-slots">
        {slotPanel('first')}
        {slotPanel('second')}
      </div>

      <section className="hc-section" aria-label="Screen files on this card">
        <h2>Screen files on this card</h2>
        {screenCheck.state === 'checking' && <p className="muted small">Checking the start-up files…</p>}
        {screenCheck.state === 'problem' && <p className="muted small">{screenCheck.text}</p>}
        {screenCheck.state === 'done' && screenCheck.lines.length === 0 && (
          <p className="muted small">No start-up device trees on this card.</p>
        )}
        {screenCheck.state === 'done' && screenCheck.lines.some((line) => line.status !== 'unknown') && (
          <ul className="hc-lines">
            {screenCheck.lines.filter((line) => line.status !== 'unknown').map((line) => (
              <li key={line.name}>
                <span className="hc-name">{line.name}</span>{' '}
                {line.status === 'known' && <span>is in the community list: {[line.board, line.screen].filter(Boolean).join(', ')}.</span>}
                {line.status === 'unreadable' && <span className="muted">could not be read, so we can&apos;t tell which screen it is for.</span>}
              </li>
            ))}
          </ul>
        )}
        {screenCheck.state === 'done' && screenCheck.lines.some((line) => line.status === 'unknown') && (
          <p className="muted small">
            Not in the community list yet: {screenCheck.lines.filter((line) => line.status === 'unknown').map((line) => line.name).join(', ')}. That is normal, and doesn&apos;t
            mean anything is wrong.
          </p>
        )}
      </section>

      {loaded.length > 0 && (
        <section className="hc-section" aria-label="What is inside">
          <h2>What is inside</h2>
          <p className="muted small">
            Plain words for the parts people ask about. A part the file does not describe is marked unrecognised.
          </p>
          <SummaryTable files={loaded} />
        </section>
      )}

      {bothLoaded && (
        <section className="hc-section" aria-label="Differences">
          <h2>Differences</h2>
          {!compared && <p className="muted small">Comparing…</p>}
          {compared && (
            <>
              <p className="small">
                {realCount.toLocaleString()} {realCount === 1 ? 'entry differs' : 'entries differ'}. {compared.same.toLocaleString()}{' '}
                are the same.
              </p>
              {hiddenCount > 0 && (
                <p className="muted small">
                  {hiddenCount.toLocaleString()} internal {hiddenCount === 1 ? 'number differs' : 'numbers differ'} but both point to
                  the same entry, so they are hidden.{' '}
                  <label className="inline">
                    <input type="checkbox" checked={showInternal} onChange={(e) => setShowInternal(e.target.checked)} /> Show them
                  </label>
                </p>
              )}
              {compared.total > compared.differences.length && (
                <p className="muted small">Only the first {compared.differences.length.toLocaleString()} are listed.</p>
              )}
              {realCount === 0 && hiddenCount === 0 ? (
                <p className="muted">These two files are the same.</p>
              ) : (
                <DifferenceList differences={compared.differences} showInternal={showInternal} />
              )}
            </>
          )}
        </section>
      )}

      {loaded.length > 0 && browsed && (
        <section className="hc-section" aria-label="All entries">
          <h2>All entries</h2>
          {bothLoaded && (
            <p className="hc-actions">
              <button type="button" className="outline" aria-pressed={browse === 'first'} onClick={() => setBrowse('first')}>
                First file
              </button>
              <button type="button" className="outline" aria-pressed={browse === 'second'} onClick={() => setBrowse('second')}>
                Second file
              </button>
            </p>
          )}
          <EntryBrowser file={browsed} />
        </section>
      )}

      {loaded.length > 0 && (
        <p className="hc-actions">
          <button type="button" className="outline" disabled={busy} onClick={save}>
            Save text report…
          </button>
          {reportNote && (
            <span className="muted small" role="status">
              {reportNote}
            </span>
          )}
        </p>
      )}
      {busy && <p className="muted small" role="status">Reading…</p>}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'hardware-compare',
  title: 'Look inside hardware files',
  summary: 'Opens hardware files in readable form and compares two of them. Nothing is changed.',
  group: 'Check and repair',
  Screen: HardwareCompare
}
