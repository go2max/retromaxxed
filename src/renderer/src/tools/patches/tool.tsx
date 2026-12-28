import { useEffect, useMemo, useState } from 'react'
import { normaliseText } from '../../../../core/search'
import type { ToolScreen, ToolScreenProps } from '../index'
import './tool.css'

/* What the main process sends back. Names, sizes and card ids only: no computer paths reach the window. */
interface GameRow {
  id: string
  title: string
  file: string
  console: string
  bytes: number
}

interface Preview {
  id: string
  game: string
  gameSize: number
  patch: string
  format: string
  checkNote: string
  outputSize: number
  suggestedName: string
  extension: string
}

type Shown =
  | { kind: 'pick' }
  | { kind: 'checked'; game: GameRow; preview: Preview }
  | { kind: 'saved'; name: string }
  | { kind: 'problem'; text: string; game?: GameRow }

const FAILED = "That didn't work. Try again, and check the card is still in."
const BUSY = 'Something else is using the card. Wait for it to finish, then try again.'
/** Rows shown at once. The rest wait behind "Show more games", so a card with 10,000 games stays quick. */
const STEP = 200

function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function filterGames(games: GameRow[], text: string): GameRow[] {
  const words = normaliseText(text).split(' ').filter(Boolean)
  if (words.length === 0) return games
  return games.filter((g) => {
    const title = normaliseText(`${g.title} ${g.file}`)
    return words.every((w) => title.includes(w))
  })
}

function PatchScreen({ driveId, run }: ToolScreenProps) {
  const [games, setGames] = useState<GameRow[] | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [text, setText] = useState('')
  const [limit, setLimit] = useState(STEP)
  const [shown, setShown] = useState<Shown>({ kind: 'pick' })
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadProblem, setLoadProblem] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setGames(null)
    setLoadProblem(null)
    run('load', undefined)
      .then((result) => {
        if (!alive) return
        if (!result.ok) {
          setLoadProblem(result.reason === 'busy' ? BUSY : FAILED)
          setGames([])
          return
        }
        const value = (result.value ?? {}) as { games?: GameRow[]; notes?: string[] }
        setGames(Array.isArray(value.games) ? value.games : [])
        setNotes(Array.isArray(value.notes) ? value.notes : [])
      })
      .catch(() => {
        if (alive) {
          setLoadProblem(FAILED)
          setGames([])
        }
      })
    return () => {
      alive = false
    }
  }, [driveId, run])

  const matching = useMemo(() => filterGames(games ?? [], text), [games, text])
  const visible = matching.slice(0, limit)

  /** Runs one action. A cancelled dialog changes nothing on screen. Returns the value, or null when shown a problem. */
  async function act(action: string, args: unknown): Promise<Record<string, unknown> | null> {
    setBusy(true)
    try {
      const result = await run(action, args)
      if (!result.ok) {
        setShown({ kind: 'problem', text: result.reason === 'busy' ? BUSY : result.reason === 'cancelled' ? 'Stopped.' : FAILED })
        return null
      }
      const value = (result.value ?? {}) as Record<string, unknown>
      if ('cancelled' in value) return null
      if (typeof value.problem === 'string') {
        setShown({ kind: 'problem', text: value.problem })
        return null
      }
      return value
    } catch {
      setShown({ kind: 'problem', text: FAILED })
      return null
    } finally {
      setBusy(false)
    }
  }

  async function chooseGame(game: GameRow) {
    const value = await act('choose', { gameId: game.id })
    if (value && typeof value.id === 'string' && value.preview) {
      const preview = { ...(value.preview as Omit<Preview, 'id'>), id: value.id }
      setName(preview.suggestedName)
      setShown({ kind: 'checked', game, preview })
    }
  }

  async function save(game: GameRow, preview: Preview) {
    const value = await act('save', { id: preview.id, name })
    if (value && typeof value.saved === 'string') setShown({ kind: 'saved', name: value.saved })
    else if (!value && shown.kind !== 'problem') setShown({ kind: 'checked', game, preview })
  }

  if (shown.kind === 'checked') {
    const { game, preview: p } = shown
    return (
      <section className="section">
        <ul className="rows patch-facts">
          <li>
            <span className="muted">Game</span>
            <span>
              {game.title} <span className="muted small">({game.console}, {sizeText(p.gameSize)})</span>
            </span>
          </li>
          <li>
            <span className="muted">Patch</span>
            <span>
              {p.patch} <span className="muted small">({p.format})</span>
            </span>
          </li>
          <li>
            <span className="muted">New copy</span>
            <span>{sizeText(p.outputSize)}</span>
          </li>
        </ul>
        <p className={p.format === 'IPS' ? 'callout' : 'muted'}>{p.checkNote}</p>

        <div className="patch-name">
          <label htmlFor="patch-name">Name for the copy</label>
          <p className="inline-actions">
            <input
              id="patch-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
            />
            <span className="muted">{p.extension}</span>
          </p>
          <p className="muted small">The copy is saved in the same folder as the game. The original is not changed.</p>
        </div>

        <p className="callout patch-note">
          The menu shows the copy by its file name until its gamelist.xml is updated. This does not add an entry for it.
          Saves made for the original are not copied, so the copy may start without them.
        </p>
        <p className="inline-actions">
          <button type="button" className="primary" onClick={() => save(game, p)} disabled={busy}>
            Save patched copy
          </button>
          <button type="button" className="link" onClick={() => setShown({ kind: 'pick' })} disabled={busy}>
            Choose another game
          </button>
        </p>
        {busy && (
          <p className="muted small" role="status">
            Working. Wait for the window to close.
          </p>
        )}
      </section>
    )
  }

  if (shown.kind === 'saved') {
    return (
      <section className="section">
        <p className="callout" role="status">
          Saved as <strong>{shown.name}</strong> beside the game. The original game is unchanged. History has an Undo that removes the copy.
        </p>
        <p>
          <button type="button" className="outline" onClick={() => setShown({ kind: 'pick' })}>
            Patch another game
          </button>
        </p>
      </section>
    )
  }

  return (
    <section className="section">
      {shown.kind === 'problem' && (
        <p className="callout problem" role="alert">
          {shown.text}
        </p>
      )}
      <p>Choose a game on the card, then a patch file from this computer. The patched copy is saved as a new file next to the game.</p>
      {notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
      {loadProblem && (
        <p className="callout problem" role="alert">
          {loadProblem}
        </p>
      )}
      {games === null && <p className="muted">Reading the games on this card…</p>}
      {games !== null && (
        <>
          <input
            type="search"
            className="search"
            aria-label="Find a game"
            placeholder="Find a game"
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setLimit(STEP)
            }}
          />
          {games.length === 0 && !loadProblem && <p className="muted">No games found on this card.</p>}
          {games.length > 0 && matching.length === 0 && <p className="muted">No game matches.</p>}
          <ul className="rows">
            {visible.map((g) => (
              <li key={g.id} className="patch-game">
                <span className="row-name">{g.title}</span>
                <span className="muted small">
                  {g.console} · {sizeText(g.bytes)}
                </span>
                <button type="button" className="outline" onClick={() => chooseGame(g)} disabled={busy} aria-label={`Patch ${g.title}`}>
                  Choose
                </button>
              </li>
            ))}
          </ul>
          {matching.length > limit && (
            <p className="show-more">
              <button type="button" className="outline" onClick={() => setLimit(limit + STEP)}>
                Show more games
              </button>{' '}
              <span className="muted small">{(matching.length - limit).toLocaleString()} more</span>
            </p>
          )}
        </>
      )}
      <p className="muted small">IPS, BPS and UPS patches are read. Xdelta patches are not supported yet. Zipped games must be unpacked first.</p>
    </section>
  )
}

export const tool: ToolScreen = {
  id: 'patches',
  title: 'Apply a patch to a game',
  summary: 'Makes a new, patched copy of a game from a patch file. The original is never changed.',
  group: 'Games',
  Screen: PatchScreen
}
