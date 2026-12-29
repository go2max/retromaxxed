/**
 * "Saves that could be put right". A save whose only problem is its name gets an offer: rename it to the game beside it,
 * when its name ends in a copy mark such as "Zelda (1).srm" or "Zelda - Copy.srm" and the game "Zelda" is beside it.
 *
 * Not offered, and why:
 * - A type problem. No rule in the repository says which ending a console's emulator reads, so there is no known
 *   conversion to offer (save-convert copies between a known pair; it doesn't rename, and it isn't this).
 * - A save state, a memory card, PSP, or a save with more than one file: their place is not known here.
 * - When a file with the right name (any save ending) is already beside it: both are shown, nothing is offered.
 *
 * Every change goes through applyRename in src/core/changes.ts, so History can undo it. Nothing is overwritten.
 * A preview always comes first; apply checks the card still matches it.
 */
import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { applyRename } from './changes'
import { listGamesIn } from './listing'
import { fingerprintOf } from './save-vault'
import { readSaves, type SaveEntry } from './save-list'
import { isSaveFileName } from './saves'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, Drive } from './types'

/** A copy mark at the end of a save's name: " (1)", " - Copy", " copy 2", " (copy)". One mark only. */
const COPY_MARK = /\s*(?:\(\s*\d+\s*\)|\(\s*copy\s*\d*\s*\)|-\s*copy(?:\s*\d+)?|\bcopy(?:\s*\d+)?)$/i
const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000

export interface RepairRow {
  key: string
  /** The game's name the save would take, shown to the person. */
  title: string
  consoleName: string
  partition: string
  fromName: string
  /** The name it would get. Null when no offer is made. */
  toName: string | null
  /** One plain sentence: why this name, or why nothing is offered. */
  reason: string
}

export interface RepairPreview {
  planId: string
  key: string
  title: string
  fromName: string
  toName: string
  reason: string
}

export type RepairRefusal = { refused: string }

interface StoredRepair {
  cardId: string
  key: string
  label: string
  moves: { from: string; to: string; expectSize: number; expectMtimeMs: number }[]
  preview: RepairPreview
  createdMs: number
}

const plans = new Map<string, StoredRepair>()

/** The name with one trailing copy mark removed, or null when there is none. */
export function stripCopyMark(stem: string): string | null {
  const bare = stem.replace(COPY_MARK, '')
  return bare !== stem && bare.trim() !== '' ? bare.trim() : null
}

/** The file's name without its last extension, and the extension with its dot. */
function splitName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? { stem: name.slice(0, dot), ext: name.slice(dot) } : { stem: name, ext: '' }
}

/** Lower-case "folder/dir/stem" keys of every game on the card, for "is a game beside it". */
async function gameKeys(drive: Drive): Promise<Set<string>> {
  const keys = new Set<string>()
  for (const partition of gamesPartitions(drive)) {
    if (!partition.mountPath) continue
    const listing = await listGamesIn(partition.mountPath, { titles: false }).catch(() => null)
    if (!listing) continue
    for (const game of listing.games) {
      const rel = game.id.slice(game.consoleFolder.length + 1)
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
      keys.add(`${partition.label ?? ''}|${game.consoleFolder}/${dir ? `${dir}/` : ''}${splitName(game.fileName).stem}`.toLowerCase())
    }
  }
  return keys
}

/** The save files in the save's folder that share the stem, with any save ending. Read only. */
async function namesBeside(mountPath: string, folder: string, dir: string, stem: string): Promise<string[]> {
  const abs = [mountPath, folder, dir].filter((p) => p !== '').join('/')
  const names = await readdir(abs).catch(() => null)
  if (names === null) return []
  return names.filter((n) => isSaveFileName(n) && splitName(n).stem.toLowerCase() === stem.toLowerCase())
}

function rowFor(save: SaveEntry, reason: string, toName: string | null, title?: string): RepairRow {
  return {
    key: save.key,
    title: title ?? save.game ?? save.group,
    consoleName: save.consoleName,
    partition: save.partition,
    fromName: save.files[0]?.rel.split('/').pop() ?? save.group,
    toName,
    reason
  }
}

/**
 * Looks at every save and says what, if anything, could be put right. Read only. Only in-game saves with one file and no
 * game beside them are looked at; the rest give no row. Returns rows only for the saves that need a decision.
 */
export async function repairRows(drive: Drive): Promise<RepairRow[]> {
  if (!checkDrive(drive).ok) return []
  const listing = await readSaves(drive)
  const games = await gameKeys(drive)
  const rows: RepairRow[] = []
  for (const save of listing.saves) {
    if (save.kind !== 'in-game' || save.game !== null || save.state !== 'ok' || save.files.length !== 1) continue
    const file = save.files[0]!
    const fileName = file.rel.split('/').pop()!
    const { stem, ext } = splitName(fileName)
    const stripped = stripCopyMark(stem)
    if (stripped === null) continue
    const dir = file.rel.includes('/') ? file.rel.slice(0, file.rel.lastIndexOf('/')) : ''
    const gameKey = `${save.partition}|${save.folder}/${dir ? `${dir}/` : ''}${stripped}`.toLowerCase()
    const partition = gamesPartitions(drive).find((p) => p.label === save.partition)
    if (!games.has(gameKey)) {
      rows.push(rowFor(save, `The name ends in a copy mark, and no game called ${stripped} sits beside it.`, null))
      continue
    }
    const taken = partition?.mountPath ? await namesBeside(partition.mountPath, save.folder, dir, stripped) : []
    if (taken.length > 0) {
      rows.push(rowFor(save, `A save called ${taken.join(' and ')} is already beside it. Both are shown, nothing is changed.`, null, stripped))
      continue
    }
    rows.push(rowFor(save, `The name ends in a copy mark. The game beside it is ${stripped}, so the save takes that name.`, `${stripped}${ext}`, stripped))
  }
  return rows
}

function remember(plan: StoredRepair): string {
  const now = Date.now()
  for (const [id, p] of plans) if (now - p.createdMs > PLAN_MAX_AGE_MS) plans.delete(id)
  while (plans.size >= PLAN_LIMIT) plans.delete(plans.keys().next().value as string)
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  return id
}

/** The preview for one row: old name, new name, reason. Nothing is changed. */
export async function planRepair(drive: Drive, key: string): Promise<RepairPreview | RepairRefusal> {
  if (!checkDrive(drive).ok) return { refused: 'The card is not one this app can write to.' }
  const cardId = fingerprintOf(drive)
  if (cardId === null) return { refused: 'The card could not be identified, so nothing was changed.' }
  const rows = await repairRows(drive)
  const row = rows.find((r) => r.key === key)
  if (!row) return { refused: "This save can't be put right, or it isn't on the card any more. Look at the list again." }
  if (row.toName === null) return { refused: row.reason }
  const listing = await readSaves(drive)
  const save = listing.saves.find((s) => s.key === key)!
  const file = save.files[0]!
  const partition = gamesPartitions(drive).find((p) => p.label === save.partition)
  if (!partition?.mountPath) return { refused: "The save's games partition isn't on the card." }
  const fromRel = `${save.folder}/${file.rel}`
  const dir = file.rel.includes('/') ? file.rel.slice(0, file.rel.lastIndexOf('/')) : ''
  const toRel = `${save.folder}/${dir ? `${dir}/` : ''}${row.toName}`
  const preview: RepairPreview = { planId: '', key, title: row.title, fromName: row.fromName, toName: row.toName, reason: row.reason }
  preview.planId = remember({
    cardId,
    key,
    label: save.partition,
    moves: [{ from: fromRel, to: toRel, expectSize: file.bytes, expectMtimeMs: save.modifiedMs }],
    preview,
    createdMs: Date.now()
  })
  return preview
}

/** The two names of a preview, for History. Null when the preview is not held. */
export function namesOfPlan(planId: string): { from: string; to: string } | null {
  const p = plans.get(planId)
  return p ? { from: p.preview.fromName, to: p.preview.toName } : null
}

/** Renames the save from a preview, as one change History can undo. Refuses when anything has changed since. */
export async function applyRepair(drive: Drive, planId: string): Promise<ApplyOutcome | RepairRefusal> {
  const stored = plans.get(planId)
  plans.delete(planId)
  if (!stored) return { refused: 'This preview has expired. Make it again.' }
  if (!checkDrive(drive).ok || fingerprintOf(drive) !== stored.cardId) {
    return { refused: 'The card has changed since the preview. Nothing was changed.' }
  }
  const rows = await repairRows(drive)
  const row = rows.find((r) => r.key === stored.key)
  if (!row || row.toName === null || row.toName !== stored.preview.toName) {
    return { refused: 'The save has changed since the preview. Nothing was changed. Look at the list again.' }
  }
  const outcome = await applyRename(drive, {
    label: stored.label,
    title: `Put ${stored.preview.fromName} right: ${stored.preview.toName}`,
    moves: stored.moves,
    edits: []
  })
  return outcome
}
