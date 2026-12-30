/**
 * "Ports". Lists the ports on the card with their sizes and what is missing. Each port can be backed up to this
 * computer (checked by reading the copies back), or set aside (moved into the card's archive, never deleted, and
 * undone in History). Updates stay with PortMaster on the handheld.
 *
 * The window sends row ids and the list signature it was shown, never paths. Card and computer paths stay here.
 * Every action checks the card first (checkDrive, inside core), and a changed list is refused until it is listed again.
 */
import { randomBytes } from 'node:crypto'
import type { ChangePlan } from '../../core/types'
import { backupPort, instructionsOf, listCardPorts, previewSetAside, setAsideApply } from '../../core/ports-actions'
import type { PortRow } from '../../core/ports'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

interface Listing {
  rows: PortRow[]
  signature: string
}

const listings = new Map<string, Listing>()
const plans = new Map<string, { driveId: string; plan: ChangePlan; names: string[]; rows: PortRow[] }>()
const MAX_PLANS = 20

function signatureOf(rows: PortRow[]): string {
  return rows.map((r) => [r.name, r.script ?? '', r.folder ?? '', r.bytes ?? '', r.status, r.problems.join(',')].join('|')).join('\n')
}

function ids(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500) return null
  const out: number[] = []
  for (const v of raw) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) return null
    out.push(v)
  }
  return [...new Set(out)]
}

/** The row the window named, if the list it saw is still the list on the card. */
function rowFor(driveId: string, id: unknown, signature: unknown): PortRow | null {
  const listing = listings.get(driveId)
  if (!listing || typeof signature !== 'string' || signature !== listing.signature) return null
  if (typeof id !== 'number' || !Number.isSafeInteger(id)) return null
  return listing.rows[id] ?? null
}

const list: ToolAction = async (context: ToolContext) => {
  const found = await listCardPorts(context.drive)
  if (!found.ok) return { status: 'refused', reason: found.reason }
  const rows = found.rows
  const signature = signatureOf(rows)
  listings.set(context.drive.id, { rows, signature })
  return {
    status: 'listed',
    signature,
    folderFound: found.folderFound,
    complete: found.complete,
    unreadable: found.unreadable.length,
    leftoverSaves: found.leftoverSaves,
    rows: rows.map((r, id) => ({
      id,
      name: r.name,
      bytes: r.bytes,
      fileCount: r.fileCount,
      status: r.status,
      problems: r.problems,
      missingItems: r.missingItems,
      hasScript: r.script !== null,
      hasFolder: r.folder !== null,
      canSetAside: r.status !== 'unknown' || (r.script !== null && r.folder !== null)
    }))
  }
}

const instructions: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { id?: unknown; signature?: unknown }
  const row = rowFor(context.drive.id, a.id, a.signature)
  if (!row) return { status: 'refused', reason: 'The list changed. Show the ports again.' }
  const text = await instructionsOf(context.drive, row)
  return { status: 'shown', text }
}

const backup: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { id?: unknown; signature?: unknown }
  const row = rowFor(context.drive.id, a.id, a.signature)
  if (!row) return { status: 'refused', reason: 'The list changed. Show the ports again.' }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const result = await backupPort(context.drive, context.vault, row, stamp, context.signal)
  await context.record({
    action: 'copy',
    title: `Backed up port ${row.name}`,
    items: [{ name: row.name }],
    result: result.ok ? 'done' : 'failed',
    reason: result.ok ? undefined : result.reason ?? undefined
  })
  return result.ok
    ? { status: 'done', files: result.files, bytes: result.bytes, folder: result.folder }
    : { status: 'failed', reason: result.reason }
}

const preview: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { ids?: unknown; signature?: unknown }
  const chosen = ids(a.ids)
  if (!chosen) return { status: 'refused', reason: 'Choose one or more ports.' }
  const listing = listings.get(context.drive.id)
  if (!listing || a.signature !== listing.signature) return { status: 'refused', reason: 'The list changed. Show the ports again.' }
  const rows: PortRow[] = []
  for (const id of chosen) {
    const row = listing.rows[id]
    if (!row) return { status: 'refused', reason: 'The list changed. Show the ports again.' }
    rows.push(row)
  }
  const result = await previewSetAside(context.drive, rows, 'Set aside ports')
  if (!result.ok) return { status: 'refused', reason: result.reason }
  if (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value!)
  const planId = randomBytes(8).toString('hex')
  plans.set(planId, { driveId: context.drive.id, plan: result.plan, names: result.names, rows })
  return {
    status: 'previewed',
    planId,
    names: result.names,
    keptSaves: result.keptSaves,
    bytes: result.plan.bytes,
    files: result.plan.steps.length,
    skipped: result.plan.skipped
  }
}

/** True when two plans move the same files (compared by where each one starts). */
function sameFiles(a: { from: string }[], b: { from: string }[]): boolean {
  const x = a.map((s) => s.from).sort()
  const y = b.map((s) => s.from).sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

const apply: ToolAction = async (context, args) => {
  const a = (args ?? {}) as { planId?: unknown }
  const entry = typeof a.planId === 'string' ? plans.get(a.planId) : undefined
  if (!entry || entry.driveId !== context.drive.id) return { status: 'refused', reason: 'Preview the ports again first.' }
  plans.delete(a.planId as string)
  // A file added to a port after the preview is not in the plan: the set-aside would leave it behind while the
  // screen says the port was set aside. So the same ports are worked out again, and the set-aside waits for a new preview.
  const again = await previewSetAside(context.drive, entry.rows, 'Set aside ports')
  if (!again.ok || !sameFiles(again.plan.steps, entry.plan.steps)) {
    return { status: 'refused', reason: 'The ports changed after the preview. Nothing was set aside. Preview them again.' }
  }
  const outcome = await context.change(() => setAsideApply(context.drive, entry.plan))
  const done = outcome.status === 'done'
  await context.record({
    action: 'set-aside',
    title: entry.plan.title,
    items: entry.names.map((name) => ({ name })),
    result: done ? 'done' : outcome.status === 'interrupted' ? 'partly' : 'failed',
    undo: 'History',
    reason: done ? undefined : 'The set-aside did not finish. Open History to see what changed.'
  })
  listings.delete(context.drive.id)
  return done
    ? { status: 'done', names: entry.names }
    : { status: 'failed', reason: 'The set-aside did not finish. Open History to see what changed.' }
}

export const tool: MainTool = {
  id: 'ports',
  actions: { list, instructions, backup, preview, apply }
}
