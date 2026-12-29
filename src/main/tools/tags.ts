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
  previewTags,
  reconnectGame,
  readTagScreen,
  recolourTag,
  renameTag,
  setAsideDamaged,
  setGameTags,
  undoLastSave,
  RULE_FIELDS,
  type Colour,
  type EditResult,
  type RuleField
} from '../../core/game-tags'
import {
  addRule,
  cleanRuleInput,
  deleteRule,
  readDetailIndex,
  ruleOptions,
  runAllRules,
  type RunReport
} from '../../core/tag-rules'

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

function ruleFieldArg(value: unknown): RuleField {
  if (RULE_FIELDS.includes(value as RuleField)) return value as RuleField
  throw new BadArguments()
}

function ruleValueArg(value: unknown): string {
  if (typeof value === 'string' && value.length > 0 && value.length <= 100) return value
  throw new BadArguments()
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
async function change(context: ToolContext, run: () => Promise<EditResult>, report?: () => RunReport | null) {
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
  if (outcome.status === 'refused') return outcome
  return { ...outcome, report: report ? summary(report()) : null, screen: await readTagScreen(context.drive) }
}

/** The counts a rule shows: how many games it would tag, and how many it could not decide. */
function summary(report: RunReport | null) {
  if (!report) return null
  return { changed: report.changed.length, ...report.stats }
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
    },

    /* Rules. Reading (options and preview) takes no busy flag. Each save or run is one change and one ledger entry. */
    async ruleOptions(context) {
      const screen = await readTagScreen(context.drive)
      const details = await readDetailIndex(context.drive)
      return { options: ruleOptions(screen.games, details), screen }
    },

    async previewRule(context, args) {
      const a = fields(args)
      const tagId = tagIdArg(a.tagId)
      const field = ruleFieldArg(a.field)
      const value = ruleValueArg(a.value)
      const details = await readDetailIndex(context.drive)
      let report: RunReport | null = null
      const outcome = await previewTags(context.drive, versionArg(a.version), (store, games) => {
        const clean = cleanRuleInput({ field, value }, [...games.values()])
        if (!clean.ok) return { ok: false, reason: clean.reason }
        const made = addRule(store, games, details, { tagId, field: clean.field, value: clean.value }, true)
        report = made.report
        return made.result
      })
      if (outcome.status !== 'done') return outcome
      return { status: 'done', summary: summary(report), sample: outcome.ledger.items }
    },

    async saveRule(context, args) {
      const a = fields(args)
      const tagId = tagIdArg(a.tagId)
      const field = ruleFieldArg(a.field)
      const value = ruleValueArg(a.value)
      const details = await readDetailIndex(context.drive)
      let report: RunReport | null = null
      return change(
        context,
        () =>
          editTags(context.drive, versionArg(a.version), (store, games) => {
            const clean = cleanRuleInput({ field, value }, [...games.values()])
            if (!clean.ok) return { ok: false, reason: clean.reason }
            const made = addRule(store, games, details, { tagId, field: clean.field, value: clean.value })
            report = made.report
            return made.result
          }),
        () => report
      )
    },

    async runRules(context, args) {
      const a = fields(args)
      const details = await readDetailIndex(context.drive)
      let report: RunReport | null = null
      return change(
        context,
        () =>
          editTags(context.drive, versionArg(a.version), (store, games) => {
            const made = runAllRules(store, games, details)
            report = made.report
            return made.result
          }),
        () => report
      )
    },

    async deleteRule(context, args) {
      const a = fields(args)
      const ruleId = tagIdArg(a.ruleId)
      return change(context, () =>
        editTags(context.drive, versionArg(a.version), (store) => deleteRule(store, ruleId))
      )
    }
  }
}
