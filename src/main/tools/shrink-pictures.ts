import { randomUUID } from 'node:crypto'
import { nativeImage } from 'electron'
import { orientPixels, orientedSize, type PictureHeader } from '../../core/personal-photos'
import {
  DEFAULT_SHRINK_SIZE,
  formatBytes,
  MAX_SHOWN_CHANGES,
  planShrink,
  prepareShrink,
  SHRINK_JPEG_QUALITY,
  SHRINK_SIZES,
  writeShrink,
  type PictureCodec,
  type ShrinkPlan,
  type ShrinkSize
} from '../../core/picture-shrink'
import type { MainTool, ToolAction } from '../../core/tool-types'
import { cardScreenSize } from '../../core/card-screen'
import { findBootPartition } from '../../core/scan'

/*
 * Make pictures smaller. The window sends a size (320 or 480) and a plan id from the last look. Plans stay here;
 * the window only ever gets names, paths on the card (as text) and sizes. One look is used for one change.
 */

const MAX_PLANS = 3
const plans = new Map<string, { driveId: string; plan: ShrinkPlan }>()

/**
 * The one resizer this app uses for pictures: the same nativeImage path as the picture change. The photo's rotation
 * mark is applied to the pixels first, so the copy needs no rotation tag. PNGs keep their transparency.
 */
const codec: PictureCodec = {
  decode(bytes, header) {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (image.isEmpty()) return null
    const size = image.getSize()
    return orientedSize(size.width, size.height, header.orientation)
  },
  resize(bytes, header: PictureHeader, to) {
    let image = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (image.isEmpty()) return null
    let size = image.getSize()
    if (header.orientation !== 1) {
      const turned = orientPixels(image.toBitmap(), size.width, size.height, header.orientation)
      image = nativeImage.createFromBitmap(Buffer.from(turned.px), { width: turned.width, height: turned.height })
      size = { width: turned.width, height: turned.height }
      if (image.isEmpty()) return null
    }
    const scaled = to.width === size.width && to.height === size.height ? image : image.resize({ width: to.width, height: to.height, quality: 'best' })
    const out = header.type === 'png' ? scaled.toPNG() : scaled.toJPEG(SHRINK_JPEG_QUALITY)
    return out.length > 0 ? new Uint8Array(out) : null
  }
}

function sizeOf(raw: unknown): ShrinkSize | null {
  return (SHRINK_SIZES as readonly number[]).includes(raw as number) ? (raw as ShrinkSize) : null
}

function planFor(driveId: string, raw: unknown): ShrinkPlan | null {
  if (typeof raw !== 'string') return null
  const saved = plans.get(raw)
  return saved && saved.driveId === driveId ? saved.plan : null
}

/** The handheld's screen size, read from the card's files in use. Null when it can't be read. Reads only. */
const screen: ToolAction = async (context) => {
  const boot = await findBootPartition(context.drive).catch(() => undefined)
  if (!boot?.mountPath) return { screen: null }
  return { screen: await cardScreenSize(boot.mountPath).catch(() => null) }
}

/** Preview: counts, the saving, the space check, and every picture left alone, with the reason. Reads only. */
const scan: ToolAction = async (context, args) => {
  const raw = (args ?? {}) as { size?: unknown }
  const size = sizeOf(raw.size) ?? DEFAULT_SHRINK_SIZE
  const result = await planShrink(context.drive, size, codec, {
    signal: context.signal,
    onProgress: (done, total) => context.progress(done, total)
  })
  if (!result.ok) return result.reason === 'stopped' ? { ok: false, reason: 'cancelled' } : { problem: result.reason }
  const planId = randomUUID()
  plans.set(planId, { driveId: context.drive.id, plan: result.plan })
  while (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value!)
  const p = result.plan
  return {
    planId,
    size,
    counts: p.counts,
    batchCount: p.batch.length,
    left: p.left,
    batchLimit: MAX_SHOWN_CHANGES,
    aboutSaved: formatBytes(p.aboutSaved),
    needed: formatBytes(p.needBytes),
    free: p.freeBytes === null ? null : formatBytes(p.freeBytes),
    enoughSpace: p.freeBytes === null ? null : p.freeBytes >= p.needBytes,
    consoleProblems: p.consoleProblems,
    rows: p.rows.map((r) => ({
      path: r.path,
      console: r.console,
      name: r.name,
      games: r.games,
      state: r.state,
      reason: r.reason,
      before: r.before,
      after: r.after,
      bytes: formatBytes(r.bytes),
      aboutAfter: formatBytes(r.aboutAfter)
    }))
  }
}

/** Makes the planned pictures smaller as one change. Copies are made first, outside the busy flag; the write is one change. */
const apply: ToolAction = async (context, args) => {
  const raw = (args ?? {}) as { planId?: unknown }
  const plan = planFor(context.drive.id, raw.planId)
  if (!plan || typeof raw.planId !== 'string') return { status: 'failed', problem: 'Look again first. Nothing was changed.' }
  // A plan is used once: a second press needs a new look, so the same pictures can't be written twice.
  plans.delete(raw.planId)
  const prepared = await prepareShrink(context.drive, plan, codec, context.signal)
  if (!prepared.ok) return { status: prepared.reason === 'stopped' ? 'stopped' : 'failed', problem: prepared.message }
  if (prepared.edits.length === 0) return { status: 'none', problem: 'No picture could be made smaller. Nothing was changed.', skipped: prepared.skipped }
  const title = `Make ${prepared.edits.length} ${prepared.edits.length === 1 ? 'picture' : 'pictures'} smaller (${plan.size} px)`
  const outcome = await context.change(() => writeShrink(context.drive, plan, prepared, title))
  const undo = 'changeId' in outcome ? outcome.changeId : undefined
  if (outcome.status === 'done') {
    await context.record({ action: 'repair', title, items: prepared.edits.map((e) => ({ name: e.path })), result: 'done', undo })
    return { status: 'done', files: outcome.files, saved: formatBytes(outcome.savedBytes), undo, skipped: outcome.skipped }
  }
  const problem =
    outcome.status === 'no-space'
      ? `The card needs about ${formatBytes(outcome.needBytes)} free for the copies and has ${formatBytes(outcome.freeBytes)}. Nothing was changed.`
      : outcome.status === 'changed'
        ? 'A picture changed after the preview. Nothing was changed. Look again.'
        : outcome.status === 'partly'
          ? outcome.reason
          : outcome.status === 'failed'
            ? outcome.reason
            : 'The pictures could not be changed.'
  await context.record({ action: 'repair', title, items: [], result: outcome.status === 'partly' ? 'partly' : 'failed', reason: problem, undo })
  return { status: outcome.status === 'partly' ? 'partly' : 'failed', problem, undo: undo ?? null }
}

export const tool: MainTool = {
  id: 'shrink-pictures',
  actions: { scan, apply, screen }
}
