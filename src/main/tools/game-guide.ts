import { buildGuideView, bundledEntries, indexEntries } from '../../core/compatibility'
import { identifySystem } from '../../core/identify'
import { readLibrary } from '../../core/library'
import { findBootPartition, scanBoot } from '../../core/scan'
import type { MainTool, ToolAction } from '../../core/tool-types'
import type { SystemFamily } from '../../core/types'

/** Which system the card holds, from its partitions and start-up file. Reads only. Unknown when it can't tell. */
async function cardFamily(partitions: Parameters<typeof identifySystem>[0], bootFolder: string | null): Promise<SystemFamily> {
  try {
    const hasBootIni = bootFolder ? (await scanBoot(bootFolder)).hasBootIni : false
    return identifySystem(partitions, hasBootIni).family
  } catch {
    return 'unknown'
  }
}

/** Lists the card's games and matches them to the bundled guide. Reads only: the card is not changed. */
const load: ToolAction = async (context) => {
  const library = await readLibrary(context.drive)
  const boot = await findBootPartition(context.drive).catch(() => undefined)
  const family = await cardFamily(context.drive.partitions, boot?.mountPath ?? null)
  const index = indexEntries(bundledEntries())
  return { ...buildGuideView(library.games, index, family), notes: library.notes }
}

/** Only the load action exists. Nothing the window sends is used. */
export const tool: MainTool = { id: 'game-guide', actions: { load } }
