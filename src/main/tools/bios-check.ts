import { checkBiosFiles, noPartitionReport } from '../../core/bios-check'
import { checkDrive } from '../../core/safety'
import { findGamesPartition } from '../../core/scan'
import type { MainTool } from '../../core/tool-types'

/** Read-only: checks the bios folder on the games partition. Nothing is changed, so there is no undo. */
export const tool: MainTool = {
  id: 'bios-check',
  actions: {
    async check(context) {
      if (!checkDrive(context.drive).ok) throw new Error('Not a handheld card')
      const partition = await findGamesPartition(context.drive)
      if (!partition?.mountPath) return noPartitionReport()
      return checkBiosFiles(partition.mountPath, { signal: context.signal })
    }
  }
}
