import { createContext } from 'react'
import { coreOfFolder, layoutGameName } from '../../core/button-layouts'
import type { Game } from '../../core/types'

/*
 * The "Button layout" link in a game's details opens the Handheld tab's button layouts with that game chosen. The
 * games list gives the link a function through this context; Report keeps the chosen game and passes it on.
 */

/** The game the page should open with: its console (a RetroArch core name) and its layout name. */
export interface LayoutStart {
  core: string
  game: string
  title: string
}

export const ButtonLayoutContext = createContext<((start: LayoutStart) => void) | null>(null)

/** The start for a game, or null when the page does not offer a layout for its console. */
export function layoutStartFor(game: Game): LayoutStart | null {
  const core = coreOfFolder(game.consoleFolder)
  if (!core) return null
  return { core, game: layoutGameName(game.fileName), title: game.title }
}
