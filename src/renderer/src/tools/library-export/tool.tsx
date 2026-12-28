import { useEffect, useState } from 'react'
import { problemText, type ToolScreen, type ToolScreenProps } from '../index'
import type { ToolResult } from '../../../../core/tool-types'

interface Preview {
  games: number
  consoles: { name: string; games: number }[]
  warnings: string[]
}

type Saved = { kind: 'saved'; games: number; warnings: string[] } | { kind: 'nothing'; warnings: string[] } | { kind: 'stopped' }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readPreview(result: ToolResult): Preview | null {
  if (!result.ok || !isObject(result.value) || result.value.status !== 'ok') return null
  const { games, consoles, warnings } = result.value
  if (typeof games !== 'number' || !Array.isArray(consoles) || !Array.isArray(warnings)) return null
  return {
    games,
    consoles: consoles.filter(isObject).map((c) => ({ name: String(c.name), games: Number(c.games) })),
    warnings: warnings.map(String)
  }
}

function Screen({ run, cancel, progress }: ToolScreenProps) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [saved, setSaved] = useState<Saved | null>(null)

  // Looks once when the screen opens. `run` changes on every render, so it is not a dependency.
  useEffect(() => {
    let alive = true
    void run('preview').then((result) => {
      if (!alive) return
      const value = readPreview(result)
      if (value) setPreview(value)
      else setPreviewFailed(true)
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = async (format: 'csv' | 'html') => {
    setBusy(true)
    setMessage(null)
    setSaved(null)
    try {
      const result = await run('save', { format })
      if (!result.ok) {
        if (result.reason === 'cancelled') setSaved({ kind: 'stopped' })
        else setMessage(result.reason === 'failed' ? 'The file could not be saved. Try another folder.' : problemText(result))
        return
      }
      const value = isObject(result.value) ? result.value : {}
      const warnings = Array.isArray(value.warnings) ? value.warnings.map(String) : []
      if (value.status === 'saved') setSaved({ kind: 'saved', games: Number(value.games), warnings })
      else if (value.status === 'nothing') setSaved({ kind: 'nothing', warnings })
      else if (value.status === 'cancelled') setSaved(null)
      else if (value.status === 'failed' && value.reason === 'on-card') {
        setMessage('Choose a folder on your computer. Saving to the card is not allowed here.')
      } else setMessage("That didn't work. Try again, and check the card is still in.")
    } finally {
      setBusy(false)
    }
  }

  const warnings = saved && 'warnings' in saved ? saved.warnings : preview?.warnings ?? []

  return (
    <section className="library-export">
      {busy ? (
        <p aria-live="polite">
          Reading the games…{progress ? ` ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}` : ''}{' '}
          <button type="button" className="link" onClick={cancel}>
            Stop
          </button>
        </p>
      ) : previewFailed ? (
        <p className="muted">The games could not be read. Check the card is still in.</p>
      ) : preview ? (
        <>
          <p>
            {preview.games === 0
              ? 'No games were found on the card.'
              : `${preview.games.toLocaleString()} games on ${preview.consoles.length} ${preview.consoles.length === 1 ? 'console' : 'consoles'}.`}
          </p>
          {preview.consoles.length > 0 && (
            <ul className="muted small" aria-label="Games per console">
              {preview.consoles.map((c, i) => (
                <li key={i}>
                  {c.name}: {c.games.toLocaleString()}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="muted">Reading the card…</p>
      )}

      {warnings.length > 0 && (
        <div className="callout problem" role="status">
          <p>Some things couldn't be read.</p>
          <ul className="small">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {!busy && preview && preview.games > 0 && (
        <p>
          <button type="button" className="outline" onClick={() => void save('csv')}>
            Save as spreadsheet (CSV)
          </button>{' '}
          <button type="button" className="outline" onClick={() => void save('html')}>
            Save as web page (HTML)
          </button>
        </p>
      )}

      {saved?.kind === 'saved' && (
        <p role="status">
          Saved {saved.games.toLocaleString()} games. The card was not changed.
        </p>
      )}
      {saved?.kind === 'nothing' && <p role="status">Nothing was saved.</p>}
      {saved?.kind === 'stopped' && <p role="status">Stopped. Nothing was saved.</p>}
      {message && <p role="alert">{message}</p>}
      <p className="muted small">The list is saved to a folder you choose on this computer. Nothing on the card changes.</p>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'library-export',
  title: 'Export your game list',
  summary: 'Save a list of every game on the card as a spreadsheet or a searchable web page.',
  group: 'Games',
  Screen
}
