import { basename } from 'node:path'
import { findBootPartition } from '../../core/scan'
import { checkDrive } from '../../core/safety'
import { applyBootRestore, type BootRestoreOutcome } from '../../core/boot-restore'
import { checkStartUpFile, checkStartUpFolder, type StartUpOutcome } from '../../core/start-up-check'
import { planRepair, type RepairReport } from '../../core/system-repair'
import { applyToolCopyPlan, planToolsFromCopy, type ToolCopyOutcome } from '../../core/tools-from-copy'
import type { MainTool } from '../../core/tool-types'

/** The preview id the offers hand out: 24 lower-case hex characters. Anything else is refused. */
const PLAN_ID = /^[0-9a-f]{24}$/

export type RepairOutcome = { status: 'offers'; report: RepairReport } | { status: 'refused'; reason: string }

/** This tool takes no arguments. Anything else from the window is refused. */
function noArguments(args: unknown): boolean {
  return args === undefined || args === null || (typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 0)
}

/** Read only: nothing here changes the card, so it does not take the busy flag and writes no ledger entry. */
export const tool: MainTool = {
  id: 'start-up-check',
  actions: {
    'check-card': async (context, args): Promise<StartUpOutcome> => {
      if (!noArguments(args)) throw new Error('Unexpected arguments')
      const safe = checkDrive(context.drive)
      if (!safe.ok) return { status: 'refused', reason: safe.reason }
      const boot = await findBootPartition(context.drive)
      if (!boot?.mountPath) return { status: 'no-partition' }
      const report = await checkStartUpFolder(boot.mountPath, 'card', context.signal)
      return { status: 'checked', source: 'Start-up partition', report }
    },
    // Offers to put damaged start-up files back from this card's own checked copy. Reading only: it holds no busy flag.
    'repair-offers': async (context, args): Promise<RepairOutcome> => {
      if (!noArguments(args)) throw new Error('Unexpected arguments')
      const safe = checkDrive(context.drive)
      if (!safe.ok) return { status: 'refused', reason: safe.reason }
      return { status: 'offers', report: await planRepair(context.drive, context.vault) }
    },
    // Puts back the files of one preview from repair-offers. The restore refuses anything that is not this card's copy.
    'repair-apply': async (context, args): Promise<BootRestoreOutcome | { status: 'refused'; reason: string }> => {
      const planId = args && typeof args === 'object' && !Array.isArray(args) ? (args as { planId?: unknown }).planId : undefined
      if (typeof planId !== 'string' || !PLAN_ID.test(planId) || Object.keys(args as object).length !== 1) throw new Error('Invalid preview')
      const outcome = await context.change(() =>
        applyBootRestore(context.drive, planId, { secondConfirm: false }, (p) => context.progress(p.done, p.total), context.signal)
      )
      await context.record({
        action: 'repair',
        title: 'Put back start-up files from a backup',
        items: [],
        result: outcome.status === 'done' ? 'done' : 'failed',
        reason: outcome.status === 'done' ? undefined : 'The start-up files could not all be put back.'
      })
      return outcome
    },
    // Missing or cut-off tools, from a whole-card copy the person chooses. Reading only until the preview's Yes.
    'tools-pick-copy': async (context, args): Promise<ToolCopyOutcome | { status: 'cancelled' }> => {
      if (!noArguments(args)) throw new Error('Unexpected arguments')
      const safe = checkDrive(context.drive)
      if (!safe.ok) return { status: 'refused', reason: safe.reason }
      const [picked] = await context.askOpen(['img'])
      if (!picked) return { status: 'cancelled' }
      return planToolsFromCopy(context.drive, picked)
    },
    'tools-apply': async (context, args): Promise<BootRestoreOutcome | { status: 'refused'; reason: string }> => {
      const planId = args && typeof args === 'object' && !Array.isArray(args) ? (args as { planId?: unknown }).planId : undefined
      const tick = args && typeof args === 'object' ? (args as { madeFromThisCard?: unknown }).madeFromThisCard : undefined
      const keys = args && typeof args === 'object' ? Object.keys(args as object) : []
      const allowed = keys.every((k) => k === 'planId' || k === 'madeFromThisCard')
      if (typeof planId !== 'string' || !PLAN_ID.test(planId) || !allowed || (tick !== undefined && typeof tick !== 'boolean')) {
        throw new Error('Invalid preview')
      }
      const outcome = await context.change(() => applyToolCopyPlan(context.drive, planId, tick === true))
      await context.record({
        action: 'repair',
        title: 'Put back tools from a card copy',
        items: [],
        result: outcome.status === 'done' ? 'done' : 'failed',
        reason: outcome.status === 'done' ? undefined : 'The tools could not all be put back.'
      })
      if (outcome.status === 'done') return { status: 'done', changeId: outcome.changeId, files: outcome.files, check: null }
      if (outcome.status === 'refused') return outcome
      return { status: 'failed', reason: outcome.reason }
    },
    'check-file': async (context, args): Promise<StartUpOutcome> => {
      if (!noArguments(args)) throw new Error('Unexpected arguments')
      const [picked] = await context.askOpen(['ini', 'conf', 'scr'])
      if (!picked) return { status: 'cancelled' }
      const report = await checkStartUpFile(picked)
      return { status: 'checked', source: basename(picked), report }
    },
    'check-folder': async (context, args): Promise<StartUpOutcome> => {
      if (!noArguments(args)) throw new Error('Unexpected arguments')
      const [picked] = await context.askOpen([], { folder: true })
      if (!picked) return { status: 'cancelled' }
      const report = await checkStartUpFolder(picked, 'folder', context.signal)
      return { status: 'checked', source: basename(picked), report }
    }
  }
}
