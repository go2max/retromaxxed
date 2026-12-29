import { useEffect, useState } from 'react'
import type { TestRunStatus } from '../../../../main/tools/game-test-run'
import type { ToolResult } from '../../../../core/tool-types'
import type { ToolScreen, ToolScreenProps } from '../index'

/** Shows whether this build can run game tests. The game tests themselves are not on this screen yet. */
function GameTestRunScreen({ run }: ToolScreenProps) {
  const [status, setStatus] = useState<TestRunStatus | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void run('status').then((result: ToolResult) => {
      if (!live) return
      if (result.ok) setStatus(result.value as TestRunStatus)
      else setProblem("Couldn't check this build. Try again.")
    })
    return () => {
      live = false
    }
  }, [run])

  if (problem) return <p role="alert">{problem}</p>
  if (!status) return <p className="muted small" role="status">Checking…</p>
  return (
    <div className="game-test-run">
      <p role="status">{status.text}</p>
      {status.available && (
        <p className="muted small">
          Program: {status.emulator}. {status.limit}.
        </p>
      )}
    </div>
  )
}

export const tool: ToolScreen = {
  id: 'game-test-run',
  title: 'Game test run',
  summary: 'Shows whether this build can play the games in mGBA to look for freezes. Changes nothing.',
  group: 'Check and repair',
  Screen: GameTestRunScreen
}
