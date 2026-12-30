import { useEffect, useState } from 'react'
import type { Badge, GameStats, PlayReport } from '../../../preload/handheld-api'
import { daySeconds, durationWords, plural } from './text'
import { mostStarted, recentlyStarted, unreadableSentences, whyNoCounts, type MenuRow, type MenuStats } from '../../../core/menu-counts'
import type { PlayState } from './usePlay'
import type { HandedGame } from '../tools'
import './handheld.css'

const GAMES_SHOWN = 50

/** Earned badges say so in words, and show the day. Unearned ones say how to earn them and how far along the person is. */
function BadgeItem({ badge }: { badge: Badge }) {
  return (
    <li className={badge.earned ? 'badge earned' : 'badge'}>
      <span className="row-name">{badge.title}</span>{' '}
      {badge.earned ? (
        <span className="small">Earned {daySeconds(badge.earnedAt)}</span>
      ) : (
        <span className="muted small">
          Not yet. {badge.how} {badge.progress.now} of {badge.progress.goal}.
        </span>
      )}
    </li>
  )
}

function BadgeList({ badges, label }: { badges: Badge[]; label: string }) {
  const ordered = [...badges].sort((a, b) => Number(b.earned) - Number(a.earned))
  if (ordered.length === 0) return null
  return (
    <ul className="badges" aria-label={label}>
      {ordered.map((badge) => (
        <BadgeItem key={badge.id} badge={badge} />
      ))}
    </ul>
  )
}

function GameLine({ entry }: { entry: { stats: GameStats; badges: Badge[] } }) {
  const { stats } = entry
  return (
    <li className="play-game">
      <h3>
        {stats.title} <span className="muted small">{stats.console}</span>
      </h3>
      <p className="muted small">
        {durationWords(stats.seconds)} in {plural(stats.sessions, 'session')}. Longest: {durationWords(stats.longest)}.
      </p>
      <BadgeList badges={entry.badges} label={`Badges for ${stats.title}`} />
    </li>
  )
}

function Results({ report, suggestion, noSuggestion, suggesting, anotherOne }: {
  report: PlayReport
  suggestion: PlayState['suggestion']
  noSuggestion: boolean
  suggesting: boolean
  anotherOne: () => void
}) {
  const [showAll, setShowAll] = useState(false)
  const games = showAll ? report.games : report.games.slice(0, GAMES_SHOWN)
  return (
    <>
      <section className="section" aria-labelledby="play-total">
        <h2 id="play-total">Total time</h2>
        <p className="figure-large">{durationWords(report.totalSeconds)}</p>
      </section>

      {report.boards.map((board) => (
        <section className="section" key={board.id} aria-label={board.title}>
          <h2>{board.title}</h2>
          {board.rows.length === 0 ? (
            <p className="muted">Nothing yet.</p>
          ) : (
            <ol className="rows board">
              {board.rows.map((row) => (
                <li key={`${row.game}`}>
                  <span className="row-name">{row.title}</span>{' '}
                  <span className="muted small">{row.console}</span>
                  <span className="figure">{row.value}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}

      <section className="section" aria-labelledby="play-next">
        <h2 id="play-next">What next?</h2>
        {suggestion ? (
          <p>
            <span className="row-name">{suggestion.title}</span> <span className="muted small">{suggestion.console}</span>
          </p>
        ) : (
          <p className="muted">{noSuggestion ? 'Nothing to suggest yet.' : 'Looking…'}</p>
        )}
        <div className="inline-actions">
          <button type="button" className="outline" disabled={suggesting} onClick={anotherOne}>
            Another one
          </button>
        </div>
      </section>

      <section className="section" aria-labelledby="play-badges">
        <h2 id="play-badges">Badges for this card</h2>
        <BadgeList badges={report.badges} label="Badges for this card" />
      </section>

      <section className="section" aria-labelledby="play-games">
        <h2 id="play-games">Games</h2>
        {report.games.length === 0 ? (
          <p className="muted">No games played yet.</p>
        ) : (
          <>
            <ul className="play-games">
              {games.map((entry) => (
                <GameLine key={entry.stats.game} entry={entry} />
              ))}
            </ul>
            {!showAll && report.games.length > GAMES_SHOWN && (
              <p>
                <button type="button" className="link" onClick={() => setShowAll(true)}>
                  Show all {report.games.length.toLocaleString()} games
                </button>
              </p>
            )}
          </>
        )}
      </section>
    </>
  )
}

const COUNTS_NOTE = "Counted by the handheld's menu: how often a game was started, not how long."

function CountList({ rows, label, value }: { rows: MenuRow[]; label: string; value: (row: MenuRow) => string }) {
  return (
    <section className="section" aria-label={label}>
      <h3>{label}</h3>
      {rows.length === 0 ? (
        <p className="muted">Nothing yet.</p>
      ) : (
        <ol className="rows board">
          {rows.map((row, i) => (
            <li key={`${row.card}-${row.folder}-${row.fileName}-${i}`}>
              <span className="row-name">{row.title}</span> <span className="muted small">{row.console}</span>
              <span className="figure">{value(row)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

/** The menu's own counts. Its own block, never added to the play times above. */
function MenuCounts({ menu, status, saveMenu }: { menu: MenuStats | null; status: PlayState['menuStatus']; saveMenu: PlayState['saveMenu'] }) {
  const [consoleFolder, setConsoleFolder] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  if (status === 'loading') return <section className="section"><p className="muted">Reading the menu's counts…</p></section>
  if (status === 'error' || menu === null) {
    return <section className="section"><p className="callout">Couldn't read the menu's counts from this card. Nothing was changed.</p></section>
  }

  const filter = consoleFolder || null
  const consoles = [...new Map(menu.rows.map((r) => [r.folder, r.console] as const)).entries()]
    .map(([folder, name]) => ({ folder, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const most = mostStarted(menu, filter)
  const recent = recentlyStarted(menu, filter)
  const reasons = whyNoCounts(menu)
  const warnings = [...unreadableSentences(menu), ...ignoredSentences(menu)]

  return (
    <section className="section" aria-labelledby="menu-counts">
      <h2 id="menu-counts">Started on the menu</h2>
      <p className="muted small">{COUNTS_NOTE} These are kept apart from the play times below, and are never added to them.</p>
      {menu.twoCards && <p className="muted small">Games on both games cards are included.</p>}
      {warnings.length > 0 && (
        <div className="callout problem" role="status">
          <ul className="small">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {reasons.length > 0 ? (
        <p>{reasons[0]}</p>
      ) : (
        <>
          <div className="section">
            <label>
              Console{' '}
              <select value={consoleFolder} onChange={(e) => setConsoleFolder(e.target.value)}>
                <option value="">All consoles</option>
                {consoles.map((c) => (
                  <option key={c.folder} value={c.folder}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <CountList rows={most} label="Most started" value={(r) => `${r.starts.toLocaleString()} ${r.starts === 1 ? 'time' : 'times'}`} />
          <CountList rows={recent} label="Recently started" value={(r) => daySeconds(r.lastStarted)} />
          <div className="inline-actions">
            <button
              type="button"
              className="outline"
              disabled={saving}
              onClick={async () => {
                setSaving(true)
                setNote(null)
                try {
                  setNote(await saveMenu())
                } finally {
                  setSaving(false)
                }
              }}
            >
              Save the counts as a spreadsheet (CSV)
            </button>
          </div>
          {note && <p role="status" className="small">{note}</p>}
        </>
      )}
    </section>
  )
}

function ignoredSentences(menu: MenuStats): string[] {
  const i = menu.ignored
  const out: string[] = []
  if (i.futureDates > 0) out.push(`${plural(i.futureDates, 'start date')} in the future ${i.futureDates === 1 ? 'was' : 'were'} left out.`)
  if (i.wrongDates > 0) out.push(`${plural(i.wrongDates, 'start date')} that didn't look right ${i.wrongDates === 1 ? 'was' : 'were'} left out.`)
  if (i.damagedCounts > 0) out.push(`${plural(i.damagedCounts, 'damaged count')} ${i.damagedCounts === 1 ? 'was' : 'were'} left out.`)
  if (i.duplicates > 0) out.push(`${plural(i.duplicates, 'repeated entry', 'repeated entries')} ${i.duplicates === 1 ? 'was' : 'were'} counted once.`)
  return out
}

export interface PlayActions {
  /** Opens the existing set-aside preview for this game. Nothing is moved here. */
  onSetAside: (game: string) => void
  /** Opens Collections with this game picked. Nothing is saved or moved here. */
  onMove: (game: HandedGame) => void
}

export function PlayTab({ view, onGoTo, onSetAside, onMove }: { view: PlayState; onGoTo: () => void } & PlayActions) {
  const { ensureLoaded } = view
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])
  return (
    <>
      <MenuCounts menu={view.menu} status={view.menuStatus} saveMenu={view.saveMenu} />
      <PlayRecorded view={view} onGoTo={onGoTo} onSetAside={onSetAside} onMove={onMove} />
    </>
  )
}

/**
 * One quiet line for a game played for the first time: keep it, set it aside, move it, or close. Each answer is
 * kept on this computer, so the same game never comes twice. Setting aside and moving open the existing previews.
 */
function NewGameLine({ view, onSetAside, onMove }: { view: PlayState } & PlayActions) {
  const { question, answerQuestion, setQuestionsOn } = view
  if (question === null) return null
  if (question.status === 'off') {
    return (
      <p className="muted small">
        Questions about new games are off.{' '}
        <button type="button" className="link" onClick={() => void setQuestionsOn(true)}>
          Turn them on
        </button>
      </p>
    )
  }
  if (question.status !== 'ask') return null
  const game = question.game
  return (
    <p className="new-game-line" role="status">
      New game: <span className="row-name">{question.title}</span> <span className="muted small">{question.console}</span>.{' '}
      <button type="button" className="link" onClick={() => void answerQuestion(game, 'keep')}>
        Keep it
      </button>
      {' · '}
      <button
        type="button"
        className="link"
        onClick={() => {
          void answerQuestion(game, 'aside')
          onSetAside(game)
        }}
      >
        Set it aside
      </button>
      {' · '}
      <button
        type="button"
        className="link"
        onClick={() => {
          void answerQuestion(game, 'move')
          onMove({ id: game, title: question.title, console: question.console })
        }}
      >
        Put it in a collection
      </button>
      {' · '}
      <button type="button" className="link" onClick={() => void answerQuestion(game, 'close')}>
        Close
      </button>
      {' · '}
      <button type="button" className="link" onClick={() => void setQuestionsOn(false)}>
        Don't ask about new games
      </button>
    </p>
  )
}

/** Games on the card with no play line. They say "not recorded", never a time. */
const NOT_RECORDED_SHOWN = 20

function NotRecorded({ view }: { view: PlayReport['notRecorded'] }) {
  const [showAll, setShowAll] = useState(false)
  if (view.count === 0) return null
  const shown = showAll ? view.games : view.games.slice(0, NOT_RECORDED_SHOWN)
  return (
    <section className="section" aria-labelledby="play-not-recorded">
      <h2 id="play-not-recorded">Not recorded</h2>
      {view.reason && <p className="muted small">{view.reason}</p>}
      <ul className="rows">
        {shown.map((g, i) => (
          <li key={`${g.console}-${g.title}-${i}`}>
            <span className="row-name">{g.title}</span> <span className="muted small">{g.console}</span>
            <span className="figure muted">not recorded</span>
          </li>
        ))}
      </ul>
      {!showAll && view.games.length > NOT_RECORDED_SHOWN && (
        <p>
          <button type="button" className="link" onClick={() => setShowAll(true)}>
            Show all {view.count.toLocaleString()} games
          </button>
        </p>
      )}
      {showAll && view.count > view.games.length && <p className="muted small">And {(view.count - view.games.length).toLocaleString()} more are not listed.</p>}
    </section>
  )
}

function PlayRecorded({ view, onGoTo, onSetAside, onMove }: { view: PlayState; onGoTo: () => void } & PlayActions) {
  if (view.status === 'loading') return <p className="muted">Reading play times…</p>
  if (view.status === 'error' || view.report === null) return <p className="callout">Couldn't read play times from this card. Nothing was changed.</p>

  const report = view.report
  // A card whose play file couldn't be read is not an empty card: say so, never "nothing recorded" or 0 minutes.
  if (report.unreadable && report.games.length === 0) {
    return (
      <section className="section" aria-label="Couldn't read">
        <p className="callout">Couldn't read the play times on this card. Nothing was changed.</p>
        {report.notes.length > 0 && (
          <ul className="muted small">
            {report.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </section>
    )
  }
  const empty = !report.recording || (report.games.length === 0 && report.totalSeconds === 0)
  if (empty) {
    return (
      <>
        <section className="empty" aria-label="Nothing recorded">
          {report.appOnCard ? (
            <p>Nothing recorded yet.</p>
          ) : (
            <p>Not recorded yet. The handheld app isn't on the card.</p>
          )}
          <p className="muted">Play times appear here once recording is on and the handheld app has been run on the handheld.</p>
          <p>
            <button type="button" className="link" onClick={onGoTo}>
              Set up recording in the Handheld tab
            </button>
          </p>
        </section>
        <NotRecorded view={report.notRecorded} />
      </>
    )
  }

  return (
    <div className="play">
      <p className="muted">Play times, boards and badges, read from this card.</p>
      {report.notes.length > 0 && (
        <ul className="muted small" aria-label="Notes about this card">
          {report.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      <NewGameLine view={view} onSetAside={onSetAside} onMove={onMove} />
      <Results report={report} suggestion={view.suggestion} noSuggestion={view.noSuggestion} suggesting={view.suggesting} anotherOne={view.anotherOne} />
      <NotRecorded view={report.notRecorded} />
    </div>
  )
}
