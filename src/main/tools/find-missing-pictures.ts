import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, nativeImage, net } from 'electron'
import {
  createRuntime,
  fetchPicture,
  isArtKind,
  KIND_LABELS,
  prepareMissingPictures,
  PROBLEM_TEXT,
  scanMissingPictures,
  writePreparedRun,
  type ArtKind,
  type Converter,
  type FindPlan,
  type FinderDeps,
  type Runtime
} from '../../core/box-art-finder'
import { fitWithin } from '../../core/picture-change'
import { MAX_PICTURE_BATCH } from '../../core/changes'
import type { MainTool, ToolAction } from '../../core/tool-types'

/*
 * Find missing pictures. The window sends a kind of picture, a plan id from the last look-up, and game ids from that
 * look-up. Nothing goes to the network until the person presses the button, and then only to the Libretro picture server.
 * Plans stay here; the window only ever gets game ids, names and text.
 */

const MAX_PLANS = 5
const plans = new Map<string, { driveId: string; plan: FindPlan }>()
let runtime: Runtime | null = null

/** One runtime per session, so the request limit is shared by the look-up, the thumbnails and the apply. */
function shared(): Runtime {
  if (!runtime) {
    const deps: FinderDeps = {
      fetch: (url, init) => net.fetch(url, init),
      cacheDir: join(app.getPath('userData'), 'libretro-lists')
    }
    runtime = createRuntime(deps)
  }
  return runtime
}

/** Turns a JPEG, or a PNG that is too big, into a PNG no bigger than the largest side the card needs. */
const toPng: Converter = async (bytes, width, height) => {
  const image = nativeImage.createFromBuffer(Buffer.from(bytes))
  if (image.isEmpty()) return null
  const fit = fitWithin(width, height)
  const out = fit.width === width && fit.height === height ? image : image.resize({ width: fit.width, height: fit.height, quality: 'best' })
  const png = out.toPNG()
  return png.length > 0 ? new Uint8Array(png) : null
}

function kindOf(raw: unknown): ArtKind | null {
  if (typeof raw !== 'object' || raw === null) return null
  const kind = (raw as { kind?: unknown }).kind
  return isArtKind(kind) ? kind : null
}

function planFor(driveId: string, raw: unknown): FindPlan | null {
  if (typeof raw !== 'string') return null
  const saved = plans.get(raw)
  return saved && saved.driveId === driveId ? saved.plan : null
}

function gameIdsOf(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.slice(0, MAX_PICTURE_BATCH + 1) : raw
}

const scan: ToolAction = async (context, args) => {
  const kind = kindOf(args)
  if (!kind) return { problem: 'Choose a kind of picture first.' }
  const outcome = await scanMissingPictures(context.drive, kind, shared(), {
    signal: context.signal,
    onProgress: (done, total) => context.progress(done, total)
  })
  if (!outcome.ok) return { problem: PROBLEM_TEXT[outcome.reason] }
  const planId = randomUUID()
  plans.set(planId, { driveId: context.drive.id, plan: outcome.plan })
  while (plans.size > MAX_PLANS) plans.delete(plans.keys().next().value!)
  return {
    planId,
    kind,
    kindLabel: KIND_LABELS[kind],
    stopped: outcome.stopped,
    consoles: outcome.consoles.map((c) => ({ name: c.name, games: c.games, problem: c.problem ? PROBLEM_TEXT[c.problem] : null })),
    rows: outcome.rows.map((r) => ({
      gameId: r.gameId,
      title: r.title,
      console: r.consoleName,
      match: r.match && r.match.kind !== 'ambiguous' ? { kind: r.match.kind, picture: r.match.picture, ticked: r.match.ticked } : r.match ? { kind: 'ambiguous' as const } : null,
      problem: r.problem ? PROBLEM_TEXT[r.problem] : null
    }))
  }
}

/** One picture for the list, as a data address. Read from the server here; never a path. */
const thumb: ToolAction = async (context, args) => {
  const raw = (args ?? {}) as { planId?: unknown; gameId?: unknown }
  const plan = planFor(context.drive.id, raw.planId)
  const pick = plan && typeof raw.gameId === 'string' ? plan.picks.get(raw.gameId) : undefined
  const list = plan && pick ? plan.lists.get(pick.folder) : undefined
  if (!plan || !pick || !list || pick.picture === null) return { problem: 'Look again first.' }
  const got = await fetchPicture(shared(), list.system, plan.kind, pick.picture, list.names, context.signal)
  if (!got.ok) return { problem: PROBLEM_TEXT[got.reason] }
  const type = got.picture.type === 'png' ? 'image/png' : 'image/jpeg'
  return { src: `data:${type};base64,${Buffer.from(got.picture.bytes).toString('base64')}` }
}

const apply: ToolAction = async (context, args) => {
  const raw = (args ?? {}) as { planId?: unknown; gameIds?: unknown }
  const plan = planFor(context.drive.id, raw.planId)
  if (!plan || typeof raw.planId !== 'string') return { status: 'failed', problem: 'Look again first. Nothing was changed.' }
  const prepared = await prepareMissingPictures(context.drive, plan, gameIdsOf(raw.gameIds), shared(), toPng, context.signal)
  // The look-up is used once. A second press needs a new look-up, so the same plan can't write twice.
  plans.delete(raw.planId)
  if (!prepared.ok) return { status: 'failed', problem: PROBLEM_TEXT[prepared.reason] }
  const run = prepared.run
  const summary = (status: 'done' | 'partly' | 'failed' | 'none', problem?: string, undo?: string) => ({
    status,
    problem: problem ?? null,
    undo: undo ?? null,
    written: run.written.map((w) => ({ title: w.title, console: w.consoleName })),
    skipped: run.skipped.map((s) => ({ title: s.title, problem: PROBLEM_TEXT[s.problem] })),
    stopped: run.stopped
  })
  if (run.edits.length === 0) return summary('none')

  const outcome = await context.change(() => writePreparedRun(context.drive, run))
  const undo = 'changeId' in outcome ? outcome.changeId : undefined
  const status = outcome.status === 'done' ? 'done' : outcome.status === 'interrupted' ? 'partly' : 'failed'
  const problem =
    outcome.status === 'done'
      ? undefined
      : outcome.status === 'failed' && outcome.reason === 'changed-since-preview'
        ? PROBLEM_TEXT['changed-since-preview']
        : outcome.status === 'interrupted'
          ? 'The change stopped part way and could not be put back yet. Use History to finish undoing it.'
          : 'The pictures could not be written. Nothing was changed.'
  await context.record({
    action: 'repair',
    title: run.title,
    items: run.written.map((w) => ({ name: w.title, console: w.consoleName })),
    result: status === 'partly' ? 'partly' : status,
    reason: problem,
    undo
  })
  return summary(status, problem, undo)
}

export const tool: MainTool = {
  id: 'find-missing-pictures',
  actions: { scan, thumb, apply }
}
