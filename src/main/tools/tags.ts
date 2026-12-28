import type { MainTool, ToolContext } from '../../core/tool-types'
import {
  COLOURS,
  MAX_GAMES,
  cleanPath,
  createTag,
  deleteTag,
  dropMissing,
  editTags,
  mergeTags,
  reconnectGame,
  readTagScreen,
  recolourTag,
  renameTag,
  setAsideDamaged,
  setGameTags,
  undoLastSave,
  type Colour,
  type EditResult
} from '../../core/game-tags'

/*
 * The Game tags tool. The window sends ids and choices only. Every argument is checked here before the core
 * sees it. Each save is one change on the card, and one ledger entry.
 */

class BadArguments extends Error {}

function fields(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new BadArguments()
  return args as Record<string, unknown>
}

/** The version the screen last read: a hash, a size-and-time stamp, or null for no file yet. */
function versionArg(value: unknown): string | null {
  if (value === null) return null
  if (typeof value === 'string' && value.length > 0 && value.length <= 100) return value
  throw new BadArguments()
}

function tagIdArg(value: unknown): string {
  if (typeof value === 'string' && /^[a-z0-9-]{1,32}$/.test(value)) return value
  throw new BadArguments()
}

function colourArg(value: unknown): Colour {
  if (COLOURS.includes(value as Colour)) return value as Colour
  throw new BadArguments()
}

function textArg(value: unknown, max = 200): string {
  if (typeof value === 'string' && value.length <= max) return value
  throw new BadArguments()
}

function pathArg(value: unknown): string {
  const path = cleanPath(value)
  if (path === null) throw new BadArguments()
  return path
}

function gameIdArgs(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_GAMES) throw new BadArguments()
  return value.map(pathArg)
}

function tagIdsArg(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 200) throw new BadArguments()
  return value.map(tagIdArg)
}

/** Runs one change inside the busy flag, records it, and returns the screen as it now is. */
async function change(context: ToolContext, run: () => Promise<EditResult>) {
  const outcome = await context.change(run)
  if (outcome.status === 'done') {
    const { action, title, items } = outcome.ledger
    await context.record({
      action,
      title,
      items,
      result: 'done',
      ...(action === 'settings' ? { undo: 'Use Undo on the Game tags screen to put back the earlier file.' } : {})
    })
  }
  return outcome.status === 'refused'
    ? outcome
    : { ...outcome, screen: await readTagScreen(context.drive) }
}

export const tool: MainTool = {
  id: 'tags',
  actions: {
    async load(context) {
      return readTagScreen(context.drive)
    },

    async create(context, args) {
      const a = fields(args)
      const name = textArg(a.name)
      const color = colourArg(a.color)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store) => createTag(store, name, color))
      )
    },

    async rename(context, args) {
      const a = fields(args)
      const id = tagIdArg(a.id)
      const name = textArg(a.name)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store) => renameTag(store, id, name))
      )
    },

    async recolour(context, args) {
      const a = fields(args)
      const id = tagIdArg(a.id)
      const color = colourArg(a.color)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store) => recolourTag(store, id, color))
      )
    },

    async merge(context, args) {
      const a = fields(args)
      const from = tagIdArg(a.from)
      const into = tagIdArg(a.into)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store, games) => mergeTags(store, from, into, games))
      )
    },

    async remove(context, args) {
      const a = fields(args)
      const id = tagIdArg(a.id)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store) => deleteTag(store, id))
      )
    },

    async setGames(context, args) {
      const a = fields(args)
      const gameIds = gameIdArgs(a.gameIds)
      const add = tagIdsArg(a.add)
      const remove = tagIdsArg(a.remove)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store, games) => setGameTags(store, games, gameIds, add, remove))
      )
    },

    async reconnect(context, args) {
      const a = fields(args)
      const missingId = pathArg(a.missingId)
      const gameId = pathArg(a.gameId)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store, games) => reconnectGame(store, games, missingId, gameId))
      )
    },

    async drop(context, args) {
      const a = fields(args)
      const missingId = pathArg(a.missingId)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store, games) => dropMissing(store, games, missingId))
      )
    },

    async undo(context, args) {
      const a = fields(args)
      return change(context, () => undoLastSave(context.drive, versionArg(a.version)))
    },

    async setAside(context, args) {
      const a = fields(args)
      return change(context, () => setAsideDamaged(context.drive, versionArg(a.version)))
    }
  }
}
