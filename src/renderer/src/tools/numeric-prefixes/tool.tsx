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
}
interface FolderPlan {
  folder: string
  name: string
  accepted: boolean
  reason: string
  candidates: Candidate[]
}
interface Preview {
  note: string | null
  folders: FolderPlan[]
}
interface ApplyDone {
  status: 'done'
  changed: number
  skipped: string[]
}

function isPreview(value: unknown): value is Preview {
  return typeof value === 'object' && value !== null && Array.isArray((value as Preview).folders)
}

function Screen({ run, progress }: ToolScreenProps) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<ApplyDone | null>(null)

  const look = async () => {
    setBusy(true)
    setMessage(null)
    setDone(null)
    const result = await run('preview')
    setBusy(false)
    if (!result.ok || !isPreview(result.value)) {
      setPreview(null)
      setMessage("Couldn't look at the names. Check the card is still in and try again.")
      return
    }
    setPreview(result.value)
    setPicked(new Set(result.value.folders.flatMap((f) => f.candidates.filter((c) => c.chosen).map((c) => c.id))))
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
    setBusy(true)
    setMessage(null)
    const result = await run('apply', { picks: [...picked] })
    setBusy(false)
    if (!result.ok) {
      setMessage(
        result.reason === 'busy'
          ? 'Something else is using the card. Wait for it to finish, then try again.'
          : "That didn't work. Look at the names again, and check the card is still in."
      )
      return
    }
    const value = result.value as { status: string; changed?: number; skipped?: string[] }
    if (value.status === 'done') {
      setDone(value as ApplyDone)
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
      <p className="muted">File names stay the same. Only the title the handheld shows changes. Undo any change in History.</p>

      {!preview && !done && (
        <p>
          <button type="button" onClick={look} disabled={busy}>
            {busy ? 'Looking…' : 'Look at the names'}
          </button>
        </p>
      )}

      {busy && progress && <p className="muted small">Working… {progress.done} of {progress.total}</p>}
      {message && <p role="status">{message}</p>}

      {done && (
        <p role="status">
          Changed {done.changed} {done.changed === 1 ? 'title' : 'titles'}. Undo it in History.
          {done.skipped.length > 0 && <span className="muted small block">{done.skipped.length} left alone. For example: {done.skipped[0]}</span>}
        </p>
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
                        <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} disabled={!c.allowed} />
                        <span>
                          <span className="row-name">{c.after}</span>
                          <span className="muted small block">
                            Was: {c.before}
                            {c.note && <> · {c.note}</>}
                          </span>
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
              {`Change ${count} ${count === 1 ? 'title' : 'titles'}`}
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
  title: 'Remove numbers from names',
  summary: 'Takes numbers such as "0001 - " off the start of game titles that the handheld shows. File names stay the same.',
  group: 'Tidy up',
  Screen
}
