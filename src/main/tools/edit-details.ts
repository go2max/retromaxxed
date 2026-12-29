import { applyDetails, listConsoles, listGames, previewDetails, type ChangedGame } from '../../core/edit-details'
import { consoleName } from '../../core/consoles'
import type { LedgerEntry } from '../../core/ledger'
import type { MainTool } from '../../core/tool-types'

/** How many games the repair ledger names. The rest are counted in its reason line. */
const LEDGER_GAMES = 50

/** Listing and preview only read. Apply is the only action that writes, and it runs inside context.change. */
export const tool: MainTool = {
  id: 'edit-details',
  actions: {
    async consoles(context) {
      return listConsoles(context.drive)
    },
    async games(context, args) {
      const folder = typeof args === 'object' && args !== null ? (args as { folder?: unknown }).folder : undefined
      return listGames(context.drive, folder)
    },
    async preview(context, args) {
      return previewDetails(context.drive, args)
    },
    async apply(context, args) {
      const outcome = await context.change(() => applyDetails(context.drive, args))
      if (outcome.status === 'done') {
        await context.record(ledgerFor(outcome.games, outcome.fields, outcome.changed))
      } else if (outcome.status === 'partly') {
        await context.record({
          action: 'repair',
          title: 'Edit game details',
          items: [],
          result: 'partly',
          reason: outcome.reason,
          undo: 'Use History to undo this change.'
        })
      }
      return outcome
    }
  }
}

/** One ledger entry for the whole change. Names the first games and says how many more there were. */
function ledgerFor(games: number, fields: number, changed: ChangedGame[]): Omit<LedgerEntry, 'when' | 'appVersion'> {
  const shown = changed.slice(0, LEDGER_GAMES)
  const more = changed.length - shown.length
  return {
    action: 'repair',
    title: `Edit details of ${games} ${games === 1 ? 'game' : 'games'}`,
    items: shown.map((game) => ({ name: game.title, console: consoleName(game.folder) })),
    reason: `${fields} ${fields === 1 ? 'field' : 'fields'} changed${more > 0 ? `; ${more} more ${more === 1 ? 'game' : 'games'} not listed here` : ''}.`,
    result: 'done',
    undo: 'Use History to undo this change.'
  }
}
