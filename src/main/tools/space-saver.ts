import { gatherSpaceSaver, summariseSpaceSaver } from '../../core/space-saver'
import { computerLanguage, computerRegion } from '../computer-region'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * The Space Saver. Looking only reads, so it does not take the busy flag. It takes no arguments from the window:
 * the card is looked up by tools:run. The window gets names, counts and sizes, never a path.
 */

const look: ToolAction = async (context) => {
  // The region from this computer's settings: the same suggestion the Games page shows. Unknown: copies asked, not listed.
  const inputs = await gatherSpaceSaver(context.drive, context.signal, computerRegion().region ?? '', computerLanguage() ?? '')
  return summariseSpaceSaver(inputs)
}

export const tool: MainTool = {
  id: 'space-saver',
  actions: { look }
}
