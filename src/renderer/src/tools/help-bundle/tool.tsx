import { useEffect, useState } from 'react'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import type { ToolResult } from '../../../../core/tool-types'
import './tool.css'

interface Shown {
  id: string
  label: string
  text: string
}

interface Preview {
  token: string
  files: Shown[]
  notes: string[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Reads the preview. Anything that isn't what we asked for counts as a failure, never as an empty list. */
function readPreview(result: ToolResult): Preview | null {
  if (!result.ok || !isObject(result.value) || result.value.status !== 'ok') return null
  const { token, files, notes } = result.value
  if (typeof token !== 'string' || !Array.isArray(files) || !Array.isArray(notes)) return null
  const shown: Shown[] = []
  for (const f of files) {
    if (!isObject(f) || typeof f.id !== 'string' || typeof f.label !== 'string' || typeof f.text !== 'string') return null
    shown.push({ id: f.id, label: f.label, text: f.text })
  }
  return { token, files: shown, notes: notes.map(String) }
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [failed, setFailed] = useState(false)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [saved, setSaved] = useState<number | null>(null)

  // Reads once when the screen opens. `run` changes on every render, so it is not a dependency.
  useEffect(() => {
    let alive = true
    void run('preview').then((result) => {
      if (!alive) return
      const value = readPreview(result)
      if (value) {
        setPreview(value)
        setTicked(new Set(value.files.map((f) => f.id)))
        setOpenId(value.files[0]?.id ?? null)
      } else setFailed(true)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = (id: string) =>
    setTicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const save = async () => {
    if (!preview) return
    setBusy(true)
    setMessage(null)
    setSaved(null)
    try {
      const include = preview.files.filter((f) => ticked.has(f.id)).map((f) => f.id)
      const result = await run('save', { token: preview.token, include })
      if (!result.ok) {
        if (result.reason === 'cancelled') setMessage('Stopped. Nothing was saved.')
        else setMessage(problemText(result))
        return
      }
      const value = isObject(result.value) ? result.value : {}
      if (value.status === 'saved') setSaved(Number(value.files))
      else if (value.status === 'nothing') setMessage('No files are ticked. Tick at least one to save.')
      else if (value.status === 'cancelled') setMessage(null)
      else if (value.status === 'failed' && value.reason === 'on-card') {
        setMessage('Choose a folder on your computer. Saving to the card is not allowed here.')
      } else if (value.status === 'failed' && value.reason === 'stale') {
        setMessage('The list is out of date. Close this tool and open it again.')
      } else setMessage('The file could not be saved. Try another folder.')
    } finally {
      setBusy(false)
    }
  }

  if (failed) return <p className="muted">The details could not be read. Check the card is still in.</p>
  if (!preview)
    return (
      <p className="muted" aria-live="polite">
        Reading the card…{' '}
        {progress ? `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} ` : ''}
        <button type="button" className="link" onClick={cancel}>
          Stop
        </button>
      </p>
    )

  const open = preview.files.find((f) => f.id === openId) ?? null

  return (
    <section className="help-bundle">
      <p>Tick the files to include. Read each one first. Each file is shown exactly as it will be saved.</p>

      <fieldset className="help-bundle-files">
        <legend className="visually-hidden">Files in the bundle</legend>
        <ul>
          {preview.files.map((f) => (
            <li key={f.id}>
              <label>
                <input type="checkbox" checked={ticked.has(f.id)} onChange={() => toggle(f.id)} disabled={busy} /> {f.label}
              </label>{' '}
              <button
                type="button"
                className="link"
                aria-pressed={openId === f.id}
                onClick={() => setOpenId(f.id)}
              >
                Read it
              </button>
            </li>
          ))}
        </ul>
      </fieldset>

      {open && (
        <div className="help-bundle-text">
          <h3 className="small">{open.label}</h3>
          <pre tabIndex={0} aria-label={`Text of ${open.label}`}>
            {open.text || '(empty)'}
          </pre>
        </div>
      )}

      {preview.notes.length > 0 && (
        <div className="callout problem" role="status">
          <p>Some things couldn't be read or were left out.</p>
          <ul className="small">
            {preview.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <p className="muted small">
        Automatic cleaning can miss things, so read every file before you post it. Logs often hold game file names. Untick
        them if you don't want to share them. Nothing is uploaded, and the card is not changed.
      </p>

      <p>
        <button type="button" className="outline" onClick={() => void save()} disabled={busy || ticked.size === 0}>
          Save the zip to this computer
        </button>
      </p>
      {busy && <p aria-live="polite">Saving…</p>}
      {saved !== null && (
        <p role="status">
          Saved {saved} {saved === 1 ? 'file' : 'files'} in one zip. The card was not changed.
        </p>
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'help-bundle',
  title: 'Make a help bundle',
  summary: 'Make a zip of technical details to post when asking for help. You read and untick each file first.',
  group: 'Check and repair',
  Screen
}
