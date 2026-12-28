import { applyFavoritesChange, favoritesView, previewFavorites, type FavoritesChange } from '../../core/favorites'
import type { MainTool, ToolContext } from '../../core/tool-types'

/** Lists favorites, previews a change, and makes it. The window sends ids and choices only; no paths. */
const MAX_IDS = 50_000
const MAX_ID_LENGTH = 600
const VERSION = /^[0-9a-f]{32}$/

/** Checks what the window sent. Null when anything is out of shape. */
function parseChange(args: unknown, withVersion: boolean): FavoritesChange | null {
  if (!args || typeof args !== 'object') return null
  const value = args as Record<string, unknown>
  if (!Array.isArray(value.unticked) || value.unticked.length > MAX_IDS) return null
  const unticked: string[] = []
  for (const id of value.unticked) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || /[\u0000-\u001f\\]/.test(id)) return null
    unticked.push(id)
  }
  if (typeof value.tidy !== 'boolean') return null
  if (!withVersion) return { unticked, tidy: value.tidy, version: '' }
  if (typeof value.version !== 'string' || !VERSION.test(value.version)) return null
  return { unticked, tidy: value.tidy, version: value.version }
}

function invalid(): never {
  throw new Error('Invalid favorites change')
}

export const tool: MainTool = {
  id: 'favorites',
  actions: {
    async list(context: ToolContext) {
      return favoritesView(context.drive, context.vault)
    },
    async preview(context: ToolContext, args: unknown) {
      const change = parseChange(args, false) ?? invalid()
      return previewFavorites(context.drive, change)
    },
    async apply(context: ToolContext, args: unknown) {
      const change = parseChange(args, true) ?? invalid()
      const outcome = await context.change(() => applyFavoritesChange(context.drive, change, context.vault))
      if (outcome.status === 'done') {
        await context.record({
          action: 'repair',
          title: `Favorites: cleared ${outcome.cleared}, removed ${outcome.removed} repeated entries`,
          items: outcome.games.map((game) => ({ name: game.name, console: game.console })),
          result: 'done',
          undo: outcome.changeId
        })
      }
      return outcome
    }
  }
}
