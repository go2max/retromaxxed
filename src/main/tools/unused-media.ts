import { applyPlan, planFiles } from '../../core/changes'
import type { LedgerItem } from '../../core/ledger'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import { findUnusedMedia, readPictureThumbnail, type UnusedMediaCandidate } from '../../core/unused-media'
import type { ChangePlan } from '../../core/types'

/*
 * Unused pictures and videos. The window only ever sends item numbers from the last scan and plan ids from the last
 * preview. Card paths stay in this process.
 */

/** Pictures shown with a thumbnail in one scan. The rest are listed by name and size. */
const THUMBNAILS = 120
/** Most items one preview may set aside. */
const MAX_CHOSEN = 5000
/** Previews kept at once. Each one is used by one "move" and then dropped. */
const MAX_PREVIEWS = 20

/** The card paths of the last scan, by item number, for each card. Only the latest scan counts. */
const lastScan = new Map<string, string[]>()
/** Previews waiting for a move, by plan id. */
const previews = new Map<string, { driveId: string; plan: ChangePlan }>()

const scan: ToolAction = async (context) => {
  const found = await findUnusedMedia(context.drive, { signal: context.signal })
  lastScan.set(context.drive.id, found.candidates.map((c) => c.path))
  let thumbnails = 0
  const items: unknown[] = []
  for (const [id, c] of found.candidates.entries()) {
    const picture = c.kind === 'picture' && thumbnails < THUMBNAILS ? await thumbnailOf(context, c) : null
    if (picture !== null) thumbnails++
    items.push({ id, folder: c.console, name: c.name, bytes: c.bytes, kind: c.kind, picture })
  }
  return { items, bytes: found.bytes, notes: found.notes }
}

const preview: ToolAction = async (context, args) => {
  const paths = lastScan.get(context.drive.id)
  if (!paths) throw new Error('Scan first')
  const chosen = itemPaths(args, paths)
  if (chosen.length === 0) return { planId: null, files: 0, bytes: 0, skipped: ['Nothing was chosen.'] }
  const plan = await planFiles(context.drive, chosen, titleFor(chosen.length))
  if (plan.steps.length === 0) return { planId: null, files: 0, bytes: 0, skipped: plan.skipped }
  previews.set(plan.id, { driveId: context.drive.id, plan })
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
  return { planId: plan.id, files: plan.steps.length, bytes: plan.bytes, skipped: plan.skipped }
}

const move: ToolAction = async (context, args) => {
  const planId = typeof (args as { planId?: unknown })?.planId === 'string' ? (args as { planId: string }).planId : ''
  const stored = previews.get(planId)
  if (!stored || stored.driveId !== context.drive.id) throw new Error('Preview again first')
  previews.delete(planId)
  lastScan.delete(context.drive.id)
  const { plan } = stored
  const outcome = await context.change(() => applyPlan(context.drive, plan))
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    const items: LedgerItem[] = plan.steps.slice(0, 200).map((step) => ({
      name: step.from.slice(step.from.lastIndexOf('/') + 1),
      from: step.from,
      to: step.to
    }))
    await context.record({
      action: 'set-aside',
      title: plan.title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  return outcome
}

export const tool: MainTool = {
  id: 'unused-media',
  actions: { scan, preview, move }
}

function titleFor(count: number): string {
  return `Set aside ${count} unused ${count === 1 ? 'picture or video' : 'pictures and videos'}`
}

/** Item numbers from the window, checked against the last scan. Anything else is refused. */
function itemPaths(args: unknown, paths: string[]): string[] {
  const ids = (args as { ids?: unknown } | null)?.ids
  if (!Array.isArray(ids) || ids.length > MAX_CHOSEN) throw new Error('Bad choice')
  const seen = new Set<number>()
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= paths.length) throw new Error('Bad choice')
    seen.add(id)
  }
  return [...seen].map((id) => paths[id]!)
}

/** A picture as a data address, or null when it can't be shown. Read from the card here, never sent as a path. */
async function thumbnailOf(context: ToolContext, c: UnusedMediaCandidate): Promise<string | null> {
  const bytes = await readPictureThumbnail(context.drive, c.path)
  if (!bytes) return null
  const type = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg'
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
}
