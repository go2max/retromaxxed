import { applyEdits, type TextEdit } from '../../core/changes'
import { setGameNames } from '../../core/gamelist-edit'
import { applyNameEdits, planNumbers, type NameEdit } from '../../core/numeric-prefixes'
import type { MainTool, ToolContext } from '../../core/tool-types'

/** The most games one change may touch. Larger requests are refused, not cut short. */
const MAX_PICKS = 10_000

/** Shows the plan. Changes nothing. */
async function preview(context: ToolContext): Promise<unknown> {
  const plan = await planNumbers(context.drive)
  return {
    note: plan.note,
    folders: plan.folders.map((f) => ({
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
        note: c.note
      }))
    }))
  }
}

/**
 * Changes the shown titles of the ticked games, in one change History can undo. `picks` are game ids the
 * window got from the preview. Each must still be ticked in a fresh plan, or nothing is changed.
 */
async function apply(context: ToolContext, args: unknown): Promise<unknown> {
  const picks = readPicks(args)
  if (picks === null) return { status: 'failed', reason: 'other' }
  if (picks.length === 0) return { status: 'nothing' }

  const plan = await planNumbers(context.drive)
  const ticked = new Map<string, { folder: string; fileName: string; before: string; after: string }>()
  for (const f of plan.folders) {
    for (const c of f.candidates) {
      if (c.allowed) ticked.set(c.id, { folder: f.folder, fileName: c.fileName, before: c.before, after: c.after })
    }
  }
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
