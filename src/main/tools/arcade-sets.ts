import { randomBytes } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { checkArcadeSets } from '../../core/arcade-sets'
import { checkDrive } from '../../core/safety'
import { findGamesPartition } from '../../core/scan'
import { ListError, MAX_LIST_BYTES, parseSetList, type SetList } from '../../core/set-list'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * The Arcade Set Checker. Read only: it lists zips and reads their file lists, and never changes the card.
 * The list lives here, in the main process. The window only ever gets an id for it, never a computer path.
 */

const MAX_LOADED_LISTS = 4
const LIST_ID = /^[0-9a-f]{16}$/
const lists = new Map<string, SetList>()

const chooseList: ToolAction = async (context) => {
  const [picked] = await context.askOpen(['xml', 'dat', 'txt'])
  if (!picked) return { status: 'cancelled' }
  let list: SetList
  try {
    const info = await lstat(picked)
    if (!info.isFile()) return { status: 'error', message: "That isn't a file this app can read." }
    if (info.size > MAX_LIST_BYTES) return { status: 'error', message: 'This list is too big to check here.' }
    list = parseSetList(await readFile(picked, 'utf8'))
  } catch (error) {
    const message = error instanceof ListError ? error.message : "This list couldn't be read."
    return { status: 'error', message }
  }
  const listId = randomBytes(8).toString('hex')
  lists.set(listId, list)
  if (lists.size > MAX_LOADED_LISTS) lists.delete(lists.keys().next().value!)
  return {
    status: 'ok',
    listId,
    name: list.name,
    version: list.version,
    format: list.format,
    entries: list.entryCount,
    duplicates: list.duplicates
  }
}

const check: ToolAction = async (context, args) => {
  const listId = typeof args === 'object' && args !== null ? (args as { listId?: unknown }).listId : undefined
  let list: SetList | null = null
  if (listId !== undefined && listId !== null) {
    if (typeof listId !== 'string' || !LIST_ID.test(listId)) return { status: 'error', message: 'Choose a list first.' }
    list = lists.get(listId) ?? null
    if (!list) return { status: 'error', message: 'That list is no longer loaded. Choose it again.' }
  }

  const safety = checkDrive(context.drive)
  if (!safety.ok) return { status: 'error', message: safety.reason }
  const partition = await findGamesPartition(context.drive)
  if (!partition?.mountPath) return { status: 'error', message: "The games partition couldn't be found on this card." }

  const report = await checkArcadeSets(partition.mountPath, list, {
    signal: context.signal,
    progress: (done, total) => context.progress(done, total)
  })
  return { status: 'ok', report }
}

export const tool: MainTool = {
  id: 'arcade-sets',
  actions: { chooseList, check }
}
