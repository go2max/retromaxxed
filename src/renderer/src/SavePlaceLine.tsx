import { useEffect, useState, type ReactElement } from 'react'

const COULD_NOT = "Couldn't check where the saves are, so nothing is said about them."

/**
 * One short line under a result: whether the saves sit where the emulator looks for them. Reads only, so it never
 * holds the card's busy flag. Shows nothing until the check answers.
 */
export function SavePlaceLine({ driveId }: { driveId: string }): ReactElement | null {
  const [line, setLine] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    window.studio
      .runTool(driveId, 'save-place', 'check')
      .then((result) => {
        if (!live) return
        const value = result.ok ? (result.value as { line?: unknown } | null) : null
        setLine(value && typeof value.line === 'string' ? value.line : COULD_NOT)
      })
      .catch(() => live && setLine(COULD_NOT))
    return () => {
      live = false
    }
  }, [driveId])
  if (line === null) return null
  return (
    <p className="muted small" role="status">
      Saves: {line}
    </p>
  )
}
