import { useState } from 'react'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/*
 * "Let games rest": two parts. "On the card" sets games aside on this computer (copied, checked, then set aside).
 * "Resting on this computer" brings them back. The window sends list numbers only; the main process keeps paths.
 */

interface CardGame {
  id: number
  console: string
  name: string
  bytes: number
}

interface ScanView {
  planId: string
  games: CardGame[]
  totalBytes: number
  suggestions: number[]
  suggestionWhy: string
  notes: string[]
}

interface RestingRow {
  id: number
  console: string
  name: string
  bytes: number
  restedAt: string
  onCard: boolean
}

interface RestingView {
  planId: string
  rows: RestingRow[]
  damaged: number
  totalBytes: number
}

interface Outcome {
  status: string
  message?: string
  reason?: string
}

/** Sizes a person reads: KB under 1 MB, MB under 1 GB, GB after that. */
const size = (bytes: number) =>
  bytes < 1e6 ? `${Math.max(1, Math.ceil(bytes / 1e3))} KB` : bytes < 1e9 ? `${Math.ceil(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`

function Screen({ run, progress }: ToolScreenProps) {
  const [scan, setScan] = useState<ScanView | null>(null)
  const [ticked, setTicked] = useState<number[]>([])
  const [resting, setResting] = useState<RestingView | null>(null)
  const [restTicked, setRestTicked] = useState<number[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const call = async (action: string, args?: unknown): Promise<Outcome | null> => {
    setBusy(true)
    setMessage(null)
    const result = await run(action, args)
    setBusy(false)
    if (!result.ok) {
      setMessage(result.reason === 'busy' ? 'Something else is using the card. Wait for it to finish, then try again.' : 'Nothing was done. Try again.')
      return null
    }
    return result.value as Outcome
  }

  const lookAtCard = async () => {
    const value = (await call('scan')) as unknown as ScanView & Outcome
    if (!value) return
    if (value.status !== 'ok') return setMessage(value.reason ?? 'The games could not be listed.')
    setScan(value)
    setTicked([])
  }

  const rest = async () => {
    if (!scan || ticked.length === 0) return
    const value = await call('rest', { planId: scan.planId, ids: ticked })
    if (!value) return
    setMessage(value.message ?? value.reason ?? null)
    if (value.status === 'done') {
      setScan(null)
      setTicked([])
    }
  }

  const lookAtResting = async () => {
    const value = (await call('resting')) as unknown as RestingView & Outcome
    if (!value) return
    if (value.status !== 'ok') return setMessage(value.reason ?? 'Nothing was looked at.')
    setResting(value)
    setRestTicked([])
  }

  const back = async () => {
    if (!resting || restTicked.length === 0) return
    const value = await call('back', { planId: resting.planId, ids: restTicked })
    if (!value) return
    setMessage(value.message ?? value.reason ?? null)
    if (value.status === 'done') setResting(null)
  }

  const toggle = (list: number[], id: number, set: (v: number[]) => void) =>
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

  return (
    <div className="rest">
      <section className="rest-part" aria-labelledby="rest-card-title">
        <h3 id="rest-card-title">On the card</h3>
        <p className="muted">
          Pick games you do not play now. Each is copied to a folder on this computer and checked. Only then is it set
          aside on the card. Saves and pictures stay where they are.
        </p>
        <button type="button" className="outline" onClick={() => void lookAtCard()} disabled={busy || progress !== null}>
          Look at the games on the card
        </button>
        {scan && (
          <div className="rest-list">
            <p className="muted small">
              {scan.games.length} {scan.games.length === 1 ? 'game' : 'games'}, {size(scan.totalBytes)} in all.
            </p>
            {scan.suggestions.length > 0 ? (
              <p>
                <button type="button" className="link" onClick={() => setTicked(scan.suggestions)}>
                  Tick the {scan.suggestions.length} not played for a year
                </button>{' '}
                <span className="muted small">These are only suggestions, from play dates this app trusts. Check each one.</span>
              </p>
            ) : (
              scan.suggestionWhy && <p className="muted small">{scan.suggestionWhy}</p>
            )}
            <ul className="rest-games" aria-label="Games on the card">
              {scan.games.map((g) => (
                <li key={g.id}>
                  <label>
                    <input type="checkbox" checked={ticked.includes(g.id)} onChange={() => toggle(ticked, g.id, setTicked)} />{' '}
                    <span>{g.name}</span>
                  </label>
                  <span className="muted small">
                    {g.console}, {size(g.bytes)}
                  </span>
                </li>
              ))}
            </ul>
            {scan.notes.map((n) => (
              <p key={n} className="muted small">
                {n}
              </p>
            ))}
            <p className="muted small">
              {ticked.length} ticked. The files are set aside on the card, so no space is freed yet. To free the space, move the card's .rk3326-studio folder to your computer. After that, History can't put them back.
            </p>
            <button type="button" className="primary" onClick={() => void rest()} disabled={busy || ticked.length === 0}>
              {ticked.length === 0 ? 'Let games rest' : `Let ${ticked.length === 1 ? 'this game' : `${ticked.length} games`} rest`}
            </button>
          </div>
        )}
      </section>

      <section className="rest-part" aria-labelledby="rest-pc-title">
        <h3 id="rest-pc-title">Resting on this computer</h3>
        <p className="muted">Look in the folder the games rest in. Bring a game back to the card with its entry in the game list.</p>
        <button type="button" className="outline" onClick={() => void lookAtResting()} disabled={busy || progress !== null}>
          Look at the resting games
        </button>
        {resting && (
          <div className="rest-list">
            <p className="muted small">
              {resting.rows.length} resting, {size(resting.totalBytes)} in all.
              {resting.damaged > 0 && ` ${resting.damaged} ${resting.damaged === 1 ? 'record' : 'records'} could not be read, so ${resting.damaged === 1 ? 'it is' : 'they are'} not shown.`}
            </p>
            <ul className="rest-games" aria-label="Resting games">
              {resting.rows.map((r) => (
                <li key={r.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={restTicked.includes(r.id)}
                      disabled={r.onCard}
                      onChange={() => toggle(restTicked, r.id, setRestTicked)}
                    />{' '}
                    <span>{r.name}</span>
                  </label>
                  <span className="muted small">
                    {r.console}, {size(r.bytes)}
                    {r.onCard ? ', already on the card' : ''}
                  </span>
                </li>
              ))}
            </ul>
            <button type="button" className="primary" onClick={() => void back()} disabled={busy || restTicked.length === 0}>
              {restTicked.length === 0 ? 'Bring games back' : `Bring ${restTicked.length === 1 ? 'this game' : `${restTicked.length} games`} back`}
            </button>
          </div>
        )}
      </section>

      {progress && <p className="muted small">Working… {size(progress.done)} of {size(progress.total)}</p>}
      {message && (
        <p role="status" className="rest-message">
          {message}
        </p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'rest-games',
  title: 'Let games rest',
  summary: 'Set games you do not play aside on this computer, and bring them back when you want them.',
  group: 'Games',
  Screen
}
