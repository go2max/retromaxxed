import type { Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPlan, applyStreamedFiles, planFiles } from '../../core/changes'
import { freeBytesOf, openOffers, planUnpack, unpackTitle, type UnpackOffer, type UnpackPlan } from '../../core/archives'
import type { ChangePlan } from '../../core/types'
import type { LedgerItem } from '../../core/ledger'
import { openSevenZip } from '../../core/os-image'
import { gamesPartitions } from '../../core/scan'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'

/*
 * Zipped and 7z games that a console can't read yet. The window only ever sends offer numbers from the last scan and
 * the plan id from that scan. Card paths and computer paths stay in this process.
 */

/** Most archives one unpack may take. */
const MAX_CHOSEN = 500
/** Free space the card should keep after an unpack, so the card isn't left completely full. */
const FULL_CARD_BYTES = 64 * 1024 * 1024

/** Most remembered unpacks and set-aside previews. Old ones are forgotten first. */
const MAX_REMEMBERED = 50

/** The last scan for each card. Only that scan can be unpacked, and only once. */
const plans = new Map<string, UnpackPlan>()

/** Unpacks that finished and read back, by change id. Their original archives may be set aside, once, by the person. */
const unpacked = new Map<string, UnpackOffer[]>()

/** Set-aside previews waiting for the person's go-ahead. Each is used once. */
const setAsides = new Map<string, { plan: ChangePlan; changeId: string; offers: UnpackOffer[] }>()

const scan: ToolAction = async (context) => {
  const plan = await withSeven((seven) => planUnpack(context.drive, { signal: context.signal, seven }))
  plans.set(context.drive.id, plan)
  return {
    planId: plan.id,
    freeBytes: plan.freeBytes,
    fat: plan.fat,
    offers: plan.offers.map((o) => ({
      id: o.id,
      console: o.consoleName,
      archive: o.archiveName,
      bytes: o.bytes,
      files: o.files.map((f) => ({ name: f.name, bytes: f.bytes }))
    })),
    skipped: plan.skipped,
    notes: plan.notes
  }
}

const unpack: ToolAction = async (context, args) => {
  const { planId, ids } = readArgs(args)
  const plan = plans.get(context.drive.id)
  if (!plan || plan.id !== planId) throw new Error('Scan again first')
  plans.delete(context.drive.id)
  const chosen = ids.map((id) => {
    const offer = plan.offers[id]
    if (!offer) throw new Error('Bad choice')
    return offer
  })
  if (chosen.length === 0) return { status: 'failed', files: 0, message: 'Nothing was chosen.' }

  const root = gamesPartitions(context.drive)[0]?.mountPath
  const free = root ? await freeBytesOf(root) : null
  if (free === null || !root) return { status: 'failed', files: 0, message: "The card's free space couldn't be measured. Nothing was unpacked." }
  const total = chosen.reduce((sum, o) => sum + o.bytes, 0)
  if (total > free) {
    return {
      status: 'failed',
      files: 0,
      message: `These need ${formatBytes(total)}, but the card has ${formatBytes(free)} free. Nothing was unpacked.`
    }
  }
  const changed = await anyChanged(chosen)
  if (changed !== null) return { status: 'failed', files: 0, message: `${changed} has changed since the scan. Nothing was unpacked. Scan again.` }

  const title = unpackTitle(chosen.length)
  const { outcome, fault } = await context.change(() => runUnpack(context, chosen, title, free))
  if (outcome.status !== 'done' && context.signal.aborted) throw new Error('cancelled')

  const files = chosen.reduce((sum, o) => sum + o.files.length, 0)
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    await recordUnpack(context, chosen, title, outcome.status === 'done')
  }
  if (outcome.status === 'done') {
    remember(unpacked, outcome.changeId, chosen)
    return {
      status: 'done',
      files,
      message: `Unpacked ${files} ${files === 1 ? 'file' : 'files'} (${formatBytes(total)}). The original archive is still on the card.`,
      setAside: { changeId: outcome.changeId, archives: chosen.length }
    }
  }
  if (outcome.status === 'interrupted') {
    return {
      status: 'interrupted',
      files,
      message: 'Some files could not be taken back. Open History and press Undo on this change to finish.'
    }
  }
  return { status: 'failed', files: 0, message: await failureText(context, fault, outcome.reason) }
}

/**
 * Offers the original archive of an unpack that finished. Nothing moves yet: the person first sees a preview,
 * then presses Set aside. Each archive is moved only after its unpacked files were read back and still match.
 */
const previewSetAside: ToolAction = async (context, args) => {
  const changeId = readChangeId(args)
  const offers = unpacked.get(changeId)
  if (!offers) throw new Error('Bad choice')
  const root = gamesPartitions(context.drive)[0]?.mountPath
  if (!root) return { status: 'failed', message: "The card's games folder couldn't be found. Nothing was set aside." }
  const problem = await unpackedProblem(root, offers)
  if (problem !== null) return { status: 'failed', message: `${problem} Nothing was set aside.` }
  const plan = await planFiles(context.drive, offers.map((o) => o.archiveRel), setAsideTitle(offers.length))
  if (plan.steps.length !== offers.length) {
    return { status: 'failed', message: `Nothing was set aside. ${plan.skipped.join(' ')}`.trim() }
  }
  remember(setAsides, plan.id, { plan, changeId, offers })
  return {
    status: 'preview',
    planId: plan.id,
    archives: offers.map((o) => ({ console: o.consoleName, name: o.archiveName, bytes: o.bytes })),
    bytes: plan.bytes
  }
}

/** Moves the previewed archives into the archive folder. History can put them back. */
const setAside: ToolAction = async (context, args) => {
  const planId = readChangeId(args, 'planId')
  const entry = setAsides.get(planId)
  if (!entry) throw new Error('Preview again first')
  setAsides.delete(planId)
  const { plan, offers } = entry
  const title = setAsideTitle(offers.length)
  // Looked at again: the unpack may have been undone since the preview, and then the archive is the only copy left.
  const root = gamesPartitions(context.drive)[0]?.mountPath
  const problem = root ? await unpackedProblem(root, offers) : "The card's games folder couldn't be found."
  if (problem !== null) return { status: 'failed', message: `${problem} Nothing was set aside.` }
  const outcome = await context.change(() => applyPlan(context.drive, plan))
  if (context.signal.aborted && outcome.status !== 'done') throw new Error('cancelled')
  const result = outcome.status === 'done' ? 'done' : outcome.status === 'interrupted' ? 'partly' : 'failed'
  await context.record({
    action: 'set-aside',
    title,
    items: offers.map((o) => ({ name: o.archiveName, console: o.consoleName })),
    result,
    undo: 'open History and press Undo on this change'
  })
  if (outcome.status === 'done') {
    return { status: 'done', message: `Set aside ${offers.length === 1 ? 'the archive' : `${offers.length} archives`}. History can put ${offers.length === 1 ? 'it' : 'them'} back.` }
  }
  if (outcome.status === 'interrupted') {
    return { status: 'interrupted', message: 'Some archives could not be put back in place yet. Open History and press Undo on this change to finish.' }
  }
  return { status: 'failed', message: 'Nothing was set aside. The archive is still in place.' }
}

/** Why the unpacked files or their archive are no longer as they were after the unpack, or null when all match. */
async function unpackedProblem(root: string, offers: UnpackOffer[]): Promise<string | null> {
  for (const offer of offers) {
    const archive = await statOrNull(offer.archiveAbs)
    if (archive === 'unreadable') return `${offer.archiveName} couldn't be checked.`
    if (archive === null) return `${offer.archiveName} is no longer on the card.`
    if (!archive.isFile() || archive.size !== offer.signature.size || archive.mtimeMs !== offer.signature.mtimeMs) {
      return `${offer.archiveName} has changed since it was unpacked.`
    }
    for (const file of offer.files) {
      const now = await statOrNull(join(root, ...file.rel.split('/')))
      if (now === 'unreadable') return `${file.name} couldn't be checked.`
      if (now === null || !now.isFile() || now.size !== file.bytes) return `${file.name} is not on the card as it was unpacked.`
    }
  }
  return null
}

/** The file's details, null when it is not there, or 'unreadable' when it could not be looked at. */
async function statOrNull(abs: string): Promise<Stats | null | 'unreadable'> {
  try {
    return await lstat(abs)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'
  }
}

function setAsideTitle(count: number): string {
  return `Set aside ${count === 1 ? 'the original archive' : `${count} original archives`} after unpacking`
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.set(key, value)
  if (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value!)
}

/** A change id from the window. Anything else is refused. */
function readChangeId(args: unknown, field: 'changeId' | 'planId' = 'changeId'): string {
  const value = (args as Record<string, unknown> | null)?.[field]
  if (typeof value !== 'string' || !/^\d{8}-\d{6}-[0-9a-f]{6}$/.test(value)) throw new Error('Bad choice')
  return value
}

async function runUnpack(
  context: ToolContext,
  chosen: UnpackOffer[],
  title: string,
  free: number
): Promise<{ outcome: Awaited<ReturnType<typeof applyStreamedFiles>>; fault: string | null }> {
  return withSeven(async (seven) => {
    const opened = openOffers(chosen, { freeBytes: free, seven, signal: context.signal })
    try {
      const guards = chosen.map((o) => o.archiveRel)
      const outcome = await applyStreamedFiles(context.drive, opened.files, title, (p) => context.progress(p.done, p.total), context.signal, guards)
      return { outcome, fault: opened.fault() }
    } finally {
      await opened.close()
    }
  })
}

async function failureText(context: ToolContext, fault: string | null, reason: string): Promise<string> {
  if (fault !== null) return `${fault}. Nothing was unpacked, and nothing is left behind.`
  if (reason === 'changed-since-preview') return 'A file on the card changed or appeared. Nothing was unpacked. Scan again.'
  if (reason === 'read-only') return 'The card is read-only. Nothing was unpacked.'
  if (reason === 'card-removed') return 'The card was taken out. Nothing was unpacked.'
  const root = gamesPartitions(context.drive)[0]?.mountPath
  const free = root ? await freeBytesOf(root) : null
  if (free !== null && free < FULL_CARD_BYTES) return 'The card ran out of space. Nothing was left behind.'
  return "That didn't work. Nothing was left behind."
}

async function recordUnpack(context: ToolContext, chosen: UnpackOffer[], title: string, done: boolean): Promise<void> {
  const items: LedgerItem[] = []
  for (const offer of chosen) {
    for (const file of offer.files) {
      if (items.length >= 200) break
      items.push({ name: file.name, console: offer.consoleName, to: file.rel })
    }
  }
  await context.record({
    action: 'unpack',
    title,
    items,
    result: done ? 'done' : 'partly',
    undo: 'open History and press Undo on this change'
  })
}

/** The name of the first chosen archive whose size or time changed since the scan, or null when none did. */
async function anyChanged(chosen: UnpackOffer[]): Promise<string | null> {
  for (const offer of chosen) {
    const now = await lstat(offer.archiveAbs).catch(() => null)
    if (now === null || now.size !== offer.signature.size || now.mtimeMs !== offer.signature.mtimeMs) return offer.archiveName
  }
  return null
}

/**
 * Runs `run` with a 7-Zip that can be run, or null when there is none (zip archives still work then). The private
 * copy, if one was needed, is removed afterwards.
 */
async function withSeven<T>(run: (seven: string | null) => Promise<T>): Promise<T> {
  const handle = await openSevenZip(tmpdir()).catch(() => null)
  try {
    return await run(handle?.path ?? null)
  } finally {
    await handle?.dispose()
  }
}

/** Plan id and offer numbers from the window. Anything else is refused. */
function readArgs(args: unknown): { planId: string; ids: number[] } {
  const value = args as { planId?: unknown; ids?: unknown } | null
  if (typeof value?.planId !== 'string' || !/^[0-9a-f]{12}$/.test(value.planId)) throw new Error('Bad choice')
  const raw = value.ids
  if (!Array.isArray(raw) || raw.length > MAX_CHOSEN) throw new Error('Bad choice')
  const seen = new Set<number>()
  for (const id of raw) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) throw new Error('Bad choice')
    seen.add(id)
  }
  return { planId: value.planId, ids: [...seen].sort((a, b) => a - b) }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export const tool: MainTool = {
  id: 'unpack-games',
  actions: { scan, unpack, previewSetAside, setAside }
}
