import { app } from 'electron'
import { locateHarness } from '../../core/test-run/locate'
import { NOT_ON_HANDHELD } from '../../core/test-run/quick'
import type { MainTool } from '../../core/tool-types'

/** The result the screen shows. Never a computer path: only whether the program is here, and what it is. */
export interface TestRunStatus {
  available: boolean
  /** Plain words. When not available: the app's one line about it. */
  text: string
  /** The emulator used, and the limit that goes with every result. */
  emulator: string
  limit: string
}

/** Read only. Takes no card and no arguments: it only checks the program the app ships with. */
export const tool: MainTool = {
  id: 'game-test-run',
  actions: {
    status: async (_context, args): Promise<TestRunStatus> => {
      if (args !== undefined && args !== null && !(typeof args === 'object' && Object.keys(args).length === 0)) {
        throw new Error('Unexpected arguments')
      }
      const found = await locateHarness({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        projectRoot: app.getAppPath(),
        platform: process.platform,
        arch: process.arch,
      })
      return {
        available: found.ok,
        text: found.ok ? 'Test runs are ready on this computer.' : found.text,
        emulator: 'mGBA 0.11.0',
        limit: NOT_ON_HANDHELD,
      }
    },
  },
}
