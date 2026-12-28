import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { ListError, readChecksumList, type ChecksumList } from '../../core/checksum-lists'
import { checkConsole, presentConsoles, type CheckMode } from '../../core/game-verify'
import { defaultSevenZipPath } from '../../core/os-image'
import { gamesPartitions, withGamesPartition } from '../../core/scan'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

/*
 * Check game files against a checksum list the person supplies. Read only.
 * The list is kept here for this run of the app only, never written to disk. The window gets an id, never a path.
 */

interface LoadedList {
  id: string
  list: ChecksumList
  fileName: string
}

let loaded: LoadedList | null = null

type Gate = { ok: true; root: string } | { ok: false; message: string }

/** The games partition's folder on the card, after the drive guard (issue #13). Never sent to the window. */
async function gamesRoot(context: ToolContext): Promise<Gate> {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { ok: false, message: safe.reason }
  const drive = await withGamesPartition(context.drive)
  const partition = gamesPartitions(drive)[0]
  if (!partition?.mountPath) return { ok: false, message: 'No readable games partition was found on this card.' }
  return { ok: true, root: partition.mountPath }
}

const consoles: ToolAction = async (context) => {
  const gate = await gamesRoot(context)
  if (!gate.ok) return { ok: false, message: gate.message }
  return { ok: true, consoles: await presentConsoles(gate.root) }
}

const chooseList: ToolAction = async (context) => {
  const [picked] = await context.askOpen(['dat', 'xml', 'txt'])
  if (!picked) return { ok: true, cancelled: true }
  let list: ChecksumList
  try {
    list = await readChecksumList(picked, context.signal)
  } catch (error) {
    if (error instanceof ListError) return { ok: false, message: error.message }
    if (error instanceof Error && error.name === 'AbortError') throw error
    return { ok: false, message: 'That file could not be read.' }
  }
  const modified = await stat(picked).then(
    (info) => info.mtime.toISOString().slice(0, 10),
    () => ''
  )
  const id = randomUUID()
  // Only the file's own name is kept and shown, never where it sits on the computer.
  loaded = { id, list, fileName: basename(picked) }
  return {
    ok: true,
    cancelled: false,
    listId: id,
    fileName: loaded.fileName,
    format: list.format === 'logiqx' ? 'Logiqx XML' : 'ClrMamePro text',
    source: list.header.name || list.header.description,
    version: list.header.version,
    date: list.header.date || modified,
    entries: list.entries.length
  }
}

function parseCheck(args: unknown): { listId: string; folder: string; mode: CheckMode } | null {
  if (typeof args !== 'object' || args === null) return null
  const { listId, folder, mode } = args as Record<string, unknown>
  if (typeof listId !== 'string' || typeof folder !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(folder)) return null
  if (mode !== 'quick' && mode !== 'full') return null
  return { listId, folder, mode }
}

const check: ToolAction = async (context, args) => {
  const parsed = parseCheck(args)
  if (!parsed) return { ok: false, message: 'Choose a console and a list first.' }
  if (!loaded || loaded.id !== parsed.listId) return { ok: false, message: 'That list is no longer loaded. Choose it again.' }
  const gate = await gamesRoot(context)
  if (!gate.ok) return { ok: false, message: gate.message }
  // The folder must be one the card really has, from the card's own names. Anything else is refused.
  const folders = await presentConsoles(gate.root)
  const match = folders.find((f) => f.folder === parsed.folder)
  if (!match) return { ok: false, message: 'That console is not on this card.' }
  const run = await checkConsole({
    gamesRoot: gate.root,
    folder: match.folder,
    list: loaded.list,
    mode: parsed.mode,
    sevenZipPath: defaultSevenZipPath(),
    signal: context.signal,
    progress: context.progress
  })
  return { ok: true, ...run, fileName: loaded.fileName }
}

export const tool: MainTool = {
  id: 'verify-games',
  actions: { consoles, chooseList, check }
}
