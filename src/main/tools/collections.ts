import type { MainTool, ToolContext } from '../../core/tool-types'
import { cleanPath } from '../../core/game-tags'
import {
  MAX_COLLECTION_GAMES,
  collectionScreen,
  findGames,
  previewTag,
  removeCollection,
  saveCollection,
  type SaveResult
} from '../../core/collections'

/*
 * The Collections tool (#59, #103). The window sends names, tag ids, card paths and versions only. Every argument is
 * checked here before the core sees it. Each change is one write on the card and one ledger entry.
 */

class BadArguments extends Error {}

function fields(args: unknown): Record<string, unknown> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) throw new BadArguments()
  return args as Record<string, unknown>
}

function textArg(value: unknown, max = 200): string {
  if (typeof value === 'string' && value.length <= max) return value
  throw new BadArguments()
}

function tagIdArg(value: unknown): string | null {
  if (value === null) return null
  if (typeof value === 'string' && /^[a-z0-9-]{1,32}$/.test(value)) return value
  throw new BadArguments()
}

function versionArg(value: unknown): string | null {
  if (value === null) return null
  if (typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)) return value
  throw new BadArguments()
}

function pathsArg(value: unknown): string[] | null {
  if (value === null) return null
  if (!Array.isArray(value) || value.length > MAX_COLLECTION_GAMES) throw new BadArguments()
  return value.map((item) => {
    const path = cleanPath(item)
    if (path === null) throw new BadArguments()
    return path
  })
}

function consolesArg(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 500) throw new BadArguments()
  return value.map((item) => {
    if (typeof item === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(item)) return item.toLowerCase()
    throw new BadArguments()
  })
}


/** Runs one write inside the busy flag and records it. Returns the outcome and the screen as it now is. */
async function write(context: ToolContext, run: () => Promise<SaveResult>, action: 'saved' | 'removed') {
  const outcome = await context.change(run)
  if (outcome.status === 'done') {
    await context.record({
      action: 'collections',
      title: action === 'saved' ? `Collection saved: ${outcome.name}` : `Collection taken off the card: ${outcome.name}`,
      items: outcome.items,
      result: 'done',
      undo:
        action === 'saved'
          ? 'Use Remove on the Collections screen. The handheld takes its collection off at the next start.'
          : 'Move the list back from the archive folder on the card, or save it again.'
    })
  }
  return { ...outcome, screen: await collectionScreen(context.drive) }
}

export const tool: MainTool = {
  id: 'collections',
  actions: {
    async load(context) {
      return collectionScreen(context.drive)
    },

    async find(context, args) {
      const a = fields(args)
      return findGames(context.drive, textArg(a.text), consolesArg(a.consoles ?? []))
    },

    async preview(context, args) {
      const a = fields(args)
      const tagId = tagIdArg(a.tagId)
      if (tagId === null) throw new BadArguments()
      return previewTag(context.drive, tagId)
    },

    async save(context, args) {
      const a = fields(args)
      const request = {
        name: textArg(a.name, 200),
        tagId: tagIdArg(a.tagId),
        ids: pathsArg(a.ids),
        version: versionArg(a.version)
      }
      if ((request.tagId === null) === (request.ids === null)) throw new BadArguments()
      return write(context, () => saveCollection(context.drive, request), 'saved')
    },

    async remove(context, args) {
      const a = fields(args)
      const name = textArg(a.name, 200)
      const version = versionArg(a.version)
      if (version === null) throw new BadArguments()
      return write(context, () => removeCollection(context.drive, name, version), 'removed')
    }
  }
}

