import { useEffect, useState } from 'react'
import type { Game } from '../../../core/types'
import type { ReleaseRead } from '../../../core/game-release-read'
import './GameFacts.css'

/*
 * The language, region and version of one game, read from the card when its details are opened (issue #382).
 * The read is one call; a failed read says so, and is never shown as "not stated".
 */
type State = { kind: 'loading' } | { kind: 'failed' } | { kind: 'done'; read: ReleaseRead }

export function GameFacts({ driveId, game }: { driveId: string; game: Game }) {
  const [state, setState] = useState<State>({ kind: 'loading' })

  useEffect(() => {
    let live = true
    setState({ kind: 'loading' })
    window.studio
      .runTool(driveId, 'game-facts', 'read', { gameId: game.id })
      .then((result) => {
        if (!live) return
        setState(result.ok ? { kind: 'done', read: result.value as ReleaseRead } : { kind: 'failed' })
      })
      .catch(() => live && setState({ kind: 'failed' }))
    return () => {
      live = false
    }
  }, [driveId, game.id])

  if (state.kind === 'loading') return <p className="muted small game-facts-status">Reading the game’s details…</p>
  if (state.kind === 'failed') return <p className="muted small game-facts-status">The language, region and version couldn’t be read.</p>
  const { read } = state
  if (read.status !== 'read') return <p className="muted small game-facts-status">{read.message}</p>
  return (
    <div className="game-facts">
      <dl>
        <div>
          <dt>Language</dt>
          <dd>{read.lines.language}</dd>
        </div>
        <div>
          <dt>Region</dt>
          <dd>{read.lines.region}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd>{read.lines.version}</dd>
        </div>
      </dl>
      {read.note && <p className="muted small">{read.note}</p>}
    </div>
  )
}
