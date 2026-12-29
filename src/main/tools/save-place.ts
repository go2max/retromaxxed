import { checkDrive } from '../../core/safety'
import { checkSavePlace, type SavePlaceReport } from '../../core/save-place'
import type { MainTool, ToolContext } from '../../core/tool-types'

/**
 * Read-only. Says whether each save sits where the emulator looks for it. Shown under the result of a copy, a restore
 * or a fill. Takes no arguments from the window and never writes; the card is not changed by looking.
 */
export const tool: MainTool = {
  id: 'save-place',
  actions: {
    async check(context: ToolContext): Promise<SavePlaceReport> {
      if (!checkDrive(context.drive).ok) {
        return { status: 'unreadable', counted: 0, fits: 0, notKnown: 0, problems: [], line: "Couldn't check where the saves are, so nothing is said about them." }
      }
      return checkSavePlace(context.drive)
    }
  }
}
