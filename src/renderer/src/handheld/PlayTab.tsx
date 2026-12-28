import { useEffect, useState } from 'react'
import type { Badge, GameStats, PlayReport } from '../../../preload/handheld-api'
import { daySeconds, durationWords, plural } from './text'
import type { PlayState } from './usePlay'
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

export function PlayTab({ view, onGoTo }: { view: PlayState; onGoTo: () => void }) {
  const { ensureLoaded } = view
  useEffect(() => {
    ensureLoaded()
  }, [ensureLoaded])

  if (view.status === 'loading') return <p className="muted">Reading play times…</p>
  if (view.status === 'error' || view.report === null) return <p className="callout">Couldn't read play times from this card. Nothing was changed.</p>

  const report = view.report
  const empty = !report.recording || (report.games.length === 0 && report.totalSeconds === 0)
  if (empty) {
    return (
      <section className="empty" aria-label="Nothing recorded">
        <p>Nothing recorded yet.</p>
        <p className="muted">Play times appear here once recording is on and the handheld app has been run on the handheld.</p>
        <p>
          <button type="button" className="link" onClick={onGoTo}>
            Set up recording in the Handheld tab
          </button>
        </p>
      </section>
    )
  }

  return (
    <div className="play">
      <p className="muted">Play times, boards and badges, read from this card.</p>
      <Results report={report} suggestion={view.suggestion} noSuggestion={view.noSuggestion} suggesting={view.suggesting} anotherOne={view.anotherOne} />
    </div>
  )
}
