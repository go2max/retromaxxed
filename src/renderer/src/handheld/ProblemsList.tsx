import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import type { GameFix } from '../../../core/handheld-types'
import { searchGames } from '../../../core/search'
import type { Game } from '../../../core/types'
import type { ProblemRow } from '../../../preload/handheld-api'
import { daySeconds, FIX_SHORT, KIND_WORDS, plural } from './text'
import { RecipePanel } from './RecipePanel'
import type { FixResult, ProblemsState } from './useProblems'
import './handheld.css'
import { HelpWord } from '../help/HelpWord'
import { TestThisGame } from '../game-test/TestThisGame'

interface ConsoleGroup {
  folder: string
  name: string
  games: ProblemRow[]
  /** One row for the console when its BIOS file is missing, however many games need it. */
  biosGames: ProblemRow[]
}

function groupProblems(problems: ProblemRow[], text: string): ConsoleGroup[] {
  const needle = text.trim().toLowerCase()
  const shown = needle === '' ? problems : problems.filter((p) => p.title.toLowerCase().includes(needle) || p.consoleName.toLowerCase().includes(needle))
  const byFolder = new Map<string, ConsoleGroup>()
  for (const problem of shown) {
    let group = byFolder.get(problem.consoleFolder)
    if (!group) {
      group = { folder: problem.consoleFolder, name: problem.consoleName, games: [], biosGames: [] }
      byFolder.set(problem.consoleFolder, group)
    }
    const onlyBios = problem.kinds.length === 1 && problem.kinds[0] === 'missing-bios'
    if (onlyBios) group.biosGames.push(problem)
    else group.games.push(problem)
  }
  return [...byFolder.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The one reason shown for a game. Everything else the checker found sits behind "Details". */
function reasonOf(problem: ProblemRow): string {
  if (problem.kinds.includes('did-not-start') && problem.quickExits > 0) {
    const times = problem.quickExits === 1 ? 'once' : `${problem.quickExits} times`
    const last = problem.lastQuickExit === null ? '' : `, last on ${daySeconds(problem.lastQuickExit)}`
    return `Dropped back to the menu ${times}${last}.`
  }
  return `${KIND_WORDS[problem.kinds[0]!]}.`
}

/** The fix's short button label, or its full label if the kind is unknown. */
function shortLabel(fix: GameFix): string {
  return FIX_SHORT[fix.kind as keyof typeof FIX_SHORT] ?? fix.label
}

function Confirm({ fix, onYes, onNo }: { fix: GameFix; onYes: () => void; onNo: () => void }) {
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onNo()
    }
  }
  return (
    <div className="confirm problem-confirm" role="group" aria-label={`Confirm: ${shortLabel(fix)}`} onKeyDown={onKey}>
      <p>{fix.label}. Only this game's files change, and Undo puts them back.</p>
      <div className="inline-actions">
        <button type="button" className="outline" autoFocus onClick={onNo}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={onYes}>
          Make this change
        </button>
      </div>
    </div>
  )
}

function ResultLine({ result, onUndo }: { result: FixResult; onUndo: () => void }) {
  switch (result.state) {
    case 'done':
      return (
        <p className="result problem-result" role="status">
          Done.{' '}
          {result.undoId && (
            <button type="button" className="link" onClick={onUndo}>
              Undo
            </button>
          )}
          {result.message && <span className="block warn-text">{result.message}</span>}
        </p>
      )
    case 'putting-back':
      return (
        <p className="result problem-result" role="status">
          Putting it back…
        </p>
      )
    case 'put-back':
      return (
        <p className="result problem-result" role="status">
          Put back.
        </p>
      )
    case 'failed':
      return (
        <p className="result warn-text problem-result" role="status">
          {result.message}
        </p>
      )
  }
}

function GameRow({ driveId, problem, game, view }: { driveId: string; problem: ProblemRow; game: Game | undefined; view: ProblemsState }) {
  const [breaksLater, setBreaksLater] = useState(false)
  const result = view.results[problem.gameId]
  const asking = (fix: GameFix) => view.asking === `${problem.gameId}\n${fix.id}`
  const busy = view.fixing !== null || view.checking
  return (
    <li className="problem-row">
      <div className="problem-text">
        <span className="row-name">{problem.title}</span>
        <p className="muted small">{problem.sure ? 'Certainly broken' : 'Looks odd. Not certain.'}</p>
        <p className="small">{reasonOf(problem)}</p>
        {problem.advice[0] && <p className="muted small">{problem.advice[0]}</p>}
        {game && <TestThisGame driveId={driveId} game={game} />}
        {problem.details.length > 0 && (
          <details className="problem-details">
            <summary>Details</summary>
            <ul>
              {problem.details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {problem.fixes.length > 0 && (
        <div className="problem-actions" role="group" aria-label={`Fixes for ${problem.title}`}>
          {problem.fixes.map((fix) =>
            asking(fix) ? null : (
              <button key={fix.id} type="button" className="outline" disabled={busy} onClick={() => view.ask(problem.gameId, fix.id)}>
                {shortLabel(fix)}
              </button>
            )
          )}
        </div>
      )}
      <div className="inline-actions breaks-later">
        <button type="button" className="link" aria-expanded={breaksLater} onClick={() => setBreaksLater(!breaksLater)}>
          It starts, but breaks later
        </button>
      </div>
      {breaksLater && <RecipePanel driveId={driveId} gameId={problem.gameId} title={problem.title} consoleName={problem.consoleName} />}
      {problem.fixes.map((fix) =>
        asking(fix) ? (
          <Confirm key={fix.id} fix={fix} onYes={() => view.apply(problem, fix)} onNo={view.cancelAsk} />
        ) : null
      )}
      {result && <ResultLine result={result} onUndo={() => view.putBack(problem.gameId)} />}
    </li>
  )
}

export function ProblemsList({ driveId, games, view, text }: { driveId: string; games: Game[]; view: ProblemsState; text: string }) {
  const { ensureChecked } = view
  const [findText, setFindText] = useState('')
  const [picked, setPicked] = useState<Game | null>(null)
  /** Any game on the card, found with the same search as the Games tab. Only the first few are listed. */
  const found = useMemo(() => {
    if (findText.trim() === '') return [] as Game[]
    return searchGames(games, { text: findText, consoles: [] }).sections.flatMap((section) => section.games).slice(0, 20)
  }, [games, findText])
  useEffect(() => {
    ensureChecked()
  }, [ensureChecked])

  const gameById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games])
  const report = view.report
  const groups = useMemo(() => (report ? groupProblems(report.problems, text) : []), [report, text])
  const total = report?.problems.length ?? 0

  return (
    <section className="problems" aria-label="Games that may not start">
      <p className="muted">Finds games that may not start, and why. Nothing is changed until you choose a fix.</p>
      {report && !report.recording && (
        <p className="callout">Turn on recording in the Handheld tab to catch games that drop back to the menu.</p>
      )}

      <section className="find-game" aria-label="A game starts, but breaks later">
        <h3>A game starts, but breaks later</h3>
        <p className="muted small">Pick any game on the card, even one the check did not flag.</p>
        <label className="recipe-label" htmlFor="find-game-text">
          Find a game
        </label>
        <input id="find-game-text" type="text" value={findText} onChange={(e) => setFindText(e.target.value)} placeholder="Type part of the name" />
        {found.length > 0 && (
          <ul className="find-game-list">
            {found.map((game) => (
              <li key={game.id}>
                <button type="button" className="link" aria-pressed={picked?.id === game.id} onClick={() => setPicked(game)}>
                  {game.title}
                </button>{' '}
                <span className="muted small">{game.consoleName}</span>
              </li>
            ))}
          </ul>
        )}
        {picked && (
          <>
            <RecipePanel key={picked.id} driveId={driveId} gameId={picked.id} title={picked.title} consoleName={picked.consoleName} />
            <button type="button" className="link" onClick={() => setPicked(null)}>
              Close
            </button>
          </>
        )}
      </section>

      <div className="problems-top">
        <label className="check-line">
          <input type="checkbox" checked={view.deep} disabled={view.checking} onChange={(event) => view.setDeep(event.target.checked)} />
          <span>Check every archive fully (slower)</span>
        </label>
        {view.checking ? (
          <button type="button" className="outline" onClick={view.cancel}>
            Cancel check
          </button>
        ) : (
          <button type="button" className="outline" onClick={view.check} disabled={view.fixing !== null}>
            {report ? 'Check again' : 'Check now'}
          </button>
        )}
      </div>

      {view.checking && (
        <div className="backup-progress" role="status">
          {view.progress ? (
            <progress max={view.progress.total || 1} value={view.progress.done} aria-label="Checking games" />
          ) : (
            <progress aria-label="Checking games" />
          )}
          <p className="muted small">
            {view.progress ? `Checked ${view.progress.done.toLocaleString()} of ${view.progress.total.toLocaleString()} games…` : 'Starting…'}
          </p>
        </div>
      )}

      {view.message && (
        <p className="callout problem" role="status">
          {view.message}
        </p>
      )}

      {report && (
        <>
          {report.notes.map((note) => (
            <p className="muted note" key={note}>
              {note}
            </p>
          ))}
          {view.stopped && <p className="muted">The check was stopped. The list shows the games checked so far.</p>}
          {!view.checking && total === 0 && <p>No problems found in {plural(report.checked, 'game')}.</p>}
          {!view.checking && total > 0 && (
            <p className="muted">
              {plural(total, 'game')} may not start. {plural(report.checked, 'game')} checked.
            </p>
          )}
          {groups.map((group) => {
            const count = group.games.length + group.biosGames.length
            return (
              <section className="console-problems" key={group.folder || group.name} aria-label={group.name}>
                <h3>
                  {group.name} <span className="muted">· {plural(count, 'game')}</span>
                </h3>
                <ul className="problem-list">
                  {group.biosGames.length > 0 && (
                    <li className="problem-row">
                      <div className="problem-text">
                        <span className="row-name">Missing BIOS file</span>
                        <p className="small">A <HelpWord id="bios">BIOS file</HelpWord> this console needs is missing.</p>
                        <p className="muted small">{group.biosGames[0]?.advice[0] ?? 'Copy the BIOS file to the console\'s bios folder, then check again.'}</p>
                        <p className="muted small">{plural(group.biosGames.length, 'game')} need it.</p>
                      </div>
                    </li>
                  )}
                  {group.games.map((problem) => (
                    <GameRow key={problem.gameId} driveId={driveId} problem={problem} game={gameById.get(problem.gameId)} view={view} />
                  ))}
                </ul>
              </section>
            )
          })}
        </>
      )}
    </section>
  )
}
