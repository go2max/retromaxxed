import { isDifferentCard } from '../../core/different-card'
import type { Drive } from '../../core/types'
import { markNeverIndex } from '../../core/never-index'
import { checkFilled, forgetRows, planFill, planFillFromCopy, runFill, setAsideRows, type CheckRow, type FillPlan } from '../../core/fill-card'
import { gamesPartitions } from '../../core/scan'
import { recordFill } from './card-health'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

/*
 * Fill this card from a folder (issue #349). The window sends choices and ids only: the folder the person picked, and
 * every path, stay in this process. Names from the card and from the folder are shown as text.
 *
 * Actions:
 *   pick    asks for a folder (the system's dialog), reads it, returns the preview. Read only.
 *   run     copies the ticked sections, or only the saves ("saves") or the rest ("rest"). Changes the card.
 *   check   reads every file the record lists, again. Read only. Four at a time, stoppable.
 *   again   sets aside the chosen files that differ, so the next run copies them again. Saves are asked, not moved.
 */

const plans = new Map<string, { id: string; plan: FillPlan; card: Drive }>()
const lastCheck = new Map<string, CheckRow[]>()
const MAX_LISTED = 200
const MAX_CHOSEN = 20000

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function cardRoot(context: ToolContext): string | null {
  return gamesPartitions(context.drive)[0]?.mountPath ?? null
}

/** What the window may see of a plan: names, counts and sizes. Never the folder or the card's path. */
function viewOf(plan: FillPlan) {
  return {
    refusal: plan.refusal,
    sections: plan.sections.map((s) => ({
      key: s.key,
      name: s.name,
      isConsole: s.isConsole,
      files: s.files,
      bytes: s.bytes,
      kinds: s.kinds,
      alreadyOnCard: s.alreadyOnCard,
      differentOnCard: s.differentOnCard,
      doneEarlier: s.doneEarlier,
      leftOutReason: s.leftOutReason
    })),
    leftOut: plan.leftOut.slice(0, MAX_LISTED),
    leftOutCount: plan.leftOutCount,
    notes: plan.notes,
    neededBytes: plan.neededBytes,
    blockBytes: plan.blockBytes,
    freeBytes: plan.freeBytes,
    marginBytes: plan.marginBytes,
    shortBytes: plan.shortBytes
  }
}

const MESSAGES: Record<string, string> = {
  full: 'The card is full. Untick a console, or use a bigger card. Files already copied are kept.',
  cancelled: 'Stopped. Files already copied are kept. Go on later to carry on.',
  removed: 'The card or the folder was taken out. Files already copied are kept.',
  'not-allowed': 'Nothing was copied. The card or the folder is not allowed.',
  other: "That didn't work. Files already copied are kept. Go on later to carry on."
}

/** What the person chose on the page: a folder on this computer, or a copy of the old card (a file, by content). */
function pickKind(args: unknown): 'folder' | 'copy' {
  if (args === undefined || args === null) return 'folder'
  if (typeof args !== 'object') throw new Error('Bad request')
  const kind = (args as Record<string, unknown>).kind
  if (kind === undefined || kind === 'folder') return 'folder'
  if (kind === 'copy') return 'copy'
  throw new Error('Bad choice')
}

const pick: ToolAction = async (context, args) => {
  const kind = pickKind(args)
  const root = cardRoot(context)
  const chosen = kind === 'copy' ? await context.askOpen(['img', '*']) : await context.askOpen([], { folder: true })
  const [picked] = chosen
  if (!picked) return { cancelled: true }
  if (!root) {
    return { refusal: "The card's games folder couldn't be found. Plug the card in again.", sections: [], leftOut: [], leftOutCount: 0, notes: [], neededBytes: 0, blockBytes: 0, freeBytes: null, marginBytes: 0, shortBytes: null }
  }
  // Release the copy of the plan being replaced, so no copy file stays open.
  await plans.get(context.drive.id)?.plan.closeSource?.().catch(() => undefined)
  const plan = kind === 'copy' ? await planFillFromCopy(picked, root) : await planFill(picked, root)
  const id = newId()
  plans.set(context.drive.id, { id, plan, card: context.drive })
  lastCheck.delete(context.drive.id)
  return { cancelled: false, planId: id, ...viewOf(plan) }
}

function readRunArgs(args: unknown): { planId: string; sections: string[]; part: 'saves' | 'rest' | 'all' } {
  if (!args || typeof args !== 'object') throw new Error('Bad request')
  const a = args as Record<string, unknown>
  if (typeof a.planId !== 'string') throw new Error('Preview again first')
  if (!Array.isArray(a.sections) || a.sections.length > MAX_CHOSEN || !a.sections.every((k) => typeof k === 'string')) {
    throw new Error('Bad choice')
  }
  const part = a.part === 'saves' || a.part === 'rest' ? a.part : 'all'
  return { planId: a.planId, sections: a.sections as string[], part }
}

const run: ToolAction = async (context, args) => {
  const { planId, sections, part } = readRunArgs(args)
  const held = plans.get(context.drive.id)
  // With one reader every card can have the same id: a plan made for one card is never run on another.
  if (!held || held.id !== planId || isDifferentCard(held.card, context.drive)) throw new Error('Preview again first')
  const known = new Set(held.plan.sections.map((s) => s.key))
  if (!sections.every((k) => known.has(k))) throw new Error('Bad choice')
  const began = Date.now()
  const { outcome, doneEarlier } = await context.change(async () => {
    // Right after the card is mounted: keep Spotlight from indexing it. Only on macOS; a failure is not a reason to stop.
    const root = cardRoot(context)
    if (root) await markNeverIndex(root).catch(() => 'failed' as const)
    return runFill(held.plan, {
      selected: sections,
      part,
      signal: context.signal,
      onProgress: (p) => context.progress(p.bytes, p.totalBytes, { done: p.files, total: p.totalFiles })
    })
  }
  )
  const done = outcome.status === 'done'
  await recordFill(context.drive, done, outcome.copied ?? 0, began)
  await context.record({
    action: 'copy',
    title: 'Filled the card from a folder',
    items: [],
    result: done ? (outcome.problems.length ? 'partly' : 'done') : 'failed',
    reason: done ? undefined : 'Some files were not copied. Going on later carries on.'
  })
  if (done) {
    return {
      status: 'done',
      part,
      copied: outcome.copied,
      skipped: outcome.skipped,
      bytes: outcome.bytes,
      doneEarlier,
      problems: outcome.problems.slice(0, 50),
      message: ''
    }
  }
  return {
    status: outcome.reason === 'cancelled' ? 'stopped' : 'failed',
    part,
    copied: outcome.copied,
    doneEarlier,
    problems: [],
    message: MESSAGES[outcome.reason] ?? MESSAGES.other
  }
}

const check: ToolAction = async (context) => {
  const root = cardRoot(context)
  if (!root) throw new Error('The games folder was not found.')
  const expected = plans.get(context.drive.id)?.plan.jobs.map((j) => j.rel)
  const result = await checkFilled(root, {
    signal: context.signal,
    expected,
    onProgress: (done, total) => context.progress(done, total)
  })
  lastCheck.set(context.drive.id, result.rows)
  const count = (s: string) => result.rows.filter((r) => r.status === s).length
  return {
    checked: result.checked,
    notRecorded: result.notRecorded,
    stopped: result.stopped,
    fine: count('fine'),
    differs: count('differs'),
    changedSinceCopy: count('changed-since-copy'),
    missing: count('missing'),
    unreadable: count('unreadable'),
    // The rows that are not fine, by position, so the window can name them back (ids, not paths).
    rows: result.rows
      .map((r, index) => ({ index, rel: r.rel, status: r.status, kind: r.kind }))
      .filter((r) => r.status !== 'fine')
      .slice(0, MAX_LISTED),
    note:
      'The surest check is after the card is taken out and put back in: the computer may answer from its memory.'
  }
}

const again: ToolAction = async (context, args) => {
  const rows = lastCheck.get(context.drive.id)
  if (!rows) throw new Error('Check again first')
  const a = (args ?? {}) as { indices?: unknown }
  if (!Array.isArray(a.indices) || !a.indices.every((i) => Number.isInteger(i) && i >= 0 && i < rows.length)) {
    throw new Error('Bad choice')
  }
  const chosen = [...new Set(a.indices as number[])].map((i) => rows[i]!)
  const root = cardRoot(context)
  if (!root) throw new Error('The games folder was not found.')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const result = await context.change(async () => {
    const set = await setAsideRows(root, chosen, stamp)
    const missing = chosen.filter((r) => r.status === 'missing')
    const forgotten = await forgetRows(root, missing)
    return { ...set, forgotten }
  })
  lastCheck.delete(context.drive.id)
  await context.record({
    action: 'copy',
    title: 'Set aside files that differ, to copy them again',
    items: [],
    result: result.failed.length ? 'partly' : 'done',
    reason: result.asks.length ? 'Saves and gamelists that changed were left alone; asked.' : undefined
  })
  return {
    movedCount: result.movedRels.length,
    asks: result.asks.slice(0, MAX_LISTED),
    failed: result.failed.slice(0, MAX_LISTED),
    forgotten: result.forgotten
  }
}

export const tool: MainTool = {
  id: 'fill-from-folder',
  actions: { pick, run, check, again }
}
