/**
 * Check the card for errors. Read-only: see src/core/card-errors.ts for the checkers and their exit codes.
 * The window sends a partition's position in the list, never a path or device name.
 */
import { checkDrive } from '../../core/safety'
import { checkPartition, listCheckable, MAC_NOTE, realDeps } from '../../core/card-errors'
import { recordCheckResult } from './card-health'
import type { MainTool } from '../../core/tool-types'

export const tool: MainTool = {
  id: 'card-errors',
  actions: {
    /** The card's FAT32 and exFAT partitions. Empty when the card is refused. */
    async list(context) {
      const refused = checkDrive(context.drive)
      const unavailable = process.platform === 'darwin' ? MAC_NOTE : null
      return {
        platform: process.platform,
        refusal: refused.ok ? null : refused.reason,
        unavailable,
        partitions: refused.ok && !unavailable ? listCheckable(context.drive, process.platform) : []
      }
    },
    /** Runs the read-only check on one partition. Holds the app's busy flag, so nothing writes to the card meanwhile. */
    async check(context, args) {
      const raw = typeof args === 'object' && args !== null ? (args as { partition?: unknown }).partition : undefined
      const index = typeof raw === 'number' ? raw : -1
      const result = await context.change(() => checkPartition(context.drive, index, realDeps(), context.signal))
      const filesystem = listCheckable(context.drive, process.platform).find((p) => p.index === index)?.filesystem ?? 'this partition'
      await recordCheckResult(context.drive, result, filesystem)
      return result
    }
  }
}
