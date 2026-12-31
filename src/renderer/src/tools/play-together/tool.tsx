import { useState } from 'react'
import type { Answer, Check } from '../../../../core/play-together'
import { parseReportedGames, type ReportedGame } from '../../../../core/play-together-games'
import { ROUTES, type Route } from '../../../../core/play-together-steps'
import gamesJson from '../../../../../data/play-together.json'
import type { ToolScreen, ToolScreenProps } from '../index'
import './play-together.css'

interface CardChoice {
  id: string
  label: string
}
interface GameChoice {
  system: string
  file: string
}
interface GameList {
  status: 'ok' | 'none' | 'failed'
  message: string
  games: GameChoice[]
  truncated: boolean
}
interface Readiness {
  status: 'ok' | 'refused'
  message?: string
  checks: Check[]
  summary: { ready: boolean; line: string }
}

/** The choice in the second-side list for a handheld reached over Wi-Fi. Not a card id, so it never collides with one. */
const HANDHELD = '__handheld__'

const ANSWER_WORD: Record<Answer, string> = { yes: 'Yes', no: 'No', 'cant-tell': "Can't tell" }
/** The reported games are read once, from the bundled list. An empty list is the honest start. */
const REPORTED = parseReportedGames(gamesJson)

/** A game is one value in the list: its system and its file name, joined by a character no file name can hold. */
function gameKey(game: GameChoice): string {
  return `${game.system}\u0000${game.file}`
}

function fromKey(key: string): GameChoice {
  const [system = '', file = ''] = key.split('\u0000')
  return { system, file }
}

function CheckLine({ check }: { check: Check }) {
  return (
    <li className="party-check">
      <p>
        <strong>{check.question}</strong> <span className={`party-answer party-${check.answer}`}>{ANSWER_WORD[check.answer]}</span>
      </p>
      <p>{check.found}</p>
      {check.todo && <p className="muted small">{check.todo}</p>}
    </li>
  )
}

function RouteBlock({ route }: { route: Route }) {
  return (
    <section className="party-route" aria-label={route.title}>
      <h3>{route.title}</h3>
      <p className="muted small">Steps from: {route.source}.</p>
      <div className="party-sides">
        <div>
          <h4>Host</h4>
          <ol>
            {route.host.map((step) => (
              <li key={step.text}>{step.text}</li>
            ))}
          </ol>
        </div>
        <div>
          <h4>Guest</h4>
          <ol>
            {route.guest.map((step) => (
              <li key={step.text}>{step.text}</li>
            ))}
          </ol>
        </div>
      </div>
      <p className="muted small">{route.note}</p>
    </section>
  )
}

function ReportedBlock({ games, leftOut }: { games: ReportedGame[]; leftOut: number }) {
  return (
    <section className="party-block" aria-label="Games reported as working">
      <h3>Games reported as working</h3>
      {games.length === 0 ? (
        <p className="muted">No games have been reported yet. A game is listed only when a report names the devices used.</p>
      ) : (
        <ul className="party-games">
          {games.map((game) => (
            <li key={`${game.system}-${game.title}`}>
              <p>
                <strong>{game.title}</strong> · {game.system} · {game.players} players
              </p>
              <p className="small">{game.notes}</p>
              <p className="muted small">Devices: {game.devices}</p>
              <ul className="party-sources">
                {game.sources.map((s) => (
                  <li key={s.url} className="small">
                    {s.title}: {s.url}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {leftOut > 0 && <p className="muted small">{leftOut} report(s) were left out because they were incomplete.</p>}
    </section>
  )
}


function PartyScreen({ run }: ToolScreenProps) {
  const [cards, setCards] = useState<CardChoice[] | null>(null)
  const [other, setOther] = useState('')
  const [address, setAddress] = useState('')
  const [lastWasHandheld, setLastWasHandheld] = useState(false)
  const [list, setList] = useState<GameList | null>(null)
  const [game, setGame] = useState('')
  const [result, setResult] = useState<Readiness | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function call(action: string, args?: unknown) {
    setBusy(true)
    setMessage(null)
    const r = await run(action, args)
    setBusy(false)
    return r
  }

  async function loadCards() {
    const r = await call('cards')
    if (!r.ok) return setMessage("Couldn't list the other cards. Nothing was changed.")
    setCards(r.value as CardChoice[])
  }

  async function loadGames() {
    const r = await call('games')
    if (!r.ok) return setMessage("Couldn't read the games on this card. Nothing was changed.")
    const value = r.value as GameList
    setList(value)
    setGame('')
    if (value.status === 'failed') setMessage(value.message)
  }

  async function check() {
    const chosen = fromKey(game)
    const handheld = other === HANDHELD
    setLastWasHandheld(handheld)
    const source = handheld ? { source: 'handheld', address: address.trim() } : { source: 'card', otherId: other }
    const r = await call('readiness', { ...source, system: chosen.system, file: chosen.file })
    if (!r.ok) return setMessage('The check did not finish. Nothing was changed.')
    const value = r.value as Readiness
    if (value.status === 'refused') return setMessage(value.message ?? 'Pick a card and a game first.')
    setResult(value)
  }

  return (
    <div className="party-tool">
      <section className="party-block">
        <p className="muted">
          Check that two handhelds can play one game together. The check only reads. It copies nothing and changes nothing on either
          card.
        </p>
      </section>

      <section className="party-block" aria-label="Pick the second side">
        <h3>1. Choose the second side</h3>
        <p className="muted small">This card is the first side. The second side is another card, or a handheld over Wi-Fi.</p>
        {cards === null ? (
          <button type="button" className="outline" disabled={busy} onClick={() => void loadCards()}>
            Look for the other card
          </button>
        ) : (
          <>
            <label htmlFor="party-other">Second side</label>
            <select id="party-other" value={other} onChange={(e) => setOther(e.target.value)}>
              <option value="">Choose one</option>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
              <option value={HANDHELD}>A handheld, over Wi-Fi</option>
            </select>
            {cards.length === 0 && <p className="muted small">No other card is in the computer. Put a second card in a reader, or choose a handheld.</p>}
            {other === HANDHELD && (
              <>
                <label htmlFor="party-address">Handheld address (optional)</label>
                <input id="party-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="For example 192.168.1.20" />
                <p className="muted small">Leave it empty to use the address the handheld wrote on this card. The handheld must be paired with this computer first.</p>
              </>
            )}
          </>
        )}
      </section>

      <section className="party-block" aria-label="Choose the game">
        <h3>2. Choose the game</h3>
        <p className="muted small">The same game file must be on both cards. The list comes from this card.</p>
        <button type="button" className="outline" disabled={busy} onClick={() => void loadGames()}>
          Look for games on this card
        </button>
        {list?.status === 'none' && <p className="muted">No games were found on this card.</p>}
        {list && list.games.length > 0 && (
          <>
            <label htmlFor="party-game">Game</label>
            <select id="party-game" value={game} onChange={(e) => setGame(e.target.value)}>
              <option value="">Choose a game</option>
              {list.games.map((g) => (
                <option key={gameKey(g)} value={gameKey(g)}>
                  {g.system} · {g.file}
                </option>
              ))}
            </select>
            {list.truncated && <p className="muted small">Only the first 10,000 games are listed.</p>}
          </>
        )}
      </section>

      <section className="party-block" aria-label="Check">
        <h3>3. Check</h3>
        <button type="button" disabled={busy || other === '' || game === ''} onClick={() => void check()}>
          Check the two cards
        </button>
        {message && (
          <p role="status" className="callout">
            {message}
          </p>
        )}
        {message && lastWasHandheld && (
          <button type="button" className="outline" disabled={busy} onClick={() => void check()}>
            Try again
          </button>
        )}
        {result && result.status === 'ok' && (
          <div className="party-result">
            <p role="status" className={result.summary.ready ? 'party-ready' : 'party-not-ready'}>
              {result.summary.line}
            </p>
            <ul className="party-checks">
              {result.checks.map((c) => (
                <CheckLine key={c.id} check={c} />
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="party-block" aria-label="Steps">
        <h3>4. Steps</h3>
        <p className="muted small">Neither route has been tried on two handhelds yet.</p>
        {ROUTES.map((route) => (
          <RouteBlock key={route.id} route={route} />
        ))}
      </section>

      <ReportedBlock games={REPORTED.games} leftOut={REPORTED.leftOut} />
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'play-together',
  title: 'Play together',
  summary: 'Checks that two handhelds can play one game together, and shows the steps for a hotspot or a router.',
  group: 'Handheld',
  Screen: PartyScreen
}
