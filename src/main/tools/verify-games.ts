import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { ListError, readChecksumList, type ChecksumList } from '../../core/checksum-lists'
import { applyRename, type RenameMoveIn, type RenameTextIn } from '../../core/changes'
import { checkConsole, presentConsoles, type CheckMode, type FileResult } from '../../core/game-verify'
import { defaultSevenZipPath } from '../../core/os-image'
import { gamesPartitions, withGamesPartition } from '../../core/scan'
import { checkDrive } from '../../core/safety'
import { previewGameRename } from '../../core/rename-game'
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

/** The list chosen for each card. */
const loaded = new Map<string, LoadedList>()

/** The last console checked: which card path each file id is, so a rename can be previewed from an id. */
/** The last check per card. */
const lastRuns = new Map<string, { folder: string; paths: Record<number, string>; rows: Map<number, FileResult> }>()

interface SavedPreview {
  id: string
  root: string
  label: string | null
  folder: string
  title: string
  fromName: string
  toName: string
  moves: RenameMoveIn[]
  edits: RenameTextIn[]
}

/** Previews waiting for Confirm. Only the newest few are kept. A preview is used once. */
const previews = new Map<string, SavedPreview>()
const MAX_PREVIEWS = 10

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
  loaded.set(context.drive.id, { id, list, fileName: basename(picked) })
  return {
    ok: true,
    cancelled: false,
    listId: id,
    fileName: loaded.get(context.drive.id)?.fileName,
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
  const held = loaded.get(context.drive.id)
  if (!held || held.id !== parsed.listId) return { ok: false, message: 'That list is no longer loaded. Choose it again.' }
  const gate = await gamesRoot(context)
  if (!gate.ok) return { ok: false, message: gate.message }
  // The folder must be one the card really has, from the card's own names. Anything else is refused.
  const folders = await presentConsoles(gate.root)
  const match = folders.find((f) => f.folder === parsed.folder)
  if (!match) return { ok: false, message: 'That console is not on this card.' }
  const { paths, ...run } = await checkConsole({
    gamesRoot: gate.root,
    folder: match.folder,
    list: held.list,
    mode: parsed.mode,
    sevenZipPath: defaultSevenZipPath(),
    signal: context.signal,
    progress: context.progress
  })
  lastRuns.set(context.drive.id, { folder: match.folder, paths, rows: new Map(run.files.map((f) => [f.id, f])) })
  return { ok: true, ...run, fileName: held.fileName }
}

function parseRename(args: unknown): { listId: string; folder: string; fileId: number } | null {
  if (typeof args !== 'object' || args === null) return null
  const { listId, folder, fileId } = args as Record<string, unknown>
  if (typeof listId !== 'string' || typeof folder !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(folder)) return null
  if (typeof fileId !== 'number' || !Number.isSafeInteger(fileId) || fileId < 0) return null
  return { listId, folder, fileId }
}

/**
 * Shows what a rename would change, from the last check. Writes nothing. Only a whole-file exact match, whose list
 * name keeps the same kind of file, can be renamed. Anything else is refused with the reason.
 */
const renamePreview: ToolAction = async (context, args) => {
  const parsed = parseRename(args)
  if (!parsed) return { ok: false, message: 'Choose a game from the last check first.' }
  const held = loaded.get(context.drive.id)
  if (!held || held.id !== parsed.listId) return { ok: false, message: 'That list is no longer loaded. Choose it again.' }
  const lastRun = lastRuns.get(context.drive.id)
  if (!lastRun || lastRun.folder !== parsed.folder) return { ok: false, message: 'Check this console again first.' }
  const row = lastRun.rows.get(parsed.fileId)
  const rel = lastRun.paths[parsed.fileId]
  if (!row || !rel) return { ok: false, message: 'That game is not in the last check. Check the console again.' }
  if (row.status !== 'other-name' || !row.listName || row.how !== 'Matches as is.' || (row.inner && row.inner.length > 0)) {
    return { ok: false, message: 'Only a game that matches the list exactly, under another name, can be renamed.' }
  }
  const gate = await gamesRoot(context)
  if (!gate.ok) return { ok: false, message: gate.message }
  const drive = await withGamesPartition(context.drive)
  const partition = gamesPartitions(drive)[0]
  if (!partition?.mountPath) return { ok: false, message: 'No readable games partition was found on this card.' }
  const preview = await previewGameRename({
    root: partition.mountPath,
    folder: parsed.folder,
    file: rel,
    newName: row.listName,
    matchedAs: 'whole-file'
  })
  const { plan } = preview
  let previewId: string | null = null
  if (plan.ok) {
    previewId = randomUUID()
    const fromName = rel.slice(rel.lastIndexOf('/') + 1)
    previews.set(previewId, {
      id: previewId,
      root: partition.mountPath,
      label: partition.label,
      folder: parsed.folder,
      title: `Rename ${fromName} to ${row.listName}`,
      fromName,
      toName: row.listName,
      moves: preview.moves,
      edits: preview.edits
    })
    while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
  }
  return {
    ok: true,
    previewId,
    refusals: plan.refusals,
    notes: plan.notes,
    moves: preview.summary.moves,
    edits: preview.summary.edits,
    listName: row.listName
  }
}

/** Carries out a previewed rename as one change. Records it in the ledger. Undo is in History. */
const renameApply: ToolAction = async (context, args) => {
  const id = typeof args === 'object' && args !== null ? (args as Record<string, unknown>).previewId : undefined
  const saved = typeof id === 'string' ? previews.get(id) : undefined
  if (!saved) return { ok: false, message: 'That preview is no longer here. Preview the rename again.' }
  previews.delete(saved.id)
  const gate = await gamesRoot(context)
  if (!gate.ok) return { ok: false, message: gate.message }
  const drive = await withGamesPartition(context.drive)
  const partition = gamesPartitions(drive)[0]
  if (!partition?.mountPath || partition.mountPath !== saved.root || partition.label !== saved.label) {
    return { ok: false, message: 'The card changed since the preview. Preview the rename again.' }
  }
  const outcome = await context.change(() =>
    applyRename(drive, { label: saved.label, title: saved.title, moves: saved.moves, edits: saved.edits }, (p) =>
      context.progress(p.done, p.total)
    )
  )
  const result = outcome.status === 'done' ? 'done' : outcome.status === 'interrupted' ? 'partly' : 'failed'
  await context.record({
    action: 'repair',
    title: saved.title,
    items: [{ name: saved.fromName, console: saved.folder, from: saved.fromName, to: saved.toName }],
    result,
    reason: 'reason' in outcome ? outcome.reason : undefined
  })
  return {
    ok: true,
    status: outcome.status,
    reason: 'reason' in outcome ? outcome.reason : undefined,
    toName: saved.toName
  }
}

export const tool: MainTool = {
  id: 'verify-games',
  actions: { consoles, chooseList, check, renamePreview, renameApply }
}
