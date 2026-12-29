import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { crc32 } from 'node:zlib'
import { nativeImage } from 'electron'
import { applyPlan, applyStreamedFiles, planFiles, type StreamedFile } from '../../core/changes'
import { identifySystem } from '../../core/identify'
import type { LedgerItem } from '../../core/ledger'
import {
  existingPhotoNames,
  freeOnGames,
  listPhotos,
  MAX_BATCH_BYTES,
  MAX_PICKED,
  MAX_SOURCE_BYTES,
  nextPhotoNumber,
  onBlackScreen,
  orientPixels,
  photoCardPath,
  photoViewingNote,
  placement,
  readPictureHeader,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  spaceNeeded,
  type FitMode,
  type PhotoListing
} from '../../core/personal-photos'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import { findBootPartition, scanBoot } from '../../core/scan'
import type { ChangePlan, SystemFamily } from '../../core/types'

/*
 * Personal photos. The window sends a fit or fill choice, numbers from the last list, plan ids, and nothing else.
 * Paths stay in this process. Every copy is a freshly made JPG at screen size, so the original's camera and location
 * data is never copied.
 */

const JPEG_QUALITY = 85
const MAX_PREVIEWS = 20

interface Prepared {
  driveId: string
  /** Card path and bytes for each copy, in order. */
  copies: { path: string; name: string; data: Buffer }[]
}

/** The last list for each card: names by number, so the window never sends a name. */
const lastList = new Map<string, string[]>()
/** The one prepared copy waiting for "add". Only the latest is kept. */
/** The last prepared copy per card. Each card keeps its own. */
const pending = new Map<string, { planId: string; prepared: Prepared }>()
/** Removal previews waiting for "remove", by plan id. */
const removals = new Map<string, { driveId: string; plan: ChangePlan }>()

/** Which system the card holds, for the viewing note. Reads only; unknown when it can't tell. */
async function cardFamily(context: ToolContext): Promise<SystemFamily> {
  try {
    const boot = await findBootPartition(context.drive).catch(() => undefined)
    const hasBootIni = boot?.mountPath ? (await scanBoot(boot.mountPath)).hasBootIni : false
    return identifySystem(context.drive.partitions, hasBootIni).family
  } catch {
    return 'unknown'
  }
}

const list: ToolAction = async (context) => {
  const result: PhotoListing = await listPhotos(context.drive)
  lastList.set(
    context.drive.id,
    result.photos.map((p) => p.name)
  )
  return {
    ...result,
    viewing: photoViewingNote(await cardFamily(context)),
    photos: result.photos.map((p, id) => ({ id, name: p.name, bytes: p.bytes }))
  }
}

/** Pictures the person chose in a dialog. Their paths are read here and never sent back. */
const chooseFiles: ToolAction = async (context, args) => {
  const mode = fitMode(args)
  const picked = await context.askOpen(['jpg', 'jpeg', 'png'], { many: true })
  const inputs: { name: string; data: Buffer | null; reason?: string }[] = []
  let total = 0
  for (const path of picked.slice(0, MAX_PICKED)) {
    const name = basename(path)
    try {
      const info = await stat(path)
      if (info.size > MAX_SOURCE_BYTES) {
        inputs.push({ name, data: null, reason: 'is too big to use.' })
        continue
      }
      if (total + info.size > MAX_BATCH_BYTES) {
        inputs.push({ name, data: null, reason: 'is left out of this batch. Choose it again next.' })
        continue
      }
      total += info.size
      inputs.push({ name, data: await readFile(path) })
    } catch {
      inputs.push({ name, data: null, reason: "couldn't be read." })
    }
  }
  if (picked.length > MAX_PICKED) {
    for (const path of picked.slice(MAX_PICKED)) inputs.push({ name: basename(path), data: null, reason: 'is left out. Choose at most 50 at a time.' })
  }
  return prepare(context, inputs, mode)
}

async function prepare(context: ToolContext, inputs: { name: string; data: Buffer | null; reason?: string }[], mode: FitMode) {
  const names = await existingPhotoNames(context.drive)
  if (names === null) {
    return noPlan(context.drive.id, [{ name: 'The photos folder', reason: "couldn't be read, so nothing was copied." }])
  }
  const skipped: { name: string; reason: string }[] = []
  const converted: { name: string; data: Buffer }[] = []
  for (const input of inputs) {
    if (input.data === null) {
      skipped.push({ name: input.name, reason: input.reason ?? "couldn't be read." })
      continue
    }
    const result = convertPicture(input.data, mode)
    if ('reason' in result) skipped.push({ name: input.name, reason: result.reason })
    else converted.push({ name: input.name, data: result.jpeg })
  }
  if (converted.length === 0) return noPlan(context.drive.id, skipped)

  const needed = converted.reduce((sum, c) => sum + c.data.length, 0)
  const free = await freeOnGames(context.drive)
  if (free === null) return noPlan(context.drive.id, [...skipped, { name: '', reason: "couldn't tell how much space the card has, so nothing was copied." }])
  if (free < spaceNeeded(needed)) {
    return noPlan(context.drive.id, [
      ...skipped,
      {
        name: '',
        reason: `The copies need ${mb(needed)} and the card has ${mb(free)} free. Free some space and try again.`
      }
    ])
  }

  let number = nextPhotoNumber(names)
  const copies = converted.map((c) => {
    const path = photoCardPath(number)
    number += 1
    return { path, name: c.name, data: c.data }
  })
  const planId = randomUUID()
  pending.set(context.drive.id, { planId, prepared: { driveId: context.drive.id, copies: copies.map((c) => ({ path: c.path, name: c.name, data: c.data })) } })
  return {
    planId,
    files: copies.map((c) => ({ from: c.name, copy: c.path.slice(c.path.lastIndexOf('/') + 1), bytes: c.data.length })),
    bytes: needed,
    freeBytes: free,
    skipped
  }
}

function noPlan(driveId: string, skipped: { name: string; reason: string }[]) {
  pending.delete(driveId)
  return { planId: null, files: [], bytes: 0, freeBytes: null, skipped }
}

/** Decodes, turns upright, fits or fills to the screen, and writes a fresh JPG. Returns a reason instead of throwing. */
function convertPicture(data: Buffer, mode: FitMode): { jpeg: Buffer } | { reason: string } {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const header = readPictureHeader(bytes)
  if (header === null) return { reason: "isn't a JPG or PNG picture, or it is damaged. It was skipped." }
  if ('refused' in header) return { reason: `${header.refused}. It was skipped.` }

  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) return { reason: "couldn't be opened. It was skipped. Save it as a JPG or PNG and try again." }
  const raw = image.getSize()
  if (raw.width !== header.width || raw.height !== header.height) {
    return { reason: "couldn't be read the same way twice. It was skipped." }
  }
  const pixels = orientPixels(image.toBitmap(), raw.width, raw.height, header.orientation)
  const upright = nativeImage.createFromBitmap(Buffer.from(pixels.px), { width: pixels.width, height: pixels.height })
  const place = placement(pixels.width, pixels.height, mode)
  const scaled = upright.resize({ width: place.width, height: place.height, quality: 'best' }).toBitmap()
  const screen = onBlackScreen(new Uint8Array(scaled.buffer, scaled.byteOffset, scaled.byteLength), place)
  const picture = nativeImage.createFromBitmap(Buffer.from(screen), { width: SCREEN_WIDTH, height: SCREEN_HEIGHT })
  const jpeg = picture.toJPEG(JPEG_QUALITY)
  if (jpeg.length === 0) return { reason: "couldn't be saved. It was skipped." }
  return { jpeg }
}

const add: ToolAction = async (context, args) => {
  const planId = planIdOf(args)
  const stored = pending.get(context.drive.id)
  if (!stored || stored.planId !== planId || stored.prepared.driveId !== context.drive.id) throw new Error('Prepare again first')
  pending.delete(context.drive.id)
  const { copies } = stored.prepared
  const title = copies.length === 1 ? `Copy a picture for the handheld: ${copies[0]!.name}` : `Copy ${copies.length} pictures for the handheld`
  const streamed: StreamedFile[] = copies.map((c) => ({
    path: c.path,
    bytes: c.data.length,
    crc32: crc32(c.data),
    open: async () =>
      (async function* () {
        yield c.data
      })()
  }))
  const outcome = await context.change(() =>
    applyStreamedFiles(context.drive, streamed, title, (p) => context.progress(p.done, p.total), context.signal)
  )
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    const items: LedgerItem[] = copies.slice(0, 200).map((c) => ({ name: c.name, to: c.path }))
    await context.record({
      action: 'copy',
      title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  lastList.delete(context.drive.id)
  return outcome
}

const previewRemove: ToolAction = async (context, args) => {
  const names = photoNames(context, args)
  const plan = await planFiles(
    context.drive,
    names.map((n) => `photos/${n}`),
    `Set aside ${names.length} ${names.length === 1 ? 'picture' : 'pictures'} for the handheld`
  )
  if (plan.steps.length === 0) return { planId: null, files: 0, bytes: 0, skipped: plan.skipped }
  removals.set(plan.id, { driveId: context.drive.id, plan })
  while (removals.size > MAX_PREVIEWS) removals.delete(removals.keys().next().value!)
  return { planId: plan.id, files: plan.steps.length, bytes: plan.bytes, skipped: plan.skipped }
}

const remove: ToolAction = async (context, args) => {
  const planId = planIdOf(args)
  const stored = removals.get(planId)
  if (!stored || stored.driveId !== context.drive.id) throw new Error('Preview again first')
  removals.delete(planId)
  const outcome = await context.change(() => applyPlan(context.drive, stored.plan))
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    const items: LedgerItem[] = stored.plan.steps.slice(0, 200).map((step) => ({
      name: step.from.slice(step.from.lastIndexOf('/') + 1),
      from: step.from,
      to: step.to
    }))
    await context.record({
      action: 'set-aside',
      title: stored.plan.title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  lastList.delete(context.drive.id)
  return outcome
}

export const tool: MainTool = {
  id: 'personal-photos',
  actions: { list, chooseFiles, add, previewRemove, remove }
}

function fitMode(args: unknown): FitMode {
  const mode = (args as { mode?: unknown } | null)?.mode
  if (mode === 'fit' || mode === 'fill') return mode
  throw new Error('Bad choice')
}

function planIdOf(args: unknown): string {
  const id = (args as { planId?: unknown } | null)?.planId
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw new Error('Bad choice')
  return id
}

/** Names from the last list, by number. Anything else is refused. */
function photoNames(context: ToolContext, args: unknown): string[] {
  const names = lastList.get(context.drive.id)
  if (!names) throw new Error('Look at the list first')
  const ids = (args as { ids?: unknown } | null)?.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 2000) throw new Error('Bad choice')
  const seen = new Set<number>()
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= names.length) throw new Error('Bad choice')
    seen.add(id)
  }
  return [...seen].map((id) => names[id]!)
}

function mb(bytes: number): string {
  return `${Math.max(0.1, Math.round((bytes / (1024 * 1024)) * 10) / 10).toLocaleString()} MB`
}
