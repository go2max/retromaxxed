import { lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { applyStreamedFiles } from '../../core/changes'
import { freeBytesOf, openOffers, planUnpack, unpackTitle, type UnpackOffer, type UnpackPlan } from '../../core/archives'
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

/** The last scan for each card. Only that scan can be unpacked, and only once. */
const plans = new Map<string, UnpackPlan>()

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
    return { status: 'done', files, message: `Unpacked ${files} ${files === 1 ? 'file' : 'files'} (${formatBytes(total)}). The original archive is still on the card.` }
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

async function runUnpack(
  context: ToolContext,
  chosen: UnpackOffer[],
  title: string,
  free: number
): Promise<{ outcome: Awaited<ReturnType<typeof applyStreamedFiles>>; fault: string | null }> {
  return withSeven(async (seven) => {
    const opened = openOffers(chosen, { freeBytes: free, seven, signal: context.signal })
    try {
      const outcome = await applyStreamedFiles(context.drive, opened.files, title, (p) => context.progress(p.done, p.total), context.signal)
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
  actions: { scan, unpack }
}
