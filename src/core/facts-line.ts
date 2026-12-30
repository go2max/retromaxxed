import { describeName } from './duplicates'
import { CLOCK_EARLIEST_MS, CLOCK_FUTURE_SLACK_MS } from './save-fill'
import type { Game } from './types'

/*
 * The one calm second line under a game in a list: console, version mark, save, last played. Only facts are shown.
 * A last-played date the clock could not have written is "not known", never a date. Other facts for the line are
 * added here, in this function, so the rest of the screen calls one place.
 */

export interface FactsOptions {
  /** Milliseconds since 1970, when the app has read it. Not trusted outside the range a clock can write. */
  lastPlayed?: number | null
  /** The time now, for the trusted range. Passed in so the tests do not depend on the clock. */
  now?: number
}

export function factsLine(game: Game, options: FactsOptions = {}): string {
  const parts: string[] = [game.consoleName]
  const { revision } = describeName(game.fileName, game.consoleFolder)
  if (revision > 0) parts.push(`Revision ${revision}`)
  parts.push(game.hasSave ? 'Save: yes' : 'Save: no')
  const now = options.now ?? Date.now()
  const when = options.lastPlayed
  const trusted = typeof when === 'number' && Number.isFinite(when) && when >= CLOCK_EARLIEST_MS && when <= now + CLOCK_FUTURE_SLACK_MS
  parts.push(trusted ? `Last played ${new Date(when).toLocaleDateString('en-GB')}` : 'Last played: not known')
  return parts.join(' · ')
}
