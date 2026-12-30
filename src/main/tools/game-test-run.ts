import { harnessFor } from '../test-run-harness'
import { testCardGame, type CardTestResult } from '../../core/test-run/card-test'
import { NOT_ON_HANDHELD } from '../../core/test-run/quick'
import { checkDrive } from '../../core/safety'
import { withGamesPartition } from '../../core/scan'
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
    /**
     * args: { gameId }. The id must be a game on this card; the file is read, copied into the test's own folder,
     * and run in the harness's own process. The card is never written. Returns plain words only.
     */
    test: async (context, args): Promise<CardTestResult> => {
      const gameId = typeof args === 'object' && args !== null ? (args as { gameId?: unknown }).gameId : undefined
      if (typeof gameId !== 'string' || gameId === '' || gameId.length > 2000) return { ok: false, text: "That game isn't on this card." }
      const safe = checkDrive(context.drive)
      if (!safe.ok) return { ok: false, text: safe.reason }
      const drive = await withGamesPartition(context.drive)
      return testCardGame({ drive, gameId, harness: await harnessFor(), signal: context.signal })
    },
    status: async (_context, args): Promise<TestRunStatus> => {
      if (args !== undefined && args !== null && !(typeof args === 'object' && Object.keys(args).length === 0)) {
        throw new Error('Unexpected arguments')
      }
      const found = await harnessFor()
      return {
        available: found.ok,
        text: found.ok ? 'Test runs are ready on this computer.' : found.text,
        emulator: 'mGBA 0.11.0',
        limit: NOT_ON_HANDHELD,
      }
    },
  },
}
