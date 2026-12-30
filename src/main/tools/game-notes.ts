import type { MainTool } from '../../core/tool-types'
import { noteTextsFor, planNotes, saveNotes, undoNotes, type NotePlan } from '../../core/game-notes'

/*
 * "Note language and version for all games" (issue #382). Two steps, so the person sees the numbers first:
 * plan reads every game and changes nothing; save writes the app's note file, once, after the plan is checked.
 * Undo puts the earlier file back. The plan is kept in memory for this card until it is saved or the app closes.
 */
const plans = new Map<string, NotePlan>()

export const tool: MainTool = {
  id: 'game-notes',
  actions: {
    async plan(context) {
      const result = await planNotes(context.drive, {
        signal: context.signal,
        progress: (done, total) => context.progress(done, total)
      })
      if (result === null) return { status: 'cancelled' }
      if ('refused' in result) return { status: 'refused', reason: result.refused }
      plans.set(context.drive.id, result)
      return { status: 'planned', summary: result.summary }
    },

    async save(context) {
      const plan = plans.get(context.drive.id)
      if (!plan) return { status: 'refused', reason: 'Make the plan first.' }
      const outcome = await context.change(() => saveNotes(context.drive, plan))
      if (outcome.status === 'done') {
        plans.delete(context.drive.id)
        await context.record({
          action: 'game-notes',
          title: `Noted language and version for ${plan.summary.games.toLocaleString('en-GB')} games`,
          items: plan.changedGames.map((g) => ({ name: g.name, console: g.console })),
          result: 'done',
          undo: 'Use Undo on the Games tab to put back the earlier notes.'
        })
      }
      return outcome
    },

    async undo(context) {
      const outcome = await context.change(() => undoNotes(context.drive))
      if (outcome.status === 'done') {
        await context.record({ action: 'undo', title: 'Put back the earlier game notes', items: [], result: 'done' })
      }
      return outcome
    },

    /** The note text of each game, for the search in the Games tab. */
    async load(context) {
      return noteTextsFor(context.drive)
    }
  }
}
