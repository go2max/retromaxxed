import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { groupSmall, squarify, type Placed } from '../../../../core/treemap'
import type { ConsoleSpace, SpaceDisk, SpaceOutcome, SpaceReport, SpaceType } from '../../../../core/storage-space'
import { fileCount, formatSize } from '../../format'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/*
 * Types only from core/storage-space: that file reads the disk, and the window must never load it.
 * The window never sees a path; folders are named by their names on the card, and files by their path inside a console.
 */

const TYPE_LABEL: Record<SpaceType, string> = {
  games: 'Games',
  artwork: 'Artwork',
  videos: 'Videos',
  saves: 'Saves and states',
  other: 'Other'
}
const TYPES: SpaceType[] = ['games', 'artwork', 'videos', 'saves', 'other']

const FAILURES: Record<'busy' | 'card-gone' | 'cancelled' | 'failed', string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped. Nothing was changed.',
  failed: "That didn't work. Try again, and check the card is still in."
}

const MAP_HEIGHT = 300
const MIN_SHARE = 0.01

/** One thing shown in the map and the list. `id` is a key such as "console:gba" or "setaside". */
interface Entry {
  id: string
  label: string
  bytes: number
  files: number | null
}

function percent(bytes: number, of: number): string {
  if (of <= 0) return '0%'
  const value = (bytes / of) * 100
  return value < 1 ? '<1%' : `${Math.round(value)}%`
}

function entriesFor(report: SpaceReport, mode: 'console' | 'type'): Entry[] {
  if (mode === 'type') {
    return TYPES.filter((t) => report.byType[t] > 0).map((t) => ({
      id: `type:${t}`,
      label: TYPE_LABEL[t],
      bytes: report.byType[t],
      files: null
    }))
  }
  const entries: Entry[] = report.consoles.map((c) => ({
    id: `console:${c.folder}`,
    label: c.name,
    bytes: c.bytes,
    files: c.files
  }))
  if (report.setAside) entries.push({ id: 'setaside', label: 'Set aside by this app', bytes: report.setAside.bytes, files: report.setAside.files })
  if (report.other.bytes > 0) entries.push({ id: 'other', label: 'Other folders and files', bytes: report.other.bytes, files: report.other.files })
  return entries
}

/** The map's boxes: the entries worth a box, plus one "Everything else" box that holds the small ones. */
function boxesFor(entries: Entry[]): { entry: Entry; restIds: string[] }[] {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const { kept, rest } = groupSmall(entries.map((e) => ({ id: e.id, value: e.bytes })), MIN_SHARE)
  if (rest.length <= 1) return kept.map((k) => ({ entry: byId.get(k.id)!, restIds: [] }))
  const restEntries = rest.map((r) => byId.get(r.id)!)
  const restBytes = restEntries.reduce((sum, e) => sum + e.bytes, 0)
  const restFiles = restEntries.every((e) => e.files !== null) ? restEntries.reduce((sum, e) => sum + (e.files ?? 0), 0) : null
  return [
    ...kept.map((k) => ({ entry: byId.get(k.id)!, restIds: [] })),
    { entry: { id: 'rest', label: `Everything else (${rest.length})`, bytes: restBytes, files: restFiles }, restIds: rest.map((r) => r.id) }
  ]
}

function useWidth(): [RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(640)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setWidth(Math.max(200, Math.floor(el.clientWidth)))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

function Treemap({
  boxes,
  total,
  selected,
  onSelect
}: {
  boxes: { entry: Entry; restIds: string[] }[]
  total: number
  selected: string | null
  onSelect: (id: string) => void
}) {
  const [ref, width] = useWidth()
  const placed: Placed[] = squarify(
    boxes.map((b) => ({ id: b.entry.id, value: b.entry.bytes })),
    width,
    MAP_HEIGHT
  )
  const byId = new Map(boxes.map((b) => [b.entry.id, b.entry]))
  return (
    <div className="space-map" ref={ref} style={{ height: MAP_HEIGHT }}>
      {placed.map((p) => {
        const entry = byId.get(p.id)!
        const size = formatSize(entry.bytes)
        const share = percent(entry.bytes, total)
        // Labels are only drawn when they fit. The full text always lives in aria-label and in the list.
        const showName = p.w >= 72 && p.h >= 28
        const showSize = p.w >= 110 && p.h >= 46
        const style: CSSProperties = {
          left: p.x + 1,
          top: p.y + 1,
          width: Math.max(0, p.w - 2),
          height: Math.max(0, p.h - 2)
        }
        const text = `${entry.label}: ${size}, ${share} of counted space`
        return (
          <button
            key={p.id}
            type="button"
            className="space-box"
            style={style}
            aria-label={text}
            aria-pressed={selected === p.id}
            title={text}
            onClick={() => onSelect(p.id)}
          >
            {showName && <span className="space-box-name">{entry.label}</span>}
            {showSize && <span className="space-box-size">{size}</span>}
          </button>
        )
      })}
    </div>
  )
}

function Detail({ report, selected, entries, restEntries }: { report: SpaceReport; selected: string; entries: Entry[]; restEntries: Entry[] }) {
  if (selected.startsWith('console:')) {
    const folder = selected.slice('console:'.length)
    const found = report.consoles.find((c) => c.folder === folder)
    if (!found) return null
    return <ConsoleDetail space={found} />
  }
  if (selected.startsWith('type:')) {
    const type = selected.slice('type:'.length) as SpaceType
    const rows = report.consoles
      .filter((c) => c.byType[type] > 0)
      .sort((a, b) => b.byType[type] - a.byType[type])
    return (
      <section className="space-detail" aria-live="polite">
        <h3>{TYPE_LABEL[type]}</h3>
        <p className="muted small">By console, largest first.</p>
        <ul className="rows space-rows">
          {rows.map((c) => (
            <li key={c.folder}>
              <div>
                <span className="row-name">{c.name}</span>
              </div>
              <span className="space-figure">{formatSize(c.byType[type])}</span>
            </li>
          ))}
        </ul>
        {type === 'other' && <p className="muted small">Other files include anything the app doesn't name by type.</p>}
      </section>
    )
  }
  if (selected === 'setaside') {
    const entry = entries.find((e) => e.id === 'setaside')
    return (
      <section className="space-detail" aria-live="polite">
        <h3>Set aside by this app</h3>
        <p>
          {formatSize(entry?.bytes ?? 0)} in {fileCount(entry?.files ?? 0)}. These are games this app has moved out of the way, with its own
          notes.
        </p>
        <p className="muted small">
          They can be put back from History. To free the space, move the card's .rk3326-studio folder to your computer. After that, History can't put them back.
        </p>
      </section>
    )
  }
  if (selected === 'other') {
    return (
      <section className="space-detail" aria-live="polite">
        <h3>Other folders and files</h3>
        <p className="muted small">Folders this app doesn't know as consoles, and loose files at the top of the card.</p>
      </section>
    )
  }
  if (selected === 'rest') {
    return (
      <section className="space-detail" aria-live="polite">
        <h3>Everything else</h3>
        <p className="muted small">The small ones, each under 1% of the total.</p>
        <ul className="rows space-rows">
          {restEntries.map((e) => (
            <li key={e.id}>
              <div>
                <span className="row-name">{e.label}</span>
              </div>
              <span className="space-figure">{formatSize(e.bytes)}</span>
            </li>
          ))}
        </ul>
      </section>
    )
  }
  return null
}

function ConsoleDetail({ space }: { space: ConsoleSpace }) {
  return (
    <section className="space-detail" aria-live="polite">
      <h3>{space.name}</h3>
      <p>
        {formatSize(space.bytes)} in {fileCount(space.files)}.
      </p>
      <p className="muted small">
        {TYPES.filter((t) => space.byType[t] > 0)
          .map((t) => `${TYPE_LABEL[t]} ${formatSize(space.byType[t])}`)
          .join(' · ') || 'Nothing counted.'}
      </p>
      <h4>Largest files</h4>
      {space.largest.length === 0 ? (
        <p className="muted">No files here.</p>
      ) : (
        <ul className="rows space-rows">
          {space.largest.map((f, i) => (
            <li key={`${i}-${f.name}`}>
              <div>
                <span className="row-name space-file">{f.name}</span>
                <span className="muted small block">{TYPE_LABEL[f.type]}</span>
              </div>
              <span className="space-figure">{formatSize(f.bytes)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Results({ outcome }: { outcome: Extract<SpaceOutcome, { status: 'done' }> }) {
  const { report, disk } = outcome
  const [mode, setMode] = useState<'console' | 'type'>('console')
  const [selected, setSelected] = useState<string | null>(null)
  const entries = entriesFor(report, mode).sort((a, b) => b.bytes - a.bytes || a.label.localeCompare(b.label))
  const total = entries.reduce((sum, e) => sum + e.bytes, 0)
  const boxes = boxesFor(entries)
  const restIds = new Set(boxes.find((b) => b.entry.id === 'rest')?.restIds ?? [])
  const restEntries = entries.filter((e) => restIds.has(e.id))
  const current = selected ?? entries[0]?.id ?? null

  return (
    <>
      <DiskLines source={outcome.source} disk={disk} report={report} />

      {!report.complete && (
        <p className="space-warning">Some files couldn't be counted, so the totals below may be short.</p>
      )}

      {report.total.bytes === 0 ? (
        <p className="muted">Nothing was found to count here.</p>
      ) : (
        <>
          <div className="space-modes" role="group" aria-label="Group by">
            <button type="button" className="outline" aria-pressed={mode === 'console'} onClick={() => { setMode('console'); setSelected(null) }}>
              By console
            </button>
            <button type="button" className="outline" aria-pressed={mode === 'type'} onClick={() => { setMode('type'); setSelected(null) }}>
              By type
            </button>
          </div>
          <div className="space-layout">
            <div>
              <Treemap boxes={boxes} total={total} selected={current} onSelect={setSelected} />
              <p className="muted small">Boxes are sized by file size. The list has the same numbers.</p>
            </div>
            <div>
              <ul className="rows space-rows" aria-label="Sizes, largest first">
                {entries.map((e) => (
                  <li key={e.id}>
                    <button
                      type="button"
                      className="space-row"
                      aria-pressed={current === e.id}
                      onClick={() => setSelected(e.id)}
                    >
                      <span className="row-name">{e.label}</span>
                      <span className="space-figure">
                        {formatSize(e.bytes)} <span className="muted small">{percent(e.bytes, total)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {current && <Detail report={report} selected={current} entries={entries} restEntries={restEntries} />}
            </div>
          </div>
        </>
      )}

      {report.notes.length > 0 && (
        <section>
          <h3>Notes</h3>
          <ul className="space-notes">
            {report.notes.map((note, i) => (
              <li key={i} className="muted small">
                {note}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function DiskLines({ source, disk, report }: { source: 'card' | 'folder'; disk: SpaceDisk; report: SpaceReport }) {
  return (
    <section className="space-disk">
      <p>
        Counted {formatSize(report.total.bytes)} in {fileCount(report.total.files)}.
      </p>
      {source === 'card' ? (
        <>
          <p className="muted small">
            Card: {disk.capacity === null ? 'size not known' : formatSize(disk.capacity)} in all. Games folder:{' '}
            {disk.used === null ? 'used space not known' : `${formatSize(disk.used)} used`}
            {disk.free === null ? '' : `, ${formatSize(disk.free)} free`}.
          </p>
          <p className="muted small">
            Outside the games folder: {disk.outsideGames === null ? 'not known' : formatSize(disk.outsideGames)}.
          </p>
        </>
      ) : (
        <p className="muted small">
          Disk this folder is on: {disk.used === null ? 'used space not known' : `${formatSize(disk.used)} used`}
          {disk.free === null ? '' : `, ${formatSize(disk.free)} free`}
          {disk.capacity === null ? '' : ` of ${formatSize(disk.capacity)}`}.
        </p>
      )}
      <p className="muted small">Sizes are file sizes, the same as the folder's own size in your file manager.</p>
    </section>
  )
}

const FAILED_SCAN: Record<'card' | 'folder', string> = {
  card: "The card couldn't be read. It may have been taken out. Put it back in and try again.",
  folder: "That folder couldn't be read. Check it is still there, then try again."
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [outcome, setOutcome] = useState<SpaceOutcome | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [running, setRunning] = useState(false)

  async function scan(action: 'scanCard' | 'scanFolder') {
    setRunning(true)
    setFailure(null)
    setOutcome(null)
    const result = await run(action)
    setRunning(false)
    if (!result.ok) {
      setFailure(FAILURES[result.reason])
      return
    }
    setOutcome(result.value as SpaceOutcome)
  }

  return (
    <div className="space-tool">
      <div className="space-actions">
        <button type="button" className="primary" disabled={running} onClick={() => void scan('scanCard')}>
          Scan this card
        </button>
        <button type="button" className="outline" disabled={running} onClick={() => void scan('scanFolder')}>
          Choose a folder on this computer
        </button>
      </div>
      <p className="muted small">Reading only. Nothing on the card or in the folder changes.</p>

      {running && (
        <div className="space-progress">
          <progress max={progress && progress.total > 0 ? progress.total : undefined} value={progress && progress.total > 0 ? progress.done : undefined} aria-label="Counting">
            Counting
          </progress>
          <p className="muted small">
            {progress && progress.total > 0
              ? `Counted ${progress.done} of ${progress.total} top folders.`
              : 'Counting…'}
          </p>
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
        </div>
      )}

      {failure && <p className="space-warning">{failure}</p>}

      {outcome?.status === 'done' && <Results outcome={outcome} />}
      {outcome?.status === 'unreadable' && <p className="space-warning">{FAILED_SCAN[outcome.source]}</p>}
      {outcome?.status === 'no-games-partition' && (
        <p className="space-warning">
          No games folder was found on this card. On a two-card handheld, the games may be on the other card.
        </p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'storage-space',
  title: "What's using the space",
  summary: 'See which consoles, pictures, videos and saves take up the most room on a card or in a folder.',
  group: 'Tidy up',
  Screen
}
