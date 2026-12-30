import { useCallback, useEffect, useState } from 'react'

/**
 * The note text of each game (language and version), read from the card by the game-notes tool, for the search.
 * Empty until read. A read that fails leaves the search to the names, and nothing is shown as noted.
 */
export function useGameNotes(driveId: string): { notes: Map<string, string>; reload: () => void } {
  const [notes, setNotes] = useState<Map<string, string>>(() => new Map())
  const reload = useCallback(() => {
    window.studio
      .runTool(driveId, 'game-notes', 'load')
      .then((result) => {
        if (!result.ok || !Array.isArray(result.value)) return
        setNotes(new Map(result.value as [string, string][]))
      })
      .catch(() => {})
  }, [driveId])
  useEffect(() => reload(), [reload])
  return { notes, reload }
}
