import { gatherSpaceSaver, summariseSpaceSaver } from '../../core/space-saver'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * The Space Saver. Looking only reads, so it does not take the busy flag. It takes no arguments from the window:
 * the card is looked up by tools:run. The window gets names, counts and sizes, never a path.
 */

const look: ToolAction = async (context) => {
  const inputs = await gatherSpaceSaver(context.drive, context.signal)
  return summariseSpaceSaver(inputs)
}

export const tool: MainTool = {
  id: 'space-saver',
  actions: { look }
}
