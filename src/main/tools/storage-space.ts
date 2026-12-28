import { readdir, statfs } from 'node:fs/promises'
import type { MainTool, ToolContext } from '../../core/tool-types'
import { gamesPartitions } from '../../core/scan'
import { measureSpace, RootUnreadable, type SpaceDisk, type SpaceOutcome } from '../../core/storage-space'

/*
 * Read only. Nothing here changes the card, so it does not take the app's busy flag.
 * The actions take no arguments from the window: the card is looked up by tools:run, and a folder is chosen
 * on the computer. The window gets only names and numbers, never a path.
 */

async function freeAndUsed(path: string): Promise<{ capacity: number; free: number; used: number } | null> {
  try {
    const s = await statfs(path)
    const block = Number(s.bsize)
    const capacity = Number(s.blocks) * block
    const free = Number(s.bavail) * block
    return { capacity, free, used: capacity - Number(s.bfree) * block }
  } catch {
    return null
  }
}

async function countRoot(context: ToolContext, root: string, source: 'card' | 'folder', disk: SpaceDisk): Promise<SpaceOutcome> {
  try {
    const report = await measureSpace(root, {
      signal: context.signal,
      progress: (done, total) => context.progress(done, total)
    })
    // A card taken out during the count leaves unreadable folders behind. Say so plainly rather than show a short total.
    if (!(await readdir(root).catch(() => null))) return { status: 'unreadable', source }
    return { status: 'done', source, disk, report }
  } catch (error) {
    if (error instanceof RootUnreadable) return { status: 'unreadable', source }
    throw error
  }
}

const scanCard: MainTool['actions'][string] = async (context): Promise<SpaceOutcome> => {
  const games = gamesPartitions(context.drive)[0]
  if (!games?.mountPath) return { status: 'no-games-partition' }
  const sizes = await freeAndUsed(games.mountPath)
  const capacity = context.drive.size
  const outsideGames = capacity && games.size && capacity > games.size ? capacity - games.size : null
  const disk: SpaceDisk = {
    capacity,
    free: sizes?.free ?? null,
    used: sizes?.used ?? null,
    outsideGames
  }
  return countRoot(context, games.mountPath, 'card', disk)
}

const scanFolder: MainTool['actions'][string] = async (context): Promise<SpaceOutcome> => {
  const [folder] = await context.askOpen([], { folder: true })
  if (!folder) return { status: 'nothing-chosen' }
  const sizes = await freeAndUsed(folder)
  const disk: SpaceDisk = {
    capacity: sizes?.capacity ?? null,
    free: sizes?.free ?? null,
    used: sizes?.used ?? null,
    outsideGames: null
  }
  return countRoot(context, folder, 'folder', disk)
}

export const tool: MainTool = {
  id: 'storage-space',
  actions: { scanCard, scanFolder }
}
