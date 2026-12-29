import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/** What the main process sends back for the preview. Card names only, never paths. */
interface Candidate {
  id: string
  fileName: string
  before: string
  after: string
  chosen: boolean
  allowed: boolean
  note: string | null
  /** In "File names too" mode: what happens to the file, or why it is left alone. */
  fileNote: string | null
}
interface FolderPlan {
  folder: string
  name: string
  accepted: boolean
  reason: string
  candidates: Candidate[]
}
interface Preview {
  mode: Mode
  previewId?: string
  note: string | null
  folders: FolderPlan[]
}
type Mode = 'titles' | 'files'

interface TitlesDone {
  status: 'done'
  changed: number
  skipped: string[]
}
interface FilesDone {
  status: 'files'
  total: number
  renamed: number
  done: { name: string; to: string }[]
  skipped: { name: string; reason: string }[]
  stopped: string | null
}

function isPreview(value: unknown): value is Preview {
  return typeof value === 'object' && value !== null && Array.isArray((value as Preview).folders)
}

function Screen({ run, progress }: ToolScreenProps) {
  const [mode, setMode] = useState<Mode>('titles')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<TitlesDone | FilesDone | null>(null)

  const look = async () => {
    setBusy(true)
    setMessage(null)
    setDone(null)
    const result = await run('preview', { mode })
    setBusy(false)
    if (!result.ok || !isPreview(result.value)) {
      setPreview(null)
      setMessage("Couldn't look at the names. Check the card is still in and try again.")
      return
    }
    setPreview(result.value)
    setPicked(new Set(result.value.folders.flatMap((f) => f.candidates.filter((c) => c.chosen && c.allowed).map((c) => c.id))))
  }

  const toggle = (id: string) => {
    setPicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const change = async () => {
    if (!preview) return
    setBusy(true)
    setMessage(null)
    const result = await run('apply', { mode: preview.mode, picks: [...picked], previewId: preview.previewId })
    setBusy(false)
    if (!result.ok) {
      setMessage(
        result.reason === 'busy'
          ? 'Something else is using the card. Wait for it to finish, then try again.'
          : "That didn't work. Look at the names again, and check the card is still in."
      )
      return
    }
    const value = result.value as { status: string }
    if (value.status === 'done' || value.status === 'files') {
      setDone(value as TitlesDone | FilesDone)
      setPreview(null)
      setPicked(new Set())
      return
    }
    if (value.status === 'changed') {
      setMessage('The card changed since the names were checked. Look at the names again.')
      return
    }
    setMessage(value.status === 'nothing' ? 'Nothing was changed.' : "That didn't work. Look at the names again.")
  }

  const count = picked.size

  return (
    <div className="numeric-prefixes">
      <p className="muted">Each change can be undone in History.</p>

      {!preview && !done && (
        <fieldset className="prefix-mode">
          <legend>What to change</legend>
          <label className="prefix-choice">
            <input type="radio" name="prefix-mode" checked={mode === 'titles'} onChange={() => setMode('titles')} disabled={busy} />
            <span>Titles only. File names stay as they are.</span>
          </label>
          <label className="prefix-choice">
            <input type="radio" name="prefix-mode" checked={mode === 'files'} onChange={() => setMode('files')} disabled={busy} />
            <span>File names too. Saves and pictures move with each game.</span>
          </label>
        </fieldset>
      )}

      {!preview && !done && (
        <p>
          <button type="button" onClick={look} disabled={busy}>
            {busy ? 'Looking…' : 'Look at the names'}
          </button>
        </p>
      )}

      {busy && progress && <p className="muted small">Working… {progress.done} of {progress.total}</p>}
      {message && <p role="status">{message}</p>}

      {done && done.status === 'done' && (
        <p role="status">
          Changed {done.changed} {done.changed === 1 ? 'title' : 'titles'}. Undo it in History.
          {done.skipped.length > 0 && <span className="muted small block">{done.skipped.length} left alone. For example: {done.skipped[0]}</span>}
        </p>
      )}

      {done && done.status === 'files' && (
        <section role="status">
          <p>
            Renamed {done.renamed} of {done.total} {done.total === 1 ? 'game' : 'games'}. Each one has its own Undo in History.
          </p>
          {done.stopped && <p>{done.stopped} Done so far: {done.renamed}.</p>}
          {done.skipped.length > 0 && (
            <>
              <h3>Left alone</h3>
              <ul className="rows">
                {done.skipped.map((s, i) => (
                  <li key={`${s.name}-${i}`}>
                    <span className="row-name">{s.name}</span>
                    <span className="muted small block">{s.reason}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {preview && (
        <>
          {preview.note && <p className="muted">{preview.note}</p>}
          {preview.folders.length === 0 && !preview.note && <p className="muted">No names here start with a number that can be taken off.</p>}
          {preview.folders.map((folder) => (
            <section key={folder.folder}>
              <h3>{folder.name}</h3>
              <p className="muted small">{folder.reason}</p>
              {folder.candidates.length > 0 && (
                <ul className="rows">
                  {folder.candidates.map((c) => (
                    <li key={c.id}>
                      <label className="prefix-row">
                        <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} disabled={!c.allowed || busy} />
                        <span>
                          <span className="row-name">{c.after}</span>
                          <span className="muted small block">
                            Was: {c.before}
                            {c.note && <> · {c.note}</>}
                          </span>
                          {c.fileNote && <span className="muted small block">{c.fileNote}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          <p>
            <button type="button" onClick={change} disabled={busy || count === 0}>
              {preview.mode === 'files'
                ? `Rename ${count} ${count === 1 ? 'game' : 'games'}`
                : `Change ${count} ${count === 1 ? 'title' : 'titles'}`}
            </button>{' '}
            <button type="button" className="link" onClick={() => setPreview(null)} disabled={busy}>
              Cancel
            </button>
          </p>
        </>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'number-prefixes',
  title: 'Remove numbers from titles',
  summary: 'Takes the number off the start of game titles, and optionally off the file names too.',
  group: 'Tidy up',
  Screen
}
