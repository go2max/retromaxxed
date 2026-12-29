import { randomBytes, createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import rawPairs from '../../data/save-pairs.json'
import { applySaves, type SaveWrite } from './changes'
import { fingerprintOf } from './save-vault'
import { formatFor, type Fill } from './save-fill'
import { readSaves, type SaveEntry } from './save-list'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, Drive } from './types'

/*
 * Use a save in another emulator: a copy under another name, beside the old one. Only the pairs in data/save-pairs.json
 * are offered, and each has a public source that says the bytes are the same. Nothing is converted: the bytes are copied
 * as they are. A save state is never offered. Nothing is overwritten: a file already at the new name is refused.
 * The write goes through applySaves, so History can undo it. A preview always comes first, and apply writes only what
 * the preview showed, after checking the card still has it.
 */

export interface SavePair {
  id: string
  folder: string
  extensions: string[]
  sizes: number[]
  how: string
  source: string
  sourceSays: string
  sizesSource: string
  sizesSays: string
  status: string
}

export const SAVE_PAIRS: SavePair[] = (rawPairs as { pairs: SavePair[] }).pairs

const SAVE_EXT = /\.(sav|srm)$/i
const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const plans = new Map<string, StoredPlan>()

/** A pair that could be used for this save, with the other name it would get. */
export interface ConvertOffer {
  pairId: string
  /** The new file's name in the same folder, such as "Zelda.srm". */
  toName: string
  status: string
  source: string
  /** Why this name: from data/save-pairs.json, in one sentence. */
  reason: string
}

/** One save as the window lists it. Keys and words only, never a path. */
export interface ConvertRow {
  key: string
  title: string
  consoleName: string
  partition: string
  /** The save file's name in its folder, such as "Zelda.sav". Used only to show it. */
  fileName: string
  bytes: number
  offers: ConvertOffer[]
  /** Why nothing is offered, in one sentence. Null when something is offered. */
  reason: string | null
  /** The save's format, filled in from data/save-pairs.json (save-fill). Shown with its reason. */
  format: Fill<{ extension: string }>
}

export interface ConvertPreview {
  planId: string
  key: string
  title: string
  fromName: string
  toName: string
  bytes: number
  status: string
  source: string
  sourceSays: string
}

export type ConvertRefusal = { refused: string }

interface PlannedFile {
  label: string
  /** Path inside the games partition, "/" separated: "gba/Zelda.srm". */
  path: string
  sha256: string
  data: Buffer
  /** The save file the copy comes from: its path inside the partition, and the sha it had at preview. */
  sourcePath: string
  sourceSha: string
  /** The name the copy is made with. */
  fromName: string
}

interface StoredPlan {
  cardId: string
  file: PlannedFile
  preview: ConvertPreview
  createdMs: number
}

/** The pair that covers this console folder and file name, with the other extension. Null when none does. */
export function pairFor(folder: string, fileName: string): { pair: SavePair; toName: string } | null {
  const m = SAVE_EXT.exec(fileName)
  if (!m) return null
  const ext = `.${m[1]!.toLowerCase()}`
  const stem = fileName.slice(0, -m[0].length)
  for (const pair of SAVE_PAIRS) {
    if (pair.folder !== folder.toLowerCase()) continue
    const exts = pair.extensions.map((e) => e.toLowerCase())
    if (!exts.includes(ext)) continue
    const other = exts.find((e) => e !== ext)
    if (!other) continue
    return { pair, toName: `${stem}${other}` }
  }
  return null
}

/** What can be done with one listed save, and why nothing when it can't. Pure: uses the save's own listing only. */
export function convertOptionsOf(save: SaveEntry): { offers: ConvertOffer[]; reason: string | null } {
  const fail = (reason: string) => ({ offers: [], reason })
  if (save.kind === 'save-state') {
    return fail('A save state is a snapshot that only the emulator that made it can read, so it is never used in another emulator.')
  }
  if (save.kind !== 'in-game') return fail('Only the game’s own save can be used in another emulator.')
  if (save.state === 'empty') return fail('This save is empty, so it is not copied.')
  if (save.state === 'too-big') return fail('This save is too big to copy here, so it is left alone.')
  if (save.state === 'unreadable') return fail("This save couldn't be read, so it is left alone.")
  if (save.files.length !== 1) return fail('This save has more than one file, so it is left alone.')
  const file = save.files[0]!
  const found = pairFor(save.folder, file.rel.split('/').pop()!)
  if (!found) return fail('No tested pair of file names exists for this console.')
  if (!found.pair.sizes.includes(file.bytes)) {
    return fail(
      `This file is ${file.bytes} bytes. This pair only takes files of ${found.pair.sizes.join(', ')} bytes, so it is left alone.`
    )
  }
  return {
    offers: [
      {
        pairId: found.pair.id,
        toName: found.toName,
        status: found.pair.status,
        source: found.pair.source,
        reason: `${save.folder} saves use ${found.pair.extensions.join(' or ')}, so this copy is named ${found.toName}. ${found.pair.how}`
      }
    ],
    reason: null
  }
}

/** Every listed save on the card that has a pair or a reason. Only reads. */
export async function convertRows(drive: Drive): Promise<ConvertRow[] | null> {
  if (!checkDrive(drive).ok) return null
  const listing = await readSaves(drive)
  const rows: ConvertRow[] = []
  for (const save of listing.saves) {
    if (!SAVE_PAIRS.some((p) => p.folder === save.folder.toLowerCase())) continue
    const { offers, reason } = convertOptionsOf(save)
    rows.push({
      key: save.key,
      title: save.game ?? save.group,
      consoleName: save.consoleName,
      partition: save.partition,
      fileName: (save.files[0]?.rel ?? save.group).split('/').pop()!,
      bytes: save.bytes,
      offers,
      reason,
      format: formatFor(save.folder.toLowerCase(), (save.files[0]?.rel ?? save.group).split('/').pop()!, SAVE_PAIRS)
    })
  }
  return rows
}

function remember(plan: StoredPlan): string {
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  const now = Date.now()
  for (const [key, value] of plans) {
    if (now - value.createdMs > PLAN_MAX_AGE_MS) plans.delete(key)
  }
  while (plans.size > PLAN_LIMIT) plans.delete(plans.keys().next().value!)
  return id
}

function sha256Of(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

/**
 * Is there a file at this name already, in any letter case? Used so a copy never replaces anything. A folder that
 * can't be read counts as taken: nothing is written when the card can't be looked at.
 */
async function nameTaken(dirAbs: string, name: string): Promise<boolean> {
  const wanted = name.toLowerCase()
  const names = await readdir(dirAbs).catch(() => null)
  if (names === null) return true
  return names.some((n) => n.toLowerCase() === wanted)
}

/**
 * Works out the copy for one save. Only reads. The copy is kept in the plan (bytes included, so apply writes exactly
 * what was shown). Returns a plain reason when the save can't be copied.
 */
export async function planConvert(drive: Drive, key: string, pairId: string): Promise<ConvertPreview | ConvertRefusal> {
  if (!checkDrive(drive).ok) return { refused: 'The card is not one this app can write to.' }
  const cardId = fingerprintOf(drive)
  if (cardId === null) return { refused: 'The card could not be identified, so nothing was copied.' }
  const listing = await readSaves(drive)
  const save = listing.saves.find((s) => s.key === key)
  if (!save) return { refused: "This save isn't on the card any more. Look at the list again." }
  const { offers, reason } = convertOptionsOf(save)
  if (reason !== null) return { refused: reason }
  const offer = offers[0]!
  if (offer.pairId !== pairId) return { refused: 'This pair is not offered for this save. Look at the list again.' }
  const pair = SAVE_PAIRS.find((p) => p.id === pairId)!
  const file = save.files[0]!
  const fromName = file.rel.split('/').pop()!
  const dirRel = file.rel.includes('/') ? file.rel.slice(0, file.rel.lastIndexOf('/')) : ''
  const toRel = dirRel ? `${dirRel}/${offer.toName}` : offer.toName
  const partition = gamesPartitions(drive).find((p) => p.label === save.partition)
  if (!partition?.mountPath) return { refused: "The save's games partition isn't on the card." }
  const sourceAbs = `${partition.mountPath}/${save.folder}/${file.rel}`
  const info = await lstat(sourceAbs).catch(() => null)
  if (!info?.isFile()) return { refused: "The save's file couldn't be read, so nothing was copied." }
  const data = await readFile(sourceAbs).catch(() => null)
  if (data === null || data.length !== file.bytes || sha256Of(data) !== file.sha256) {
    return { refused: 'The save changed while it was being read, so nothing was copied. Look at the list again.' }
  }
  if (await nameTaken(`${partition.mountPath}/${save.folder}${dirRel ? `/${dirRel}` : ''}`, offer.toName)) {
    return {
      refused: `A file called ${offer.toName} is already beside this save. Nothing was copied or replaced. Move or rename that file first, then try again.`
    }
  }
  const sourceRel = `${save.folder}/${file.rel}`
  const path = `${save.folder}/${toRel}`
  const preview: ConvertPreview = {
    planId: '',
    key: save.key,
    title: save.game ?? save.group,
    fromName,
    toName: offer.toName,
    bytes: data.length,
    status: pair.status,
    source: pair.source,
    sourceSays: pair.sourceSays
  }
  const planId = remember({
    cardId,
    file: {
      label: save.partition,
      path,
      sha256: sha256Of(data),
      data,
      sourcePath: sourceRel,
      sourceSha: file.sha256!,
      fromName
    },
    preview,
    createdMs: Date.now()
  })
  preview.planId = planId
  return preview
}

/**
 * Writes the copy from a preview, as one change that undo can remove. Refuses when the card has changed since the
 * preview, or when anything is at the new name now. A plan is used once.
 */
export async function applyConvert(drive: Drive, planId: string): Promise<ApplyOutcome | ConvertRefusal> {
  const stored = plans.get(planId)
  plans.delete(planId)
  if (!stored) return { refused: 'This preview has expired. Make it again.' }
  if (!checkDrive(drive).ok || fingerprintOf(drive) !== stored.cardId) {
    return { refused: 'The card has changed since the preview. Nothing was copied.' }
  }
  const partition = gamesPartitions(drive).find((p) => p.label === stored.file.label)
  if (!partition?.mountPath) return { refused: "The save's games partition isn't on the card." }
  const { file } = stored
  const sourceAbs = `${partition.mountPath}/${file.sourcePath}`
  const again = await readFile(sourceAbs).catch(() => null)
  if (again === null || sha256Of(again) !== file.sourceSha) {
    return { refused: 'The save changed since the preview, so nothing was copied. Make the preview again.' }
  }
  const name = file.path.slice(file.path.lastIndexOf('/') + 1)
  const dirAbs = `${partition.mountPath}/${file.path.slice(0, file.path.lastIndexOf('/'))}`
  if (await nameTaken(dirAbs, name)) {
    return { refused: `A file called ${name} is already there. Nothing was copied or replaced.` }
  }
  const writes: SaveWrite[] = [{ label: file.label, path: file.path, sha256: file.sha256, data: file.data }]
  const reason = `Copy a save as ${name} for another emulator (the original stays)`
  return applySaves(drive, writes, reason)
}
