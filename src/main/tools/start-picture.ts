import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { nativeImage } from 'electron'
import { orientPixels, readPictureHeader, MAX_SOURCE_BYTES } from '../../core/personal-photos'
import {
  applyStartLogo,
  GUESS_SHAPE,
  logoPlacement,
  parseFit,
  parseTurn,
  readStartLogo,
  renderLogo,
  planStartLogo,
  shownSize,
  type LogoShape,
  type Pixels
} from '../../core/start-logo'
import type { LedgerItem } from '../../core/ledger'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

/*
 * The start-up picture (logo.bmp on the BOOT partition, issue #38). The window sends a fit or fill choice, a turn, a
 * guess flag and a plan id, never a path. The picture the person chose stays in this process; the window gets only
 * PNG previews, which are made from pixels here.
 */

/** The picture the person chose, decoded and turned upright. Only the latest is kept, for the card it was chosen for. */
/** The last picture per card. A second card's pick doesn't replace the first. */
const picked = new Map<string, { driveId: string; pixels: Pixels }>()

function pngBase64(pixels: Pixels): string {
  const image = nativeImage.createFromBitmap(Buffer.from(pixels.px), { width: pixels.width, height: pixels.height })
  return image.toPNG().toString('base64')
}

/** The card's logo.bmp as it is now, for the "current" preview. Null when there is none to show. */
const status: ToolAction = async (context) => {
  const found = await readStartLogo(context.drive)
  if (found.state === 'found') {
    return {
      state: 'found',
      shape: found.shape,
      bytes: found.bytes,
      bmpsFolder: found.bmpsFolder,
      freeBytes: found.freeBytes,
      current: pngBase64(found.pixels)
    }
  }
  if (found.state === 'missing') return { state: 'missing', bmpsFolder: found.bmpsFolder, freeBytes: found.freeBytes, guess: GUESS_SHAPE }
  if (found.state === 'refused') return { state: 'refused', reason: found.reason, bmpsFolder: found.bmpsFolder }
  if (found.state === 'unreadable') return { state: 'unreadable', reason: found.reason }
  return { state: 'no-boot' }
}

/** One picture from the computer, decoded and turned upright (its EXIF turn). Refused in plain words when it can't be read. */
const choose: ToolAction = async (context: ToolContext) => {
  picked.delete(context.drive.id)
  const [path] = await context.askOpen(['jpg', 'jpeg', 'png'])
  if (!path) return { ok: false, reason: 'cancelled' }
  const name = basename(path)
  let info
  try {
    info = await stat(path)
  } catch {
    return { ok: false, reason: 'unreadable', message: `${name} couldn't be read.` }
  }
  if (info.size > MAX_SOURCE_BYTES) return { ok: false, reason: 'unreadable', message: `${name} is too big to use.` }
  const data = await readFile(path)
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const header = readPictureHeader(bytes)
  if (header === null) return { ok: false, reason: 'unreadable', message: `${name} isn't a JPG or PNG picture, or it is damaged.` }
  if ('refused' in header) return { ok: false, reason: 'unreadable', message: `${name} ${header.refused}.` }
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) return { ok: false, reason: 'unreadable', message: `${name} couldn't be opened. Save it as a JPG or PNG and try again.` }
  const raw = image.getSize()
  if (raw.width !== header.width || raw.height !== header.height) {
    return { ok: false, reason: 'unreadable', message: `${name} couldn't be read the same way twice.` }
  }
  const upright = orientPixels(image.toBitmap(), raw.width, raw.height, header.orientation)
  picked.set(context.drive.id, { driveId: context.drive.id, pixels: { px: upright.px, width: upright.width, height: upright.height } })
  return { ok: true, width: upright.width, height: upright.height }
}

/** Makes the new picture for the card's shape, and says what it would do. Writes nothing. */
const preview: ToolAction = async (context, args) => {
  const fit = parseFit((args as { fit?: unknown } | null)?.fit)
  const turn = parseTurn((args as { turn?: unknown } | null)?.turn)
  const guess = (args as { guess?: unknown } | null)?.guess === true
  if (!fit || turn === null) throw new Error('Bad choice')
  const held = picked.get(context.drive.id)
  if (!held || held.driveId !== context.drive.id) throw new Error('Choose a picture first')
  const found = await readStartLogo(context.drive)
  if (found.state === 'no-boot' || found.state === 'unreadable' || found.state === 'refused') {
    return { blocked: found.state === 'no-boot' ? 'This card has no single BOOT partition, so nothing was changed.' : found.reason }
  }
  if (found.state === 'missing' && !guess) {
    return { needsGuess: true, guess: GUESS_SHAPE, bmpsFolder: found.bmpsFolder, freeBytes: found.freeBytes }
  }
  const shape: LogoShape = found.state === 'found' ? found.shape : GUESS_SHAPE
  const source = held.pixels
  const place = logoPlacement(source.width, source.height, fit, shape, turn)
  const scaled = nativeImage
    .createFromBitmap(Buffer.from(source.px), { width: source.width, height: source.height })
    .resize({ width: place.width, height: place.height, quality: 'best' })
    .toBitmap()
  const rendered = renderLogo(
    { px: new Uint8Array(scaled.buffer, scaled.byteOffset, scaled.byteLength), width: place.width, height: place.height },
    place,
    shape,
    turn
  )
  const plan = await planStartLogo(context.drive, { stored: rendered.stored, guessed: found.state === 'missing' })
  if (plan.blocked) return { blocked: plan.blocked, bmpsFolder: plan.bmpsFolder, freeBytes: plan.freeBytes, neededBytes: plan.neededBytes }
  return {
    planId: plan.planId,
    shape: plan.shape,
    guessed: plan.guessed,
    bytes: plan.bytes,
    neededBytes: plan.neededBytes,
    freeBytes: plan.freeBytes,
    bmpsFolder: plan.bmpsFolder,
    notes: plan.notes,
    asStored: pngBase64(rendered.stored),
    asSeen: pngBase64(rendered.seen),
    shown: shownSize(shape, turn)
  }
}

const apply: ToolAction = async (context, args) => {
  const planId = (args as { planId?: unknown } | null)?.planId
  if (typeof planId !== 'string' || planId.length === 0 || planId.length > 64) throw new Error('Bad choice')
  const title = 'Change the start-up picture (logo.bmp)'
  const outcome = await context.change(() => applyStartLogo(context.drive, planId, (p) => context.progress(p.done, p.total), context.signal))
  if ((outcome.status === 'done' && outcome.changed) || outcome.status === 'interrupted') {
    const items: LedgerItem[] = [{ name: 'logo.bmp', to: 'BOOT/logo.bmp' }]
    await context.record({
      action: 'copy',
      title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  picked.delete(context.drive.id)
  return outcome
}

export const tool: MainTool = {
  id: 'start-picture',
  actions: { status, choose, preview, apply }
}
