import { checkSaves, listGameChoices, parseChoices } from '../../core/why-no-save'
import type { MainTool } from '../../core/tool-types'

/** Read-only. Accepts only the choices and a game id from the card. Never takes a path from the window. */
export const tool: MainTool = {
  id: 'why-no-save',
  actions: {
    async games(context) {
      const list = await listGameChoices(context.drive)
      return list ?? { refused: true }
    },
    async check(context, args) {
      const choices = parseChoices(args)
      if (!choices) throw new Error('Unknown choice')
      return checkSaves(context.drive, choices, undefined, Date.now(), context.signal)
    }
  }
}
