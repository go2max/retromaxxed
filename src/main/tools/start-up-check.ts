import { basename } from 'node:path'
import { findBootPartition } from '../../core/scan'
import { checkDrive } from '../../core/safety'
import { checkStartUpFile, checkStartUpFolder, type StartUpOutcome } from '../../core/start-up-check'
import type { MainTool } from '../../core/tool-types'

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
