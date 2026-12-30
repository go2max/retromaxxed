import { useEffect, useState } from 'react'
import { formatSize } from '../format'
import type { MoveView } from './useMove'

/** What the main process sends for a list entry. Names and numbers only: no address, no path. */
interface ListItem {
  id: string
  label: string
  size: number
  date: string | null
  parts: number
  broken: boolean
  handheld: { group: 'rk3326' | 'other-chip' | 'unknown'; match: string | null; chip: string | null; source: string | null }
}
interface Plan {
  itemId: string
  label: string
  folderName: string
  files: number
  sizeBytes: number
  neededBytes: number
  freeBytes: number
  room: boolean
  date: string | null
  checksum: 'release-digest' | 'checksum-file' | 'none'
}
interface Status {
  running: boolean
  progress: { name: string; done: number; size: number } | null
  lastTag: string | null
  pending: { label: string; tag: string; files: number } | null
  unfinished: { name: string; bytes: number; size: number }[]
}

const CHECKSUM_TEXT: Record<Plan['checksum'], string> = {
  'release-digest': 'The release gives a SHA-256 for this file. It will be checked after the download.',
  'checksum-file': 'The release has a checksum file that names this file. It will be checked after the download.',
  none: 'No checksum was published for this file, so nothing can be checked against one. You can still go on.'
}

/** Looking, planning, starting, pausing and continuing a system image download. One panel per system page. */
export function DownloadPanel(props: {
  driveId: string
  systemId: string
  apply: (view: MoveView | null) => void
}) {
  const { driveId, systemId, apply } = props
  const api = window.studio.download
  const [status, setStatus] = useState<Status | null>(null)
  const [newer, setNewer] = useState<string | null>(null)
  const [list, setList] = useState<{ tag: string; items: ListItem[]; noFiles: boolean } | null>(null)
  const [looking, setLooking] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [planning, setPlanning] = useState(false)
  const [progress, setProgress] = useState<{ name: string; done: number; size: number } | null>(null)
  const [running, setRunning] = useState(false)
  const [stopped, setStopped] = useState<{ text: string; resumable: boolean; kept: number } | null>(null)
  const [finished, setFinished] = useState<string | null>(null)

  const refresh = () =>
    api
      .status(systemId)
      .then((s) => {
        const st = s as Status | null
        setStatus(st)
        setRunning(st?.running ?? false)
        setProgress(st?.progress ?? null)
      })
      .catch(() => setStatus(null))

  useEffect(() => {
    setStatus(null)
    setList(null)
    setPlan(null)
    setMessage(null)
    setStopped(null)
    setFinished(null)
    void refresh()
    // One request, only while this page is open. A failure shows nothing.
    void api.newer(systemId).then((tag) => setNewer(tag)).catch(() => setNewer(null))
    return api.onEvent((e) => {
      if (e.systemId !== systemId) return
      if (e.kind === 'progress') {
        setRunning(true)
        setProgress({ name: e.name, done: e.done, size: e.size })
      } else if (e.kind === 'stopped') {
        setRunning(false)
        setProgress(null)
        setStopped({ text: e.text, resumable: e.resumable, kept: e.kept })
        void refresh()
      } else {
        setRunning(false)
        setProgress(null)
        setFinished(e.hashNote)
        setPlan(null)
        apply(e.view as MoveView | null)
        void refresh()
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemId, driveId])

  const look = async () => {
    setLooking(true)
    setMessage(null)
    setPlan(null)
    try {
      const r = (await api.look(systemId)) as { ok: true; tag: string; items: ListItem[]; noFiles: boolean } | { ok: false; text: string }
      if (r.ok) setList({ tag: r.tag, items: r.items, noFiles: r.noFiles })
      else {
        setList(null)
        setMessage(r.text)
      }
    } catch {
      setMessage("Couldn't reach GitHub. Check the connection, or use the browser button.")
    } finally {
      setLooking(false)
    }
  }

  const choose = async (itemId: string) => {
    setPlanning(true)
    setPlan(null)
    setMessage(null)
    setStopped(null)
    try {
      const r = (await api.plan(driveId, systemId, itemId)) as { ok: true; plan: Plan } | { ok: false; text: string }
      if (r.ok) setPlan(r.plan)
      else setMessage(r.text)
    } finally {
      setPlanning(false)
    }
  }

  const continueFromBefore = async () => {
    setPlanning(true)
    setStopped(null)
    try {
      const r = (await api.plan(driveId, systemId, 'pending')) as { ok: true; plan: Plan } | { ok: false; text: string }
      if (r.ok) setPlan(r.plan)
      else setMessage(r.text)
    } finally {
      setPlanning(false)
    }
  }

  const start = async () => {
    if (!plan) return
    setMessage(null)
    setStopped(null)
    setFinished(null)
    const r = (await api.start(driveId, systemId, { totalBytes: plan.sizeBytes, folderName: systemId })) as { ok: true } | { ok: false; text: string }
    if (r.ok) {
      setRunning(true)
      setPlan(null)
    } else setMessage(r.text)
  }

  const folderLabel = plan?.folderName ?? systemId
  const percent = progress && progress.size > 0 ? Math.min(100, Math.round((progress.done / progress.size) * 100)) : 0

  return (
    <section className="section" aria-label="Download the image">
      <h3>Download it here</h3>
      {newer && (
        <p className="callout" role="status">
          A newer version is out: <strong>{newer}</strong>. Nothing is installed by itself. Look for it below if you want it.
        </p>
      )}
      {status && status.unfinished.length > 0 && !running && !plan && !stopped && (
        <p role="status">
          Continue the download from before? {status.pending?.label ?? status.unfinished[0]!.name}: {formatSize(status.unfinished.reduce((s, u) => s + u.bytes, 0))} of{' '}
          {formatSize(status.unfinished.reduce((s, u) => s + u.size, 0))} is already here.{' '}
          <button className="outline" disabled={planning} onClick={() => void continueFromBefore()}>
            Continue
          </button>
        </p>
      )}
      {!running && !list && !plan && (
        <p className="card-actions">
          <button className="outline" disabled={looking} onClick={() => void look()}>
            {looking ? 'Looking…' : 'Look for the newest version'}
          </button>
        </p>
      )}
      {message && (
        <p className="callout" role="status">
          {message}
        </p>
      )}

      {list && !running && !plan && list.noFiles && (
        <p className="callout" role="status">
          This project keeps its files somewhere else. Open the download page, then choose the finished file here.
        </p>
      )}

      {list && !running && !plan && !list.noFiles && (
        <div>
          <p className="muted">Release {list.tag}. Choose the file you want.</p>
          {(() => {
            const shown = list.items.filter((i) => i.handheld.group === 'rk3326')
            const others = list.items.filter((i) => i.handheld.group === 'other-chip')
            const unknown = list.items.filter((i) => i.handheld.group === 'unknown')
            const row = (item: ListItem) => (
              <li key={item.id}>
                <button className="link" disabled={item.broken || planning} onClick={() => void choose(item.id)}>
                  {item.label}
                </button>{' '}
                <span className="value">
                  {formatSize(item.size)}
                  {item.date ? `, ${item.date}` : ''}
                  {item.parts > 1 ? `, ${item.parts} parts` : ''}
                </span>
                {item.handheld.match && <span className="muted"> For {item.handheld.match} ({item.handheld.chip === 'rk3326' ? 'RK3326' : item.handheld.chip}), as the project states.</span>}
                {item.broken && <span className="callout"> A part is missing from the release.</span>}
              </li>
            )
            return (
              <>
                {shown.length > 0 && (
                  <>
                    <p>For RK3326 handhelds</p>
                    <ul className="rows">{shown.map(row)}</ul>
                  </>
                )}
                {others.length > 0 && <p className="muted">{others.length === 1 ? '1 file is' : `${others.length} files are`} for handhelds with another chip. Not offered here.</p>}
                {unknown.length > 0 && (
                  <>
                    <p>Others</p>
                    <p className="muted">We don't know which handheld this is for. Choose one only if you know it is yours.</p>
                    <ul className="rows">{unknown.map(row)}</ul>
                  </>
                )}
                {shown.length === 0 && unknown.length === 0 && others.length === 0 && <p className="callout">This release has no image files. Use the browser button.</p>}
              </>
            )
          })()}
        </div>
      )}

      {planning && <p className="muted">Checking the size and the room…</p>}

      {plan && !running && (
        <div className="hairline-block" role="group" aria-label="Before you start">
          <p>
            <span className="row-name">File</span> {plan.label}
          </p>
          <p>
            <span className="row-name">Size</span> {formatSize(plan.sizeBytes)}
            {plan.files > 1 ? ` in ${plan.files} parts` : ''}
          </p>
          <p>
            <span className="row-name">Folder</span> {folderLabel} in the app's own folder
          </p>
          <p>
            <span className="row-name">Room</span>{' '}
            {plan.room
              ? `Enough: about ${formatSize(plan.neededBytes)} is needed, including the unpacked image.`
              : `Not enough. About ${formatSize(plan.neededBytes)} is needed, and ${formatSize(plan.freeBytes)} is free. Free some space, then look again.`}
          </p>
          <p className="muted">{CHECKSUM_TEXT[plan.checksum]}</p>
          <p className="card-actions">
            <button className="primary" disabled={!plan.room} onClick={() => void start()}>
              Start the download
            </button>
            <button className="link" onClick={() => setPlan(null)}>
              Back to the list
            </button>
          </p>
        </div>
      )}

      {running && (
        <div role="status" aria-live="polite">
          <p>
            Downloading {progress?.name ?? status?.pending?.label ?? ''}: {percent}%
            {progress ? ` (${formatSize(progress.done)} of ${formatSize(progress.size)})` : ''}
          </p>
          <progress value={percent} max={100} aria-label="Download progress" />
          <p className="card-actions">
            <button className="outline" onClick={() => void api.pause(systemId)}>
              Pause
            </button>
            <button className="link" onClick={() => void api.stop(systemId)}>
              Stop
            </button>
          </p>
          <p className="muted">The download goes on if you leave this page. Stopping removes what was downloaded.</p>
        </div>
      )}

      {stopped && !running && (
        <div role="status">
          <p className={stopped.resumable ? 'muted' : 'callout'}>{stopped.text}</p>
          {stopped.resumable && (
            <p className="card-actions">
              <button className="outline" disabled={planning} onClick={() => void continueFromBefore()}>
                Continue
              </button>
            </p>
          )}
          {!stopped.resumable && stopped.kept > 0 && (
            <p className="card-actions">
              <button
                className="outline"
                onClick={() =>
                  void api.removeKept(systemId).then((r) => {
                    if (r.ok) setStopped(null)
                  })
                }
              >
                Remove kept parts
              </button>
            </p>
          )}
        </div>
      )}

      {finished !== null && (
        <p role="status">
          Downloaded and kept. {finished}
        </p>
      )}
    </section>
  )
}
