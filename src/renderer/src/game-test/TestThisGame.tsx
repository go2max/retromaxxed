import { useState } from 'react'
import { testSystemFor } from '../../../core/test-run/game-system'
import type { CardTestResult } from '../../../core/test-run/card-test'
import type { Game } from '../../../core/types'
import type { ToolResult } from '../../../core/tool-types'
import './test-this-game.css'

type State = { status: 'idle' } | { status: 'running' } | { status: 'done'; result: CardTestResult } | { status: 'failed' }

/** Only for games of a console the harness knows, as plain files. Other games get no button. */
export function canTestThisGame(game: Game): boolean {
  return testSystemFor(game.consoleFolder, game.fileName) !== null
}

/**
 * "Test this game": runs the quick test in its own process and shows the result in plain words.
 * Reads the card only. The result is for this game and this run; it is not kept.
 */
export function TestThisGame({ driveId, game }: { driveId: string; game: Game }) {
  const [state, setState] = useState<State>({ status: 'idle' })
  if (!canTestThisGame(game)) return null

  const start = () => {
    setState({ status: 'running' })
    window.studio
      .runTool(driveId, 'game-test-run', 'test', { gameId: game.id })
      .then((outcome: ToolResult) => {
        if (outcome.ok) setState({ status: 'done', result: outcome.value as CardTestResult })
        else setState({ status: 'failed' })
      })
      .catch(() => setState({ status: 'failed' }))
  }

  return (
    <div className="test-this-game">
      <button type="button" className="link small" aria-label={`Test ${game.title}`} disabled={state.status === 'running'} onClick={start}>
        Test this game
      </button>
      {state.status === 'running' && (
        <p className="muted small" role="status">
          Testing for about a minute. The game file is not changed.
        </p>
      )}
      {state.status === 'failed' && (
        <p className="small" role="status">
          Couldn&rsquo;t run the test. Try again.
        </p>
      )}
      {state.status === 'done' && <TestResult result={state.result} />}
    </div>
  )
}

function TestResult({ result }: { result: CardTestResult }) {
  if (!result.ok) {
    return (
      <p className="small" role="status">
        {result.text}
      </p>
    )
  }
  return (
    <div className="test-result" role="status">
      <p className="small">
        <strong>{result.headline}</strong>
      </p>
      {result.lines.map((line) => (
        <p key={line} className="small">
          {line}
        </p>
      ))}
      <p className="muted small">{result.limit}.</p>
    </div>
  )
}
