import { applyPlan, MAX_CHANGE_FILES, planFiles } from '../../core/changes'
import type { LedgerItem } from '../../core/ledger'
import { findMacLeftovers, stillLeftover, type LeftoverFile } from '../../core/mac-leftovers'
import type { ChangePlan } from '../../core/types'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * Mac leftover files. The window only ever gets item numbers from the last look, and plan ids from the last preview.
 * Card paths stay in this process.
 */

/** Previews kept at once. Each one is used by one "move" and then dropped. */
const MAX_PREVIEWS = 20
const TITLE = 'Set aside Mac leftover files'
const REASON = 'macOS writes these hidden files when it copies files to a card. The handheld shows them as broken games.'

/** The leftover files of the last look, for each card. Only the latest look counts. */
const lastLook = new Map<string, LeftoverFile[]>()
/** Previews waiting for a move, by plan id. `files` are the looked-at files the plan was made from. */
const previews = new Map<string, { driveId: string; plan: ChangePlan; files: LeftoverFile[] }>()

const look: ToolAction = async (context) => {
  const found = await findMacLeftovers(context.drive, { signal: context.signal })
  lastLook.set(context.drive.id, found.files)
  return {
    files: found.files.map((file, id) => ({ id, folder: file.folder, name: file.name, bytes: file.bytes, kind: file.kind })),
    folders: found.folders.map((folder) => ({
      folder: folder.folder,
      name: folder.name,
      files: folder.files,
      bytes: folder.bytes,
      partial: folder.partial,
      kind: folder.kind
    })),
    kept: found.kept.map((item) => item.text),
    notes: found.notes,
    bytes: found.files.reduce((sum, file) => sum + file.bytes, 0)
  }
}

const preview: ToolAction = async (context) => {
  const files = lastLook.get(context.drive.id)
  if (!files) throw new Error('Look first')
  // One change holds at most MAX_STEPS files. The first group goes now; the rest need another change.
  const group = files.slice(0, MAX_CHANGE_FILES)
  const left = files.length - group.length
  const { paths, dropped } = await stillLeftover(context.drive, group)
  const notes = dropped > 0 ? [`${dropped.toLocaleString()} file${dropped === 1 ? ' has' : 's have'} changed since the look, so ${dropped === 1 ? 'it was' : 'they were'} left out.`] : []
  if (paths.length === 0) return { planId: null, files: 0, bytes: 0, left, skipped: [...notes, 'Nothing is left to set aside. Look again.'] }
  const plan = await planFiles(context.drive, paths, TITLE)
  if (plan.steps.length === 0) return { planId: null, files: 0, bytes: 0, left, skipped: [...notes, ...plan.skipped] }
  const kept = new Set(plan.steps.map((step) => step.from))
  previews.set(plan.id, { driveId: context.drive.id, plan, files: group.filter((file) => kept.has(file.path)) })
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
  return { planId: plan.id, files: plan.steps.length, bytes: plan.bytes, left, skipped: [...notes, ...plan.skipped] }
}

const move: ToolAction = async (context, args) => {
  const planId = typeof (args as { planId?: unknown })?.planId === 'string' ? (args as { planId: string }).planId : ''
  const stored = previews.get(planId)
  if (!stored || stored.driveId !== context.drive.id) throw new Error('Preview again first')
  previews.delete(planId)
  lastLook.delete(context.drive.id)
  // Checked again at the moment of moving: a file that changed since the preview is left out, and not moved.
  const again = await stillLeftover(context.drive, stored.files)
  const still = new Set(again.paths)
  const steps = stored.plan.steps.filter((step) => still.has(step.from))
  if (steps.length === 0) return { status: 'failed', reason: 'changed-since-preview' }
  const plan: ChangePlan = { ...stored.plan, steps, bytes: steps.reduce((sum, step) => sum + step.bytes, 0) }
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
      reason: REASON,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  return outcome
}

export const tool: MainTool = {
  id: 'mac-leftovers',
  actions: { look, preview, move }
}
