import type { MainTool } from '../../core/tool-types'
import { cleanPath } from '../../core/game-tags'
import { readReleaseOfGame } from '../../core/game-release-read'

/*
 * The language, region and version lines of a game's details in the Games tab (issue #382). The window sends the
 * card (checked by the app) and one game id. The id is checked here, and the file is found by the core from the card.
 * Reads only; nothing is changed, so it does not hold the card's busy flag.
 */
export const tool: MainTool = {
  id: 'game-facts',
  actions: {
    async read(context, args) {
      const raw = typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>).gameId : undefined
      const gameId = cleanPath(raw)
      if (gameId === null) return { status: 'missing', message: 'This game is not on the card any more.' }
      return readReleaseOfGame(context.drive, gameId)
    }
  }
}
