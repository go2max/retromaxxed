import { randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { applyEdits, applyRename, type RenameMoveIn, type RenameTextIn, type TextEdit } from '../../core/changes'
import { setGameNames } from '../../core/gamelist-edit'
import { applyNameEdits, planNumbers, type NameEdit, type NumberPlan } from '../../core/numeric-prefixes'
import { previewGameRename, type RenamePreview } from '../../core/rename-game'
import type { MainTool, ToolContext } from '../../core/tool-types'

/** The most games one change may touch. Larger requests are refused, not cut short. */
const MAX_PICKS = 10_000
/** File names are checked one game at a time, and each check reads its whole folder. Larger requests are refused. */
const MAX_FILE_GAMES = 1000
/** How many previews are kept for a later apply. The oldest is dropped first. */
const MAX_PREVIEWS = 20

type Mode = 'titles' | 'files'

/**
 * Per preview: for each game the file check found, a signature of what the check planned. Apply compares a
 * fresh check with it, and stops that game when they differ. Kept here, never sent to the window.
 */
const previews = new Map<string, Map<string, string>>()

/** Shows the plan. Changes nothing. In 'files' mode each game's file check is done too. */
async function preview(context: ToolContext, args: unknown): Promise<unknown> {
  const mode = readMode(args)
  if (mode === null) return { note: 'That choice is not known.', folders: [] }
  const plan = await planNumbers(context.drive)
  if (mode === 'titles') return { mode, note: plan.note, folders: plan.folders.map(shapeFolder) }

  const candidates = plan.folders.flatMap((f) => f.candidates.filter((c) => c.allowed))
  if (candidates.length > MAX_FILE_GAMES) {
    return {
      mode,
      note: `Too many games to check their file names at once (more than ${MAX_FILE_GAMES}). Use "Titles only", or do fewer folders.`,
      folders: plan.folders.map(shapeFolder)
    }
  }
  const previewId = randomBytes(8).toString('hex')
  const signatures = new Map<string, string>()
  const root = plan.partition?.mountPath ?? null
  const folders = []
  for (const f of plan.folders) {
    const shaped = []
    for (const c of f.candidates) {
      let allowed = c.allowed
      let chosen = c.chosen
      let note = c.note
      let fileNote: string | null = null
      if (c.allowed && root !== null) {
        const r = await fileCheck(root, f.folder, c.fileName, c.after)
        signatures.set(c.id, signatureOf(r))
        if (r.plan.ok) {
          fileNote = `Its file is renamed to ${c.after}${extOf(c.fileName)} too. Saves and pictures move with it.`
        } else {
          // The reason is shown once, under the file line.
          allowed = false
          chosen = false
          fileNote = `Left alone: ${r.plan.refusals[0] ?? 'Its file name can not be changed.'}`
          note = null
        }
      }
      shaped.push({ id: c.id, fileName: c.fileName, before: c.before, after: c.after, chosen, allowed, note, fileNote })
    }
    folders.push({ folder: f.folder, name: f.name, accepted: f.accepted, reason: f.reason, candidates: shaped })
  }
  // Keep only the newest previews.
  previews.set(previewId, signatures)
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
  return { mode, previewId, note: plan.note, folders }
}

function shapeFolder(f: NumberPlan['folders'][number]): unknown {
  return {
    folder: f.folder,
    name: f.name,
    accepted: f.accepted,
    reason: f.reason,
    candidates: f.candidates.map((c) => ({
      id: c.id,
      fileName: c.fileName,
      before: c.before,
      after: c.after,
      chosen: c.chosen,
      allowed: c.allowed,
      note: c.note,
      fileNote: null
    }))
  }
}

/**
 * Changes the shown titles of the ticked games, in one change History can undo. `picks` are game ids the
 * window got from the preview. Each must still be ticked in a fresh plan, or nothing is changed.
 */
async function apply(context: ToolContext, args: unknown): Promise<unknown> {
  const request = readRequest(args)
  if (request === null) return { status: 'failed', reason: 'other' }
  if (request.picks.length === 0) return { status: 'nothing' }
  if (request.mode === 'files') return applyFiles(context, request.picks, request.previewId)
  return applyTitles(context, request.picks)
}

async function applyTitles(context: ToolContext, picks: string[]): Promise<unknown> {
  const plan = await planNumbers(context.drive)
  const ticked = tickedOf(plan)
  if (picks.some((id) => !ticked.has(id))) return { status: 'changed' }

  const edits: NameEdit[] = picks.map((id) => {
    const t = ticked.get(id)!
    return { folder: t.folder, gameFileName: t.fileName, title: t.after }
  })
  const { changed, applied, skipped } = applyNameEdits(plan.lists, edits, setGameNames)
  if (changed.length === 0 || applied.length === 0 || !plan.partition) return { status: 'nothing', skipped }

  const title = `Remove the number from ${applied.length} shown ${applied.length === 1 ? 'title' : 'titles'} (file names unchanged)`
  const textEdits: TextEdit[] = changed.map((list) => ({
    path: `${list.folder}/${list.fileName}`,
    next: Buffer.from(list.text, 'utf8'),
    expectSha: list.sha
  }))
  const outcome = await context.change(() =>
    applyEdits(context.drive, { label: plan.partition!.label, title, edits: textEdits }, (p) => context.progress(p.done, p.total))
  )

  // The ledger lists only the games that were really written, not every game that was asked for.
  const done = outcome.status === 'done'
  await context.record({
    action: 'repair',
    title,
    items: applied.map((e) => {
      const t = ticked.get(`${e.folder}/${e.gameFileName}`)!
      return { name: t.before, console: t.folder, from: t.before, to: t.after }
    }),
    result: done ? 'done' : 'failed',
    undo: done ? 'Open History and undo this change.' : undefined
  })
  if (!done) return { status: 'failed', reason: outcome.status === 'failed' ? outcome.reason : 'other' }
  return { status: 'done', changed: applied.length, skipped, undoId: outcome.changeId }
}

/**
 * Renames each ticked game's file and its title. One change per game, each with its own Undo, so one refused
 * game never stops the others. Every game is planned afresh right before it is applied, because the game list
 * may have just changed. A plan that differs from the preview (other than the list's checksum) stops that game.
 * If the card is removed partway, the loop stops and says how many were done. Nothing done is lost: each
 * change stays in History.
 */
async function applyFiles(context: ToolContext, picks: string[], previewId: string | null): Promise<unknown> {
  const signatures = previewId === null ? undefined : previews.get(previewId)
  if (signatures === undefined) return { status: 'changed' }
  const first = await planNumbers(context.drive)
  const ticked = tickedOf(first)
  if (picks.some((id) => !ticked.has(id))) return { status: 'changed' }
  if (picks.length > MAX_FILE_GAMES || !first.partition?.mountPath) return { status: 'failed', reason: 'other' }
  // Which titles change is decided once, from the names as they were checked. Renaming one game makes the
  // folder look different to the title plan (fewer numbered names), so that plan is not run again per game.
  // Each game's own file check and list are read afresh right before it is applied.
  const root = first.partition.mountPath
  const label = first.partition.label

  const renamed: { name: string; to: string }[] = []
  const skipped: { name: string; reason: string }[] = []
  let stopped: string | null = null
  for (const id of picks) {
    if (context.signal.aborted) {
      stopped = 'Stopped before the end, at your request.'
      break
    }
    const t = ticked.get(id)!
    const name = t.fileName
    const fresh = await fileCheck(root, t.folder, t.fileName, t.after)
    if (!fresh.plan.ok) {
      skipped.push({ name, reason: fresh.plan.refusals[0] ?? 'Its file name can not be changed.' })
      continue
    }
    if (signatureOf(fresh) !== signatures.get(id)) {
      skipped.push({ name, reason: 'The folder changed since the names were checked. Look at the names again.' })
      continue
    }
    const newName = t.after + extOf(t.fileName)
    const edits: RenameTextIn[] = fresh.edits.map((e) => ({ ...e }))
    // The list's <name> follows the new file name. Only the list's own text changes here.
    const listEdit = edits.find((e) => e.path === `${t.folder}/gamelist.xml`)
    if (listEdit) {
      const named = setGameNames(listEdit.next.toString('utf8'), new Map([[newName, t.after]]))
      if (named === null) {
        skipped.push({ name, reason: 'The game list could not be changed for this game.' })
        continue
      }
      listEdit.next = Buffer.from(named.text, 'utf8')
    }
    const moves: RenameMoveIn[] = fresh.moves
    const title = `Rename ${t.fileName} to ${newName} and its title to ${t.after}`
    let outcome
    try {
      outcome = await context.change(() => applyRename(context.drive, { label, title, moves, edits }, (p) => context.progress(p.done, p.total)))
    } catch {
      stopped = 'Another change was running, so this one was stopped. Try again when it has finished.'
      break
    }
    const done = outcome.status === 'done'
    await context.record({
      action: 'repair',
      title,
      items: [{ name: t.before, console: t.folder, from: t.fileName, to: newName }],
      result: done ? 'done' : 'failed',
      undo: done ? 'Open History and undo this change.' : undefined
    })
    if (done) {
      renamed.push({ name: t.fileName, to: newName })
      continue
    }
    const reason = outcome.status === 'failed' ? outcome.reason : 'other'
    // A card pulled out can show up as any failure reason, so the folder itself is looked at too.
    if (reason === 'card-removed' || outcome.status === 'interrupted' || !(await folderThere(root))) {
      stopped = 'The card was taken out partway. The rest was not done. Undo the changes in History if you want them back.'
      break
    }
    skipped.push({ name, reason: 'The change could not be made. Nothing was left changed for this game.' })
  }
  return {
    status: 'files',
    total: picks.length,
    renamed: renamed.length,
    done: renamed.map((r) => ({ name: r.name, to: r.to })),
    skipped,
    stopped
  }
}

/** True when the games partition is still there as a folder. */
async function folderThere(root: string): Promise<boolean> {
  try {
    return (await stat(root)).isDirectory()
  } catch {
    return false
  }
}

/** The file check for one game, read afresh. Reads only. The name comes from the file's own name. */
async function fileCheck(root: string, folder: string, fileName: string, after: string): Promise<RenamePreview> {
  return previewGameRename({ root, folder, file: fileName, newName: after + extOf(fileName), nameFrom: 'number-prefix' })
}

/** The file's extension, with its dot and capitals kept, or '' when it has none. */
function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(dot) : ''
}

/** What a check planned, without the list's own checksum. A change in any of it stops the game. */
function signatureOf(r: RenamePreview): string {
  return JSON.stringify({
    ok: r.plan.ok,
    refusals: r.plan.refusals,
    moves: r.moves.map((m) => [m.from, m.to, m.expectSize, m.expectMtimeMs]),
    edits: r.edits.map((e) => e.path)
  })
}

interface Ticked {
  folder: string
  fileName: string
  before: string
  after: string
}

function tickedOf(plan: NumberPlan): Map<string, Ticked> {
  const ticked = new Map<string, Ticked>()
  for (const f of plan.folders) {
    for (const c of f.candidates) {
      if (c.allowed) ticked.set(c.id, { folder: f.folder, fileName: c.fileName, before: c.before, after: c.after })
    }
  }
  return ticked
}

function readMode(args: unknown): Mode | null {
  const mode = typeof args === 'object' && args !== null ? (args as { mode?: unknown }).mode : undefined
  if (mode === undefined || mode === 'titles') return 'titles'
  return mode === 'files' ? 'files' : null
}

/** The window's request: a mode, game ids, and (for files) the id of the preview it came from. Anything else is refused. */
function readRequest(args: unknown): { mode: Mode; picks: string[]; previewId: string | null } | null {
  const mode = readMode(args)
  if (mode === null) return null
  const picks = readPicks(args)
  if (picks === null) return null
  const previewId = (args as { previewId?: unknown }).previewId
  if (mode === 'files' && (typeof previewId !== 'string' || !/^[0-9a-f]{16}$/.test(previewId))) return null
  return { mode, picks, previewId: typeof previewId === 'string' ? previewId : null }
}

/** Game ids from the window: an array of strings, no more than MAX_PICKS, no repeats. Anything else is refused. */
function readPicks(args: unknown): string[] | null {
  if (typeof args !== 'object' || args === null || !Array.isArray((args as { picks?: unknown }).picks)) return null
  const picks = (args as { picks: unknown[] }).picks
  if (picks.length > MAX_PICKS) return null
  const seen = new Set<string>()
  for (const p of picks) {
    if (typeof p !== 'string' || p.length === 0 || p.length > 1000 || seen.has(p)) return null
    seen.add(p)
  }
  return picks as string[]
}

export const tool: MainTool = {
  id: 'number-prefixes',
  actions: { preview, apply }
}
