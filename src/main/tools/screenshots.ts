import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyPlan, planFiles } from '../../core/changes'
import type { LedgerItem } from '../../core/ledger'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import { findScreenshots, readShotBytes, safeExportName, THUMB_MAX_BYTES, MAX_SHOT_BYTES, type Shot } from '../../core/screenshots'
import type { ChangePlan } from '../../core/types'

/*
 * The screenshot gallery. The window only sends item numbers from the last scan and plan ids from the last preview.
 * Card paths and computer folders stay in this process.
 */

/** Pictures shown as thumbnails in one scan. The rest are listed by name and time. */
const THUMBNAILS = 120
/** Most items one choice may hold. */
const MAX_CHOSEN = 5000
/** Previews kept at once. Each one is used by one delete and then dropped. */
const MAX_PREVIEWS = 20

/** The card paths of the last scan, by item number, for each card. Only the latest scan counts. */
const lastScan = new Map<string, Shot[]>()
/** Previews waiting for a delete, by plan id. */
const previews = new Map<string, { driveId: string; plan: ChangePlan; shots: Shot[] }>()

const scan: ToolAction = async (context) => {
  const found = await findScreenshots(context.drive, { signal: context.signal })
  lastScan.set(context.drive.id, found.shots)
  let thumbnails = 0
  const items: unknown[] = []
  for (const [id, shot] of found.shots.entries()) {
    const picture = thumbnails < THUMBNAILS ? await dataAddress(context, shot.path, THUMB_MAX_BYTES) : null
    if (picture !== null) thumbnails++
    items.push({
      id,
      console: shot.console,
      folder: shot.folder,
      game: shot.game,
      matched: shot.matched,
      name: shot.name,
      bytes: shot.bytes,
      taken: shot.taken,
      picture
    })
  }
  return { items, notes: found.notes }
}

/** One screenshot at full size, as a data address. Only for an item number from the last scan. */
const full: ToolAction = async (context, args) => {
  const shot = chosenShots(context, args, 1)[0]!
  return { picture: await dataAddress(context, shot.path, MAX_SHOT_BYTES) }
}

/**
 * Copies screenshots to a folder on the computer, under the names they have (characters Windows forbids become "_").
 * The card is only read. Each copy is checked against its original, byte for byte.
 */
const copy: ToolAction = async (context, args) => {
  const shots = chosenShots(context, args)
  const [folder] = await context.askOpen([], { folder: true })
  if (!folder) return { status: 'cancelled', copied: 0, failed: [] }
  let copied = 0
  const failed: string[] = []
  for (const shot of shots) {
    if (context.signal.aborted) break
    const source = await readShotBytes(context.drive, shot.path)
    if (!source) {
      failed.push(shot.name)
      continue
    }
    const wanted = safeExportName(shot.name)
    const target = await writeNew(folder, wanted, source)
    if (target === null) {
      failed.push(shot.name)
      continue
    }
    const back = await readFile(target.path).catch(() => null)
    if (!back || !sameBytes(back, source)) {
      failed.push(shot.name)
      continue
    }
    copied++
  }
  return { status: failed.length === 0 ? 'done' : 'partly', copied, failed }
}

/** Shows the exact screenshots a delete would move, before anything changes. */
const preview: ToolAction = async (context, args) => {
  const shots = chosenShots(context, args)
  // One games partition at a time, so each step maps back to exactly one screenshot.
  const partitionOf = (s: Shot) => s.path.slice(0, s.path.length - s.local.length)
  if (new Set(shots.map(partitionOf)).size > 1) {
    return { planId: null, files: [], bytes: 0, skipped: ['Choose screenshots from one card partition at a time.'] }
  }
  const plan = await planFiles(context.drive, shots.map((s) => s.path), titleFor(shots.length))
  if (plan.steps.length === 0) return { planId: null, files: [], bytes: 0, skipped: plan.skipped }
  const byLocal = new Map(shots.map((s) => [s.local, s]))
  const kept = plan.steps.map((step) => byLocal.get(step.from)).filter((s): s is Shot => s !== undefined)
  previews.set(plan.id, { driveId: context.drive.id, plan, shots: kept })
  while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
  return {
    planId: plan.id,
    files: kept.map((s) => ({ console: s.console, game: s.game, name: s.name, bytes: s.bytes })),
    bytes: plan.bytes,
    skipped: plan.skipped
  }
}

/** Moves the previewed screenshots into the archive. History can put them back. */
const remove: ToolAction = async (context, args) => {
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
  id: 'screenshots',
  actions: { scan, full, copy, preview, remove }
}

function titleFor(count: number): string {
  return `Delete ${count} ${count === 1 ? 'screenshot' : 'screenshots'}`
}

/** Item numbers from the window, checked against the last scan. Anything else is refused. */
function chosenShots(context: ToolContext, args: unknown, exactly?: number): Shot[] {
  const shots = lastScan.get(context.drive.id)
  if (!shots) throw new Error('Scan first')
  const ids = (args as { ids?: unknown } | null)?.ids
  if (!Array.isArray(ids) || ids.length > MAX_CHOSEN || (exactly !== undefined && ids.length !== exactly)) {
    throw new Error('Bad choice')
  }
  const seen = new Set<number>()
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= shots.length) throw new Error('Bad choice')
    seen.add(id)
  }
  return [...seen].map((id) => shots[id]!)
}

/**
 * One screenshot from the last scan, for making it a game's picture (screenshot-art). Only a number from the window is taken.
 * The shot is only read by the caller; it is never moved or changed here.
 */
export function shotForArt(driveId: string, id: number): Shot | null {
  const shots = lastScan.get(driveId)
  if (!shots || !Number.isSafeInteger(id) || id < 0 || id >= shots.length) return null
  return shots[id] ?? null
}

/** A screenshot as a data address, or null when it can't be shown. Read from the card here, never sent as a path. */
async function dataAddress(context: ToolContext, path: string, maxBytes: number): Promise<string | null> {
  const bytes = await readShotBytes(context.drive, path, maxBytes)
  if (!bytes) return null
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

/** Writes a new file in the folder, adding " (2)", " (3)"… rather than overwriting. Null when it can't. */
async function writeNew(folder: string, name: string, bytes: Uint8Array): Promise<{ path: string } | null> {
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let n = 1; n <= 100; n++) {
    const candidate = join(folder, n === 1 ? name : `${stem} (${n})${ext}`)
    try {
      await writeFile(candidate, bytes, { flag: 'wx' })
      return { path: candidate }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return null
    }
  }
  return null
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  return createHash('sha256').update(a).digest('hex') === createHash('sha256').update(b).digest('hex')
}
