import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

interface SetView {
  id: string
  state: 'ready' | 'already' | 'missing' | 'other-exists' | 'check'
  consoleName: string
  title: string
  playlist: string
  discs: string[]
  note: string
  saves: string[]
}

interface ScanView {
  sets: SetView[]
  notes: string[]
}

interface ApplyView {
  made: string[]
  skipped: string[]
  result: 'done' | 'partly' | 'none'
  notes: string[]
}

const FAILED = "That didn't work. Try again, and check the card is still in."

function Screen({ run }: ToolScreenProps) {
  const [scan, setScan] = useState<ScanView | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [applied, setApplied] = useState<ApplyView | null>(null)

  const readScan = async () => {
    const result = await run('scan')
    if (!result.ok) {
      setMessage(FAILED)
      return
    }
    const value = result.value as ScanView
    setScan(value)
    setPicked(new Set(value.sets.filter((s) => s.state === 'ready').map((s) => s.id)))
    setMessage(null)
  }

  const look = async () => {
    setBusy(true)
    setApplied(null)
    await readScan()
    setBusy(false)
  }

  const make = async () => {
    setBusy(true)
    const result = await run('apply', { ids: [...picked] })
    setBusy(false)
    if (!result.ok) {
      setMessage(FAILED)
      return
    }
    setApplied(result.value as ApplyView)
    setPicked(new Set())
    setScan(null)
    setMessage(null)
    await readScan()
  }

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const ready = scan?.sets.filter((s) => s.state === 'ready') ?? []
  const already = scan?.sets.filter((s) => s.state === 'already') ?? []
  const others = scan?.sets.filter((s) => s.state !== 'ready' && s.state !== 'already') ?? []

  return (
    <div className="disc-playlists">
      <p>
        <button type="button" onClick={look} disabled={busy}>
          {scan ? 'Look again' : 'Look for games on several discs'}
        </button>
      </p>
      {message && <p className="muted">{message}</p>}

      {applied && (
        <section aria-live="polite">
          <h3>{applied.made.length > 0 ? 'Made' : 'Nothing was made'}</h3>
          {applied.made.map((name) => (
            <p key={name}>{name}</p>
          ))}
          {applied.skipped.map((text) => (
            <p key={text} className="muted">
              {text}
            </p>
          ))}
          <p className="muted small">
            Each game now shows as one entry. The disc files were not moved, renamed or hidden, so they may still show in the handheld's menu. To undo, use History.
          </p>
        </section>
      )}

      {scan && (
        <>
          {scan.notes.map((note) => (
            <p key={note} className="muted">
              {note}
            </p>
          ))}

          <section>
            <h3>Ready to join</h3>
            {ready.length === 0 && <p className="muted">No new sets were found.</p>}
            <ul className="disc-list">
              {ready.map((set) => (
                <li key={set.id}>
                  <label>
                    <input type="checkbox" checked={picked.has(set.id)} onChange={() => toggle(set.id)} />
                    <span className="row-name">{set.title}</span>
                    <span className="muted small block">
                      {set.consoleName}. Playlist: {set.playlist}
                    </span>
                  </label>
                  <ol className="small">
                    {set.discs.map((disc) => (
                      <li key={disc}>{disc}</li>
                    ))}
                  </ol>
                  {set.saves.length > 0 && (
                    <p className="small">
                      Save files follow the playlist's name, so {set.saves.join(', ')} may not show under the new entry.
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {ready.length > 0 && (
              <p>
                <button type="button" onClick={make} disabled={busy || picked.size === 0}>
                  Make {picked.size} {picked.size === 1 ? 'playlist' : 'playlists'}
                </button>
              </p>
            )}
          </section>

          {already.length > 0 && (
            <section>
              <h3>Already done</h3>
              <ul className="disc-list">
                {already.map((set) => (
                  <li key={set.id}>
                    <span className="row-name">{set.title}</span>
                    <span className="muted small block">
                      {set.consoleName}. {set.note}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {others.length > 0 && (
            <section>
              <h3>Check these</h3>
              <ul className="disc-list">
                {others.map((set) => (
                  <li key={set.id}>
                    <span className="row-name">{set.title}</span>
                    <span className="muted small block">
                      {set.consoleName}. {set.note}
                    </span>
                    {set.discs.length > 0 && <span className="small block">{set.discs.join(', ')}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'disc-playlists',
  title: 'Join multi-disc games',
  summary: 'Makes one playlist for each game that is on several discs, so it shows as one entry.',
  group: 'Games',
  Screen
}
