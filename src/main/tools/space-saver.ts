import { gatherSpaceSaver, summariseSpaceSaver } from '../../core/space-saver'
import { duplicateChoicesFor } from '../computer-region'
import { validChosenDuplicates } from '../../core/duplicate-choices'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * The Space Saver. Looking only reads, so it does not take the busy flag. The card is looked up by tools:run. The
 * window sends only the region and language picks (names from the lists), and gets names, counts and sizes, never a path.
 */

const look: ToolAction = async (context, args) => {
  // The region and language the person picked on the Games page; this computer's settings for any not picked.
  // Unknown region: copies asked, not listed.
  const picked = validChosenDuplicates(args)
  if (picked === null) throw new Error('Bad request')
  const choices = duplicateChoicesFor(picked)
  const inputs = await gatherSpaceSaver(context.drive, context.signal, choices.region ?? '', choices.language ?? '')
  return summariseSpaceSaver(inputs)
}

export const tool: MainTool = {
  id: 'space-saver',
  actions: { look }
}
