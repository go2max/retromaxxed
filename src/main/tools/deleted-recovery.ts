import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { copyDeleted, destinationProblem, scanImageFile, type ImageScan } from '../../core/deleted-scan'
import { listDrives } from '../../core/drives'
import { forbiddenMounts } from '../../core/backup-place'
import { openReadOnly } from '../../core/exfat-source'
import { type ByteSource } from '../../core/exfat-check'
import { PERHAPS_SENTENCE, RATING_WORDS, plainName, windowView, type DeletedFile } from '../../core/deleted-types'
import { safeNamePart, stampOf } from '../../core/partition-snapshot'
import type { MainTool, ToolContext } from '../../core/tool-types'

/*
 * Deleted files, found by reading a copy of a card (.img). Reading only: nothing here changes the card or the copy,
 * so it does not take the app's busy flag. A card in the reader is never read here: the window asks for a full copy
 * first (Backup tab), which keeps the card itself untouched.
 *
 * The window sends ids and choices, never paths. Paths stay in this file. Copies go to a new folder the person
 * chooses on this computer, never into the copy's own folder, and never over an existing file.
 */

interface Kept {
  file: DeletedFile
  partitionOffset: number
  partitionSize: number
}

/** The last scan. Only one is kept: a new look replaces it. */
let last: { scanId: string; imagePath: string; scan: ImageScan; byKey: Map<string, Kept> } | null = null

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

function windowScan(scanId: string, scan: ImageScan) {
  return {
    status: scan.status,
    scanId,
    message: scan.message,
    notes: scan.notes,
    partitions: scan.partitions.map((p) => ({
      number: p.number,
      typeName: p.typeName,
      size: p.size,
      format: p.scan.format,
      status: p.scan.status,
      message: p.scan.message,
      notes: p.scan.notes,
      deletedFolders: p.scan.deletedFolders,
      emptyDeleted: p.scan.emptyDeleted,
      found: p.scan.found.map(windowView)
    }))
  }
}

const lookAtCopy = async (context: ToolContext) => {
  const [picked] = await context.askOpen(['img'])
  if (!picked) return { status: 'nothing-chosen' as const }
  const scan = await scanImageFile(picked, context.signal)
  if (scan.status === 'unreadable') return { status: 'unreadable' as const, message: scan.message }
  if (scan.status === 'cancelled') return { status: 'cancelled' as const, message: scan.message }
  const scanId = randomBytes(12).toString('hex')
  const byKey = new Map<string, Kept>()
  for (const p of scan.partitions) {
    for (const file of p.scan.found) byKey.set(file.key, { file, partitionOffset: p.offset, partitionSize: p.size })
  }
  last = { scanId, imagePath: picked, scan, byKey }
  return windowScan(scanId, scan)
}

const saveChosen = async (context: ToolContext, args: unknown) => {
  if (!args || typeof args !== 'object') return { status: 'failed' as const, message: 'Choose some files first.' }
  const { scanId, keys } = args as { scanId?: unknown; keys?: unknown }
  if (!last || !isText(scanId, 64) || scanId !== last.scanId) {
    return { status: 'failed' as const, message: 'Look at the copy again, then choose the files.' }
  }
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > 5000 || !keys.every((k) => isText(k, 40))) {
    return { status: 'failed' as const, message: 'Choose some files first.' }
  }
  const chosen: Kept[] = []
  for (const key of new Set(keys as string[])) {
    const kept = last.byKey.get(key)
    if (!kept) return { status: 'failed' as const, message: 'That list has changed. Look at the copy again.' }
    chosen.push(kept)
  }
  const [folder] = await context.askOpen([], { folder: true })
  if (!folder) return { status: 'nothing-chosen' as const }
  // Fails closed: when the drive list can't be read, nothing is copied.
  let mounts: string[]
  try {
    mounts = forbiddenMounts(await listDrives())
  } catch {
    return { status: 'refused' as const, message: 'The drives on this computer could not be checked, so nothing was copied. Try again.' }
  }
  const problem = destinationProblem(folder, last.imagePath, mounts)
  if (problem) return { status: 'refused' as const, message: problem }

  const stamp = safeNamePart(`Recovered saves ${stampOf(new Date())}`)
  let target = ''
  let made = false
  for (let n = 1; n <= 50 && !made; n++) {
    target = resolve(folder, n === 1 ? stamp : `${stamp} (${n})`)
    try {
      await mkdir(target)
      made = true
    } catch {
      // Taken: try the next name. Nothing is replaced.
    }
  }
  if (!made) return { status: 'failed' as const, message: 'A new folder could not be made in that place. Choose another folder.' }

  const imagePath = last.imagePath
  const sources = new Map<number, ByteSource>()
  const closers: (() => Promise<void>)[] = []
  const openPartition = async (k: Kept): Promise<ByteSource> => {
    const have = sources.get(k.partitionOffset)
    if (have) return have
    const { source, close } = await openReadOnly(imagePath, k.partitionOffset, k.partitionSize)
    sources.set(k.partitionOffset, source)
    closers.push(close)
    return source
  }

  const rows: { name: string; folder: string; rating: string; copied: boolean; reason: string }[] = []
  const used = new Set<string>()
  try {
    for (const kept of chosen) {
      const file = kept.file
      const base = plainName(file.name) || 'file'
      const dot = base.lastIndexOf('.')
      const stem = dot > 0 ? base.slice(0, dot) : base
      const ext = dot > 0 ? base.slice(dot) : ''
      let result: Awaited<ReturnType<typeof copyDeleted>> | null = null
      let wanted = base
      for (let n = 1; n <= 100; n++) {
        if (context.signal.aborted) break
        wanted = n === 1 ? base : `${stem} (${n})${ext}`
        if (used.has(wanted.toLowerCase())) continue
        used.add(wanted.toLowerCase())
        const source = await openPartition(kept)
        result = await copyDeleted(source, file, resolve(target, wanted), context.signal)
        if (result.ok || !result.taken) break
      }
      rows.push({
        name: wanted,
        folder: file.folder ? plainName(file.folder) : '(top folder)',
        rating: RATING_WORDS[file.rating],
        copied: result?.ok === true,
        reason: result ? `${file.rating === 'perhaps-complete' ? `${PERHAPS_SENTENCE} ` : ''}${result.ok ? 'Copied. Not checked yet.' : result.reason}` : 'Stopped before this file.'
      })
      if (context.signal.aborted) break
    }
  } finally {
    for (const close of closers) await close()
  }

  const lines = [
    'Deleted files chosen from a copy of a card. Nothing here is checked yet: look at each one before you rely on it.',
    '',
    ...rows.map((r) => `${r.name}\n  folder: ${r.folder}\n  rating: ${r.rating}\n  copied: ${r.copied ? 'yes' : 'no'}\n  note: ${r.reason}`)
  ]
  await writeFile(resolve(target, 'ratings.txt'), lines.join('\n') + '\n', { flag: 'wx' }).catch(() => undefined)
  const copied = rows.filter((r) => r.copied).length
  return {
    status: context.signal.aborted ? ('cancelled' as const) : ('saved' as const),
    copied,
    total: rows.length,
    folderName: target.split(/[\\/]/).pop() ?? '',
    rows: rows.map(({ name, rating, copied: done, reason }) => ({ name, rating, copied: done, reason }))
  }
}

export const tool: MainTool = {
  id: 'deleted-recovery',
  actions: { lookAtCopy, saveChosen }
}
