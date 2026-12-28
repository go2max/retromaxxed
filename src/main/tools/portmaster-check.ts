import { checkPortMaster } from '../../core/portmaster-check'
import type { MainTool } from '../../core/tool-types'

/** Read-only. Takes no arguments from the window: the card is the only input. */
export const tool: MainTool = {
  id: 'portmaster-check',
  actions: {
    async check(context) {
      return checkPortMaster(context.drive, { signal: context.signal })
    }
  }
}
