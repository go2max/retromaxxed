import { applyConvert, convertRows, planConvert, SAVE_PAIRS, type ConvertRefusal } from '../../core/save-convert'
import type { ApplyOutcome } from '../../core/types'
import type { MainTool, ToolContext } from '../../core/tool-types'

/*
 * "Use this save in another emulator". The window sends a save's key, a pair's id or a preview's id, never a path.
 * Every argument is checked here first. The copy is made beside the old file, under a new name, through applySaves.
 */

const KEY = /^[^\n\r]{1,600}$/
const PLAN_ID = /^[0-9a-f]{24}$/
const PAIR_IDS = new Set(SAVE_PAIRS.map((p) => p.id))

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refused(outcome: unknown): outcome is ConvertRefusal {
  return isObject(outcome) && typeof outcome.refused === 'string'
}

/** Words for the window. Never a path. */
function outcomeText(outcome: ApplyOutcome): { status: 'done' | 'interrupted' | 'failed'; text: string } {
  if (outcome.status === 'done') {
    return { status: 'done', text: outcome.files === 0 ? 'The copy was already there, so nothing changed.' : 'The copy is made. The old save is still there.' }
  }
  if (outcome.status === 'interrupted') {
    return { status: 'interrupted', text: 'The copy did not finish. Undo it in History before you try again.' }
  }
  return { status: 'failed', text: "The copy wasn't made. The card is unchanged." }
}

export const tool: MainTool = {
  id: 'save-convert',
  actions: {
    async rows(context: ToolContext) {
      const rows = await convertRows(context.drive)
      return rows ?? { refused: "The card can't be read safely, so nothing is listed." }
    },

    async preview(context: ToolContext, args: unknown) {
      if (!isObject(args) || typeof args.key !== 'string' || !KEY.test(args.key)) throw new Error('Invalid save')
      if (typeof args.pairId !== 'string' || !PAIR_IDS.has(args.pairId)) throw new Error('Invalid pair')
      const result = await planConvert(context.drive, args.key, args.pairId)
      if (refused(result)) return result
      return result
    },

    async apply(context: ToolContext, args: unknown) {
      if (!isObject(args) || typeof args.planId !== 'string' || !PLAN_ID.test(args.planId)) throw new Error('Invalid preview')
      const planId = args.planId
      const outcome = await context.change(() => applyConvert(context.drive, planId))
      if (refused(outcome)) return outcome
      const { status, text } = outcomeText(outcome)
      await context.record({
        action: 'saves',
        title: 'Copy a save for another emulator (the original stays)',
        items: [],
        result: status === 'done' ? 'done' : status === 'interrupted' ? 'partly' : 'failed',
        reason: 'Use this save in another emulator'
      })
      return { status, text }
    }
  }
}
