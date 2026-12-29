import { checkPortMaster } from '../../core/portmaster-check'
import { scanPortFolders } from '../../core/ports-complete'
import { checkDrive } from '../../core/safety'
import type { MainTool } from '../../core/tool-types'

/** Read-only. Takes no arguments from the window: the card is the only input. */
export const tool: MainTool = {
  id: 'portmaster-check',
  actions: {
    async check(context) {
      const result = await checkPortMaster(context.drive, { signal: context.signal })
      // Ports that are not complete, from the bytes on the card only. Nothing is downloaded or changed.
      const portFiles = checkDrive(context.drive).ok ? await scanPortFolders(context.drive.partitions) : []
      return { ...result, portFiles }
    }
  }
}
