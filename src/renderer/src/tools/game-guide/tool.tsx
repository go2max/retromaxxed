import { useEffect, useMemo, useState } from 'react'
import type { GuideView, ViewConsole, ViewGame } from '../../../../core/compatibility'
import { EMPTY_GUIDE_TEXT, NOT_TESTED, PROBABLY_THIS_GAME } from '../../../../core/compatibility-format'
import { normaliseText } from '../../../../core/search'
import type { ToolScreen, ToolScreenProps } from '../index'
import { AddResult, type GameChoice } from './AddResult'
import './tool.css'

/** Rows shown at once. The rest wait behind "Show more", so a card with 10,000 games stays quick. */
const STEP = 200

type Loaded = GuideView & { notes: string[] }

function filterConsoles(consoles: ViewConsole[], text: string): ViewConsole[] {
  const words = normaliseText(text).split(' ').filter(Boolean)
  if (words.length === 0) return consoles
  return consoles
    .map((console) => ({
      ...console,
      games: console.games.filter((game) => {
        const title = normaliseText(game.title)
        return words.every((w) => title.includes(w))
      })
    }))
    .filter((console) => console.games.length > 0)
}

function GameRow({ game, folder, consoleName, onAdd }: { game: ViewGame; folder: string; consoleName: string; onAdd: (c: GameChoice) => void }) {
  return (
    <li className="guide-game">
      <div className="guide-game-head">
        <span className="row-name">{game.title}</span>
        <button type="button" className="link" onClick={() => onAdd({ title: game.title, folder })} aria-label={`Add a result for ${game.title} (${consoleName})`}>
          Add a result
        </button>
      </div>
      {game.matched === 'none' && <p className="muted small">{NOT_TESTED}</p>}
      {game.results.map((r, i) => (
        <div key={i} className="guide-result">
          {r.match === 'similar' && <p className="muted small">{PROBABLY_THIS_GAME}</p>}
          <p>
            <strong>{r.ratingLabel}</strong>
            <span className="muted"> · {r.system} · tested {r.date} · {r.tester}</span>
          </p>
          <p className="muted small">
            {r.emulator} {r.core}
            {r.settings.length > 0 && <> · Settings that helped: {r.settings.join('; ')}</>}
            {' · '}
            {r.board}
            {' · Source: '}
            {r.source}
            {r.licence && <> ({r.licence})</>}
          </p>
          {r.otherSystem && <p className="warn-text small">Tested on another system: {r.system}.</p>}
          {r.note && <p className="muted small">{r.note}</p>}
        </div>
      ))}
    </li>
  )
}

function Guide({ view, onAdd }: { view: Loaded; onAdd: (c: GameChoice | null) => void }) {
  const [text, setText] = useState('')
  const [limit, setLimit] = useState(STEP)
  const consoles = useMemo(() => filterConsoles(view.consoles, text), [view.consoles, text])

  let left = limit
  const shown: { console: ViewConsole; games: ViewGame[] }[] = []
  let total = 0
  for (const console of consoles) {
    total += console.games.length
    if (left <= 0) continue
    const games = console.games.slice(0, left)
    left -= games.length
    shown.push({ console, games })
  }

  return (
    <>
      <p className="guide-count">
        {view.gameCount.toLocaleString()} {view.gameCount === 1 ? 'game' : 'games'} on this card.{' '}
        {view.withResults.toLocaleString()} {view.withResults === 1 ? 'has' : 'have'} a result in the guide.
      </p>
      {view.entryCount === 0 && <p className="guide-intro muted">{EMPTY_GUIDE_TEXT}</p>}
      {view.notes.map((note) => (
        <p key={note} className="muted small">
          {note}
        </p>
      ))}
      <div className="guide-top">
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
        <button type="button" className="outline" onClick={() => onAdd(null)}>
          Add a result
        </button>
      </div>
      {consoles.length === 0 && <p className="muted">{text ? 'No game matches.' : 'No games found on this card.'}</p>}
      {shown.map(({ console, games }) => (
        <section key={console.folder} className="guide-console" aria-label={console.name}>
          <h3>
            {console.name} <span className="muted small">
              {console.games.length.toLocaleString()} {console.games.length === 1 ? 'game' : 'games'}
            </span>
          </h3>
          <ul className="rows">
            {games.map((game, i) => (
              <GameRow key={`${console.folder}-${i}`} game={game} folder={console.folder} consoleName={console.name} onAdd={onAdd} />
            ))}
          </ul>
        </section>
      ))}
      {total > limit && (
        <p className="show-more">
          <button type="button" className="outline" onClick={() => setLimit(limit + STEP)}>
            Show more games
          </button>{' '}
          <span className="muted small">{(total - limit).toLocaleString()} more</span>
        </p>
      )}
    </>
  )
}

function GameGuide({ driveId, run }: ToolScreenProps) {
  const [view, setView] = useState<Loaded | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState<{ choice: GameChoice | null } | null>(null)

  useEffect(() => {
    let alive = true
    setView(null)
    setProblem(null)
    void run('load').then((result) => {
      if (!alive) return
      if (result.ok) setView(result.value as Loaded)
      else setProblem(result.reason === 'card-gone' ? 'The card was taken out. Put it back in and try again.' : "The games couldn't be read. Try again, and check the card is still in.")
    })
    return () => {
      alive = false
    }
    // Reload only when the card changes: `run` is new on every render.
  }, [driveId])

  if (adding) return <AddResult game={adding.choice} onClose={() => setAdding(null)} />
  if (problem) return <p className="muted">{problem}</p>
  if (!view) return <p className="muted">Reading the games on this card…</p>
  return <Guide view={view} onAdd={(choice) => setAdding({ choice })} />
}

export const tool: ToolScreen = {
  id: 'game-guide',
  title: 'How well do my games run?',
  summary: 'See how well each game ran on other RK3326 handhelds, and which settings helped.',
  group: 'Games',
  Screen: GameGuide
}
