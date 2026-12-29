import { checkDrive } from '../../core/safety'
import { mapOfImage, mapOfSystemList } from '../../core/partition-map'
import type { MainTool, ToolContext } from '../../core/tool-types'

/*
 * Read only. Nothing here changes the card or a copy, so it does not take the app's busy flag.
 * The window sends no paths: a card copy is picked on the computer, and only its map comes back.
 */

const mapOfCard = async (context: ToolContext) => {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { status: 'refused', message: safe.reason }
  return mapOfSystemList(context.drive)
}

const mapOfCopy = async (context: ToolContext) => {
  const [picked] = await context.askOpen(['img'])
  if (!picked) return { status: 'nothing-chosen' }
  return mapOfImage(picked)
}

export const tool: MainTool = {
  id: 'partition-map',
  actions: { mapOfCard, mapOfCopy }
}
