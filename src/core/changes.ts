import { cardMark } from './card-mark'
import { isSafeToolFileName } from './community-tools'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, type Stats } from 'node:fs'
import { mkdir, readdir, readFile, rename, rmdir, statfs, unlink, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import rawBios from '../../data/bios.json'
import { allConsoles, consoleInfo, consoleName } from './consoles'
import { listGamesIn, type ListedFile } from './listing'
import { isThemeName } from './theme-name'
import { isSaveFileName, PSP_SAVE_FOLDERS } from './saves'
import { saveFollowFor } from './copy-save-check'
import { gamesPartitions } from './scan'
import { EXPECTED_TOOLS } from './expected-tools'
import { checkDrive } from './safety'
import { WriteNotProven, writeVerified } from './verified-write'
import type {
  ApplyOutcome,
  BackupProgress,
  ChangeFailure,
  ChangePlan,
  ChangeRecord,
  Drive,
  FreeKept,
  FreeOutcome,
  FreePreview,
  FreePreviewOutcome,
  MoveStep,
  Partition,
  UndoOutcome
} from './types'

type OnProgress = (progress: BackupProgress) => void

/*
 * Set-aside changes. Every file move happens inside ONE games partition and is recorded first, so it can be
 * put back. Nothing here overwrites a file, copies across partitions or follows a symbolic link.
 *
 * On the card:
 *   .rk3326-studio/history/<changeId>.json          the record (state: running, done or undone)
 *   .rk3326-studio/archive/<changeId>/<from path>    files that were set aside
 */

const STUDIO = '.rk3326-studio'
const CHANGE_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const RECORD_FILE = /^(\d{8}-\d{6}-[0-9a-f]{6})\.json$/
const MAX_RECORD_BYTES = 1024 * 1024
const MAX_RECORDS = 1000
/** Larger plans are split: a record holds every step, and must stay under MAX_RECORD_BYTES to be listed. */
const MAX_STEPS = 2000
/** Most files one change may hold. Bigger sets must be split by the caller or refused. */
export const MAX_CHANGE_FILES = MAX_STEPS
/** FAT and exFAT store times in 2-second steps. */
const MTIME_TOLERANCE_MS = 2000
const PROTECTED_FOLDERS = PSP_SAVE_FOLDERS
/** The only save files a save move may rename: battery saves, as copy-save-check allows. */
const SAVE_MOVE_EXTENSIONS: ReadonlySet<string> = new Set(['.sav', '.srm'])
const MOVE_FAILED = "This file couldn't be moved."
const MAX_PREVIEWS = 200

/** A stop that is already explained in plain terms. */
class Stop extends Error {
  constructor(readonly reason: ChangeFailure) {
    super(reason)
  }
}

/**
 * A change record. Set-aside records have no `kind` (older records never had one, and still read the same).
 * "move" records move a game to another folder of the same partition. "edit" records rewrite a text file,
 * and keep its original bytes in the archive so undo can put them back exactly.
 */
interface StoredRecord {
  id: string
  title: string
  /** ISO 8601. */
  created: string
  /** "freeing" and "freed" are set-aside records only: their archive files were deleted on purpose (see freeSpace). */
  state: 'running' | 'done' | 'undone' | 'freeing' | 'freed'
  steps: MoveStep[]
  /** Freed records: what was kept in the archive folder, and why. */
  freeKept?: FreeKept[]
  kind?: 'move' | 'save-move' | 'edit' | 'add' | 'unpack' | 'saves' | 'rename' | 'boot' | 'tools' | 'community' | 'model' | 'bulk'
  /** "bulk" records: the list file beside this record (`<id>.list`), its SHA-256, file count and total bytes. */
  list?: { sha256: string; count: number; bytes: number }
  /** "occupied": a set-aside that undo refuses, before moving anything, while a different file sits in an old place. */
  guard?: 'occupied'
  edits?: EditStep[]
  /** "rename" records: the moves, applied before the edits. Undo reads each one from the card, not from memory. */
  renames?: MoveStep[]
  /** "saves" records: one entry per save file the change writes. */
  saves?: SaveStep[]
  /** "add" records: small text files this change created. Undo removes each one that is still unchanged. */
  added?: AddedFile[]
  /**
   * "unpack" records: every file the unpack may write, with its size, CRC-32 and the folders it may create, written
   * before the first byte. A kill can stop it after a file is in place but before its entry in `added` is saved, so undo
   * uses this list to remove exactly what was written (same size and CRC-32 only) and any temporary copy.
   */
  planned?: PlannedFile[]
  /**
   * "unpack" records: the archives this unpack read from. Undo of the unpack is refused while any of them is not
   * at its place on the card, so the person is never left with neither the archive nor its files.
   */
  guards?: string[]
  /** Records made by one job, shown as one History entry with one Undo. Only ever set when checked (see validateGroupTag). */
  group?: ChangeGroupTag
  /** Set when an undo stopped part way. Such a record is never freeable; undo can be tried again. Absent on older records. */
  undoStopped?: true
}

/**
 * The group a change belongs to: `count` records made by one job, `index` is this record's place (0 first). Undo
 * puts the whole group back, newest part first, and only after every part has been checked.
 */
export interface ChangeGroupTag {
  id: string
  title: string
  index: number
  count: number
}

const GROUP_ID = /^[0-9a-f]{16}$/
const MAX_GROUP_COUNT = 10

/** A new group of `count` records. Each record of the job gets `tag(index)`. */
export function newChangeGroup(title: string, count: number): { id: string; tag: (index: number) => ChangeGroupTag } {
  const id = randomBytes(8).toString('hex')
  return { id, tag: (index) => ({ id, title, index, count }) }
}

/** A group tag as read from a record. Null when it is damaged in any way: the record is then shown as a single one. */
function validateGroupTag(raw: unknown): ChangeGroupTag | null {
  if (!isObject(raw)) return null
  const { id, title, index, count } = raw
  if (typeof id !== 'string' || !GROUP_ID.test(id)) return null
  if (typeof title !== 'string' || title.length === 0 || title.length > 300) return null
  if (!Number.isSafeInteger(count) || (count as number) < 2 || (count as number) > MAX_GROUP_COUNT) return null
  if (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) >= (count as number)) return null
  return { id, title, index: index as number, count: count as number }
}

/** Kinds whose undo a group knows: text edits, added files (unpack), set-asides and save moves. Other kinds never carry a group. */
function groupable(record: StoredRecord): boolean {
  if (record.state === 'freeing' || record.state === 'freed') return false
  return record.kind === 'edit' || record.kind === 'unpack' || record.kind === 'save-move' || record.kind === undefined
}

/**
 * True when the records are exactly one whole group: every part of `count` present once, all with the same id,
 * title and count. Anything else (missing, duplicated, mixed) is not a group.
 */
function completeGroup(parts: { group?: ChangeGroupTag }[]): boolean {
  const first = parts[0]?.group
  if (!first || parts.length !== first.count) return false
  const seen = new Set<number>()
  for (const part of parts) {
    const g = part.group
    if (!g || g.id !== first.id || g.title !== first.title || g.count !== first.count) return false
    if (seen.has(g.index)) return false
    seen.add(g.index)
  }
  return seen.size === first.count
}

/** One small text file a change created. `dirs` are the folders the change made for it, parents first. */
export interface AddedFile {
  path: string
  newSha: string
  newBytes: number
  dirs: string[]
}

/** A text file to add: its path inside the games partition and its UTF-8 text. */
export interface NewFile {
  path: string
  text: string
}

/**
 * A save file to write back: its games partition label, its path inside that partition, and its exact bytes.
 * `data` null with `sha256` null means the file is removed: used when a whole save is put back and the card has
 * a file the saved version doesn't have. The card's copy is kept first, as for a replacement.
 */
export interface SaveWrite {
  label: string | null
  path: string
  sha256: string | null
  data: Buffer | null
}

/**
 * One save file a "saves" change writes. `beforeSha` is the card's content before (null when there was no file).
 * `copy` is where the card's old copy is kept, under the studio folder. `changed` is false when the card already had it.
 */
export interface SaveStep {
  path: string
  existed: boolean
  beforeSha: string | null
  beforeBytes: number
  copy: string | null
  /** Null when the change removes the file. */
  writtenSha: string | null
  writtenBytes: number
  changed: boolean
}

/** One text file changed by an edit. `copy` holds the original bytes, or is null when the file was created. */
export interface EditStep {
  path: string
  copy: string | null
  origSha: string | null
  origBytes: number
  /** ABSENT_SHA when the change removed the file (`removed` true). */
  newSha: string
  newBytes: number
  created: boolean
  removed?: boolean
}

/** What the record says for a file that the change removed. Undo puts the saved copy back. */
export const ABSENT_SHA = 'absent'
/**
 * Handheld files the app may write through this engine: its settings, its game lists and the state files it keeps.
 * Only these, under the app's own folder on the games partition. Nothing else is written this way.
 */
const HANDHELD_PATH = /^rk3326-studio\/(settings\.conf|collections\/[^/\\]+\.list|state\/[^/\\]+)$/
const HANDHELD_REMOVABLE = /^rk3326-studio\/(collections\/[^/\\]+\.list|state\/[^/\\]+)$/

/** A file to write, and the content it must still have. `expectSha` null means the file must not exist yet. */
export interface TextEdit {
  path: string
  next: Buffer
  expectSha: string | null
  /** Takes the file off the card (its saved copy stays for undo). Only handheld state and list files. */
  remove?: boolean
}

/** "files" plans set aside plain files chosen by path (planFiles), with the same refusals as every other change. */
type PlanKind = 'set-aside' | 'move' | 'save-move' | 'files' | 'files-guarded'

// ---- Concurrency ----

/** Only one apply or undo at a time in this process. */
let busy = false

/**
 * The card mark each slot had when the app last listed it (every listing goes through noteListedCard, see index.ts), and
 * the mark each card's History page showed. Undo and free up compare with the second; a write that has no preview compares with the first.
 */
const latestMark = new Map<string, string>()
const historyMark = new Map<string, string>()

/** Called with every card listing: the card now in each slot. */
export function noteListedCard(drive: Drive): void {
  latestMark.set(drive.id, cardMark(drive))
}

/** True when the card in the slot is not the card the write was prepared for. Unknown reference: no refusal from here. */
function isSwappedCard(drive: Drive, reference: { planId?: string; history?: boolean }): boolean {
  const planned = typeof reference.planId === 'string' ? previews.get(reference.planId)?.mark : undefined
  const expected = planned ?? (reference.history ? historyMark.get(drive.id) : undefined) ?? latestMark.get(drive.id)
  return expected !== undefined && expected !== cardMark(drive)
}

/**
 * The one gate every function that writes to a card passes (see the exported writers below). It refuses when the card in
 * the slot is not the one the write was prepared for, with the reason "other-card", before anything is read or written.
 */
async function exclusive<T>(drive: Drive, run: () => Promise<T>, refused: T, reference: { planId?: string; history?: boolean } = {}): Promise<T> {
  if (busy) return refused
  if (isSwappedCard(drive, reference)) return { ...refused, status: 'failed', reason: 'other-card' } as T
  busy = true
  try {
    return await run()
  } finally {
    busy = false
  }
}

// ---- Plan memory ----

/**
 * Which games partition each preview was made for. A plan carries no partition, so when a card has two
 * games partitions, apply needs this to know which one to use. Lost on restart, which is safe: apply then refuses.
 */
/** Each preview's card mark (see card-mark.ts): applying it is refused when the card in the slot is another card. */
const previews = new Map<string, { label: string | null; kind: PlanKind; mark: string }>()

function remember(planId: string, label: string | null, kind: PlanKind, drive: Drive): void {
  previews.set(planId, { label, kind, mark: cardMark(drive) })
  if (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
}

// ---- Public functions ----

/** Works out how to set games aside in the card's archive folder. Only reads. `gameIds` are Game.id values. */
export async function planArchive(drive: Drive, gameIds: string[]): Promise<ChangePlan> {
  const id = newChangeId()
  const safety = checkDrive(drive)
  if (!safety.ok) return emptyPlan(id, [safety.reason])

  const partitions = gamesPartitions(drive)
  const skipped: string[] = []
  let target: Partition | null = null
  const wanted: string[] = []
  const seen = new Set<string>()
  for (const gameId of gameIds) {
    if (typeof gameId !== 'string' || seen.has(gameId)) continue
    seen.add(gameId)
    const owner = ownerOf(partitions, gameId)
    if (!owner) {
      skipped.push(`${baseName(gameId)} is no longer on the card.`)
      continue
    }
    if (target === null) target = owner.partition
    else if (owner.partition !== target) {
      skipped.push(`${baseName(gameId)} is on another games partition, so it is not in this change.`)
      continue
    }
    wanted.push(owner.localId)
  }
  if (target === null) return emptyPlan(id, skipped)

  let listing
  try {
    listing = await listGamesIn(target.mountPath!, { titles: false, files: true })
  } catch {
    return emptyPlan(id, [...skipped, "The games partition couldn't be read."])
  }
  const gameFiles = listing.gameFiles ?? new Map<string, ListedFile[]>()
  const titles = new Map(listing.games.map((g) => [g.id, g.title]))

  const archived: string[] = []
  for (const local of wanted) {
    if (!gameFiles.has(local)) {
      skipped.push(`${baseName(local)} is no longer on the card.`)
    } else if (!archived.includes(local)) {
      archived.push(local)
    }
  }

  // Files that a game NOT being set aside also uses. Those stay where they are.
  const archivedSet = new Set(archived)
  const kept = new Map<string, string>()
  for (const [gameId, files] of gameFiles) {
    if (archivedSet.has(gameId)) continue
    for (const f of files) kept.set(f.path.toLowerCase(), titles.get(gameId) ?? baseName(gameId))
  }

  const steps: MoveStep[] = []
  const claimed = new Set<string>()
  const notes: string[] = []
  let games = 0
  for (const gameId of archived) {
    const name = titles.get(gameId) ?? baseName(gameId)
    const gameSteps: MoveStep[] = []
    const gameClaims: string[] = []
    for (const f of gameFiles.get(gameId)!) {
      const key = f.path.toLowerCase()
      const fileName = baseName(f.path)
      if (claimed.has(key) || gameClaims.includes(key)) continue
      if (!isSafeRelative(f.path) || isStudioPath(f.path)) {
        notes.push(`${fileName} has a name this app can't move safely, so it stays where it is.`)
        continue
      }
      if (isProtected(f.path)) {
        notes.push(`${fileName} is save data, so it stays where it is.`)
        continue
      }
      const other = kept.get(key)
      if (other !== undefined) {
        notes.push(`${fileName} is also used by ${other}, which is not being set aside, so it stays where it is.`)
        continue
      }
      gameSteps.push({
        from: f.path,
        to: `${STUDIO}/archive/${id}/${f.path}`,
        bytes: f.size,
        modifiedMs: f.mtimeMs
      })
      gameClaims.push(key)
    }
    if (steps.length + gameSteps.length > MAX_STEPS) {
      notes.push(`${name} was left out: this change would hold too many files.`)
      continue
    }
    if (gameSteps.length === 0) continue
    steps.push(...gameSteps)
    for (const key of gameClaims) claimed.add(key)
    games++
  }

  if (steps.length === 0) return emptyPlan(id, [...skipped, ...notes])
  remember(id, target.label, 'set-aside', drive)
  return {
    id,
    title: titleFor(games),
    steps,
    bytes: steps.reduce((sum, s) => sum + s.bytes, 0),
    skipped: [...skipped, ...notes]
  }
}

/** One save to bring along: the save of a copy being set aside is renamed next to the kept copy. */
export interface SaveFollowIn {
  /** Game.id of the copy being set aside. The save must belong to it. */
  setAsideId: string
  /** Game.id of the copy that stays. Must sit in the same folder. */
  keptId: string
  /** The save's file name in that folder, such as "Tetra (USA).sav". */
  saveName: string
}

/**
 * Plans the set-aside of copies (as planArchive does) and, separately, the rename of the save of each set-aside copy
 * to the name the kept copy takes, when the save-check says the emulator would load it there. Two plans, so each has
 * its own checks: put them in one change group so one Undo reverts both. Only reads and plans: nothing moves here.
 * Nothing is overwritten: a target name already on the card is refused, with a reason in `skipped`.
 */
export async function planSetAsideWithSaves(
  drive: Drive,
  gameIds: string[],
  follows: SaveFollowIn[]
): Promise<{ setAside: ChangePlan; saves: ChangePlan | null; skipped: string[] }> {
  const setAside = await planArchive(drive, gameIds)
  const skipped: string[] = []
  if (setAside.steps.length === 0 || follows.length === 0) return { setAside, saves: null, skipped: setAside.skipped }
  const partitions = gamesPartitions(drive)
  const setAsideIds = new Set(gameIds)
  const used = new Set(setAside.steps.flatMap((s) => [s.from.toLowerCase(), s.to.toLowerCase()]))
  const steps: MoveStep[] = []
  let label: string | null = null
  const folderOf = (localId: string) => (localId.includes('/') ? localId.slice(0, localId.lastIndexOf('/')) : '')
  for (const f of follows) {
    const owner = ownerOf(partitions, f.setAsideId)
    const keptOwner = ownerOf(partitions, f.keptId)
    if (!owner || !keptOwner || owner.partition !== keptOwner.partition || !owner.partition.mountPath) {
      skipped.push('A save could not be moved: the two copies are not on the same games partition.')
      continue
    }
    if (!setAsideIds.has(f.setAsideId) || setAsideIds.has(f.keptId)) {
      skipped.push('A save could not be moved: the kept copy is not staying on the card.')
      continue
    }
    const folder = folderOf(owner.localId)
    if (folder !== folderOf(keptOwner.localId) || f.saveName.includes('/') || !isSafeRelative(folder === '' ? f.saveName : `${folder}/${f.saveName}`)) {
      skipped.push('A save could not be moved: the two copies are in different folders.')
      continue
    }
    const setAsideFile = baseName(owner.localId)
    const keptFile = baseName(keptOwner.localId)
    const from = folder === '' ? f.saveName : `${folder}/${f.saveName}`
    const root = owner.partition.mountPath
    const dirParts = folder === '' ? [] : folder.split('/')
    let fromInfo: Stats
    try {
      fromInfo = await lstat(join(root, ...from.split('/')))
    } catch {
      skipped.push(`${f.saveName} is no longer on the card.`)
      continue
    }
    if (!fromInfo.isFile() || fromInfo.isSymbolicLink()) {
      skipped.push(`${f.saveName} stays where it is.`)
      continue
    }
    const check = saveFollowFor(owner.localId.split('/')[0]!, f.saveName, fromInfo.size, setAsideFile, keptFile)
    if (!check.ok) {
      skipped.push(`${f.saveName} stays where it is: ${check.reason.charAt(0).toLowerCase()}${check.reason.slice(1)}`)
      continue
    }
    const toName = folder === '' ? check.newName : `${folder}/${check.newName}`
    const siblings = await readdir(join(root, ...dirParts)).catch(() => null)
    if (siblings === null) {
      skipped.push(`${f.saveName} stays where it is: the folder couldn't be read.`)
      continue
    }
    // Both copies keep a save: nothing is chosen. The kept copy's own file is not a save.
    const keptStem = keptFile.replace(/\.[^.]+$/, '').toLowerCase()
    const keptHasSave = siblings.some((n) => n !== keptFile && (n.toLowerCase().startsWith(keptStem + '.') || n.toLowerCase().startsWith(keptStem + '_')))
    if (keptHasSave) {
      skipped.push(`${f.saveName} stays where it is: the kept copy already has a save.`)
      continue
    }
    if (siblings.some((n) => n.toLowerCase() === check.newName.toLowerCase()) || used.has(from.toLowerCase()) || used.has(toName.toLowerCase())) {
      skipped.push(`${f.saveName} stays where it is: ${check.newName} is already there.`)
      continue
    }
    if (steps.length + 1 > MAX_STEPS) {
      skipped.push(`${f.saveName} stays where it is: this change would hold too many files.`)
      continue
    }
    used.add(from.toLowerCase())
    used.add(toName.toLowerCase())
    label ??= owner.partition.label
    steps.push({ from, to: toName, bytes: fromInfo.size, modifiedMs: fromInfo.mtimeMs })
  }
  const allSkipped = [...setAside.skipped, ...skipped]
  if (steps.length === 0) return { setAside, saves: null, skipped: allSkipped }
  const id = newChangeId()
  remember(id, label, 'save-move', drive)
  const saves: ChangePlan = {
    id,
    title: `Move ${steps.length} ${steps.length === 1 ? 'save' : 'saves'} next to the kept copy`,
    steps,
    bytes: steps.reduce((sum, s) => sum + s.bytes, 0),
    skipped: []
  }
  return { setAside, saves, skipped: allSkipped }
}

/** Carries out a plan exactly as previewed, or not at all. Never overwrites or deletes. */
export async function applyPlan(
  drive: Drive,
  plan: ChangePlan,
  onProgress: OnProgress = () => {},
  group?: ChangeGroupTag
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  const planId = typeof (plan as { id?: unknown })?.id === 'string' ? (plan as { id: string }).id : undefined
  return exclusive(drive, () => runApply(drive, plan, onProgress, group), { status: 'failed', reason: 'other' }, { planId })
}

/** Changes made to this card, newest first. */
export async function listChanges(drive: Drive): Promise<ChangeRecord[]> {
  const read = await readChanges(drive)
  return read?.records ?? []
}

/**
 * What History knows about this card: every readable change, and how many records could not be read. A record that
 * can't be read is never dropped silently: the caller says so. Null when the card can't be read at all.
 */
export async function readChanges(drive: Drive): Promise<{ records: ChangeRecord[]; unreadable: number } | null> {
  // The mark the History page shows: undo and free up of these records compare with it.
  historyMark.set(drive.id, cardMark(drive))
  const scan = await scanRecords(drive)
  if (!scan) return null
  const out = applyGroups(scan.found.map((f) => toChangeRecord(f.record)))
  return { records: out.sort(newestFirst), unreadable: scan.unreadable }
}

/**
 * Checks each group on the card. A complete group keeps its tag, and is one History entry. An incomplete or odd one
 * loses its tag, so its records are shown as single ones. A complete group that was partly undone (a stopped undo)
 * marks its parts still in place as interrupted, so the next open offers to finish it.
 */
function applyGroups(records: ChangeRecord[]): ChangeRecord[] {
  const byId = new Map<string, ChangeRecord[]>()
  for (const r of records) if (r.group) byId.set(r.group.id, [...(byId.get(r.group.id) ?? []), r])
  const whole = new Set<string>()
  const partlyUndone = new Set<string>()
  const stoppedGroups = new Set(records.filter((r) => r.group && r.undoStopped).map((r) => r.group!.id))
  for (const [id, parts] of byId) {
    if (!completeGroup(parts)) continue
    whole.add(id)
    if (parts.some((p) => p.state === 'undone') && parts.some((p) => p.state !== 'undone')) partlyUndone.add(id)
  }
  return records.map((r) => {
    if (!r.group) return r
    if (!whole.has(r.group.id)) {
      const { group: _single, ...single } = r
      return single
    }
    const state = partlyUndone.has(r.group.id) && r.state === 'done' ? 'interrupted' : r.state
    return { ...r, state, freeable: false, ...(stoppedGroups.has(r.group.id) ? { undoStopped: true } : {}) }
  })
}

/** Newest first; the id breaks a tie. */
function newestFirst(a: { id: string; created: string }, b: { id: string; created: string }): number {
  return Date.parse(b.created) - Date.parse(a.created) || (a.id < b.id ? 1 : -1)
}

/** Every readable record on the card, with the root of the partition whose history folder holds it. Only reads. */
async function scanRecords(
  drive: Drive
): Promise<{ found: { record: StoredRecord; root: string }[]; unreadable: number; unreadableIds: string[]; unknownUnreadable: boolean } | null> {
  try {
    if (!checkDrive(drive).ok) return null
    const seen = new Set<string>()
    const found: { record: StoredRecord; root: string }[] = []
    let unreadable = 0
    const unreadableIds: string[] = []
    let unknownUnreadable = false
    let scanned = 0
    for (const partition of [...gamesPartitions(drive), ...bootPartitions(drive)]) {
      const root = partition.mountPath!
      const dir = await historyFolder(root)
      if (dir === null) continue
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        unreadable++
        unknownUnreadable = true
        continue
      }
      for (const name of names) {
        const match = RECORD_FILE.exec(name)
        if (!match) continue
        if (scanned >= MAX_RECORDS) {
          unreadable++
          unknownUnreadable = true
          break
        }
        scanned++
        const id = match[1]!
        if (seen.has(id)) continue
        const record = await readRecordAt(join(dir, name), id)
        if (!record) {
          unreadable++
          unreadableIds.push(id)
          continue
        }
        seen.add(id)
        found.push({ record, root })
      }
    }
    return { found, unreadable, unreadableIds, unknownUnreadable }
  } catch {
    return null
  }
}

/** One file a finished change wrote. `sha256` null means the change removed it. `abs` is where it sits on the card now. */
export interface WrittenFile {
  rel: string
  abs: string
  sha256: string | null
  bytes: number
}

/**
 * What the last finished change on a card left behind. `unhashed` counts steps whose record keeps no hash (set-aside
 * moves), so they can't be compared.
 */
export interface FinishedChange {
  id: string
  title: string
  created: string
  files: WrittenFile[]
  unhashed: number
}

/**
 * The newest change on this card that finished ("done"), with the files it wrote and the hashes its record already
 * holds. `unreadable` when the card's history can't be read at all, `none` when no change has finished. Only reads.
 */
export async function lastFinishedChange(drive: Drive): Promise<{ status: 'change'; change: FinishedChange } | { status: 'none' | 'unreadable' }> {
  const scan = await scanRecords(drive)
  if (!scan) return { status: 'unreadable' }
  const done = scan.found.filter((f) => f.record.state === 'done').sort((a, b) => newestFirst(a.record, b.record))[0]
  if (!done) return { status: 'none' }
  return { status: 'change', change: finishedOf(done.record, done.root) }
}

function finishedOf(record: StoredRecord, root: string): FinishedChange {
  const files: WrittenFile[] = []
  let unhashed = 0
  const take = (rel: string, sha256: string | null, bytes: number) => {
    if (!isSafeRelative(rel)) unhashed++
    else files.push({ rel, abs: absOf(root, rel), sha256, bytes })
  }
  if (isAddKind(record.kind)) {
    for (const a of record.added ?? []) take(a.path, a.newSha, a.newBytes)
  } else if (record.kind === 'edit' || record.kind === 'rename') {
    for (const e of record.edits ?? []) take(e.path, e.newSha, e.newBytes)
    unhashed += (record.renames ?? []).length
  } else if (record.kind === 'saves' || record.kind === 'boot' || record.kind === 'tools' || record.kind === 'community') {
    for (const s of (record.saves ?? []).filter((x) => x.changed)) take(s.path, s.writtenSha, s.writtenBytes)
  } else {
    unhashed += record.steps.length
  }
  return { id: record.id, title: record.title, created: record.created, files, unhashed }
}

/**
 * The changes on this card that stopped partway (their record says "running"), and how many records couldn't be read.
 * Only reads. Null when the card can't be read.
 */
export async function checkChanges(drive: Drive): Promise<{ interrupted: ChangeRecord[]; unreadable: number } | null> {
  const read = await readChanges(drive)
  if (!read) return null
  return { interrupted: read.records.filter((r) => r.state === 'interrupted'), unreadable: read.unreadable }
}

/** Puts a change's files back. Never overwrites. Safe to run again after a failure. */
export async function undoChange(
  drive: Drive,
  changeId: string,
  onProgress: OnProgress = () => {},
  options: { anyway?: boolean } = {}
): Promise<UndoOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  if (typeof changeId !== 'string' || !CHANGE_ID.test(changeId)) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runUndo(drive, changeId, onProgress, options.anyway === true), { status: 'failed', reason: 'other' }, { history: true })
}

/**
 * Works out how to move one game (every file it uses, except saves) into another console folder of the same
 * games partition. Refuses, with the reason, if any file would land on one that already exists. Only reads.
 */
export async function planMoveToFolder(drive: Drive, gameId: string, folder: string): Promise<ChangePlan> {
  const id = newChangeId()
  const safety = checkDrive(drive)
  if (!safety.ok) return emptyPlan(id, [safety.reason])
  const info = consoleInfo(folder)
  if (!info || !isSafeRelative(folder) || folder.includes('/')) return emptyPlan(id, [`${folder} is not a console folder.`])

  const owner = ownerOf(gamesPartitions(drive), gameId)
  if (!owner) return emptyPlan(id, ['That game is no longer on the card.'])
  // Arcade sets depend on files beside each other (parent and BIOS sets), so a single file never moves into or out of one.
  const fromId = owner.localId.toLowerCase()
  const fromArcade = allConsoles().some((c) => c.arcade && (fromId === c.folder || fromId.startsWith(`${c.folder}/`)))
  if (info.arcade || fromArcade) {
    return emptyPlan(id, ['Arcade sets depend on files beside each other, so this game is not moved between folders.'])
  }
  const root = owner.partition.mountPath!
  let listing
  try {
    listing = await listGamesIn(root, { titles: true, files: true })
  } catch {
    return emptyPlan(id, ["The games partition couldn't be read."])
  }
  const files = listing.gameFiles?.get(owner.localId)
  const game = listing.games.find((g) => g.id === owner.localId)
  if (!files || !game) return emptyPlan(id, ['That game is no longer on the card.'])
  const from = game.consoleFolder
  if (from === folder) return emptyPlan(id, [`${game.title} is already in the ${consoleName(folder)} folder.`])
  if (!(await isFolderOnCard(root, folder))) {
    return emptyPlan(id, [`The ${consoleName(folder)} folder isn't on the card, so the game can't be moved there.`])
  }

  const steps: MoveStep[] = []
  const skipped: string[] = []
  for (const f of files) {
    const rel = f.path.slice(from.length + 1)
    const to = `${folder}/${rel}`
    if (!isSafeRelative(f.path) || isProtected(f.path) || isStudioPath(f.path)) {
      return emptyPlan(id, [`${baseName(f.path)} has a name this app can't move safely, so the game was not moved.`])
    }
    if ((await entryAt(root, to)) !== null) {
      return emptyPlan(id, [`${baseName(to)} is already in the ${consoleName(folder)} folder, so the game was not moved.`])
    }
    steps.push({ from: f.path, to, bytes: f.size, modifiedMs: f.mtimeMs })
  }
  const saves = await savesBeside(root, files[0]!.path.slice(0, files[0]!.path.lastIndexOf('/')), game.fileName)
  if (saves.length > 0) {
    skipped.push('Save files stay in their old folder, so the game may not find its save in the new one.')
  }
  remember(id, owner.partition.label, 'move', drive)
  return {
    id,
    title: `Move ${game.title} to the ${consoleName(folder)} folder`,
    steps,
    bytes: steps.reduce((sum, s) => sum + s.bytes, 0),
    skipped
  }
}

/** Save files in a console folder that use a game's name. Only looked at, never moved. */
async function savesBeside(root: string, dir: string, fileName: string): Promise<string[]> {
  const stem = fileName.slice(0, fileName.lastIndexOf('.') > 0 ? fileName.lastIndexOf('.') : fileName.length).toLowerCase()
  let names: string[]
  try {
    names = await readdir(join(root, dir))
  } catch {
    return []
  }
  return names.filter((n) => {
    const lower = n.toLowerCase()
    return isSaveFileName(n) && (lower.startsWith(stem + '.') || lower.startsWith(stem + '_'))
  })
}

async function isFolderOnCard(root: string, folder: string): Promise<boolean> {
  try {
    return (await lstat(join(root, folder))).isDirectory()
  } catch {
    return false
  }
}

/**
 * Writes text files as one change: each file's original bytes are kept (in the archive, and once more in
 * `originals/` if that is the first time), then the new bytes replace the file through a temporary file.
 * Refused unless every file still has the content it had when the fix was offered. Undo restores the originals.
 */
export async function applyEdits(
  drive: Drive,
  options: { label: string | null; title: string; edits: TextEdit[]; group?: ChangeGroupTag },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runEdits(drive, options, onProgress), { status: 'failed', reason: 'other' })
}

/**
 * Writes handheld files (settings, game lists, state files) as one change: each is one History entry with Undo.
 * Refused unless every file still has `expectSha` (null: must not exist yet). `remove` takes a file off the card;
 * undo puts it back. Undo after a later change to the same file is refused.
 */
export async function applyHandheldEdits(
  drive: Drive,
  options: { title: string; edits: TextEdit[] },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runEdits(drive, { label: null, title: options.title, edits: options.edits, handheld: true }, onProgress), { status: 'failed', reason: 'other' })
}

/**
 * Works out how to set plain files aside, as one change that undo can put back. `paths` are paths inside the
 * games partition (with the partition label first when the card has more than one, as game ids have).
 * Saves, game lists, BIOS files, themes, studio folders, links and folders are left where they are, and the
 * plan says why. Only reads.
 */
export async function planFiles(
  drive: Drive,
  paths: string[],
  reason: string,
  options: { refuseOccupied?: boolean } = {}
): Promise<ChangePlan> {
  const id = newChangeId()
  const title = titleText(reason) ?? 'Set aside files'
  const safety = checkDrive(drive)
  if (!safety.ok) return { id, title, steps: [], bytes: 0, skipped: [safety.reason] }
  if (!Array.isArray(paths) || paths.length === 0) return { id, title, steps: [], bytes: 0, skipped: ['No files were chosen.'] }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { id, title, steps: [], bytes: 0, skipped: ["The games partition couldn't be found."] }

  const skipped: string[] = []
  const candidates: string[] = []
  const seen = new Set<string>()
  let target: Partition | null = null
  for (const raw of paths) {
    if (candidates.length >= MAX_STEPS) {
      skipped.push(`No more than ${MAX_STEPS.toLocaleString()} files can be set aside at once, so the rest were left out.`)
      break
    }
    if (typeof raw !== 'string' || raw.length === 0) {
      skipped.push('A file was not recognised, so it was left out.')
      continue
    }
    const name = baseName(raw)
    const owner = partitions.length === 1 ? { partition: partitions[0]!, localId: raw } : ownerOf(partitions, raw)
    if (!owner) {
      skipped.push(`${name} is not on the games partition.`)
      continue
    }
    if (target === null) target = owner.partition
    else if (owner.partition !== target) {
      skipped.push(`${name} is on another games partition, so it is not in this change.`)
      continue
    }
    const rel = owner.localId
    if (!isSafeRelative(rel)) {
      skipped.push(`${name} has a name this app can't move safely, so it stays where it is.`)
      continue
    }
    const refusal = fileRefusal(rel)
    if (refusal !== null) {
      skipped.push(`${name} ${refusal}, so it stays where it is.`)
      continue
    }
    const key = rel.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push(rel)
  }
  if (target === null) return { id, title, steps: [], bytes: 0, skipped }

  const root = target.mountPath!
  try {
    await checkRoot(root)
  } catch {
    return { id, title, steps: [], bytes: 0, skipped: [...skipped, "The games partition couldn't be read."] }
  }
  const steps: MoveStep[] = []
  for (const rel of candidates) {
    const name = baseName(rel)
    try {
      const info = await entryAt(root, rel)
      if (info === null) skipped.push(`${name} is no longer on the card.`)
      else if (!info.isFile()) skipped.push(`${name} is not a plain file, so it stays where it is.`)
      else steps.push({ from: rel, to: `${STUDIO}/archive/${id}/${rel}`, bytes: info.size, modifiedMs: info.mtimeMs })
    } catch {
      skipped.push(`${name} couldn't be checked, so it stays where it is.`)
    }
  }
  if (steps.length === 0) return { id, title, steps: [], bytes: 0, skipped }
  remember(id, target.label, options.refuseOccupied ? 'files-guarded' : 'files', drive)
  return { id, title, steps, bytes: steps.reduce((sum, s) => sum + s.bytes, 0), skipped }
}

/**
 * Works out how to set a whole theme folder aside: every file inside themes/<name>, at any depth, as one change that
 * undo can put back. planFiles refuses theme folders, so this has its own checks: the name must be one plain folder,
 * the folder itself and everything in it must be real (no links, nothing unreadable), no save or game list may be
 * inside, and the change may not hold more than MAX_CHANGE_FILES files. Empty folders are left where they are.
 * Nothing is deleted. Only reads.
 */
export async function planThemeFolder(drive: Drive, themeName: string): Promise<ChangePlan> {
  const id = newChangeId()
  const title = `Set aside theme ${typeof themeName === 'string' ? themeName.slice(0, 200) : ''}`.trim()
  const refuse = (reason: string): ChangePlan => ({ id, title, steps: [], bytes: 0, skipped: [reason] })
  const safety = checkDrive(drive)
  if (!safety.ok) return refuse(safety.reason)
  if (typeof themeName !== 'string' || !isSafeRelative(themeName) || themeName.includes('/')) {
    return refuse('That theme name is not one folder name this app can move.')
  }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return refuse('Themes can be set aside only on a card with one games partition.')
  const root = partitions[0]!.mountPath
  if (!root) return refuse("The games partition couldn't be read.")
  const rel = `themes/${themeName}`
  try {
    await checkRoot(root)
    const folder = await entryAt(root, rel)
    if (folder === null) return refuse('That theme is no longer on the card.')
    if (folder.isSymbolicLink() || !folder.isDirectory()) return refuse('That theme is a link or not a folder, so it is left alone.')
  } catch {
    return refuse("The games partition couldn't be read.")
  }

  const found: { rel: string; size: number; mtimeMs: number }[] = []
  const problem = await collectThemeFiles(join(root, 'themes', themeName), rel, found)
  if (problem !== null) return refuse(problem)
  if (found.length > MAX_CHANGE_FILES) {
    return refuse(
      `This theme has ${found.length.toLocaleString()} files. One change can hold at most ${MAX_CHANGE_FILES.toLocaleString()}, so it was not set aside. Move part of it by hand first.`
    )
  }
  if (found.length === 0) return refuse('This theme has no files to set aside.')
  if (found.some((f) => isProtected(f.rel))) return refuse('This theme holds save data or a game list, so it is left alone.')

  const steps: MoveStep[] = found.map((f) => ({
    from: f.rel,
    to: `${STUDIO}/archive/${id}/${f.rel}`,
    bytes: f.size,
    modifiedMs: f.mtimeMs
  }))
  remember(id, partitions[0]!.label, 'set-aside', drive)
  return { id, title, steps, bytes: steps.reduce((sum, s) => sum + s.bytes, 0), skipped: [] }
}

/**
 * Lists every plain file under a folder, into `out` with paths inside the games partition. Returns a plain reason
 * when anything can't be used: a link, a folder that can't be read, or a file that can't be checked. Never follows links.
 */
async function collectThemeFiles(
  abs: string,
  rel: string,
  out: { rel: string; size: number; mtimeMs: number }[]
): Promise<string | null> {
  const depthLimit = 12
  const stack: { abs: string; rel: string; depth: number }[] = [{ abs, rel, depth: 0 }]
  while (stack.length > 0) {
    const next = stack.pop()!
    let entries
    try {
      entries = await readdir(next.abs, { withFileTypes: true })
    } catch {
      return "A folder in this theme couldn't be read, so the theme was not set aside."
    }
    for (const entry of entries) {
      const childRel = `${next.rel}/${entry.name}`
      if (entry.isSymbolicLink()) return 'This theme holds a link, so it is left alone.'
      if (!isSafeRelative(childRel)) return `${entry.name} has a name this app can't move safely, so the theme was left alone.`
      if (entry.isDirectory()) {
        if (next.depth + 1 > depthLimit) return 'This theme is nested too deeply to set aside safely.'
        stack.push({ abs: join(next.abs, entry.name), rel: childRel, depth: next.depth + 1 })
      } else if (entry.isFile()) {
        let info
        try {
          info = await lstat(join(next.abs, entry.name))
        } catch {
          return `${entry.name} couldn't be checked, so the theme was not set aside.`
        }
        out.push({ rel: childRel, size: info.size, mtimeMs: info.mtimeMs })
        if (out.length > MAX_CHANGE_FILES) return null
      } else {
        return `${entry.name} is not a plain file or folder, so the theme was left alone.`
      }
    }
  }
  return null
}

/** Largest text file applyNewFiles will write, in bytes. Notes and sheets are small. */
const MAX_NEW_TEXT_BYTES = 64 * 1024
/** Most files one change may add. */
const MAX_NEW_FILES = 50
/** Most files one unpack may write. Archives with more entries are refused before anything is written. */
export const MAX_UNPACK_FILES = 1000
/** The only kinds of file applyNewFiles writes. */
const NEW_TEXT = /\.(txt|md)$/i

/**
 * Adds small text files (.txt or .md) to the games partition as one change. Refuses any file that already exists,
 * and every place planFiles refuses. Undo removes each file again, but only while it is still exactly what was
 * written. Needs a card with exactly one games partition, so the change can't land on the wrong one.
 */
export async function applyNewFiles(
  drive: Drive,
  files: NewFile[],
  reason: string,
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runAddFiles(drive, files, reason, onProgress), { status: 'failed', reason: 'other' })
}

// ---- Planning helpers ----

function emptyPlan(id: string, skipped: string[], games = 0): ChangePlan {
  return { id, title: titleFor(games), steps: [], bytes: 0, skipped }
}

function titleFor(games: number): string {
  return `Set aside ${games} ${games === 1 ? 'game' : 'games'}`
}

/** Which partition an id belongs to. With one partition ids have no label; with two, each id starts with its label. */
export function ownerOf(partitions: Partition[], gameId: string): { partition: Partition; localId: string } | null {
  if (partitions.length === 1) return { partition: partitions[0]!, localId: gameId }
  for (const partition of partitions) {
    const prefix = `${partition.label}/`
    if (gameId.startsWith(prefix)) return { partition, localId: gameId.slice(prefix.length) }
  }
  return null
}

function newChangeId(now: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}

// ---- Path rules ----

/** A path inside the games partition: "/" separated, no empty, "." or ".." parts, no backslash, colon or control character. */
function isSafeRelative(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000) return false
  if (/[\\:\u0000-\u001f]/.test(value)) return false
  if (value.startsWith('/')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function isStudioPath(rel: string): boolean {
  return rel.split('/').some((part) => part.toLowerCase() === STUDIO)
}

/** Save files, including save-state folders on PSP, and game lists never move. */
function isProtected(rel: string): boolean {
  const parts = rel.split('/')
  const name = parts[parts.length - 1]!
  if (isSaveFileName(name) || name.toLowerCase() === 'gamelist.xml') return true
  return parts.slice(1, -1).some((part) => PROTECTED_FOLDERS.has(part.toLowerCase()))
}

/** Folders whose files planFiles and applyNewFiles never touch, at any depth. Compared in lower case. */
const RESTRICTED_FOLDERS = new Set(['.rk3326-studio', 'rk3326-studio', 'bios', 'themes', 'savestates'])

/** Every BIOS file name in data/bios.json, and every prefix-and-extension rule, in lower case. */
const BIOS_NAMES = new Set<string>()
const BIOS_PATTERNS: { prefix: string; exts: string[] }[] = []
for (const rules of Object.values((rawBios as unknown as { consoles: Record<string, Record<string, unknown>> }).consoles)) {
  for (const slot of [...((rules.required as BiosSlot[] | undefined) ?? []), ...((rules.optional as BiosSlot[] | undefined) ?? [])]) {
    for (const name of slot.names ?? []) BIOS_NAMES.add(name.toLowerCase())
    if (typeof slot.prefix === 'string') {
      BIOS_PATTERNS.push({ prefix: slot.prefix.toLowerCase(), exts: (slot.exts ?? []).map((e) => e.toLowerCase()) })
    }
  }
}
interface BiosSlot {
  names?: string[]
  prefix?: string
  exts?: string[]
}

function isBiosFile(name: string): boolean {
  const lower = name.toLowerCase()
  if (BIOS_NAMES.has(lower)) return true
  return BIOS_PATTERNS.some((p) => lower.startsWith(p.prefix) && p.exts.some((ext) => lower.endsWith(ext)))
}

/**
 * Why a plain file (or folder) may never be set aside or added, as a sentence fragment, or null when it may.
 * Covers every folder part, so a save folder or BIOS folder is refused at any depth.
 */
export function fileRefusal(rel: string): string | null {
  const parts = rel.split('/')
  if (parts.some((p) => RESTRICTED_FOLDERS.has(p.toLowerCase()) || PROTECTED_FOLDERS.has(p.toLowerCase()))) {
    return 'is in a folder this app never moves'
  }
  if (isProtected(rel)) return 'is save data or a game list'
  if (isBiosFile(baseName(rel))) return 'is a BIOS file'
  return null
}

/** A title from a caller's reason: trimmed, not empty, and short enough to store. */
function titleText(reason: unknown): string | null {
  if (typeof reason !== 'string') return null
  const text = reason.trim()
  return text.length > 0 && text.length <= 300 ? text : null
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

/**
 * Checks a list of steps from an untrusted plan or record. Every path must be safe, `to` must be exactly
 * the archive path for this id, and no two steps may share a name (case-insensitively, as exFAT does).
 */
function validateSteps(id: string, raw: unknown): MoveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) return null
  const prefix = `${STUDIO}/archive/${id}/`
  const froms = new Set<string>()
  const tos = new Set<string>()
  const out: MoveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { from, to, bytes, modifiedMs } = item
    if (!isSafeRelative(from) || !isSafeRelative(to)) return null
    if (isStudioPath(from) || isProtected(from)) return null
    if (to !== prefix + from) return null
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
    if (typeof modifiedMs !== 'number' || !Number.isFinite(modifiedMs)) return null
    const fromKey = from.toLowerCase()
    const toKey = to.toLowerCase()
    if (froms.has(fromKey) || tos.has(toKey)) return null
    froms.add(fromKey)
    tos.add(toKey)
    out.push({ from, to, bytes, modifiedMs })
  }
  return out
}

function parseRecord(text: string, expectedId: string): StoredRecord | null {
  if (!CHANGE_ID.test(expectedId)) return null
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  const record = parseData(data, expectedId)
  if (!record || !isObject(data)) return null
  // A damaged group tag is dropped, not the record: the record is still shown (and undone) as a single one.
  const group = validateGroupTag(data.group)
  const stopped = data.undoStopped === true && record.state !== 'undone' ? { undoStopped: true as const } : {}
  return { ...record, ...stopped, ...(group && groupable(record) ? { group } : {}) }
}

function parseData(data: unknown, expectedId: string): StoredRecord | null {
  if (!isObject(data) || data.id !== expectedId) return null
  const title = typeof data.title === 'string' && data.title.length <= 300 ? data.title : null
  const created = typeof data.created === 'string' && !Number.isNaN(Date.parse(data.created)) ? data.created : null
  if (title === null || created === null) return null
  if (typeof data.state !== 'string' || !['running', 'done', 'undone', 'freeing', 'freed'].includes(data.state)) return null
  const state = data.state as StoredRecord['state']
  // Freeing only ever applies to set-aside records. Any other kind with these states is refused, as an unknown state is.
  if ((data.state === 'freeing' || data.state === 'freed') && data.kind !== undefined) return null
  const freeKept = data.freeKept === undefined ? undefined : validateFreeKept(data.freeKept)
  if (freeKept === null) return null
  if (data.state === 'freeing' || data.state === 'freed') {
    const steps = validateSteps(expectedId, data.steps)
    if (steps === null) return null
    return { id: expectedId, title, created, state, steps, ...(freeKept ? { freeKept } : {}) }
  }
  if (data.kind === 'bulk') {
    const list = validateBulkList(data.list)
    if (list === null) return null
    return { id: expectedId, title, created, state, steps: [], kind: 'bulk', list }
  }
  if (data.kind === undefined && data.guard === 'occupied') {
    const steps = validateSteps(expectedId, data.steps)
    if (steps === null) return null
    return { id: expectedId, title, created, state, steps, guard: 'occupied', ...(freeKept ? { freeKept } : {}) }
  }
  if (data.kind === 'edit') {
    const edits = validateEdits(expectedId, data.edits)
    if (edits === null) return null
    return { id: expectedId, title, created, state, steps: [], kind: 'edit', edits }
  }
  if (data.kind === 'add' || data.kind === 'unpack') {
    // An unpack that was stopped before its first file has no files recorded yet: that is still a readable record.
    const added = validateAdded(data.added, data.kind, data.kind === 'unpack' && (data.state === 'running' || data.state === 'undone'))
    if (added === null) return null
    if (data.kind === 'add') return { id: expectedId, title, created, state, steps: [], kind: 'add', added }
    const guards = validateGuards(data.guards)
    const planned = validatePlanned(data.planned)
    if (guards === null || planned === null) return null
    return {
      id: expectedId,
      title,
      created,
      state,
      steps: [],
      kind: 'unpack',
      added,
      ...(guards.length > 0 ? { guards } : {}),
      ...(planned.length > 0 ? { planned } : {})
    }
  }
  if (data.kind === 'saves') {
    const saves = validateSaveSteps(expectedId, data.saves)
    if (saves === null) return null
    return { id: expectedId, title, created, state, steps: [], kind: 'saves', saves }
  }
  if (data.kind === 'boot' || data.kind === 'tools' || data.kind === 'community') {
    const boot = validateBootSteps(expectedId, data.saves, data.kind === 'tools' ? toolRefusal : data.kind === 'community' ? communityRecordRefusal : bootWriteRefusal)
    if (boot === null) return null
    return { id: expectedId, title, created, state, steps: [], kind: data.kind, saves: boot }
  }
  if (data.kind === 'model') {
    const model = validateModelSteps(expectedId, data.saves)
    if (model === null) return null
    return { id: expectedId, title, created, state, steps: [], kind: 'model', saves: model }
  }
  if (data.kind === 'rename') {
    // An edit-only change has no moves: an empty list is valid, so History can still read and undo it.
    const renames = Array.isArray(data.renames) && data.renames.length === 0 ? [] : validateRenames(data.renames)
    const edits = Array.isArray(data.edits) && data.edits.length === 0 ? [] : validateEdits(expectedId, data.edits)
    if (renames === null || edits === null) return null
    return { id: expectedId, title, created, state, steps: [], kind: 'rename', renames, edits }
  }
  if (data.kind === 'move') {
    const steps = validateMoveSteps(data.steps)
    if (steps === null) return null
    return { id: expectedId, title, created, state, steps, kind: 'move' }
  }
  if (data.kind === 'save-move') {
    const steps = validateSaveMoveSteps(data.steps)
    if (steps === null) return null
    return { id: expectedId, title, created, state, steps, kind: 'save-move' }
  }
  if (data.kind !== undefined) return null
  const steps = validateSteps(expectedId, data.steps)
  if (steps === null) return null
  return { id: expectedId, title, created, state, steps }
}

/** The kept list of a freed record. Null when it is malformed; undefined when there is none. */
function validateFreeKept(raw: unknown): FreeKept[] | undefined | null {
  if (!Array.isArray(raw) || raw.length > MAX_STEPS) return null
  const out: FreeKept[] = []
  for (const item of raw) {
    if (!isObject(item) || typeof item.path !== 'string' || typeof item.reason !== 'string') return null
    if (item.path.length > 1000 || item.reason.length > 500) return null
    out.push({ path: item.path, reason: item.reason })
  }
  return out
}

const SHA256 = /^[0-9a-f]{64}$/

/** The archive paths an unpack record guards. Absent means none. */
function validateGuards(raw: unknown): string[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_UNPACK_FILES) return null
  return raw.every((g) => isSafeRelative(g)) ? (raw as string[]) : null
}

/** Edit steps from a record. Each file is a text file of a kind this app edits, and its copy sits in this change's archive. */
function validateEdits(id: string, raw: unknown): EditStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) return null
  const prefix = `${STUDIO}/archive/${id}/`
  const seen = new Set<string>()
  const out: EditStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { path, copy, origSha, origBytes, newSha, newBytes, created } = item
    // A picture is allowed only as a file this change created (no saved copy), so undo can only remove it.
    const newPicture = created === true && copy === null && typeof path === 'string' && NEW_PICTURE.test(path)
    // A cheat file is allowed here too: its saved copy and its path must still be checked the same way.
    const cheatPath = typeof path === 'string' && CHEAT_FILE.test(path)
    // A picture made smaller in place: it existed, so its saved copy and its hash must be there for undo to put it back.
    const resizedPicture = created === false && typeof path === 'string' && PICTURE_FILE.test(path) && copy !== null && origSha !== null
    const handheld = typeof path === 'string' && HANDHELD_PATH.test(path)
    if (!isSafeRelative(path) || isStudioPath(path) || !(isEditablePath(path) || newPicture || cheatPath || resizedPicture || handheld)) return null
    if (seen.has(path.toLowerCase())) return null
    seen.add(path.toLowerCase())
    if (copy !== null && (typeof copy !== 'string' || copy !== prefix + path)) return null
    if (origSha !== null && (typeof origSha !== 'string' || !SHA256.test(origSha))) return null
    const removed = item.removed === true
    if (removed && (!handheld || typeof path !== 'string' || !HANDHELD_REMOVABLE.test(path) || copy === null || origSha === null || newSha !== ABSENT_SHA)) return null
    if (!removed && (typeof newSha !== 'string' || !SHA256.test(newSha))) return null
    if (typeof origBytes !== 'number' || !Number.isSafeInteger(origBytes) || origBytes < 0) return null
    if (typeof newBytes !== 'number' || !Number.isSafeInteger(newBytes) || newBytes < 0) return null
    if (typeof created !== 'boolean') return null
    out.push({ path: path as string, copy: copy as string | null, origSha: origSha as string | null, origBytes, newSha: newSha as string, newBytes, created, ...(removed ? { removed: true } : {}) })
  }
  return out
}

/** Files an edit may change: game lists, cue, gdi and m3u sheets. Never games, saves or anything else. */
const EDITABLE = /\.(xml|cue|gdi|m3u)$/i
/**
 * The menu sounds of a theme: a .wav directly under themes/<theme>/ (or in a folder inside it). Only the sound
 * replacement in src/core/theme-sounds.ts uses this, and it checks the file header before writing.
 */
const THEME_SOUND = /^themes\/[^/]+(\/[^/]+)*\.wav$/i
function isEditablePath(rel: string): boolean {
  if (EDITABLE.test(rel)) return true
  const parts = rel.split('/')
  return THEME_SOUND.test(rel) && parts.length <= 6 && !parts.some((part) => part.startsWith('.'))
}

interface PlannedFile {
  path: string
  bytes: number
  crc32: number
  dirs: string[]
}

/** The files an unpack may write. Absent means none. */
function validatePlanned(raw: unknown): PlannedFile[] | null {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > MAX_UNPACK_FILES) return null
  const out: PlannedFile[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { path, bytes, crc32: sum, dirs } = item
    if (typeof path !== 'string' || !isSafeRelative(path) || fileRefusal(path) !== null) return null
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
    if (typeof sum !== 'number' || !Number.isSafeInteger(sum) || sum < 0 || sum > 0xffffffff) return null
    if (!Array.isArray(dirs) || dirs.length > MAX_UNPACK_FILES) return null
    if (!dirs.every((d) => typeof d === 'string' && isSafeRelative(d) && fileRefusal(d) === null)) return null
    out.push({ path, bytes, crc32: sum, dirs: dirs as string[] })
  }
  return out
}

/**
 * What an unpack will write, from the card as it is now. Every file must be new. Folders that are missing are listed once,
 * under the first file that needs them. Only reads.
 */
async function plannedFilesFor(root: string, files: { path: string; bytes: number; crc32: number }[]): Promise<PlannedFile[]> {
  const out: PlannedFile[] = []
  const seenDirs = new Set<string>()
  for (const f of files) {
    if ((await entryAt(root, f.path)) !== null) throw new Stop('changed-since-preview')
    const dirs: string[] = []
    let rel = ''
    let missing = false
    for (const part of f.path.split('/').slice(0, -1)) {
      rel = rel ? `${rel}/${part}` : part
      if (!missing) {
        const info = await lstatOrNull(absOf(root, rel))
        if (info === null) missing = true
        else if (info.isSymbolicLink() || !info.isDirectory()) throw new Stop('other')
      }
      if (missing && !seenDirs.has(rel)) {
        seenDirs.add(rel)
        dirs.push(rel)
      }
    }
    out.push({ path: f.path, bytes: f.bytes, crc32: f.crc32, dirs })
  }
  return out
}

/** Files an "add" record created. Each must be a small text file in a place that may be written. */
function validateAdded(raw: unknown, kind: 'add' | 'unpack', allowEmpty = false): AddedFile[] | null {
  const most = kind === 'unpack' ? MAX_UNPACK_FILES : MAX_NEW_FILES
  if (!Array.isArray(raw) || (raw.length === 0 && !allowEmpty) || raw.length > most) return null
  const seen = new Set<string>()
  const out: AddedFile[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { path, newSha, newBytes, dirs } = item
    if (!isSafeRelative(path) || fileRefusal(path) !== null) return null
    if (kind === 'add' && !NEW_TEXT.test(path)) return null
    if (seen.has(path.toLowerCase())) return null
    seen.add(path.toLowerCase())
    if (typeof newSha !== 'string' || !SHA256.test(newSha)) return null
    const largest = kind === 'unpack' ? Number.MAX_SAFE_INTEGER : MAX_NEW_TEXT_BYTES
    if (typeof newBytes !== 'number' || !Number.isSafeInteger(newBytes) || newBytes < 0 || newBytes > largest) return null
    if (!Array.isArray(dirs) || dirs.length > most) return null
    if (!dirs.every((d) => isSafeRelative(d) && fileRefusal(d) === null)) return null
    out.push({ path, newSha, newBytes, dirs: dirs as string[] })
  }
  return out
}

function serialise(record: StoredRecord): string {
  const data: Record<string, unknown> = {
    format: 1,
    id: record.id,
    title: record.title,
    created: record.created,
    state: record.state
  }
  if (record.kind) data.kind = record.kind
  data.steps = record.steps.map((s) => ({ from: s.from, to: s.to, bytes: s.bytes, modifiedMs: s.modifiedMs }))
  if (record.freeKept) data.freeKept = record.freeKept
  if (record.guard) data.guard = record.guard
  if (record.undoStopped) data.undoStopped = true
  if (record.kind === 'edit') data.edits = record.edits
  if (record.kind === 'rename') {
    data.renames = record.renames
    data.edits = record.edits ?? []
    data.steps = []
  }
  if (isAddKind(record.kind)) data.added = record.added
  if (record.kind === 'unpack' && record.guards?.length) data.guards = record.guards
  if (record.kind === 'unpack' && record.planned?.length) data.planned = record.planned
  if (record.kind === 'saves' || record.kind === 'boot' || record.kind === 'tools' || record.kind === 'community' || record.kind === 'model') data.saves = record.saves
  if (record.kind === 'bulk') data.list = record.list
  if (record.group) data.group = record.group
  return JSON.stringify(data, null, 2) + '\n'
}

function toChangeRecord(record: StoredRecord): ChangeRecord {
  const edits = record.edits ?? []
  const added = record.added ?? []
  const saves = (record.saves ?? []).filter((s) => s.changed)
  const savesKind = record.kind === 'saves' || record.kind === 'boot' || record.kind === 'tools' || record.kind === 'community' || record.kind === 'model'
  return {
    id: record.id,
    title: record.title,
    created: record.created,
    files:
      record.kind === 'bulk'
        ? (record.list?.count ?? 0)
        : record.kind === 'rename'
        ? (record.renames ?? []).length + edits.length
        : record.kind === 'edit'
          ? edits.length
          : isAddKind(record.kind)
            ? added.length
            : savesKind
              ? saves.length
              : record.steps.length,
    bytes:
      record.kind === 'bulk'
        ? (record.list?.bytes ?? 0)
        : record.kind === 'rename'
        ? edits.reduce((sum, e) => sum + e.newBytes, 0) + (record.renames ?? []).reduce((sum, s) => sum + s.bytes, 0)
        : record.kind === 'edit'
        ? edits.reduce((sum, e) => sum + e.newBytes, 0)
        : isAddKind(record.kind)
          ? added.reduce((sum, a) => sum + a.newBytes, 0)
          : savesKind
            ? saves.reduce((sum, s) => sum + s.writtenBytes, 0)
            : record.steps.reduce((sum, s) => sum + s.bytes, 0),
    state: record.state === 'running' ? 'interrupted' : record.state,
    ...(isAddKind(record.kind) || record.kind === 'bulk' ? { removes: true } : {}),
    freeable: record.kind === undefined && !record.undoStopped && (record.state === 'done' || record.state === 'freeing'),
    ...(record.undoStopped ? { undoStopped: true } : {}),
    ...(record.group ? { group: record.group } : {})
  }
}

// ---- File system helpers ----

function absOf(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return null
    throw error
  }
}

/** Whether the games partition folder is still there. */
async function rootPresent(root: string): Promise<boolean> {
  try {
    return (await lstat(root)).isDirectory()
  } catch {
    return false
  }
}

async function checkRoot(root: string): Promise<void> {
  let info: Stats
  try {
    info = await lstat(root)
  } catch {
    throw new Stop('card-removed')
  }
  if (!info.isDirectory()) throw new Stop('other')
}

/**
 * Checks that every folder in `parts` is a real folder (not a link). Returns 'missing' if one doesn't exist yet.
 * Done before any lstat of a path below it, because lstat follows links in the middle of a path.
 */
async function ancestorState(root: string, parts: string[]): Promise<'ok' | 'missing'> {
  let rel = ''
  for (const part of parts) {
    rel = rel ? `${rel}/${part}` : part
    const info = await lstatOrNull(absOf(root, rel))
    if (info === null) return 'missing'
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Stop('other')
  }
  return 'ok'
}

/** The entry at a path inside the games partition, or null if it isn't there. */
async function entryAt(root: string, rel: string): Promise<Stats | null> {
  const parts = rel.split('/')
  if ((await ancestorState(root, parts.slice(0, -1))) === 'missing') return null
  return lstatOrNull(absOf(root, rel))
}

/** Creates the folders in `parts` that don't exist, recording each one made (relative to root) in `created`. */
async function ensureDirs(root: string, parts: string[], created: string[]): Promise<void> {
  let rel = ''
  for (const part of parts) {
    rel = rel ? `${rel}/${part}` : part
    const abs = absOf(root, rel)
    const info = await lstatOrNull(abs)
    if (info === null) {
      await mkdir(abs)
      created.push(rel)
    } else if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Stop('other')
    }
  }
}

/** Removes folders we made, deepest first. rmdir only removes empty folders, so nothing else can go. */
async function removeCreated(root: string, created: string[]): Promise<void> {
  for (const rel of [...created].reverse()) {
    await rmdir(absOf(root, rel)).catch(() => {})
  }
}

/** Writes a record in one step: a temp file, fsync, rename over the record, then fsync the folder. */
async function writeRecord(root: string, record: StoredRecord, created: string[]): Promise<void> {
  await ensureDirs(root, [STUDIO, 'history'], created)
  const finalPath = absOf(root, `${STUDIO}/history/${record.id}.json`)
  await writeVerified({ path: finalPath, data: Buffer.from(serialise(record), 'utf8'), overwrite: true })
}

/** Turns any error into one of the plain reasons. Read-only is detected from the error; a missing card from the root. */
async function failureOf(error: unknown, root: string): Promise<ChangeFailure> {
  if (error instanceof Stop) return error.reason
  if (error instanceof WriteNotProven) {
    if (error.reason === 'no-space') return 'no-room'
    if (error.reason === 'read-only') return 'read-only'
    if (error.reason === 'exists') return 'changed-since-preview'
    if (error.reason === 'card-removed' && !(await rootPresent(root))) return 'card-removed'
    return 'other'
  }
  const c = code(error)
  if (c === 'EROFS' || c === 'EACCES' || c === 'EPERM') return 'read-only'
  if (c === 'ENOSPC') return 'no-room'
  if ((c === 'ENOENT' || c === 'EIO' || c === 'ENXIO' || c === 'ENODEV') && !(await rootPresent(root))) {
    return 'card-removed'
  }
  return 'other'
}

/** Which games partition a plan belongs to. */
function rootForPlan(drive: Drive, planId: string): { root: string } | { reason: ChangeFailure } {
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { reason: 'card-removed' }
  const known = previews.get(planId)
  if (partitions.length === 1) {
    const only = partitions[0]!
    if (known && known.label !== only.label) return { reason: 'other' }
    return { root: only.mountPath! }
  }
  if (!known) return { reason: 'other' }
  const match = partitions.find((p) => p.label === known.label)
  return match ? { root: match.mountPath! } : { reason: 'other' }
}

/** The history folder of a games partition, or null if there isn't one (or it's unsafe to use). */
async function historyFolder(root: string): Promise<string | null> {
  try {
    if ((await ancestorState(root, [STUDIO, 'history'])) === 'missing') return null
  } catch {
    return null
  }
  return absOf(root, `${STUDIO}/history`)
}

async function readRecordAt(path: string, id: string): Promise<StoredRecord | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_RECORD_BYTES) return null
    const text = await readFile(path, 'utf8')
    return parseRecord(text, id)
  } catch {
    return null
  }
}

// ---- Apply ----

async function runApply(drive: Drive, plan: ChangePlan, onProgress: OnProgress, group?: ChangeGroupTag): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const kind = previews.get(typeof (plan as { id?: unknown })?.id === 'string' ? (plan as { id: string }).id : '')?.kind ?? 'set-aside'
  const valid = validatePlan(plan, kind)
  if (valid === null) return failed('other')
  const located = rootForPlan(drive, valid.id)
  if ('reason' in located) return failed(located.reason)
  const root = located.root
  const id = valid.id
  const steps = valid.steps
  const created: string[] = []
  const moved: MoveStep[] = []
  // Steps whose file was already gone before its turn. They are left out of the record, so undo never looks for them.
  const gone = new Set<MoveStep>()
  // Only plain-file changes (this tool's kind): game moves keep their strict checks.
  const setAside = kind === 'files' || kind === 'files-guarded'
  const recorded = (): MoveStep[] => steps.filter((step) => !gone.has(step))
  const record = (state: StoredRecord['state']): StoredRecord => ({
    id,
    title: valid.title,
    created: createdAt,
    state,
    steps: recorded(),
    ...(kind === 'move' || kind === 'save-move' ? { kind } : {}),
    ...(kind === 'files-guarded' ? { guard: 'occupied' as const } : {}),
    ...(group ? { group } : {})
  })
  const createdAt = new Date().toISOString()

  // 1 to 3: check every step, then write the record as "running", before anything moves.
  try {
    await checkRoot(root)
    for (const step of await preflight(root, steps, id, setAside)) gone.add(step)
    if (gone.size === steps.length) throw new Stop('changed-since-preview')
    if (Buffer.byteLength(serialise(record('running'))) > MAX_RECORD_BYTES) throw new Stop('other')
    await writeRecord(root, record('running'), created)
  } catch (error) {
    const reason = await failureOf(error, root)
    await removeCreated(root, created)
    return failed(reason)
  }

  // 4: move each file. Stop at the first problem.
  let failure: ChangeFailure | null = null
  const total = steps.length
  for (let i = 0; i < total; i++) {
    const step = steps[i]!
    try {
      await checkRoot(root)
      if (setAside && (await entryAt(root, step.from)) === null && (await entryAt(root, step.to)) === null) {
        // Gone by itself before its turn (for example, a Mac removed it). Nothing to move, and not an error.
        gone.add(step)
        onProgress({ done: i + 1, total })
        continue
      }
      await ensureDirs(root, step.to.split('/').slice(0, -1), created)
      if ((await entryAt(root, step.to)) !== null) throw new Stop('changed-since-preview')
      try {
        await rename(absOf(root, step.from), absOf(root, step.to))
      } catch (error) {
        // A rename can fail after it has already happened. Only count it as moved if it has.
        if (await hasMoved(root, step)) moved.push(step)
        throw error
      }
      moved.push(step)
      const landed = await entryAt(root, step.to)
      if (!landed || !landed.isFile() || landed.size !== step.bytes) throw new Stop('other')
      if ((await entryAt(root, step.from)) !== null) throw new Stop('other')
      onProgress({ done: i + 1, total })
    } catch (error) {
      failure = await failureOf(error, root)
      break
    }
  }

  // Every file went away by itself. There is nothing to undo, so no record is kept.
  if (failure === null && moved.length === 0) failure = 'changed-since-preview'

  // 6: everything moved. Mark the record done.
  if (failure === null) {
    try {
      await writeRecord(root, record('done'), created)
      return { status: 'done', changeId: id, files: moved.length }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root), moved: moved.length, planned: total }
    }
  }

  // 5: put back what moved, in reverse. Try every step, even after one fails.
  let stillMoved = 0
  for (let j = moved.length - 1; j >= 0; j--) {
    try {
      await putBack(root, moved[j]!)
    } catch {
      stillMoved++
    }
  }
  if (stillMoved > 0) return { status: 'interrupted', changeId: id, reason: failure, moved: stillMoved, planned: total }

  // All back: remove the record and the folders we made. If the record can't be removed, leave it so undo can finish.
  try {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`))
  } catch (error) {
    if (code(error) !== 'ENOENT') return { status: 'interrupted', changeId: id, reason: failure, moved: 0, planned: total }
  }
  await removeCreated(root, created)
  return failed(failure)
}

function validatePlan(plan: unknown, kind: PlanKind): { id: string; title: string; steps: MoveStep[] } | null {
  if (!isObject(plan)) return null
  const { id, title } = plan
  if (typeof id !== 'string' || !CHANGE_ID.test(id)) return null
  if (typeof title !== 'string' || title.length > 300) return null
  const steps = kind === 'move' ? validateMoveSteps(plan.steps) : kind === 'save-move' ? validateSaveMoveSteps(plan.steps) : validateSteps(id, plan.steps)
  if (steps === null) return null
  if ((kind === 'files' || kind === 'files-guarded') && steps.some((s) => fileRefusal(s.from) !== null)) return null
  return { id, title, steps }
}

/**
 * Steps of a move record: any safe path inside the games partition, outside the studio folder and protected files.
 * Names must not clash, case-insensitively, as exFAT does.
 */
function validateMoveSteps(raw: unknown): MoveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) return null
  const froms = new Set<string>()
  const tos = new Set<string>()
  const out: MoveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { from, to, bytes, modifiedMs } = item
    if (!isSafeRelative(from) || !isSafeRelative(to) || from === to) return null
    if (isStudioPath(from) || isStudioPath(to) || isProtected(from) || isProtected(to)) return null
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
    if (typeof modifiedMs !== 'number' || !Number.isFinite(modifiedMs)) return null
    const fromKey = from.toLowerCase()
    const toKey = to.toLowerCase()
    if (froms.has(fromKey) || tos.has(toKey)) return null
    froms.add(fromKey)
    tos.add(toKey)
    out.push({ from, to, bytes, modifiedMs })
  }
  return out
}

/**
 * Steps of a save move: a battery save (.sav or .srm) renamed inside its own folder, to the name the kept copy
 * takes. Nothing else is a save move. Names must not clash, case-insensitively, as exFAT does.
 */
function validateSaveMoveSteps(raw: unknown): MoveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) return null
  const tos = new Set<string>()
  const out: MoveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { from, to, bytes, modifiedMs } = item
    if (!isSafeRelative(from) || !isSafeRelative(to) || from === to || isStudioPath(from) || isStudioPath(to)) return null
    const folderOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')
    if (folderOf(from) !== folderOf(to)) return null
    const fromName = baseName(from)
    const toName = baseName(to)
    const ext = fromName.slice(fromName.lastIndexOf('.')).toLowerCase()
    if (!SAVE_MOVE_EXTENSIONS.has(ext) || toName.slice(toName.lastIndexOf('.')).toLowerCase() !== ext) return null
    if (isSaveFileName(fromName) !== true) return null
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
    if (typeof modifiedMs !== 'number' || !Number.isFinite(modifiedMs)) return null
    const toKey = to.toLowerCase()
    if (tos.has(toKey)) return null
    tos.add(toKey)
    out.push({ from, to, bytes, modifiedMs })
  }
  return out
}

/** Step 2: every file is still as previewed, and nothing is in the way. Changes nothing. */
/**
 * Checks every step before anything moves. For a set-aside change, a file that is already gone (and not yet at its
 * new place) is not an error: it is returned so the change can leave it out. Other changes still stop.
 */
async function preflight(root: string, steps: MoveStep[], id: string, setAside: boolean): Promise<MoveStep[]> {
  const absent: MoveStep[] = []
  if ((await entryAt(root, `${STUDIO}/history/${id}.json`)) !== null) throw new Stop('other')
  for (const step of steps) {
    await checkRoot(root)
    const from = await entryAt(root, step.from)
    if (setAside && from === null && (await entryAt(root, step.to)) === null) {
      absent.push(step)
      continue
    }
    if (!from || !from.isFile()) throw new Stop('changed-since-preview')
    if (from.size !== step.bytes || Math.abs(from.mtimeMs - step.modifiedMs) > MTIME_TOLERANCE_MS) {
      throw new Stop('changed-since-preview')
    }
    if ((await entryAt(root, step.to)) !== null) throw new Stop('changed-since-preview')
  }
  return absent
}

async function hasMoved(root: string, step: MoveStep): Promise<boolean> {
  try {
    const from = await entryAt(root, step.from)
    const to = await entryAt(root, step.to)
    return from === null && to !== null && to.isFile()
  } catch {
    return false
  }
}

/** Moves one set-aside file back. Refuses to overwrite anything. */
async function putBack(root: string, step: MoveStep): Promise<void> {
  await checkRoot(root)
  const from = await entryAt(root, step.from)
  const to = await entryAt(root, step.to)
  if (from === null && to !== null && to.isFile()) {
    await rename(absOf(root, step.to), absOf(root, step.from))
    const back = await entryAt(root, step.from)
    if (!back || !back.isFile()) throw new Stop('other')
    return
  }
  // Already back, or something is in the way. Either way, nothing to do.
  if (from !== null && to === null) return
  throw new Stop('other')
}

// ---- Text edits ----

const MAX_EDIT_BYTES = 20 * 1024 * 1024

function sha256Of(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

async function runEdits(
  drive: Drive,
  options: { label: string | null; title: string; edits: TextEdit[]; pictures?: boolean; cheats?: boolean; resize?: boolean; handheld?: boolean; group?: ChangeGroupTag },
  onProgress: OnProgress
): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const partitions = gamesPartitions(drive)
  const partition = partitions.length === 1 && options.label === null ? partitions[0] : partitions.find((p) => p.label === options.label)
  if (!partition?.mountPath) return failed('other')
  const root = partition.mountPath
  const edits = options.edits
  if (typeof options.title !== 'string' || options.title.length > 300) return failed('other')
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > MAX_STEPS) return failed('other')
  const seen = new Set<string>()
  if (options.cheats === true && (edits.length !== 1 || !CHEAT_FILE.test(edits[0]!.path))) return failed('other')
  for (const e of edits) {
    const picture = options.pictures === true && e.expectSha === null && NEW_PICTURE.test(e.path)
    const cheat = options.cheats === true
    const resized = options.resize === true && e.expectSha !== null && PICTURE_FILE.test(e.path)
    const handheld = options.handheld === true && HANDHELD_PATH.test(e.path)
    if (!isSafeRelative(e.path) || isStudioPath(e.path) || !(isEditablePath(e.path) || picture || cheat || resized || handheld) || isSaveFileName(baseName(e.path))) return failed('other')
    if (seen.has(e.path.toLowerCase())) return failed('other')
    seen.add(e.path.toLowerCase())
    if (e.expectSha !== null && !SHA256.test(e.expectSha)) return failed('other')
    if (e.remove === true && (!handheld || !HANDHELD_REMOVABLE.test(e.path) || e.expectSha === null)) return failed('other')
    if (!Buffer.isBuffer(e.next) || e.next.length > MAX_EDIT_BYTES) return failed('other')
  }

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const archiveBase = `${STUDIO}/archive/${id}`
  let steps: EditStep[] = []
  const currents: (Buffer | null)[] = []

  // 1 to 3: every file still has what the fix was based on; then the record is written as "running".
  try {
    await checkRoot(root)
    for (const e of edits) {
      const info = await entryAt(root, e.path)
      if (e.expectSha === null) {
        if (info !== null) throw new Stop('changed-since-preview')
        currents.push(null)
        continue
      }
      if (!info || !info.isFile()) throw new Stop('changed-since-preview')
      const buf = await readFile(absOf(root, e.path))
      if (sha256Of(buf) !== e.expectSha) throw new Stop('changed-since-preview')
      currents.push(buf)
    }
    steps = edits.map((e, i) => {
      const original = currents[i]
      const removed = e.remove === true
      return {
        path: e.path,
        copy: original ? `${archiveBase}/${e.path}` : null,
        origSha: original ? sha256Of(original) : null,
        origBytes: original ? original.length : 0,
        newSha: removed ? ABSENT_SHA : sha256Of(e.next),
        newBytes: removed ? 0 : e.next.length,
        created: original === null,
        ...(removed ? { removed: true } : {})
      }
    })
    for (const step of steps) {
      if (step.copy && (await entryAt(root, step.copy)) !== null) throw new Stop('other')
    }
    const record: StoredRecord = {
      id,
      title: options.title,
      created: createdAt,
      state: 'running',
      steps: [],
      kind: 'edit',
      edits: steps,
      ...(options.group ? { group: options.group } : {})
    }
    if (Buffer.byteLength(serialise(record)) > MAX_RECORD_BYTES) throw new Stop('other')
    await writeRecord(root, record, created)
  } catch (error) {
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  // 4: keep originals, then write each new file. Stop at the first problem.
  const applied: { step: EditStep; original: Buffer | null }[] = []
  // Files this change wrote beside the record (saved originals). Removed with the record when the change is rolled back.
  const wrote: string[] = []
  let failure: ChangeFailure | null = null
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!
    const step = steps[i]!
    const original = currents[i] ?? null
    try {
      await checkRoot(root)
      if (original) {
        await ensureDirs(root, step.copy!.split('/').slice(0, -1), created)
        wrote.push(step.copy!)
        await writeFileAtomic(root, step.copy!, original, false, created)
        await keepFirstOriginal(root, e.path, original, wrote)
      }
      applied.push({ step, original })
      if (step.removed) {
        await unlink(absOf(root, e.path))
        if ((await entryAt(root, e.path)) !== null) throw new Stop('other')
        onProgress({ done: i + 1, total: edits.length })
        continue
      }
      if (original === null && options.cheats === true) await ensureDirs(root, e.path.split('/').slice(0, -1), created)
      await writeFileAtomic(root, e.path, e.next, original !== null, created)
      const back = await readFile(absOf(root, e.path))
      if (sha256Of(back) !== step.newSha) throw new Stop('other')
      onProgress({ done: i + 1, total: edits.length })
    } catch (error) {
      failure = await failureOf(error, root)
      break
    }
  }

  if (failure === null) {
    try {
      const done: StoredRecord = { id, title: options.title, created: createdAt, state: 'done', steps: [], kind: 'edit', edits: steps }
      await writeRecord(root, options.group ? { ...done, group: options.group } : done, created)
      return { status: 'done', changeId: id, files: edits.length }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
  }

  // 5: put back every file that was touched, newest first. Nothing is overwritten except with its own original.
  let allBack = true
  for (const item of [...applied].reverse()) {
    try {
      const now = await entryAt(root, item.step.path)
      const data = now && now.isFile() ? await readFile(absOf(root, item.step.path)) : null
      if (item.step.removed) {
        if (data === null && item.original) await writeFileAtomic(root, item.step.path, item.original, false, [])
      } else if (item.step.created) {
        if (data !== null && sha256Of(data) === item.step.newSha) await unlink(absOf(root, item.step.path))
      } else if (item.original && (data === null || sha256Of(data) !== item.step.origSha)) {
        await writeFileAtomic(root, item.step.path, item.original, true, [])
      }
    } catch {
      allBack = false
    }
  }
  if (!allBack) return { status: 'interrupted', changeId: id, reason: failure }
  try {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`))
  } catch (error) {
    if (code(error) !== 'ENOENT') return { status: 'interrupted', changeId: id, reason: failure }
  }
  // The record is gone, so the copies written for it are removed too (an absent file is fine).
  for (const rel of wrote) await unlink(absOf(root, rel)).catch(() => {})
  await removeCreated(root, created)
  return failed(failure)
}

/** A RetroArch cheat file in the games partition: cheats/<console folder>/<game>.cht. Nothing else is written this way. */
const CHEAT_FILE = /^cheats\/[^/]+\/[^/]+\.cht$/i

/**
 * Writes one cheat file as a change that undo can put back. The file must still have `expectSha` (null: must not exist
 * yet). Undo puts back the exact old bytes, or removes a new file only while it is still exactly what was written.
 */
export async function applyCheatFile(
  drive: Drive,
  options: { label: string | null; title: string; edit: TextEdit },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  const run = () => runEdits(drive, { label: options.label, title: options.title, edits: [options.edit], cheats: true }, onProgress)
  return exclusive(drive, run, { status: 'failed', reason: 'other' })
}

/** The only picture kind applyPictureEdits writes, and only as a file that does not exist yet. */
const NEW_PICTURE = /\.png$/i

/**
 * One change that writes a new PNG and points a gamelist.xml at it. Exactly two edits: the list (must already exist,
 * checked by its hash) and one new .png (must not exist). The picture is never overwritten, and undo removes it again
 * only while it is still exactly what was written, and puts the list back byte for byte.
 */
export async function applyPictureEdits(
  drive: Drive,
  options: { label: string | null; title: string; edits: TextEdit[] },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  const failed: ApplyOutcome = { status: 'failed', reason: 'other' }
  if (!checkDrive(drive).ok || !Array.isArray(options.edits) || options.edits.length !== 2) return failed
  const list = options.edits.filter((e) => /(^|\/)gamelist\.xml$/i.test(e.path) && e.expectSha !== null)
  const picture = options.edits.filter((e) => NEW_PICTURE.test(e.path) && e.expectSha === null)
  if (list.length !== 1 || picture.length !== 1) return failed
  return exclusive(drive, () => runEdits(drive, { ...options, pictures: true }, onProgress), failed)
}

/**
 * One change for a console that has no gamelist.xml yet: writes the new list and one new PNG beside it. Both must not
 * exist yet. Undo removes both again, but only while they are still exactly what was written, so the card is back to
 * how it was before the change (no list at all).
 */
export async function applyPictureNewList(
  drive: Drive,
  options: { label: string | null; title: string; edits: TextEdit[] },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  const failed: ApplyOutcome = { status: 'failed', reason: 'other' }
  if (!checkDrive(drive).ok || !Array.isArray(options.edits) || options.edits.length !== 2) return failed
  const list = options.edits.filter((e) => /(^|\/)gamelist\.xml$/i.test(e.path) && e.expectSha === null)
  const picture = options.edits.filter((e) => NEW_PICTURE.test(e.path) && e.expectSha === null)
  if (list.length !== 1 || picture.length !== 1) return failed
  return exclusive(drive, () => runEdits(drive, { ...options, pictures: true }, onProgress), failed)
}

/** Most pictures one batch change may write. One Undo takes back the whole batch. */
export const MAX_PICTURE_BATCH = 200

/**
 * One change that writes many new PNGs and points gamelist.xml files at them (Find missing pictures). Every edit is
 * either a new .png (must not exist yet) or a gamelist.xml (must still have the hash it was previewed with). Nothing
 * is overwritten or deleted, and one Undo puts every file back. Same checks as applyPictureEdits, for many games.
 */
export async function applyPictureBatch(
  drive: Drive,
  options: { label: string | null; title: string; edits: TextEdit[] },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  const failed: ApplyOutcome = { status: 'failed', reason: 'other' }
  if (!checkDrive(drive).ok || !Array.isArray(options.edits)) return failed
  const pictures = options.edits.filter((e) => NEW_PICTURE.test(e.path) && e.expectSha === null)
  const lists = options.edits.filter((e) => /(^|\/)gamelist\.xml$/i.test(e.path) && e.expectSha !== null)
  if (pictures.length === 0 || pictures.length > MAX_PICTURE_BATCH) return failed
  if (pictures.length + lists.length !== options.edits.length) return failed
  return exclusive(drive, () => runEdits(drive, { ...options, pictures: true }, onProgress), failed)
}

/** A picture file that applyPictureResize may overwrite in place. Only the picture bytes change; names and types stay. */
const PICTURE_FILE = /\.(png|jpe?g)$/i

/** Most pictures one resize change may replace. One Undo takes back the whole change. */
export const MAX_RESIZE_BATCH = 500

/**
 * One change that replaces existing picture files (PNG or JPEG) with smaller copies of the same name and type.
 * Every edit must still have the hash it was previewed with (expectSha), so a picture changed after the preview is
 * refused and nothing is written. Each original is kept as a copy, and one Undo puts every original back byte for
 * byte. gamelist.xml is never part of this change, so the lists need no edit.
 */
export async function applyPictureResize(
  drive: Drive,
  options: { label: string | null; title: string; edits: TextEdit[] },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  const failed: ApplyOutcome = { status: 'failed', reason: 'other' }
  if (!checkDrive(drive).ok || !Array.isArray(options.edits)) return failed
  if (options.edits.length === 0 || options.edits.length > MAX_RESIZE_BATCH) return failed
  for (const e of options.edits) {
    if (e.expectSha === null || !PICTURE_FILE.test(e.path) || /(^|\/)gamelist\.xml$/i.test(e.path)) return failed
  }
  return exclusive(drive, () => runEdits(drive, { ...options, resize: true }, onProgress), failed)
}

/** Keeps the first original of a file under .rk3326-studio/originals, once. Never overwritten. */
async function keepFirstOriginal(root: string, rel: string, original: Buffer, wrote: string[]): Promise<void> {
  const keep = `${STUDIO}/originals/${rel}`
  if ((await entryAt(root, keep)) !== null) return
  await ensureDirs(root, keep.split('/').slice(0, -1), [])
  wrote.push(keep)
  await writeFileAtomic(root, keep, original, false, [])
}

/**
 * Writes a whole file through a temporary file in the same folder, then renames it into place. Without
 * `overwrite` the rename is refused if the file is there. The caller reads it back to check.
 */
async function writeFileAtomic(root: string, rel: string, data: Buffer, overwrite: boolean, created: string[]): Promise<void> {
  void created
  // Written, flushed, read back and compared (verified-write.ts). A difference throws, so the change is not recorded as done.
  await writeVerified({ path: absOf(root, rel), data, overwrite })
}

/** Puts one edited file back the way it was. Returns a plain reason when it was left alone. */
async function undoEdit(root: string, e: EditStep): Promise<string | null> {
  await checkRoot(root)
  const info = await entryAt(root, e.path)
  const now = info && info.isFile() ? await readFile(absOf(root, e.path)) : null
  const nowSha = now === null ? null : sha256Of(now)
  if (e.removed) {
    // Put the saved copy back, only while the file is still absent (or already the original).
    if (nowSha === e.origSha) return null
    if (nowSha !== null) return 'This file has changed since it was edited.'
    if (!e.copy || e.origSha === null) return MOVE_FAILED
    const copy = await readFile(absOf(root, e.copy)).catch(() => null)
    if (copy === null || sha256Of(copy) !== e.origSha) {
      return 'The saved copy of this file is missing or damaged, so the file was left alone.'
    }
    await writeFileAtomic(root, e.path, copy, false, [])
    const back = await readFile(absOf(root, e.path))
    if (sha256Of(back) !== e.origSha) throw new Stop('other')
    return null
  }
  if (e.created) {
    if (nowSha === null) return null
    if (nowSha !== e.newSha) return 'This file has changed since it was edited.'
    await unlink(absOf(root, e.path))
    return null
  }
  if (nowSha === e.origSha) return null
  if (nowSha !== e.newSha) return 'This file has changed since it was edited.'
  if (!e.copy || e.origSha === null) return MOVE_FAILED
  const copy = await readFile(absOf(root, e.copy)).catch(() => null)
  if (copy === null || sha256Of(copy) !== e.origSha) {
    return 'The saved copy of this file is missing or damaged, so the file was left alone.'
  }
  await writeFileAtomic(root, e.path, copy, true, [])
  const back = await readFile(absOf(root, e.path))
  if (sha256Of(back) !== e.origSha) throw new Stop('other')
  return null
}

async function runUndoEdits(root: string, record: StoredRecord, onProgress: OnProgress): Promise<UndoOutcome> {
  const edits = record.edits ?? []
  const left: { path: string; reason: string }[] = []
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]!
    try {
      // A stop while the file was being written can leave its temporary copy beside it. Only that name is removed.
      await removeStaleTemps(root, e.path)
      const reason = await undoEdit(root, e)
      if (reason !== null) left.push({ path: e.path, reason })
    } catch {
      if (!(await rootPresent(root))) return { status: 'failed', reason: 'card-removed' }
      left.push({ path: e.path, reason: MOVE_FAILED })
    }
    onProgress({ done: i + 1, total: edits.length })
  }
  if (left.length > 0) return { status: 'partial', files: edits.length - left.length, left }
  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return { status: 'failed', reason: await failureOf(error, root) }
  }
  return { status: 'done', files: edits.length }
}

// ---- Added text files ----

async function runAddFiles(drive: Drive, files: NewFile[], reason: string, onProgress: OnProgress): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const title = titleText(reason)
  if (title === null || !Array.isArray(files) || files.length === 0 || files.length > MAX_NEW_FILES) return failed('other')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return failed('other')
  const root = partitions[0]!.mountPath!

  const items: { path: string; data: Buffer }[] = []
  const seen = new Set<string>()
  for (const f of files) {
    if (!isObject(f) || typeof f.path !== 'string' || typeof f.text !== 'string') return failed('other')
    if (!isSafeRelative(f.path) || !NEW_TEXT.test(f.path) || fileRefusal(f.path) !== null) return failed('other')
    if (seen.has(f.path.toLowerCase())) return failed('other')
    seen.add(f.path.toLowerCase())
    const data = Buffer.from(f.text, 'utf8')
    if (data.length > MAX_NEW_TEXT_BYTES) return failed('other')
    items.push({ path: f.path, data })
  }

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const added: AddedFile[] = []

  // 1 to 3: every file is new, every folder it needs is either real or missing; then the record is written as "running".
  try {
    await checkRoot(root)
    for (const item of items) {
      if ((await entryAt(root, item.path)) !== null) throw new Stop('changed-since-preview')
      const dirs: string[] = []
      let rel = ''
      let missing = false
      for (const part of item.path.split('/').slice(0, -1)) {
        rel = rel ? `${rel}/${part}` : part
        if (missing) {
          dirs.push(rel)
          continue
        }
        // Every folder above a real one is real (checked as we go), so lstat never follows a link here.
        const info = await lstatOrNull(absOf(root, rel))
        if (info === null) {
          missing = true
          dirs.push(rel)
        } else if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new Stop('other')
        }
      }
      added.push({ path: item.path, newSha: sha256Of(item.data), newBytes: item.data.length, dirs })
    }
    const record: StoredRecord = { id, title, created: createdAt, state: 'running', steps: [], kind: 'add', added }
    if (Buffer.byteLength(serialise(record)) > MAX_RECORD_BYTES) throw new Stop('other')
    await writeRecord(root, record, created)
  } catch (error) {
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  // 4: write each file. Stop at the first problem.
  const written: AddedFile[] = []
  let failure: ChangeFailure | null = null
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    try {
      await checkRoot(root)
      await ensureDirs(root, item.path.split('/').slice(0, -1), created)
      await writeFileAtomic(root, item.path, item.data, false, created)
      written.push(added[i]!)
      const back = await readFile(absOf(root, item.path))
      if (sha256Of(back) !== added[i]!.newSha) throw new Stop('other')
      onProgress({ done: i + 1, total: items.length })
    } catch (error) {
      failure = await failureOf(error, root)
      break
    }
  }

  if (failure === null) {
    try {
      await writeRecord(root, { id, title, created: createdAt, state: 'done', steps: [], kind: 'add', added }, created)
      return { status: 'done', changeId: id, files: items.length }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
  }

  // 5: take back every file this change wrote, newest first. A file that no longer matches what was written is left alone.
  let allBack = true
  for (const step of [...written].reverse()) {
    try {
      if (!(await removeAdded(root, step))) allBack = false
    } catch {
      allBack = false
    }
  }
  if (!allBack) return { status: 'interrupted', changeId: id, reason: failure }
  try {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`))
  } catch (error) {
    if (code(error) !== 'ENOENT') return { status: 'interrupted', changeId: id, reason: failure }
  }
  await removeCreated(root, created)
  return failed(failure)
}

/**
 * One file to write from a source the caller opens. `open` yields exactly `bytes` bytes, in order, and the caller
 * opens them one after another (never two at once). `crc32` is the file's CRC-32, checked on the card copy.
 */
export interface StreamedFile {
  path: string
  bytes: number
  crc32: number
  open(): Promise<AsyncIterable<Uint8Array>>
}

/** Most bytes read in one go when a file is hashed or checked, so a large file never sits in memory. */
const HASH_CHUNK = 1024 * 1024

/**
 * Writes files too large to hold in memory (such as an unpacked disc image) as one change. Each file is written
 * through a temporary name, read back and checked against its size, CRC-32 and SHA-256, then renamed into place.
 * Refused if any file already exists. An error or cancel removes every file this change wrote, and any temporary
 * file. `onProgress` counts bytes. Undo works like the small-file add: a file is removed only while unchanged.
 * Needs exactly one games partition.
 */
export async function applyStreamedFiles(
  drive: Drive,
  files: StreamedFile[],
  reason: string,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal,
  guards: string[] = [],
  group?: ChangeGroupTag
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  if (!Array.isArray(guards) || guards.length > MAX_UNPACK_FILES || !guards.every((g) => isSafeRelative(g))) {
    return { status: 'failed', reason: 'other' }
  }
  return exclusive(drive, () => runStreamedFiles(drive, files, reason, onProgress, signal, guards, group), { status: 'failed', reason: 'other' })
}

/**
 * Adds the files of one theme as one change (theme-install.ts). Up to MAX_BULK_FILES files. The list of files is kept
 * in its own checked file, so the record stays small. Same rules as applyStreamedFiles, except that files may go inside
 * one theme folder (see themeRefusal). Undo removes exactly the listed files that are still ours.
 */
export async function applyThemeFiles(
  drive: Drive,
  files: StreamedFile[],
  reason: string,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runBulkFiles(drive, files, reason, onProgress, signal, themeRefusal), { status: 'failed', reason: 'other' })
}

/** A file inside one theme folder: themes/<name>/..., with a name isThemeName accepts and no other restricted part. */
export function themeRefusal(rel: string): string | null {
  const parts = rel.split('/')
  if (parts.length < 2 || parts[0] !== 'themes' || !isThemeName(parts[1])) return 'is outside one theme folder'
  return fileRefusal(parts.slice(1).join('/'))
}


function isAddKind(kind: StoredRecord['kind']): boolean {
  return kind === 'add' || kind === 'unpack'
}

/** SHA-256 of a file, read in pieces. */
async function sha256OfFile(abs: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(abs, { highWaterMark: HASH_CHUNK })) hash.update(chunk)
  return hash.digest('hex')
}

async function runStreamedFiles(
  drive: Drive,
  files: StreamedFile[],
  reason: string,
  onProgress: OnProgress,
  signal: AbortSignal | undefined,
  guards: string[],
  group?: ChangeGroupTag
): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const title = titleText(reason)
  if (title === null || !Array.isArray(files) || files.length === 0 || files.length > MAX_UNPACK_FILES) return failed('other')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return failed('other')
  const root = partitions[0]!.mountPath!

  const seen = new Set<string>()
  let totalBytes = 0
  for (const f of files) {
    if (!isObject(f) || typeof f.path !== 'string' || typeof f.open !== 'function') return failed('other')
    if (!isSafeRelative(f.path) || fileRefusal(f.path) !== null) return failed('other')
    if (seen.has(f.path.toLowerCase())) return failed('other')
    seen.add(f.path.toLowerCase())
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) return failed('other')
    if (!Number.isSafeInteger(f.crc32) || f.crc32 < 0 || f.crc32 > 0xffffffff) return failed('other')
    totalBytes += f.bytes
  }
  if (!Number.isSafeInteger(totalBytes)) return failed('other')

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const added: AddedFile[] = []
  let planned: PlannedFile[] = []
  const unpackRecord = (state: StoredRecord['state']): StoredRecord => ({
    id,
    title,
    created: createdAt,
    state,
    steps: [],
    kind: 'unpack',
    added,
    ...(guards.length > 0 ? { guards } : {}),
    ...(planned.length > 0 ? { planned } : {}),
    ...(group ? { group } : {})
  })

  // Every file must be new before anything is written. The record starts as "running" with the planned files, then grows.
  try {
    await checkRoot(root)
    planned = await plannedFilesFor(root, files.map((f) => ({ path: f.path, bytes: f.bytes, crc32: f.crc32 })))
    await writeRecord(root, unpackRecord('running'), created)
  } catch (error) {
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  let done = 0
  let failure: ChangeFailure | null = null
  for (const f of files) {
    try {
      if (signal?.aborted) throw new Stop('other')
      await checkRoot(root)
      const dirs = await missingFolders(root, f.path)
      await ensureDirs(root, f.path.split('/').slice(0, -1), created)
      const source = await f.open()
      // A pull or a kill during an earlier try can leave its temporary copy beside this name. It is ours and is cleared first.
      await removeStaleTemps(root, f.path)
      const sha = await writeStreamedAtomic(root, f.path, source, f, signal, (n) => onProgress({ done: done + n, total: totalBytes }))
      added.push({ path: f.path, newSha: sha, newBytes: f.bytes, dirs })
      done += f.bytes
      onProgress({ done, total: totalBytes })
      await writeRecord(root, unpackRecord('running'), created)
    } catch (error) {
      failure = signal?.aborted ? 'other' : await failureOf(error, root)
      break
    }
  }

  if (failure === null) {
    try {
      await writeRecord(root, unpackRecord('done'), created)
      return { status: 'done', changeId: id, files: added.length }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
  }

  // Take back every file this change wrote, newest first. A file that no longer matches what was written is left alone.
  let allBack = true
  for (const step of [...added].reverse()) {
    try {
      if (!(await removeAdded(root, step))) allBack = false
    } catch {
      allBack = false
    }
  }
  if (!allBack) return { status: 'interrupted', changeId: id, reason: failure }
  try {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`))
  } catch (error) {
    if (code(error) !== 'ENOENT') return { status: 'interrupted', changeId: id, reason: failure }
  }
  await removeCreated(root, created)
  return failed(failure)
}

/** The folders above a path that don't exist yet, parents first. */
async function missingFolders(root: string, rel: string): Promise<string[]> {
  const missing: string[] = []
  let current = ''
  let gone = false
  for (const part of rel.split('/').slice(0, -1)) {
    current = current ? `${current}/${part}` : part
    if (gone) {
      missing.push(current)
      continue
    }
    const info = await lstatOrNull(absOf(root, current))
    if (info === null) {
      gone = true
      missing.push(current)
    } else if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Stop('other')
    }
  }
  return missing
}

/**
 * Writes one streamed file through a temporary name in the same folder. Stops at the declared size, then reads the
 * temporary file back and checks its CRC-32 and size before renaming it into place. Returns the SHA-256 written.
 */
async function writeStreamedAtomic(
  root: string,
  rel: string,
  source: AsyncIterable<Uint8Array>,
  expect: { bytes: number; crc32: number },
  signal: AbortSignal | undefined,
  /** Called with the bytes of this file written so far. */
  onBytes: (written: number) => void
): Promise<string> {
  // Streamed, flushed, read back once with CRC-32 and SHA-256 checked, then renamed (verified-write.ts).
  const done = await writeVerified({
    path: absOf(root, rel),
    source,
    expectBytes: expect.bytes,
    expectCrc32: expect.crc32,
    signal,
    onBytes
  })
  return done.sha256
}

/** Removes one file this change wrote, if it is still exactly what was written. Returns false if it was left alone. */
async function removeAdded(root: string, step: AddedFile): Promise<boolean> {
  await checkRoot(root)
  const now = await entryAt(root, step.path)
  if (now !== null) {
    if (!now.isFile()) return false
    if ((await sha256OfFile(absOf(root, step.path))) !== step.newSha) return false
    await unlink(absOf(root, step.path))
  }
  await removeCreated(root, step.dirs)
  return true
}

/** Puts back one added file: removed only while unchanged. Returns a plain reason if it was left alone. */
async function undoAdded(root: string, step: AddedFile): Promise<string | null> {
  await checkRoot(root)
  const now = await entryAt(root, step.path)
  if (now === null) {
    await removeCreated(root, step.dirs)
    return null
  }
  if (!now.isFile()) return 'This file has changed since it was added, so it was left alone.'
  if ((await sha256OfFile(absOf(root, step.path))) !== step.newSha) {
    return 'This file has changed since it was added, so it was left alone.'
  }
  await unlink(absOf(root, step.path))
  await removeCreated(root, step.dirs)
  return null
}

/** Removes a planned file that was written but never recorded, if it is exactly the file this change wrote. */
async function undoPlanned(root: string, file: PlannedFile): Promise<string | null> {
  await checkRoot(root)
  const now = await entryAt(root, file.path)
  if (now !== null) {
    const changed = 'This file has changed since it was added, so it was left alone.'
    if (!now.isFile() || now.size !== file.bytes) return changed
    if ((await crc32OfFile(absOf(root, file.path))) !== file.crc32) return changed
    await unlink(absOf(root, file.path))
  }
  await removeCreated(root, file.dirs)
  return null
}

async function crc32OfFile(abs: string): Promise<number> {
  let sum = 0
  for await (const chunk of createReadStream(abs, { highWaterMark: HASH_CHUNK })) sum = crc32(chunk, sum)
  return sum
}

async function runUndoAdded(root: string, record: StoredRecord, onProgress: OnProgress): Promise<UndoOutcome> {
  const added = record.added ?? []
  const left: { path: string; reason: string }[] = []
  // A kill can leave a temporary copy of a file this change was writing. Remove it by the planned names. Only files named
  // "." + name + ".<8 hex>.tmp" beside a planned name are touched.
  const names = record.planned ? record.planned.map((p) => p.path) : added.map((a) => a.path)
  for (const path of names) {
    try {
      await removeStaleTemps(root, path)
    } catch {
      left.push({ path, reason: MOVE_FAILED })
    }
  }
  // Newest first, so a folder that several files share is empty by the time its first file's turn comes to remove it.
  for (let n = 0; n < added.length; n++) {
    const step = added[added.length - 1 - n]!
    try {
      const reason = await undoAdded(root, step)
      if (reason !== null) left.push({ path: step.path, reason })
    } catch {
      if (!(await rootPresent(root))) return { status: 'failed', reason: 'card-removed' }
      left.push({ path: step.path, reason: MOVE_FAILED })
    }
    onProgress({ done: n + 1, total: added.length })
  }
  // Files written but not yet in the record: removed only if they are exactly what this change was writing.
  const recorded = new Set(added.map((a) => a.path))
  for (const file of record.planned ?? []) {
    if (recorded.has(file.path)) continue
    try {
      const reason = await undoPlanned(root, file)
      if (reason !== null) left.push({ path: file.path, reason })
    } catch {
      left.push({ path: file.path, reason: MOVE_FAILED })
    }
  }
  if (left.length > 0) return { status: 'partial', files: added.length - left.length, left }
  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return { status: 'failed', reason: await failureOf(error, root) }
  }
  return { status: 'done', files: added.length }
}

/*
 * "bulk" changes: many files as one change (a whole theme). The list of files is written to its own file, beside the
 * record (`<id>.list`), before the first byte. The record keeps only the list's SHA-256, count and total bytes, so it
 * stays small. Undo checks the list against that SHA-256 first. A list that is missing, damaged, or names a path outside
 * the change's own folder is refused, and nothing is removed.
 */
export const MAX_BULK_FILES = 10_000
const BULK_LIST_MAX_BYTES = 8 * 1024 * 1024

function bulkListRel(id: string): string {
  return `${STUDIO}/history/${id}.list`
}

/** Paths a bulk change may hold: inside its own theme folder (or the themes folder itself, for folders). */
function bulkPathOk(rel: string, folder: boolean): boolean {
  if (!isSafeRelative(rel)) return false
  if (rel === 'themes') return folder
  return themeRefusal(rel) === null
}

function validateBulkList(raw: unknown): { sha256: string; count: number; bytes: number } | null {
  if (!isObject(raw)) return null
  const { sha256, count, bytes } = raw
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > MAX_BULK_FILES) return null
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
  return { sha256, count, bytes }
}

async function writeNewFile(abs: string, data: Buffer): Promise<void> {
  await writeVerified({ path: abs, data })
}

async function runBulkFiles(
  drive: Drive,
  files: StreamedFile[],
  reason: string,
  onProgress: OnProgress,
  signal: AbortSignal | undefined,
  refuse: (rel: string) => string | null
): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const title = titleText(reason)
  if (title === null || !Array.isArray(files) || files.length === 0 || files.length > MAX_BULK_FILES) return failed('other')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return failed('other')
  const root = partitions[0]!.mountPath!

  const seen = new Set<string>()
  let totalBytes = 0
  for (const f of files) {
    if (!isObject(f) || typeof f.path !== 'string' || typeof f.open !== 'function') return failed('other')
    if (!isSafeRelative(f.path) || refuse(f.path) !== null) return failed('other')
    if (seen.has(f.path.toLowerCase())) return failed('other')
    seen.add(f.path.toLowerCase())
    if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) return failed('other')
    if (!Number.isSafeInteger(f.crc32) || f.crc32 < 0 || f.crc32 > 0xffffffff) return failed('other')
    totalBytes += f.bytes
  }
  if (!Number.isSafeInteger(totalBytes)) return failed('other')

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const listRel = bulkListRel(id)
  const list = { sha256: '', count: files.length, bytes: totalBytes }
  const recordOf = (state: StoredRecord['state']): StoredRecord => ({
    id,
    title,
    created: createdAt,
    state,
    steps: [],
    kind: 'bulk',
    list: { ...list }
  })
  let planned: PlannedFile[] = []

  // Every file must be new. The list is written first, then the record says "running", then the files are written.
  try {
    await checkRoot(root)
    planned = await plannedFilesFor(root, files.map((f) => ({ path: f.path, bytes: f.bytes, crc32: f.crc32 })))
    const text = Buffer.from(JSON.stringify({ format: 1, files: planned }), 'utf8')
    if (text.length > BULK_LIST_MAX_BYTES) throw new Stop('other')
    list.sha256 = sha256Of(text)
    await ensureDirs(root, [STUDIO, 'history'], created)
    await writeNewFile(absOf(root, listRel), text)
    await writeRecord(root, recordOf('running'), created)
  } catch (error) {
    await unlink(absOf(root, listRel)).catch(() => {})
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  let done = 0
  let failure: ChangeFailure | null = null
  for (const f of files) {
    try {
      if (signal?.aborted) throw new Stop('other')
      await checkRoot(root)
      await ensureDirs(root, f.path.split('/').slice(0, -1), created)
      const source = await f.open()
      await writeStreamedAtomic(root, f.path, source, f, signal, (n) => onProgress({ done: done + n, total: totalBytes }))
      done += f.bytes
      onProgress({ done, total: totalBytes })
    } catch (error) {
      failure = signal?.aborted ? 'other' : await failureOf(error, root)
      break
    }
  }

  if (failure === null) {
    try {
      await writeRecord(root, recordOf('done'), created)
      return { status: 'done', changeId: id, files: files.length }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
  }

  // Take back what was written, using the list. Anything that no longer matches is left alone and the change stays.
  let back: { left: { path: string; reason: string }[] }
  try {
    back = await removeBulkFiles(root, planned, () => {})
  } catch {
    return { status: 'interrupted', changeId: id, reason: failure }
  }
  if (back.left.length > 0) return { status: 'interrupted', changeId: id, reason: failure }
  try {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`))
  } catch (error) {
    if (code(error) !== 'ENOENT') return { status: 'interrupted', changeId: id, reason: failure }
  }
  await unlink(absOf(root, listRel)).catch(() => {})
  return failed(failure)
}

/** Removes one listed file, only while it is exactly what the change wrote. Returns a plain reason when it was left. */
async function bulkRemoveFile(root: string, file: PlannedFile): Promise<string | null> {
  await checkRoot(root)
  const now = await entryAt(root, file.path)
  if (now === null) return null
  if (!now.isFile() || now.size !== file.bytes) return 'This file has changed since it was added, so it was left alone.'
  if ((await crc32OfFile(absOf(root, file.path))) !== file.crc32) return 'This file has changed since it was added, so it was left alone.'
  await unlink(absOf(root, file.path))
  return null
}

/**
 * Removes the listed files that are still ours, then the folders the change made, deepest first. A folder with other
 * files in it is kept and named in `keptFolders`. Returns the plain reasons for anything left.
 */
async function removeBulkFiles(
  root: string,
  files: PlannedFile[],
  onFile: (done: number) => void
): Promise<{ removed: number; left: { path: string; reason: string }[]; keptFolders: string[] }> {
  const left: { path: string; reason: string }[] = []
  let removed = 0
  for (const [i, file] of files.entries()) {
    try {
      await removeStaleTemps(root, file.path)
      const reason = await bulkRemoveFile(root, file)
      if (reason === null) removed++
      else left.push({ path: file.path, reason })
    } catch {
      if (!(await rootPresent(root))) throw new Stop('card-removed')
      left.push({ path: file.path, reason: MOVE_FAILED })
    }
    onFile(i + 1)
  }
  const folders = [...new Set(files.flatMap((f) => f.dirs))].sort((a, b) => b.split('/').length - a.split('/').length)
  const keptFolders: string[] = []
  for (const dir of folders) {
    try {
      await rmdir(absOf(root, dir))
    } catch (error) {
      if (code(error) !== 'ENOENT') keptFolders.push(dir)
    }
  }
  return { removed, left, keptFolders }
}

/** The list file of a bulk record, if it is present, is the SHA-256 the record names, and is a valid list. Else null. */
async function readBulkList(root: string, record: StoredRecord): Promise<PlannedFile[] | null> {
  if (!record.list) return null
  const abs = absOf(root, bulkListRel(record.id))
  const info = await lstatOrNull(abs).catch(() => null)
  if (info === null || !info.isFile() || info.size > BULK_LIST_MAX_BYTES) return null
  const bytes = await readFile(abs).catch(() => null)
  if (bytes === null || sha256Of(bytes) !== record.list.sha256) return null
  let data: unknown
  try {
    data = JSON.parse(bytes.toString('utf8'))
  } catch {
    return null
  }
  if (!isObject(data) || data.format !== 1 || !Array.isArray(data.files) || data.files.length !== record.list.count) return null
  const out: PlannedFile[] = []
  for (const item of data.files) {
    if (!isObject(item)) return null
    const { path, bytes: size, crc32: sum, dirs } = item
    if (typeof path !== 'string' || !bulkPathOk(path, false)) return null
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null
    if (typeof sum !== 'number' || !Number.isSafeInteger(sum) || sum < 0 || sum > 0xffffffff) return null
    if (!Array.isArray(dirs) || !dirs.every((d) => typeof d === 'string' && bulkPathOk(d, true))) return null
    out.push({ path, bytes: size, crc32: sum, dirs: dirs as string[] })
  }
  return out
}

async function runUndoBulk(root: string, record: StoredRecord, onProgress: OnProgress): Promise<UndoOutcome> {
  const planned = await readBulkList(root, record)
  if (planned === null) {
    return {
      status: 'partial',
      files: 0,
      left: [{ path: 'The theme files', reason: 'The list of files this change added is missing or damaged, so nothing was removed.' }]
    }
  }
  const total = planned.length
  let result: Awaited<ReturnType<typeof removeBulkFiles>>
  try {
    result = await removeBulkFiles(root, planned, (n) => onProgress({ done: n, total }))
  } catch (error) {
    return { status: 'failed', reason: error instanceof Stop ? error.reason : 'other' }
  }
  const { removed, left, keptFolders } = result
  const notes = [
    ...left,
    ...keptFolders.map((dir) => ({ path: dir, reason: 'This folder holds other files now, so it was kept.' }))
  ]
  if (notes.length > 0) return { status: 'partial', files: removed, left: notes }
  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return { status: 'failed', reason: await failureOf(error, root) }
  }
  await unlink(absOf(root, bulkListRel(record.id))).catch(() => {})
  return { status: 'done', files: total }
}

// ---- Undo ----

/**
 * Puts a whole group back. First every part is checked, read only, with the same checks its own undo makes. If any
 * part can't be put back, nothing is touched and the reasons are returned. Then the parts are undone, newest part first.
 * A stop part way leaves the rest as they are; the next open offers to finish (see applyGroups).
 */
export async function undoGroup(
  drive: Drive,
  groupId: string,
  onProgress: OnProgress = () => {},
  options: { anyway?: boolean } = {}
): Promise<UndoOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  if (typeof groupId !== 'string' || !GROUP_ID.test(groupId)) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runUndoGroup(drive, groupId, onProgress, options.anyway === true), { status: 'failed', reason: 'other' }, { history: true })
}

async function runUndoGroup(drive: Drive, groupId: string, onProgress: OnProgress, anyway = false): Promise<UndoOutcome> {
  const scan = await scanRecords(drive)
  if (!scan) return { status: 'failed', reason: 'other' }
  const found = scan.found.filter((f) => f.record.group?.id === groupId)
  const roots = new Set(found.map((f) => f.root))
  if (found.length === 0 || roots.size !== 1) return { status: 'failed', reason: 'other' }
  const root = found[0]!.root
  const parts = found.map((f) => f.record).sort((a, b) => a.group!.index - b.group!.index)
  const title = parts[0]!.group!.title
  if (!completeGroup(parts)) {
    return { status: 'partial', files: 0, left: [{ path: title, reason: 'Part of this group is missing or damaged, so nothing was put back.' }] }
  }

  // 1: check every part that is still to be undone. Nothing is touched while any part is refused.
  const todo = parts.filter((p) => p.state !== 'undone')
  const left: { path: string; reason: string; damaged?: true }[] = []
  for (const part of todo) {
    if (part.state !== 'done' && part.state !== 'running') {
      left.push({ path: pathOfRecord(part), reason: 'This part was freed, so it can\'t be put back.' })
      continue
    }
    const clash = await laterClash(root, part, scan, anyway)
    if (clash) {
      left.push(clash)
      continue
    }
    const reason = await checkUndoable(root, part).catch(() => MOVE_FAILED)
    if (reason !== null) left.push({ path: pathOfRecord(part), reason })
  }
  if (left.length > 0) return { status: 'partial', files: 0, left, ...(left.some((l) => l.damaged) ? { blockedByDamaged: true as const } : {}) }

  // 2: undo the parts, newest first. Each part still runs its own checks.
  let files = 0
  for (let n = todo.length - 1; n >= 0; n--) {
    const part = todo[n]!
    const outcome = await runUndo(drive, part.id, () => {}, anyway)
    if (outcome.status !== 'done') {
      const why = outcome.status === 'partial' ? outcome.left.map((l) => l.reason) : []
      return {
        status: 'partial',
        files,
        left: [{ path: pathOfRecord(part), reason: `Stopped part way. ${why[0] ?? 'Nothing more was put back.'} Undo this group again to finish.` }]
      }
    }
    files += outcome.files
    onProgress({ done: todo.length - n, total: todo.length })
  }
  return { status: 'done', files }
}

function pathOfRecord(record: StoredRecord): string {
  return record.edits?.[0]?.path ?? record.added?.[0]?.path ?? record.steps[0]?.from ?? record.title
}

/**
 * The read-only checks an undo of this record makes, in the same order and with the same reasons. Null when it can
 * be undone now. Changes nothing.
 */
async function checkUndoable(root: string, record: StoredRecord): Promise<string | null> {
  await checkRoot(root)
  const changed = 'This file has changed since it was made, so nothing was put back.'
  if (record.kind === 'edit') {
    for (const e of record.edits ?? []) {
      const info = await entryAt(root, e.path)
      const now = info && info.isFile() ? await readFile(absOf(root, e.path)) : null
      const nowSha = now === null ? null : sha256Of(now)
      if (e.created) {
        if (nowSha !== null && nowSha !== e.newSha) return 'This file has changed since it was edited.'
        continue
      }
      if (nowSha === e.origSha) continue
      if (nowSha !== e.newSha) return 'This file has changed since it was edited.'
      if (!e.copy || e.origSha === null) return MOVE_FAILED
      const copy = await readFile(absOf(root, e.copy)).catch(() => null)
      if (copy === null || sha256Of(copy) !== e.origSha) {
        return 'The saved copy of this file is missing or damaged, so the file was left alone.'
      }
    }
    return null
  }
  if (record.kind === 'unpack') {
    const held = await heldArchives(root, record)
    if (held.length > 0) return 'The original archive is not in its place, so these files were kept. Undo its set-aside in History first.'
    for (const step of record.added ?? []) {
      const now = await entryAt(root, step.path)
      if (now === null) continue
      if (!now.isFile() || (await sha256OfFile(absOf(root, step.path))) !== step.newSha) {
        return 'This file has changed since it was added, so it was left alone.'
      }
    }
    const recorded = new Set((record.added ?? []).map((a) => a.path))
    for (const file of record.planned ?? []) {
      if (recorded.has(file.path)) continue
      const now = await entryAt(root, file.path)
      if (now === null) continue
      if (!now.isFile() || now.size !== file.bytes || (await crc32OfFile(absOf(root, file.path))) !== file.crc32) {
        return 'This file has changed since it was added, so it was left alone.'
      }
    }
    return null
  }
  // A set-aside, or a save moved next to its kept copy: each step must still be where it was put.
  if (record.kind === undefined || record.kind === 'save-move') {
    for (const step of record.steps) {
      const from = await entryAt(root, step.from)
      const to = await entryAt(root, step.to)
      if (from !== null && to !== null) return 'Another file with this name is there now.'
      if (from === null && to === null) return 'This file is missing from the card.'
      if (from !== null) continue
      if (!to!.isFile()) return MOVE_FAILED
      if (to!.size !== step.bytes) return 'This file has changed since it was set aside.'
    }
    return null
  }
  return changed
}

async function findRecord(
  drive: Drive,
  id: string
): Promise<{ root: string; record: StoredRecord } | { reason: ChangeFailure }> {
  // The BOOT partition is searched too: a start-up files restore keeps its record there (see applyBootFiles).
  const partitions = [...gamesPartitions(drive), ...bootPartitions(drive)]
  if (partitions.length === 0) return { reason: 'card-removed' }
  const found: { root: string; text: string }[] = []
  for (const partition of partitions) {
    const root = partition.mountPath!
    let dir: string | null
    try {
      dir = await historyFolder(root)
    } catch {
      return { reason: 'other' }
    }
    if (dir === null) continue
    const path = join(dir, `${id}.json`)
    const info = await lstatOrNull(path).catch(() => null)
    if (!info || !info.isFile() || info.size > MAX_RECORD_BYTES) continue
    const text = await readFile(path, 'utf8').catch(() => null)
    if (text !== null) found.push({ root, text })
  }
  if (found.length !== 1) return { reason: 'other' }
  const record = parseRecord(found[0]!.text, id)
  return record ? { root: found[0]!.root, record } : { reason: 'other' }
}

/** The paths a record changes, as the card names them. Null when a bulk list can't be read. */
async function changedPaths(root: string, record: StoredRecord): Promise<string[] | null> {
  const out: string[] = []
  for (const step of [...record.steps, ...(record.renames ?? [])]) out.push(step.from, step.to)
  for (const e of record.edits ?? []) out.push(e.path)
  for (const a of record.added ?? []) out.push(a.path)
  for (const p of record.planned ?? []) out.push(p.path)
  for (const save of record.saves ?? []) out.push(save.path)
  if (record.kind === 'bulk') {
    const files = await readBulkList(root, record).catch(() => null)
    if (files === null) return null
    for (const f of files) out.push(f.path)
  }
  return out
}

/** The day a change id was made (its id starts with YYYYMMDD). Plain words; "an unknown day" when the id has no date. */
function dayOfId(id: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})-/.exec(id)
  if (!m) return 'an unknown day'
  const when = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return Number.isNaN(when.getTime()) ? 'an unknown day' : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function dayOf(record: StoredRecord): string {
  const when = new Date(record.created)
  return Number.isNaN(when.getTime()) ? 'an unknown day' : when.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
}

/**
 * The reason `record` can't be undone yet, or null. A later change that is not undone and touched one of the same paths
 * (moved from or to, edited, added, saved) must be undone first. A later record that can't be read also refuses.
 * Parts of one group are not checked against each other. Reads only.
 */
async function laterClash(
  root: string,
  record: StoredRecord,
  scan: { found: { record: StoredRecord; root: string }[]; unknownUnreadable: boolean; unreadableIds: string[] },
  anyway = false
): Promise<{ path: string; reason: string; damaged?: true } | null> {
  const here = pathOfRecord(record)
  const damagedIds = scan.unreadableIds.filter((id) => id > record.id)
  if (scan.unknownUnreadable || damagedIds.length > 0) {
    // "Put back anyway" accepts that the damaged record can't be checked, after the file check in runUndo.
    if (anyway) return null
    const named = damagedIds.length > 0 ? `a damaged change record (${damagedIds[0]}.json, from ${dayOfId(damagedIds[0]!)})` : "the card's change history"
    return {
      path: here,
      damaged: true,
      reason: `${named} on this card can't be read, so the changes after it can't be checked. Nothing was put back. Put back anyway checks each file of this change first.`
    }
  }
  const mine = await changedPaths(root, record)
  // Its own list is missing or damaged: the undo itself refuses, with the clearer sentence, before anything is touched.
  if (mine === null) return null
  const mineKeys = new Set(mine.map((p) => p.toLowerCase()))
  for (const other of scan.found) {
    const later = other.record
    if (later.id === record.id || later.state === 'undone') continue
    if (!(newestFirst(later, record) < 0)) continue
    if (record.group && later.group?.id === record.group.id) continue
    const theirs = await changedPaths(other.root, later)
    if (theirs === null) {
      if (anyway) continue
      return {
        path: here,
        damaged: true,
        reason: `The bulk list of a later change (${later.id}.list, from ${dayOf(later)}) can't be read, so nothing was put back. Put back anyway checks each file of this change first.`
      }
    }
    const hit = theirs.find((p) => mineKeys.has(p.toLowerCase()))
    if (hit !== undefined) {
      return { path: here, reason: `Undo "${later.title}" from ${dayOf(later)} first, because it also changed ${hit}.` }
    }
  }
  return null
}

async function runUndo(drive: Drive, id: string, onProgress: OnProgress, anyway = false): Promise<UndoOutcome> {
  const failed = (reason: ChangeFailure): UndoOutcome => ({ status: 'failed', reason })
  const found = await findRecord(drive, id).catch((): { reason: ChangeFailure } => ({ reason: 'other' }))
  if ('reason' in found) return failed(found.reason)
  const { root, record } = found
  if (record.state === 'undone') return { status: 'done', files: 0 }
  // Freed files were deleted on purpose, and a stopped free can't be put back part way: both are refused, with the reason.
  if (record.state === 'freed') return failed('freed')
  if (record.state === 'freeing') return failed('freeing')
  // Nothing is touched while a later change that is not undone changed one of the same paths, or can't be read.
  const scan = await scanRecords(drive)
  if (!scan) return failed('other')
  const clash = await laterClash(root, record, scan, anyway)
  if (clash) return { status: 'partial', files: 0, left: [clash], ...(clash.damaged ? { blockedByDamaged: true as const } : {}) }
  if (anyway) {
    const own = await ownFilesCheck(root, record).catch(() => 'This file could not be checked, so nothing was put back.')
    if (own !== null) return { status: 'partial', files: 0, left: [{ path: pathOfRecord(record), reason: own }] }
  }
  const outcome = await undoRecord(root, record, onProgress)
  // An undo that put files back and then stopped is marked, so free up never treats its leftovers as spare copies.
  // A refusal before anything moved is not marked.
  if (outcome.status === 'partial' && outcome.files > 0 && record.undoStopped !== true) {
    await writeRecord(root, { ...record, undoStopped: true }, []).catch(() => {})
  }
  return outcome
}

/**
 * "Put back anyway" for one change: every file it touched must be exactly as the change left it. Checksums for text
 * edits and added files, size and time for moved files. Null when all match. Reads only. Kinds without a check say so.
 */
async function ownFilesCheck(root: string, record: StoredRecord): Promise<string | null> {
  const changed = (name: string) => `${name} is not as this change left it, so nothing was put back.`
  if (record.kind === 'edit') {
    for (const e of record.edits ?? []) {
      const info = await entryAt(root, e.path)
      const now = info && info.isFile() ? sha256Of(await readFile(absOf(root, e.path))) : null
      if (now !== e.newSha) return changed(baseName(e.path))
    }
    return null
  }
  if (isAddKind(record.kind)) {
    for (const a of record.added ?? []) {
      const info = await entryAt(root, a.path)
      if (!info || !info.isFile() || (await sha256OfFile(absOf(root, a.path))) !== a.newSha) return changed(baseName(a.path))
    }
    return null
  }
  if (record.kind === undefined || record.kind === 'save-move') {
    for (const step of record.steps) {
      const from = await lstatOrNull(absOf(root, step.from))
      const to = await lstatOrNull(absOf(root, step.to))
      const plain = (info: Stats | null) => info !== null && info.isFile() && info.size === step.bytes && Math.abs(info.mtimeMs - step.modifiedMs) <= MTIME_TOLERANCE_MS
      if (to !== null ? !plain(to) || from !== null : !plain(from)) return changed(baseName(step.from))
    }
    return null
  }
  return "This kind of change can't be checked file by file yet, so nothing was put back."
}

/** Puts one record back. Only called by runUndo, after its checks. */
async function undoRecord(root: string, record: StoredRecord, onProgress: OnProgress): Promise<UndoOutcome> {
  const failed = (reason: ChangeFailure): UndoOutcome => ({ status: 'failed', reason })
  if (record.kind === 'bulk') return runUndoBulk(root, record, onProgress)
  if (record.kind === 'edit') return runUndoEdits(root, record, onProgress)
  if (record.kind === 'rename') return runUndoRename(root, record, onProgress)
  if (isAddKind(record.kind)) {
    const held = await heldArchives(root, record)
    if (held.length > 0) {
      const left = held.map((path) => ({
        path,
        reason: 'The original archive is not in its place, so these files were kept. Undo its set-aside in History first.'
      }))
      return { status: 'partial', files: 0, left }
    }
    return runUndoAdded(root, record, onProgress)
  }
  if (isAddKind(record.kind)) return runUndoAdded(root, record, onProgress)
  if (record.kind === 'saves' || record.kind === 'boot' || record.kind === 'tools' || record.kind === 'community' || record.kind === 'model') return runUndoSaves(root, record, onProgress)

  // A set-aside is never put back over a different file now in its old place (a newer change put one there). Only
  // when both the old place and the set-aside copy are there is that clear. Checked first, so nothing moves.
  if (record.guard === 'occupied' && record.steps.length > 0) {
    const occupied: { path: string; reason: string }[] = []
    for (const step of record.steps) {
      const here = await entryAt(root, step.from).catch(() => null)
      const kept = here === null ? null : await entryAt(root, step.to).catch(() => null)
      if (here !== null && kept !== null) {
        occupied.push({ path: step.from, reason: 'Something is in this place now, so nothing was put back. Undo the newer change that put it here first.' })
      }
    }
    if (occupied.length > 0) return { status: 'partial', files: 0, left: occupied }
  }

  const total = record.steps.length
  const left: { path: string; reason: string }[] = []
  try {
    for (let i = 0; i < total; i++) {
      const step = record.steps[i]!
      try {
        const reason = await undoStep(root, step)
        if (reason !== null) left.push({ path: step.from, reason })
      } catch {
        if (!(await rootPresent(root))) return failed('card-removed')
        left.push({ path: step.from, reason: MOVE_FAILED })
      }
      onProgress({ done: i + 1, total })
    }
  } catch (error) {
    return failed(await failureOf(error, root))
  }

  if (left.length > 0) return { status: 'partial', files: total - left.length, left }

  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return failed(await failureOf(error, root))
  }
  // Only set-aside records own their archive folders. A move never removes a console folder.
  if (record.kind === undefined) await removeEmptyArchive(root, record)
  return { status: 'done', files: total }
}

/** The guarded archives of an unpack that are not at their place on the card as plain files. */
async function heldArchives(root: string, record: StoredRecord): Promise<string[]> {
  const held: string[] = []
  for (const path of record.guards ?? []) {
    // A check that fails counts as held: the files are kept rather than risk leaving neither copy.
    const info = await entryAt(root, path).catch(() => undefined)
    if (info === null || info === undefined || !info.isFile()) held.push(path)
  }
  return held
}

/** Puts one file back. Returns a plain reason if it was left alone, or null when it is in its place. */
async function undoStep(root: string, step: MoveStep): Promise<string | null> {
  await checkRoot(root)
  const from = await entryAt(root, step.from)
  const to = await entryAt(root, step.to)
  if (from !== null && to !== null) return 'Another file with this name is there now.'
  if (from === null && to === null) return 'This file is missing from the card.'
  if (from !== null) return null // Already back.
  if (!to!.isFile()) return MOVE_FAILED
  if (to!.size !== step.bytes) return 'This file has changed since it was set aside.'
  await ensureDirs(root, step.from.split('/').slice(0, -1), [])
  if ((await entryAt(root, step.from)) !== null) return 'Another file with this name is there now.'
  await rename(absOf(root, step.to), absOf(root, step.from))
  const back = await entryAt(root, step.from)
  if (!back || !back.isFile()) throw new Stop('other')
  return null
}

/** Removes the archive folders of a change that are now empty, deepest first. */
async function removeEmptyArchive(root: string, record: StoredRecord): Promise<void> {
  const base = `${STUDIO}/archive/${record.id}`
  const dirs = new Set<string>([base, `${STUDIO}/archive`])
  for (const step of record.steps) {
    const parts = step.to.split('/').slice(0, -1)
    for (let k = 1; k <= parts.length; k++) dirs.add(parts.slice(0, k).join('/'))
  }
  const ordered = [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)
  for (const rel of ordered) {
    await rmdir(absOf(root, rel)).catch(() => {})
  }
}

// ---- Saves ----
//
// Put a save back from the computer's copies. Narrower than every other change on purpose: it writes only save files
// (or files inside a PSP save folder) of a console folder, and never a game, a list or a studio file. Saves are
// protected by fileRefusal, which is not loosened here. Nothing is deleted: the card's old copy of each replaced save
// is kept under .rk3326-studio/saves-before/<change id>/ and read back before the new file replaces it.

const SAVES_BEFORE = `${STUDIO}/saves-before`
/** Most bytes one save file may hold to be written back. Saves are a few KB to a few MB. */
export const SAVE_MAX_FILE_BYTES = 64 * 1024 * 1024
/** Most save files one change may write. */
const MAX_SAVE_FILES = 500
/** Spare room asked for on top of the copies and the new files. */
export const ROOM_MARGIN_BYTES = 1024 * 1024

/**
 * Why a path can't be written as a save, as a sentence fragment, or null when it can. A save is a save file in a
 * console folder, or any file inside a PSP savedata or ppsspp_state folder. Checked again here, whatever the caller says.
 */
export function saveRefusal(rel: string): string | null {
  if (!isSafeRelative(rel) || isStudioPath(rel)) return 'has a name this app can\'t write to'
  const parts = rel.split('/')
  if (parts.length < 2 || !consoleInfo(parts[0]!)) return 'is not inside a console folder'
  const name = parts[parts.length - 1]!
  const inPspSaveFolder = parts[0]!.toLowerCase() === 'psp' && parts.slice(1, -1).some((p) => PSP_SAVE_FOLDERS.has(p.toLowerCase()))
  if (!isSaveFileName(name) && !inPspSaveFolder) return 'is not a save'
  // Saves are what this writes, so fileRefusal (which protects them) is not used. Only the folders and BIOS files it protects are.
  if (parts.some((p) => RESTRICTED_FOLDERS.has(p.toLowerCase()))) return 'is in a folder this app never writes to'
  if (isBiosFile(name)) return 'is a BIOS file'
  return null
}

/**
 * Writes save files from the computer's copies, as one change that undo can put back. Each file that differs is
 * copied from the card first, read back and compared, and only then replaced. Files already the same are left alone.
 * If a step fails, finished files stay whole and the record stays "running" so undo can finish the job.
 */
export async function applySaves(
  drive: Drive,
  items: SaveWrite[],
  reason: string,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runApplySaves(drive, items, reason, onProgress, signal), { status: 'failed', reason: 'other' })
}

/** Checks the writes from the caller: one games partition, safe paths, save names only, and bytes that match their hash. */
function validateSaveWrites(drive: Drive, items: unknown): { root: string; writes: SaveWrite[] } | null {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_SAVE_FILES) return null
  const partitions = gamesPartitions(drive)
  const seen = new Set<string>()
  const writes: SaveWrite[] = []
  let label: string | null | undefined
  for (const item of items) {
    if (!isObject(item)) return null
    const { path, sha256, data } = item
    const itemLabel = item.label === null || typeof item.label === 'string' ? (item.label as string | null) : undefined
    if (itemLabel === undefined || typeof path !== 'string') return null
    if (saveRefusal(path) !== null) return null
    if (data === null && sha256 === null) {
      // A removal: the file is only removed if it still matches its copy, which is kept first.
    } else {
      if (!Buffer.isBuffer(data) || data.length > SAVE_MAX_FILE_BYTES) return null
      if (typeof sha256 !== 'string' || !SHA256.test(sha256) || sha256Of(data) !== sha256) return null
    }
    if (label !== undefined && label !== itemLabel) return null
    label = itemLabel
    if (seen.has(path.toLowerCase())) return null
    seen.add(path.toLowerCase())
    writes.push({ label: itemLabel, path, sha256: sha256 as string | null, data: data as Buffer | null })
  }
  const partition = partitions.length === 1 && label === null ? partitions[0] : partitions.find((p) => p.label === label)
  if (!partition?.mountPath) return null
  return { root: partition.mountPath, writes }
}

async function runApplySaves(
  drive: Drive,
  items: SaveWrite[],
  reason: string,
  onProgress: OnProgress,
  signal: AbortSignal | undefined
): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const title = titleText(reason)
  if (title === null) return failed('other')
  const checked = validateSaveWrites(drive, items)
  if (checked === null) return failed('other')
  const { root, writes } = checked

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const steps: SaveStep[] = []
  const currents = new Map<string, Buffer>()

  // 1 to 3: read what the card has now, plan every step, check there is room, then write the record as "running".
  try {
    await checkRoot(root)
    for (const w of writes) {
      const info = await entryAt(root, w.path)
      if (info !== null && !info.isFile()) throw new Stop('other')
      let current: Buffer | null = null
      if (info !== null) {
        if (info.size > SAVE_MAX_FILE_BYTES) throw new Stop('other')
        current = await readFile(absOf(root, w.path))
        if (current.length !== info.size) throw new Stop('changed-since-preview')
        currents.set(w.path, current)
      }
      const beforeSha = current === null ? null : sha256Of(current)
      const changed = beforeSha !== w.sha256
      steps.push({
        path: w.path,
        existed: current !== null,
        beforeSha,
        beforeBytes: current?.length ?? 0,
        copy: current !== null && changed ? `${SAVES_BEFORE}/${id}/${w.path}` : null,
        writtenSha: w.sha256,
        writtenBytes: w.data?.length ?? 0,
        changed
      })
    }
    if (steps.every((s) => !s.changed)) return { status: 'done', changeId: id, files: 0 }
    const needed = steps.reduce((sum, s) => sum + (s.changed ? s.writtenBytes + s.beforeBytes : 0), 0) + ROOM_MARGIN_BYTES
    if (!(await roomOn(root, needed))) return failed('no-room')
    const record: StoredRecord = { id, title, created: createdAt, state: 'running', steps: [], kind: 'saves', saves: steps }
    if (Buffer.byteLength(serialise(record)) > MAX_RECORD_BYTES) throw new Stop('other')
    await writeRecord(root, record, created)
  } catch (error) {
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  // 4: keep the card's old copy, then write the new file. Stop at the first problem. Finished files stay whole.
  let failure: ChangeFailure | null = null
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!
    try {
      if (signal?.aborted) throw new Stop('other')
      await checkRoot(root)
      if (step.changed) {
        if (step.copy !== null) {
          await ensureDirs(root, step.copy.split('/').slice(0, -1), created)
          await writeReplacing(root, step.copy, currents.get(step.path)!, null)
        }
        await ensureDirs(root, step.path.split('/').slice(0, -1), created)
        const data = writes[i]!.data
        if (data === null) await removeExpecting(root, step.path, step.beforeSha!)
        else await writeReplacing(root, step.path, data, step.beforeSha)
      }
      onProgress({ done: i + 1, total: steps.length })
    } catch (error) {
      failure = signal?.aborted ? 'other' : await failureOf(error, root)
      break
    }
  }

  if (failure === null) {
    try {
      await writeRecord(root, { id, title, created: createdAt, state: 'done', steps: [], kind: 'saves', saves: steps }, created)
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
    return { status: 'done', changeId: id, files: steps.filter((s) => s.changed).length }
  }
  // The record goes only when every changed file is exactly as it was before. A failure can come after a file was
  // already replaced (a late read-back or sync), so each file is looked at again. If that can't be told, the record stays.
  if (await everyFileUnchanged(root, steps)) {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`)).catch(() => {})
    return failed(failure)
  }
  return { status: 'interrupted', changeId: id, reason: failure }
}

/** True only when every changed save file still has exactly its content from before the change. Any doubt is false. */
async function everyFileUnchanged(root: string, steps: SaveStep[]): Promise<boolean> {
  for (const step of steps) {
    if (!step.changed) continue
    try {
      const info = await entryAt(root, step.path)
      if (info === null) {
        if (step.existed) return false
        continue
      }
      if (!info.isFile()) return false
      if (sha256Of(await readFile(absOf(root, step.path))) !== step.beforeSha) return false
    } catch {
      return false
    }
  }
  return true
}

/** Removes a file that must still have exactly `expectSha`. Nothing is removed otherwise. */
async function removeExpecting(root: string, rel: string, expectSha: string): Promise<void> {
  const abs = absOf(root, rel)
  const now = await lstatOrNull(abs)
  if (now === null || !now.isFile()) throw new Stop('changed-since-preview')
  if (sha256Of(await readFile(abs)) !== expectSha) throw new Stop('changed-since-preview')
  await unlink(abs)
}

/** True when the card has at least `bytes` free. When the card can't say, it is taken as enough: the writes still read back. */
async function roomOn(root: string, bytes: number): Promise<boolean> {
  try {
    const info = await statfs(root)
    return Number(info.bavail) * Number(info.bsize) >= bytes
  } catch {
    return true
  }
}

/**
 * Writes one whole file through a temporary name, reads it back and checks its SHA-256, then renames it into place.
 * `expectSha` null means the file must not exist yet. Otherwise the file must still have exactly that content.
 */
async function writeReplacing(root: string, rel: string, data: Buffer, expectSha: string | null): Promise<void> {
  const abs = absOf(root, rel)
  const sha = sha256Of(data)
  // The old file must still be what the preview saw. Then the new one is written, read back and compared (verified-write.ts).
  const now = await lstatOrNull(abs)
  let old: Buffer | undefined
  if (expectSha === null) {
    if (now !== null) throw new Stop('changed-since-preview')
  } else {
    if (now === null || !now.isFile()) throw new Stop('changed-since-preview')
    old = await readFile(abs)
    if (sha256Of(old) !== expectSha) throw new Stop('changed-since-preview')
  }
  // If the new file does not prove, the old bytes (read just above) are written back.
  await writeVerified({ path: abs, data, expectSha256: sha, overwrite: expectSha !== null, restore: old })
}

function validateSaveSteps(id: string, raw: unknown): SaveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_SAVE_FILES) return null
  const seen = new Set<string>()
  const out: SaveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { path, existed, beforeSha, beforeBytes, copy, writtenSha, writtenBytes, changed } = item
    if (typeof path !== 'string' || saveRefusal(path) !== null) return null
    if (seen.has(path.toLowerCase())) return null
    seen.add(path.toLowerCase())
    if (typeof existed !== 'boolean' || typeof changed !== 'boolean') return null
    if (beforeSha !== null && (typeof beforeSha !== 'string' || !SHA256.test(beforeSha))) return null
    if (existed !== (beforeSha !== null)) return null
    if (writtenSha !== null && (typeof writtenSha !== 'string' || !SHA256.test(writtenSha))) return null
    if (typeof beforeBytes !== 'number' || !Number.isSafeInteger(beforeBytes) || beforeBytes < 0) return null
    if (typeof writtenBytes !== 'number' || !Number.isSafeInteger(writtenBytes) || writtenBytes < 0) return null
    if (copy !== null && (typeof copy !== 'string' || copy !== `${SAVES_BEFORE}/${id}/${path}`)) return null
    if (changed && existed && copy === null) return null
    out.push({
      path,
      existed,
      beforeSha: beforeSha as string | null,
      beforeBytes: beforeBytes as number,
      copy: copy as string | null,
      writtenSha: writtenSha as string | null,
      writtenBytes: writtenBytes as number,
      changed
    })
  }
  return out
}

/** Puts one save back the way it was. Returns a plain reason when it was left alone. */
async function undoSave(root: string, step: SaveStep): Promise<string | null> {
  if (!step.changed) return null
  await checkRoot(root)
  const info = await entryAt(root, step.path)
  if (info !== null && !info.isFile()) return 'This save has changed since it was put back, so it was left alone.'
  const now = info === null ? null : await readFile(absOf(root, step.path))
  const nowSha = now === null ? null : sha256Of(now)
  if (nowSha === step.writtenSha) {
    if (!step.existed) {
      if (step.writtenSha !== null) await unlink(absOf(root, step.path))
      return null
    }
    const old = step.copy === null ? null : await readFile(absOf(root, step.copy)).catch(() => null)
    if (old === null || sha256Of(old) !== step.beforeSha) {
      return "The card's copy of the old save is missing or damaged, so this save was left alone."
    }
    await writeReplacing(root, step.path, old, step.writtenSha)
    return null
  }
  if (step.existed && nowSha === step.beforeSha) return null
  if (!step.existed && nowSha === null) return null
  return 'This save has changed since it was put back (it was played or saved since), so it was left alone.'
}

async function runUndoSaves(root: string, record: StoredRecord, onProgress: OnProgress): Promise<UndoOutcome> {
  const saves = record.saves ?? []
  const left: { path: string; reason: string }[] = []
  for (let i = 0; i < saves.length; i++) {
    const step = saves[i]!
    try {
      const reason = await undoSave(root, step)
      if (reason !== null) left.push({ path: step.path, reason })
    } catch {
      if (!(await rootPresent(root))) return { status: 'failed', reason: 'card-removed' }
      left.push({ path: step.path, reason: MOVE_FAILED })
    }
    onProgress({ done: i + 1, total: saves.length })
  }
  if (left.length > 0) return { status: 'partial', files: saves.filter((s) => s.changed).length - left.length, left }
  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return { status: 'failed', reason: await failureOf(error, root) }
  }
  return { status: 'done', files: saves.filter((s) => s.changed).length }
}

// ---- Start-up files (BOOT partition) ----
//
// Puts back the screen file (.dtb) and boot.ini, and nothing else, on the BOOT partition. Each file is copied first
// (under the studio folder on BOOT), then written by a temporary file and a rename, read back and compared. Its record
// is kind "boot", so undoSave and runUndoSaves put each one back exactly. Files are added or replaced, never removed.

/** The BOOT partition's name on the card. */
const BOOT_LABEL = 'BOOT'
const BOOT_BEFORE = `${STUDIO}/boot-before`
/** A start-up file name: boot.ini, or one .dtb file in the top folder. Nothing in a sub-folder. */
const BOOT_NAME = /^(boot\.ini|[^\\/\0]+\.dtb)$/i

/** The card's BOOT partitions that can be written to: labelled BOOT and opened. */
export function bootPartitions(drive: Drive): Partition[] {
  return drive.partitions.filter((p) => p.label?.toUpperCase() === BOOT_LABEL && !!p.mountPath)
}

/** bootRefusal's answer for a name that is not boot.ini or a .dtb file, so a caller can word it as it needs. */
export const NOT_START_UP = 'is not a start-up file'

/** Why a start-up file name can't be written, or null when it can. Only boot.ini and .dtb files in the BOOT top folder. */
export function bootRefusal(rel: string): string | null {
  if (!isSafeRelative(rel) || isStudioPath(rel) || rel.includes('/')) return "has a name this app can't write to"
  if (!BOOT_NAME.test(rel)) return NOT_START_UP
  return null
}

/** The start-up logo file on BOOT (issue #38). Only this one name is added to the writable names, and only for writes. */
const BOOT_LOGO = /^logo\.bmp$/i

/**
 * Why a BOOT file name can't be written by the start-up writer, or null when it can: the same names as bootRefusal, plus
 * logo.bmp. Restores from a backup still use bootRefusal alone, so they never write a logo.
 */
export function bootWriteRefusal(rel: string): string | null {
  if (BOOT_LOGO.test(rel) && isSafeRelative(rel) && !rel.includes('/')) return null
  return bootRefusal(rel)
}

function validateBootSteps(id: string, raw: unknown, refusal: (rel: string) => string | null = bootWriteRefusal): SaveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BOOT_FILES) return null
  const seen = new Set<string>()
  const out: SaveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { path, existed, beforeSha, beforeBytes, copy, writtenSha, writtenBytes, changed } = item
    if (typeof path !== 'string' || refusal(path) !== null) return null
    if (seen.has(path.toLowerCase())) return null
    seen.add(path.toLowerCase())
    if (typeof existed !== 'boolean' || typeof changed !== 'boolean') return null
    if (beforeSha !== null && (typeof beforeSha !== 'string' || !SHA256.test(beforeSha))) return null
    if (existed !== (beforeSha !== null)) return null
    if (typeof writtenSha !== 'string' || !SHA256.test(writtenSha)) return null
    if (typeof beforeBytes !== 'number' || !Number.isSafeInteger(beforeBytes) || beforeBytes < 0) return null
    if (typeof writtenBytes !== 'number' || !Number.isSafeInteger(writtenBytes) || writtenBytes < 0) return null
    if (copy !== null && (typeof copy !== 'string' || copy !== `${BOOT_BEFORE}/${id}/${path}`)) return null
    if (changed && existed && copy === null) return null
    out.push({
      path,
      existed,
      beforeSha: beforeSha as string | null,
      beforeBytes: beforeBytes as number,
      copy: copy as string | null,
      writtenSha,
      writtenBytes: writtenBytes as number,
      changed
    })
  }
  return out
}

/** Most start-up files one change may write. */
export const MAX_BOOT_FILES = 64

/**
 * Writes start-up files on the BOOT partition as one undoable change. Refuses anything that is not a boot.ini or a
 * .dtb file in the top folder, any file with bytes that don't match their hash, and any card with no single BOOT
 * partition. Each file that differs is copied first, then written, read back and compared. The record stays "running"
 * if a step fails part way, so undo can finish the job.
 */
export async function applyBootFiles(
  drive: Drive,
  items: { path: string; sha256: string; data: Buffer }[],
  reason: string,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runApplyBoot(drive, items, reason, onProgress, signal), { status: 'failed', reason: 'other' })
}

async function runApplyBoot(
  drive: Drive,
  items: { path: string; sha256: string; data: Buffer; expectBefore?: string | null }[],
  reason: string,
  onProgress: OnProgress,
  signal: AbortSignal | undefined
): Promise<ApplyOutcome> {
  const boots = bootPartitions(drive)
  if (boots.length !== 1) return { status: 'failed', reason: 'other' }
  return runApplyStartUp(boots[0]!.mountPath!, 'boot', bootWriteRefusal, items, reason, onProgress, signal)
}

/** The tools this app may put back: the names in expected-tools.ts, inside the games partition's tools folder only. */
export function toolRefusal(rel: string): string | null {
  if (!isSafeRelative(rel) || isStudioPath(rel)) return "has a name this app can't write to"
  if (!rel.startsWith('tools/') || rel.slice('tools/'.length).includes('/')) return 'is not a file in the tools folder'
  if (!EXPECTED_TOOLS.some((t) => t.name === rel.slice('tools/'.length))) return 'is not one of the tools this app expects'
  return null
}

/** Most tool files one change may write. */
export const MAX_TOOL_FILES = 8

/**
 * Puts tool files back into the tools folder of the games partition, as one undoable change (kind "tools"). Only the
 * names in expected-tools.ts. `expectBefore` is the checksum the card's file had when the preview was made (null when
 * there was no file): if the file is different now, nothing is written. Each file is copied first, read back, compared.
 */
export async function applyToolFiles(
  drive: Drive,
  items: { path: string; sha256: string; data: Buffer; expectBefore: string | null }[],
  reason: string,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(
    drive,
    async () => {
      const games = gamesPartitions(drive)
      if (games.length !== 1 || items.length > MAX_TOOL_FILES) return { status: 'failed' as const, reason: 'other' as const }
      return runApplyStartUp(games[0]!.mountPath!, 'tools', toolRefusal, items, reason, onProgress, signal)
    },
    { status: 'failed', reason: 'other' }
  )
}

/**
 * A tool file's place on undo: one file directly in the tools folder, with a name the list rules allow. Used for
 * community tools (kind "community"), whose names come from the reviewed list, not from expectedTools.
 */
export function communityRecordRefusal(rel: string): string | null {
  if (!isSafeRelative(rel) || isStudioPath(rel)) return "has a name this app can't write to"
  if (!rel.startsWith('tools/') || rel.slice('tools/'.length).includes('/')) return 'is not a file in the tools folder'
  if (!isSafeToolFileName(rel.slice('tools/'.length))) return 'has a file name this app does not allow'
  return null
}

/**
 * Puts ONE community tool file into the tools folder of the games partition, as one undoable change (kind "community").
 * `allowed` is the tool's own file names from its list entry; any other name is refused. `expectBefore` is the checksum of
 * the card's file now: null means there must be no file there; otherwise the file must still have that checksum.
 * An existing file is copied first, so Undo puts it back byte for byte.
 */
export async function applyCommunityToolFile(
  drive: Drive,
  item: { name: string; sha256: string; data: Buffer; expectBefore: string | null },
  allowed: readonly string[],
  reason: string,
  onProgress: OnProgress = () => {},
  signal?: AbortSignal
): Promise<ApplyOutcome> {
  const failed: ApplyOutcome = { status: 'failed', reason: 'other' }
  if (!checkDrive(drive).ok || !allowed.includes(item.name) || communityRecordRefusal(`tools/${item.name}`) !== null) return failed
  return exclusive(
    drive,
    async () => {
      const games = gamesPartitions(drive)
      if (games.length !== 1) return failed
      const path = `tools/${item.name}`
      const refusal = (rel: string) => (rel === path ? null : 'is not the tool file this change names')
      const items = [{ path, sha256: item.sha256, data: item.data, expectBefore: item.expectBefore }]
      return runApplyStartUp(games[0]!.mountPath!, 'community', refusal, items, reason, onProgress, signal)
    },
    failed
  )
}

const TOOLS_DIR = 'tools'

/** Writes the given files under root as one change of the given kind. Shared by start-up files and tools. */
async function runApplyStartUp(
  root: string,
  kind: 'boot' | 'tools' | 'community',
  refusal: (rel: string) => string | null,
  items: { path: string; sha256: string; data: Buffer; expectBefore?: string | null }[],
  reason: string,
  onProgress: OnProgress,
  signal: AbortSignal | undefined
): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const title = titleText(reason)
  if (title === null) return failed('other')
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_BOOT_FILES) return failed('other')
  const seen = new Set<string>()
  for (const item of items) {
    if (refusal(item.path) !== null || !Buffer.isBuffer(item.data) || item.data.length > SAVE_MAX_FILE_BYTES) return failed('other')
    if (sha256Of(item.data) !== item.sha256 || seen.has(item.path.toLowerCase())) return failed('other')
    seen.add(item.path.toLowerCase())
  }

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const steps: SaveStep[] = []
  const currents = new Map<string, Buffer>()

  try {
    await checkRoot(root)
    // A card with no tools folder (the sample card has none) gets one. A failed copy removes it again.
    if (kind === 'community') await ensureDirs(root, [TOOLS_DIR], created)
    for (const w of items) {
      const info = await entryAt(root, w.path)
      if (info !== null && !info.isFile()) throw new Stop('other')
      let current: Buffer | null = null
      if (info !== null) {
        if (info.size > SAVE_MAX_FILE_BYTES) throw new Stop('other')
        current = await readFile(absOf(root, w.path))
        if (current.length !== info.size) throw new Stop('changed-since-preview')
        currents.set(w.path, current)
      }
      const beforeSha = current === null ? null : sha256Of(current)
      if (w.expectBefore !== undefined && beforeSha !== w.expectBefore) throw new Stop('changed-since-preview')
      const changed = beforeSha !== w.sha256
      steps.push({
        path: w.path,
        existed: current !== null,
        beforeSha,
        beforeBytes: current?.length ?? 0,
        copy: current !== null && changed ? `${BOOT_BEFORE}/${id}/${w.path}` : null,
        writtenSha: w.sha256,
        writtenBytes: w.data.length,
        changed
      })
    }
    if (steps.every((s) => !s.changed)) return { status: 'done', changeId: id, files: 0 }
    const needed = steps.reduce((sum, s) => sum + (s.changed ? s.writtenBytes + s.beforeBytes : 0), 0) + ROOM_MARGIN_BYTES
    if (!(await roomOn(root, needed))) return failed('no-room')
    const record: StoredRecord = { id, title, created: createdAt, state: 'running', steps: [], kind, saves: steps }
    if (Buffer.byteLength(serialise(record)) > MAX_RECORD_BYTES) throw new Stop('other')
    await writeRecord(root, record, created)
  } catch (error) {
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  let failure: ChangeFailure | null = null
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!
    try {
      if (signal?.aborted) throw new Stop('other')
      await checkRoot(root)
      if (step.changed) {
        if (step.copy !== null) {
          await ensureDirs(root, step.copy.split('/').slice(0, -1), created)
          await writeReplacing(root, step.copy, currents.get(step.path)!, null)
        }
        await writeReplacing(root, step.path, items[i]!.data, step.beforeSha)
      }
      onProgress({ done: i + 1, total: steps.length })
    } catch (error) {
      failure = signal?.aborted ? 'other' : await failureOf(error, root)
      break
    }
  }

  if (failure === null) {
    try {
      await writeRecord(root, { id, title, created: createdAt, state: 'done', steps: [], kind, saves: steps }, created)
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
    return { status: 'done', changeId: id, files: steps.filter((s) => s.changed).length }
  }
  if (await everyFileUnchanged(root, steps)) {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`)).catch(() => {})
    return failed(failure)
  }
  return { status: 'interrupted', changeId: id, reason: failure }
}

// ---- Handheld screen folder (models) ----
//
// Choosing a handheld folder (models.ts applyModel) moves the card's top-level files aside and writes the folder's
// files. This change records every top-level file it may touch: the copy of each before (under the studio folder on
// BOOT, as for start-up files), then the card's state after. Its record is kind "model", so undo uses the same
// undoSave as start-up files: each file goes back to its exact bytes, and a file that was added is removed.
// Only the top folder of the partition is used. Nothing is deleted here, and the originals folder is never touched.

/** A top-level file name a model change may record. Nothing in a sub-folder, no studio files. */
export function modelRefusal(rel: string): string | null {
  if (!isSafeRelative(rel) || isStudioPath(rel) || rel.includes('/')) return "has a name this app can't write to"
  return null
}

function validateModelSteps(id: string, raw: unknown): SaveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BOOT_FILES) return null
  const seen = new Set<string>()
  const out: SaveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { path, existed, beforeSha, beforeBytes, copy, writtenSha, writtenBytes, changed } = item
    if (typeof path !== 'string' || modelRefusal(path) !== null) return null
    if (seen.has(path.toLowerCase())) return null
    seen.add(path.toLowerCase())
    if (typeof existed !== 'boolean' || typeof changed !== 'boolean') return null
    if (beforeSha !== null && (typeof beforeSha !== 'string' || !SHA256.test(beforeSha))) return null
    if (existed !== (beforeSha !== null)) return null
    // Null when the file is not on the card after the change (it was moved aside).
    if (writtenSha !== null && (typeof writtenSha !== 'string' || !SHA256.test(writtenSha))) return null
    if (typeof beforeBytes !== 'number' || !Number.isSafeInteger(beforeBytes) || beforeBytes < 0) return null
    if (typeof writtenBytes !== 'number' || !Number.isSafeInteger(writtenBytes) || writtenBytes < 0) return null
    if (copy !== null && (typeof copy !== 'string' || copy !== `${BOOT_BEFORE}/${id}/${path}`)) return null
    if (changed && existed && copy === null) return null
    out.push({
      path,
      existed,
      beforeSha: beforeSha as string | null,
      beforeBytes: beforeBytes as number,
      copy: copy as string | null,
      writtenSha: writtenSha as string | null,
      writtenBytes: writtenBytes as number,
      changed
    })
  }
  return out
}

/** What a model change holds between its snapshot and its finish. Only changes made by snapshotModelFiles can be finished. */
export interface ModelSnapshot {
  id: string
  title: string
  createdAt: string
  root: string
  steps: SaveStep[]
  created: string[]
}

/**
 * Copies every top-level file a model may touch, before anything changes, and writes the change as running. Each file
 * is marked changed, so a stop part way is undone as if it had changed. Null when the card is refused.
 */
export async function snapshotModelFiles(drive: Drive, boot: Partition, names: string[], reason: string): Promise<ModelSnapshot | null> {
  if (!checkDrive(drive).ok || !boot.mountPath || !bootPartitions(drive).some((p) => p.mountPath === boot.mountPath)) return null
  const title = titleText(reason)
  if (title === null) return null
  return exclusive(drive, async () => {
    const root = boot.mountPath!
    const id = newChangeId()
    const createdAt = new Date().toISOString()
    const created: string[] = []
    const steps: SaveStep[] = []
    const seen = new Set<string>()
    try {
      await checkRoot(root)
      for (const name of names) {
        if (modelRefusal(name) !== null || seen.has(name.toLowerCase())) return null
        seen.add(name.toLowerCase())
        const info = await entryAt(root, name)
        if (info !== null && (!info.isFile() || info.size > SAVE_MAX_FILE_BYTES)) return null
        const current = info === null ? null : await readFile(absOf(root, name))
        if (current !== null && current.length !== info!.size) return null
        const beforeSha = current === null ? null : sha256Of(current)
        const copy = current === null ? null : `${BOOT_BEFORE}/${id}/${name}`
        if (current !== null) {
          await ensureDirs(root, [STUDIO, 'boot-before', id], created)
          await writeReplacing(root, copy!, current, null)
          const back = await readFile(absOf(root, copy!))
          if (sha256Of(back) !== beforeSha) throw new Stop('other')
        }
        steps.push({ path: name, existed: current !== null, beforeSha, beforeBytes: current?.length ?? 0, copy, writtenSha: null, writtenBytes: 0, changed: true })
      }
      const record: StoredRecord = { id, title, created: createdAt, state: 'running', steps: [], kind: 'model', saves: steps }
      await writeRecord(root, record, created)
    } catch (error) {
      await removeCreated(root, created)
      return null
    }
    return { id, title, createdAt, root, steps, created }
  }, null)
}

/**
 * Records the card's state after the model was applied, and marks the change done. A file that is the same as before
 * is marked unchanged. If nothing changed, the change is dropped and its copies removed. Returns false when the card
 * can't be read, and the change then stays running, so undo can finish it.
 */
export async function finishModelFiles(snap: ModelSnapshot, drive: Drive): Promise<'done' | 'nothing' | 'interrupted'> {
  return exclusive(drive, async () => {
    const root = snap.root
    const steps: SaveStep[] = []
    try {
      for (const step of snap.steps) {
        const info = await entryAt(root, step.path)
        if (info !== null && !info.isFile()) return 'interrupted' as const
        const now = info === null ? null : await readFile(absOf(root, step.path))
        const nowSha = now === null ? null : sha256Of(now)
        const changed = nowSha !== step.beforeSha
        steps.push({ ...step, writtenSha: nowSha, writtenBytes: now?.length ?? 0, changed })
      }
    } catch {
      return 'interrupted' as const
    }
    if (steps.every((s) => !s.changed)) {
      await unlink(absOf(root, `${STUDIO}/history/${snap.id}.json`)).catch(() => {})
      for (const step of steps) if (step.copy !== null) await unlink(absOf(root, step.copy)).catch(() => {})
      await removeCreated(root, [...snap.created].reverse())
      return 'nothing' as const
    }
    try {
      await writeRecord(root, { id: snap.id, title: snap.title, created: snap.createdAt, state: 'done', steps: [], kind: 'model', saves: steps }, [])
    } catch {
      return 'interrupted' as const
    }
    return 'done' as const
  }, 'interrupted' as const)
}

// ---- Freeing space ----
//
// The only place this app deletes a file. It deletes the archive copies of ONE set-aside change, and only the files
// its record lists, at the size the record gives. Nothing is deleted by a wildcard or a folder: each file is checked
// and removed on its own, then empty folders are removed (rmdir only removes empty folders). Saves, game lists, BIOS
// files and anything in a studio folder are kept, as are copies of edited lists (those are not set-aside changes).
// The record says "freeing" and is synced before the first delete, and "freed" after the last. A stop in between
// shows as "freeing" and can be finished with the same word. Undo of a freed or freeing change is refused.

/** Most entries read in one change's archive folder. More than this is refused rather than read in part. */
const MAX_ARCHIVE_ENTRIES = 20000

/** Why a change can't be freed at all, or null when it can (done, or stopped part way while freeing). */
function freeRefusalFor(record: StoredRecord): ChangeFailure | null {
  if (record.kind !== undefined || record.undoStopped) return 'not-freeable'
  if (record.state === 'freed') return 'freed'
  if (record.state === 'freeing' || record.state === 'done') return null
  return 'not-freeable'
}

/** Why one archived file must stay, as a short phrase, or null when it may be deleted. */
function freeKeepReason(step: MoveStep): string | null {
  const name = baseName(step.from)
  if (isSaveFileName(name) || isProtected(step.from)) return 'is save data or a game list'
  if (!isSafeRelative(step.from) || isStudioPath(step.from)) return "has a name this app can't delete"
  return fileRefusal(step.from)
}

interface JudgedFree {
  /** Files that may be deleted now: a plain file of the recorded size and time, and its old place holds the same file. */
  remove: MoveStep[]
  /** Files whose old place is empty or holds something else: only copies, deleted only when the person confirms them. */
  onlyCopies: MoveStep[]
  /** Everything that stays, with the reason. */
  kept: FreeKept[]
}

/**
 * What is at a set-aside file's old place: 'empty', 'same' (the same plain file, by size and time, as the record says was
 * moved), or 'other' (something else). Reads only.
 */
async function oldPlaceState(root: string, step: MoveStep): Promise<'empty' | 'same' | 'other'> {
  const info = await lstatOrNull(absOf(root, step.from)).catch(() => null)
  if (info === null) return 'empty'
  return info.isFile() && info.size === step.bytes && Math.abs(info.mtimeMs - step.modifiedMs) <= MTIME_TOLERANCE_MS ? 'same' : 'other'
}

/** Sorts a record's archived files into delete and keep. Only reads, and never follows a link. */
async function judgeFree(root: string, record: StoredRecord): Promise<JudgedFree> {
  const remove: MoveStep[] = []
  const onlyCopies: MoveStep[] = []
  const kept: FreeKept[] = []
  const prefix = `${STUDIO}/archive/${record.id}/`
  // A record without the stopped mark is in a mixed state when some files are back at their old place while others are
  // still in the archive. Then the archive copies are only copies, and the person confirms them. A plain set-aside is not.
  let placed = false
  let archived = false
  for (const step of record.steps) {
    if ((await lstatOrNull(absOf(root, step.from)).catch(() => null)) !== null) placed = true
    if ((await lstatOrNull(absOf(root, step.to)).catch(() => null)) !== null) archived = true
  }
  const mixed = placed && archived
  for (const step of record.steps) {
    const name = baseName(step.from)
    const why = freeKeepReason(step)
    if (why !== null) {
      kept.push({ path: step.from, reason: `${name} ${why}, so it stays.` })
      continue
    }
    if (!step.to.startsWith(prefix) || !isSafeRelative(step.to)) {
      kept.push({ path: step.from, reason: `${name} has a name this app can't delete, so it stays.` })
      continue
    }
    try {
      if ((await ancestorState(root, step.to.split('/').slice(0, -1))) === 'missing') {
        kept.push({ path: step.from, reason: `${name} is no longer in the archive, so there is nothing to free.` })
        continue
      }
      const info = await lstatOrNull(absOf(root, step.to))
      if (info === null) {
        kept.push({ path: step.from, reason: `${name} is no longer in the archive, so there is nothing to free.` })
      } else if (info.isSymbolicLink() || !info.isFile()) {
        kept.push({ path: step.from, reason: `${name} is not a plain file, so it stays.` })
      } else if (info.size !== step.bytes || Math.abs(info.mtimeMs - step.modifiedMs) > MTIME_TOLERANCE_MS) {
        kept.push({ path: step.from, reason: `${name} has changed since it was set aside, so it stays.` })
      } else {
        const place = await oldPlaceState(root, step)
        if (place === 'same') remove.push(step)
        else if (place === 'other' || mixed) onlyCopies.push(step)
        else remove.push(step)
      }
    } catch {
      // A folder that is a link, or a read that failed: say so, and keep the file. Never guess that it is gone.
      kept.push({ path: step.from, reason: `${name} couldn't be checked, so it stays.` })
    }
  }
  kept.push(...(await unlistedInArchive(root, record)))
  return { remove, onlyCopies, kept }
}

/** Files in the change's archive folder that its record doesn't list. They stay, and are named. Links are not followed. */
async function unlistedInArchive(root: string, record: StoredRecord): Promise<FreeKept[]> {
  const base = `${STUDIO}/archive/${record.id}`
  if ((await ancestorState(root, [STUDIO, 'archive', record.id])) === 'missing') return []
  const listed = new Set(record.steps.map((s) => s.to.toLowerCase()))
  const out: FreeKept[] = []
  let seen = 0
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(absOf(root, rel), { withFileTypes: true })) {
      if (++seen > MAX_ARCHIVE_ENTRIES) throw new Stop('other')
      const child = `${rel}/${entry.name}`
      const shown = child.slice(base.length + 1)
      if (entry.isSymbolicLink()) {
        out.push({ path: shown, reason: `${entry.name} is a link, so it stays.` })
      } else if (entry.isDirectory()) {
        await walk(child)
      } else if (!listed.has(child.toLowerCase())) {
        out.push({ path: shown, reason: `${entry.name} isn't on this change's list, so it stays.` })
      }
    }
  }
  await walk(base)
  return out
}

/** Works out what freeing this change would delete, and what would stay. Only reads: nothing is deleted. */
export async function planFreeSpace(drive: Drive, changeId: string): Promise<FreePreviewOutcome> {
  try {
    if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
    if (typeof changeId !== 'string' || !CHANGE_ID.test(changeId)) return { status: 'failed', reason: 'other' }
    const found = await findRecord(drive, changeId)
    if ('reason' in found) return { status: 'failed', reason: found.reason }
    const refusal = freeRefusalFor(found.record)
    if (refusal) return { status: 'failed', reason: refusal }
    const judged = await judgeFree(found.root, found.record)
    const files = judged.remove.map((s) => ({ path: s.from, bytes: s.bytes }))
    const preview: FreePreview = {
      changeId,
      title: found.record.title,
      files,
      // Everything freeing would remove, the only copies included once they are confirmed.
      bytes: [...files, ...judged.onlyCopies.map((s) => ({ path: s.from, bytes: s.bytes }))].reduce((sum, f) => sum + f.bytes, 0),
      kept: judged.kept,
      resuming: found.record.state === 'freeing',
      onlyCopies: judged.onlyCopies.map((s) => ({ path: s.from, bytes: s.bytes }))
    }
    return { status: 'ok', preview }
  } catch {
    return { status: 'failed', reason: 'other' }
  }
}

/**
 * Deletes the archive copies of one set-aside change, as previewed. `typed` must be exactly "DELETE". Writes
 * "freeing" first, deletes each listed file, then writes "freed". Undo can't put these files back afterwards.
 */
export async function freeSpace(drive: Drive, changeId: string, typed: unknown, onProgress: OnProgress = () => {}): Promise<FreeOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  if (typeof changeId !== 'string' || !CHANGE_ID.test(changeId)) return { status: 'failed', reason: 'other' }
  // "DELETE" removes the files that are plainly spare. Only copies are removed when the same word comes with the exact list shown.
  let confirmed: string[] | null = null
  if (typed !== 'DELETE') {
    const list = isObject(typed) && typed.word === 'DELETE' && Array.isArray(typed.confirmed) ? typed.confirmed : null
    if (list === null || list.length > MAX_STEPS || !list.every((p) => typeof p === 'string')) return { status: 'failed', reason: 'not-confirmed' }
    confirmed = list as string[]
  }
  return exclusive<FreeOutcome>(drive, () => runFree(drive, changeId, onProgress, confirmed), { status: 'failed', reason: 'other' }, { history: true })
}

async function runFree(drive: Drive, id: string, onProgress: OnProgress, confirmed: string[] | null): Promise<FreeOutcome> {
  const failed = (reason: ChangeFailure): FreeOutcome => ({ status: 'failed', reason })
  const found = await findRecord(drive, id).catch((): { reason: ChangeFailure } => ({ reason: 'other' }))
  if ('reason' in found) return failed(found.reason)
  const { root, record } = found
  const refusal = freeRefusalFor(record)
  if (refusal) return failed(refusal)
  const resuming = record.state === 'freeing'

  let judged: JudgedFree
  try {
    judged = await judgeFree(root, record)
  } catch (error) {
    return failed(await failureOf(error, root))
  }
  // The only copies go only when the confirmed list is exactly the list of them. Otherwise each one stays, and is named.
  const needed = judged.onlyCopies.map((s) => s.from.toLowerCase())
  const sameList = confirmed !== null && needed.length > 0 && confirmed.length === needed.length && needed.every((p) => confirmed.some((c) => c.toLowerCase() === p))
  const deleting = sameList ? [...judged.remove, ...judged.onlyCopies] : judged.remove
  const keptAtStart: FreeKept[] = [
    ...judged.kept,
    ...(sameList ? [] : judged.onlyCopies.map((s) => ({ path: s.from, reason: `${baseName(s.from)} is the only copy on the card, so it stays.` })))
  ]
  if (!resuming && deleting.length === 0) return { status: 'done', removed: [], bytes: 0, kept: keptAtStart }

  // First: the record says "freeing", synced, before any file is deleted.
  if (!resuming) {
    try {
      await writeRecord(root, { ...record, state: 'freeing' }, [])
    } catch (error) {
      return failed(await failureOf(error, root))
    }
  }

  const removed: string[] = []
  const kept = keptAtStart
  let bytes = 0
  try {
    for (let i = 0; i < deleting.length; i++) {
      const step = deleting[i]!
      const result = await removeOne(root, record.id, step)
      if (result === 'removed') {
        removed.push(step.from)
        bytes += step.bytes
      } else {
        const name = baseName(step.from)
        kept.push({
          path: step.from,
          reason: result === 'gone' ? `${name} is no longer in the archive, so there is nothing to free.` : `${name} has changed since it was set aside, so it stays.`
        })
      }
      onProgress({ done: i + 1, total: deleting.length })
    }
  } catch (error) {
    // Stopped part way: what was removed stays removed, and the record stays "freeing" until it is finished.
    return { status: 'interrupted', removed, kept, reason: await failureOf(error, root) }
  }

  // Empty folders of this change only. rmdir never removes a folder that still holds a kept file.
  await removeEmptyArchive(root, record)

  // Last: the record says "freed", with what was kept and why. A failure here leaves "freeing", which is shown honestly.
  try {
    await writeRecord(root, { ...record, state: 'freed', freeKept: kept }, [])
  } catch (error) {
    return { status: 'interrupted', removed, kept, reason: await failureOf(error, root) }
  }
  return { status: 'done', removed, bytes, kept }
}

/** Deletes one archived file, after checking again that it is a plain file of the recorded size. Never a folder. */
async function removeOne(root: string, id: string, step: MoveStep): Promise<'removed' | 'changed' | 'gone'> {
  await checkRoot(root)
  if (!step.to.startsWith(`${STUDIO}/archive/${id}/`) || !isSafeRelative(step.to)) throw new Stop('other')
  if ((await ancestorState(root, step.to.split('/').slice(0, -1))) === 'missing') return 'gone'
  const info = await lstatOrNull(absOf(root, step.to))
  if (info === null) return 'gone'
  if (info.isSymbolicLink() || !info.isFile() || info.size !== step.bytes || Math.abs(info.mtimeMs - step.modifiedMs) > MTIME_TOLERANCE_MS) return 'changed'
  try {
    await unlink(absOf(root, step.to))
  } catch (error) {
    if (code(error) === 'ENOENT') return 'gone'
    throw error
  }
  if ((await lstatOrNull(absOf(root, step.to))) !== null) throw new Stop('other')
  return 'removed'
}

// ---- Rename: moves and text edits as ONE change ----

/** One file to rename. The sizes and times are from the preview; if the file has changed, nothing moves. */
export interface RenameMoveIn {
  from: string
  to: string
  expectSize: number
  expectMtimeMs: number
}

/** One text file to write, with the content the preview was based on (null when the file must not exist yet). */
export interface RenameTextIn {
  path: string
  next: Buffer
  expectSha: string | null
}

/**
 * A rename of one game and everything tied to its name, as one change with one Undo. Order: the record is
 * written as "running" with every step BEFORE the first move; then original copies; then moves; then text edits.
 * A failure undoes what was done, in reverse. If all of it is back, the record is "undone" and nothing changed.
 * If some of it can't be put back, the record stays "running" and Undo finishes the job.
 */
export async function applyRename(
  drive: Drive,
  options: { label: string | null; title: string; moves: RenameMoveIn[]; edits: RenameTextIn[] },
  onProgress: OnProgress = () => {}
): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(drive, () => runRename(drive, options, onProgress), { status: 'failed', reason: 'other' })
}

/** Paths a rename may touch: the game, its saves and art (saves are allowed here), never studio, BIOS, themes or links. */
function renameRefusal(rel: string): string | null {
  if (!isSafeRelative(rel) || isStudioPath(rel)) return 'path'
  const parts = rel.split('/')
  if (parts.some((p) => RESTRICTED_FOLDERS.has(p.toLowerCase()) || PROTECTED_FOLDERS.has(p.toLowerCase()))) return 'folder'
  if (isBiosFile(baseName(rel))) return 'bios'
  return null
}

/**
 * A rename's target: the same rules as renameRefusal, except that a target may also be a set-aside place inside the
 * studio folder (archive/<id>/...), the place "set aside" uses. Nothing else in the studio folder is a target.
 */
function renameTargetRefusal(rel: string): string | null {
  const prefix = `${STUDIO}/archive/`
  if (!rel.startsWith(prefix)) return renameRefusal(rel)
  if (!isSafeRelative(rel) || rel.length <= prefix.length) return 'path'
  return renameRefusal(rel.slice(prefix.length))
}

function validateRenames(raw: unknown): MoveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) return null
  const froms = new Set<string>()
  const tos = new Set<string>()
  const out: MoveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { from, to, bytes, modifiedMs } = item
    if (typeof from !== 'string' || typeof to !== 'string') return null
    if (renameRefusal(from) !== null || renameTargetRefusal(to) !== null) return null
    if (from.toLowerCase() === to.toLowerCase()) return null
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
    if (typeof modifiedMs !== 'number' || !Number.isFinite(modifiedMs)) return null
    if (froms.has(from.toLowerCase()) || tos.has(to.toLowerCase())) return null
    froms.add(from.toLowerCase())
    tos.add(to.toLowerCase())
    out.push({ from, to, bytes, modifiedMs })
  }
  if ([...tos].some((t) => froms.has(t))) return null
  return out
}

/** The names in a folder, lower-cased, or null when the folder isn't there. */
async function namesLower(root: string, dir: string): Promise<Set<string> | null> {
  const info = await entryAt(root, dir)
  if (info === null) return null
  if (!info.isDirectory()) throw new Stop('other')
  return new Set((await readdir(absOf(root, dir))).map((n) => n.toLowerCase()))
}

/** Read-only checks for a rename: every source as previewed, every target free (also ignoring capitals), and room for the copies. */
async function preflightRename(
  root: string,
  moves: MoveStep[],
  edits: { path: string; next: Buffer; expectSha: string | null }[],
  originals: (Buffer | null)[],
  recordBytes: number
): Promise<void> {
  await checkRoot(root)
  for (const step of moves) {
    const from = await entryAt(root, step.from)
    if (!from || !from.isFile()) throw new Stop('changed-since-preview')
    if (from.size !== step.bytes || Math.abs(from.mtimeMs - step.modifiedMs) > MTIME_TOLERANCE_MS) throw new Stop('changed-since-preview')
    if ((await entryAt(root, step.to)) !== null) throw new Stop('changed-since-preview')
    const names = await namesLower(root, step.to.split('/').slice(0, -1).join('/'))
    if (names?.has(baseName(step.to).toLowerCase())) throw new Stop('changed-since-preview')
  }
  let need = recordBytes + 1024 * 1024
  for (const e of edits) need += e.next.length
  for (const o of originals) if (o) need += o.length
  const s = await statfs(root)
  if (Number(s.bavail) * Number(s.bsize) < need) throw new Stop('no-room')
}

async function runRename(
  drive: Drive,
  options: { label: string | null; title: string; moves: RenameMoveIn[]; edits: RenameTextIn[] },
  onProgress: OnProgress
): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  if (!isObject(options)) return failed('other')
  const title = titleText(options.title)
  if (title === null) return failed('other')
  const partitions = gamesPartitions(drive)
  const partition = partitions.length === 1 && options.label === null ? partitions[0] : partitions.find((p) => p.label === options.label)
  if (!partition?.mountPath) return failed('other')
  const root = partition.mountPath
  const { moves: rawMoves, edits: rawEdits } = options
  if (!Array.isArray(rawMoves) || !Array.isArray(rawEdits)) return failed('other')
  if (rawMoves.length + rawEdits.length === 0 || rawMoves.length + rawEdits.length > MAX_STEPS) return failed('other')

  const steps: MoveStep[] = []
  for (const m of rawMoves) {
    if (!isObject(m)) return failed('other')
    const { from, to, expectSize, expectMtimeMs } = m
    if (typeof from !== 'string' || typeof to !== 'string') return failed('other')
    if (renameRefusal(from) !== null || renameTargetRefusal(to) !== null || from.toLowerCase() === to.toLowerCase()) return failed('other')
    if (typeof expectSize !== 'number' || !Number.isSafeInteger(expectSize) || expectSize < 0) return failed('other')
    if (typeof expectMtimeMs !== 'number' || !Number.isFinite(expectMtimeMs)) return failed('other')
    steps.push({ from, to, bytes: expectSize, modifiedMs: expectMtimeMs })
  }
  // An edit-only change (no moves) is allowed; with moves, they are checked as before.
  if (steps.length > 0 && validateRenames(steps) === null) return failed('other')

  const edits: RenameTextIn[] = []
  const seenEdit = new Set<string>()
  for (const e of rawEdits) {
    if (!isObject(e)) return failed('other')
    const { path, next, expectSha } = e as unknown as RenameTextIn
    if (!isSafeRelative(path) || isStudioPath(path) || !EDITABLE.test(path) || isSaveFileName(baseName(path))) return failed('other')
    if (seenEdit.has(path.toLowerCase())) return failed('other')
    seenEdit.add(path.toLowerCase())
    if (expectSha !== null && (typeof expectSha !== 'string' || !SHA256.test(expectSha))) return failed('other')
    if (!Buffer.isBuffer(next) || next.length > MAX_EDIT_BYTES) return failed('other')
    edits.push({ path, next, expectSha })
  }

  const id = newChangeId()
  const createdAt = new Date().toISOString()
  const created: string[] = []
  const archiveBase = `${STUDIO}/archive/${id}`
  const applied: { index: number; original: Buffer | null; step: EditStep }[] = []
  const moved: MoveStep[] = []
  let editSteps: EditStep[] = []
  const originals: (Buffer | null)[] = []
  const record = (state: StoredRecord['state']): StoredRecord => ({
    id,
    title,
    created: createdAt,
    state,
    steps: [],
    kind: 'rename',
    renames: steps,
    edits: editSteps
  })

  // 1: read and check everything. Nothing on the card changes here.
  try {
    for (const e of edits) {
      const info = await entryAt(root, e.path)
      if (e.expectSha === null) {
        if (info !== null) throw new Stop('changed-since-preview')
        originals.push(null)
        continue
      }
      if (!info || !info.isFile()) throw new Stop('changed-since-preview')
      const buf = await readFile(absOf(root, e.path))
      if (sha256Of(buf) !== e.expectSha) throw new Stop('changed-since-preview')
      originals.push(buf)
    }
    editSteps = edits.map((e, i) => {
      const original = originals[i] ?? null
      return {
        path: e.path,
        copy: original ? `${archiveBase}/${e.path}` : null,
        origSha: original ? sha256Of(original) : null,
        origBytes: original ? original.length : 0,
        newSha: sha256Of(e.next),
        newBytes: e.next.length,
        created: original === null
      }
    })
    const bytes = Buffer.byteLength(serialise(record('running')))
    if (bytes > MAX_RECORD_BYTES) throw new Stop('other')
    await preflightRename(root, steps, edits, originals, bytes)
    for (const s of editSteps) {
      if (s.copy && (await entryAt(root, s.copy)) !== null) throw new Stop('other')
    }
    // 2: the record, with every step, is on the card before anything moves.
    await writeRecord(root, record('running'), created)
  } catch (error) {
    await removeCreated(root, created)
    return failed(await failureOf(error, root))
  }

  // 3: keep the original of each edited file in the archive.
  let failure: ChangeFailure | null = null
  try {
    for (let i = 0; i < edits.length; i++) {
      const original = originals[i]
      if (!original) continue
      await checkRoot(root)
      await ensureDirs(root, editSteps[i]!.copy!.split('/').slice(0, -1), created)
      await writeFileAtomic(root, editSteps[i]!.copy!, original, false, created)
    }
  } catch (error) {
    failure = await failureOf(error, root)
  }

  // 4: moves, then 5: text edits. Stop at the first problem.
  if (failure === null) {
    for (let i = 0; i < steps.length && failure === null; i++) {
      const step = steps[i]!
      try {
        await checkRoot(root)
        await ensureDirs(root, step.to.split('/').slice(0, -1), created)
        if ((await entryAt(root, step.to)) !== null) throw new Stop('changed-since-preview')
        try {
          await rename(absOf(root, step.from), absOf(root, step.to))
        } catch (error) {
          if (await hasMoved(root, step)) moved.push(step)
          throw error
        }
        moved.push(step)
        const landed = await entryAt(root, step.to)
        if (!landed || !landed.isFile() || landed.size !== step.bytes) throw new Stop('other')
        if ((await entryAt(root, step.from)) !== null) throw new Stop('other')
        onProgress({ done: i + 1, total: steps.length + edits.length })
      } catch (error) {
        failure = await failureOf(error, root)
      }
    }
  }
  for (let i = 0; i < edits.length && failure === null; i++) {
    const e = edits[i]!
    const step = editSteps[i]!
    const original = originals[i] ?? null
    try {
      await checkRoot(root)
      applied.push({ index: i, original, step })
      await writeFileAtomic(root, e.path, e.next, original !== null, [])
      const back = await readFile(absOf(root, e.path))
      if (sha256Of(back) !== step.newSha) throw new Stop('other')
      onProgress({ done: steps.length + i + 1, total: steps.length + edits.length })
    } catch (error) {
      failure = await failureOf(error, root)
    }
  }

  if (failure === null) {
    try {
      await writeRecord(root, record('done'), created)
      return { status: 'done', changeId: id, files: steps.length + edits.length }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
  }

  // 6: put back the text edits (newest first), then the moves (newest first). Try every one.
  let allBack = true
  for (const item of [...applied].reverse()) {
    try {
      const now = await entryAt(root, item.step.path)
      const data = now && now.isFile() ? await readFile(absOf(root, item.step.path)) : null
      if (item.step.created) {
        if (data !== null && sha256Of(data) === item.step.newSha) await unlink(absOf(root, item.step.path))
      } else if (item.original && (data === null || sha256Of(data) !== item.step.origSha)) {
        await writeFileAtomic(root, item.step.path, item.original, true, [])
      }
    } catch {
      allBack = false
    }
  }
  for (const step of [...moved].reverse()) {
    try {
      await putBack(root, step)
    } catch {
      allBack = false
    }
  }
  if (!allBack) return { status: 'interrupted', changeId: id, reason: failure }
  // Everything is back. Mark the record undone, so it reads as a change that did nothing.
  try {
    await writeRecord(root, record('undone'), created)
  } catch (error) {
    return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
  }
  return failed(failure)
}

/** Undo for a rename: works from the card. Each file is put back only where it is free to go. */
async function runUndoRename(root: string, record: StoredRecord, onProgress: OnProgress): Promise<UndoOutcome> {
  const renames = record.renames ?? []
  const edits = record.edits ?? []
  const total = renames.length + edits.length
  const left: { path: string; reason: string }[] = []
  let done = 0
  // A killed write can leave its own temporary file beside an edited file. Remove only those, by their exact pattern.
  for (const e of edits) {
    try {
      await removeStaleTemps(root, e.path)
    } catch {
      /* left for the next Undo */
    }
  }
  // Text edits first (they were made last), then moves, newest first.
  for (const e of [...edits].reverse()) {
    try {
      const reason = await undoEdit(root, e)
      if (reason !== null) left.push({ path: e.path, reason })
    } catch {
      if (!(await rootPresent(root))) return { status: 'failed', reason: 'card-removed' }
      left.push({ path: e.path, reason: MOVE_FAILED })
    }
    onProgress({ done: ++done, total })
  }
  // A text file that can't go back (changed since) means the list still names the new file. Moving the file
  // back then would break the game, so nothing is moved and the change stays as it is.
  if (left.length > 0) return { status: 'partial', files: total - left.length, left }
  for (const step of [...renames].reverse()) {
    try {
      const reason = await undoRenameStep(root, step)
      if (reason !== null) left.push({ path: step.from, reason })
    } catch {
      if (!(await rootPresent(root))) return { status: 'failed', reason: 'card-removed' }
      left.push({ path: step.from, reason: MOVE_FAILED })
    }
    onProgress({ done: ++done, total })
  }
  if (left.length > 0) return { status: 'partial', files: total - left.length, left }
  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return { status: 'failed', reason: await failureOf(error, root) }
  }
  return { status: 'done', files: total }
}

/** Moves one renamed file back to its old name, only when the old name is free. Null when it is back. */
async function undoRenameStep(root: string, step: MoveStep): Promise<string | null> {
  await checkRoot(root)
  const from = await entryAt(root, step.from)
  const to = await entryAt(root, step.to)
  if (from !== null && to !== null) return 'Both the old and the new name are on the card, so this file was left alone.'
  if (from === null && to === null) return 'This file is missing from the card.'
  if (from !== null) return null
  if (!to!.isFile()) return MOVE_FAILED
  await ensureDirs(root, step.from.split('/').slice(0, -1), [])
  if ((await entryAt(root, step.from)) !== null) return 'Another file with this name is there now.'
  await rename(absOf(root, step.to), absOf(root, step.from))
  const back = await entryAt(root, step.from)
  if (!back || !back.isFile()) throw new Stop('other')
  return null
}

/** Removes temporary files that writeFileAtomic left behind (".<name>.<8 hex>.tmp") beside one file. */
async function removeStaleTemps(root: string, rel: string): Promise<void> {
  const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
  const name = baseName(rel)
  if (dir !== '' && (await ancestorState(root, dir.split('/'))) === 'missing') return
  const names = await readdir(absOf(root, dir || '.'))
  for (const other of names) {
    const match = /^\.(.+)\.[0-9a-f]{8}\.tmp$/.exec(other)
    if (!match || match[1] !== name) continue
    const info = await lstatOrNull(absOf(root, dir ? `${dir}/${other}` : other))
    if (info && info.isFile()) await unlink(absOf(root, dir ? `${dir}/${other}` : other))
  }
}
