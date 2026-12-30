import { checkDrive } from '../../core/safety'
import { checkSavePlace, type SavePlaceReport } from '../../core/save-place'
import { applyRepair, namesOfPlan, planRepair, repairRows, type RepairPreview, type RepairRefusal, type RepairRow } from '../../core/save-repair'
import type { MainTool, ToolContext } from '../../core/tool-types'

/** A save key from the list: the window sends it back as it was given. Never a path. */
const KEY = /^[^\\\0]{1,400}$/
const PLAN = /^[0-9a-f]{24}$/

/**
 * "Does the save sit where the emulator looks" and the repair offers. Looking is read only. Repairs are one rename each,
 * made from a preview, through context.change, so History can undo them. The window sends keys and plan ids only.
 */
export const tool: MainTool = {
  id: 'save-place',
  actions: {
    async check(context: ToolContext): Promise<SavePlaceReport> {
      if (!checkDrive(context.drive).ok) {
        return { status: 'unreadable', counted: 0, fits: 0, notKnown: 0, problems: [], line: "Couldn't check where the saves are, so nothing is said about them." }
      }
      return checkSavePlace(context.drive)
    },
    async repairs(context: ToolContext): Promise<RepairRow[]> {
      return repairRows(context.drive)
    },
    async repairPreview(context: ToolContext, args: unknown): Promise<RepairPreview | RepairRefusal> {
      const key = (args as { key?: unknown } | null)?.key
      if (typeof key !== 'string' || !KEY.test(key)) return { refused: 'Look at the list again.' }
      return planRepair(context.drive, key)
    },
    async repairApply(context: ToolContext, args: unknown) {
      const planId = (args as { planId?: unknown } | null)?.planId
      if (typeof planId !== 'string' || !PLAN.test(planId)) return { refused: 'This preview has expired. Make it again.' }
      const names = namesOfPlan(planId)
      const outcome = await context.change(() => applyRepair(context.drive, planId))
      const done = 'status' in outcome && outcome.status === 'done'
      await context.record({
        action: 'repair',
        title: names ? `Put ${names.from} right: ${names.to}` : 'Put a save right',
        items: [{ name: names?.from ?? 'a save' }],
        result: done ? 'done' : 'failed',
        reason: 'A save with a copy mark in its name was renamed to the game beside it'
      })
      return outcome
    }
  }
}
