/**
 * Chooses the hardware files for a handheld model on a newly written card, the way dtb/select_device.ps1 does.
 *
 * Differences from the script, on purpose:
 * - Files it would replace or delete are moved into rk3326-studio-original/ on the same partition. Nothing is deleted.
 * - Every written file is read back and compared with its source.
 * - A failure part-way puts the original files back, and removes only the files this run wrote.
 * - The partition must look like a new card of a known system, and must not hold our own earlier changes.
 *
 * listModels only reads. planModel only reads. Only applyModel writes.
 */
import { createHash } from 'node:crypto'
import { normaliseBoard } from './systems'
import { createReadStream, constants as fsConstants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, statfs } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { readDtb, walkDtb, type DtbProperty } from './dtb'
import { dtbsNamedInBootIni } from './identify'
import type { BoardGroup, ModelFolder } from './move-types'
import type { Partition } from './types'

export const ORIGINALS_FOLDER = 'rk3326-studio-original'
const MAX_DTB_BYTES = 4 * 1024 * 1024
/** Labels of partitions that belong to games or to another system, never to the start-up partition of a new card. */
const NOT_A_START_UP_LABEL = new Set(['EASYROMS', 'EEROMS', 'EMUELEC'])
const GROUP_BY_FOLDER: Record<string, BoardGroup> = { r36s: 'original', clone: 'clone', soysauce: 'soy-sauce' }
const GROUP_ORDER: (BoardGroup | null)[] = ['original', 'clone', 'soy-sauce', null]

/** One file the apply would write to the card's root. */
export interface ModelWrite {
  name: string
  /** Full path of the source file on the computer. */
  from: string
  bytes: number
}

/** What applying one model folder would do. Built by planModel, which only reads the card. */
export interface ModelPlan {
  /** The folder as it is on the card: "dtb/<group>/<board>", or "consoles/<device>" for arkos4clone. Names are matched without case, and this is the card's own spelling. */
  folder: string
  /** The board name as the card spells it. */
  board: string
  /** From the group folder: original, clone or soy-sauce. Null for an unknown group or the consoles layout. */
  group: BoardGroup | null
  /** The boot-image folder the script copies from, such as "dtb/images/1024". Null when there is none. */
  imagesFolder: string | null
  /** Files to write to the root of the partition, in order. A model file replaces a boot image with the same name. */
  writes: ModelWrite[]
  /** Root files moved into rk3326-studio-original/ before writing. Includes every root .dtb, because the script deletes them. Nothing is deleted. */
  moveAside: string[]
  /** Total bytes of `writes`. */
  bytes: number
  /** Free bytes on the partition, or null when the computer can't say. */
  freeBytes: number | null
  /** Why this plan must not be applied. Null when it may be applied. */
  refusal: string | null
}

export type ModelPick = { status: 'picked'; folder: string } | { status: 'choose'; folders: ModelFolder[] }

/**
 * The result of applyModel.
 * - done: every file was written and read back as the same bytes.
 * - failed: nothing new is left on the card (see restored). The reason is shown to the person.
 */
export type ModelOutcome =
  | {
      status: 'done'
      /** Files written and verified. */
      copied: number
      /** Total bytes written. */
      bytes: number
      /** Root files that were moved into rk3326-studio-original/. */
      moved: string[]
    }
  | {
      status: 'failed'
      /**
       * full: not enough space. removed: the card was taken out or failed. not-allowed: the plan refused it.
       * other: anything else, such as a file that didn't read back the same.
       */
      reason: 'full' | 'removed' | 'not-allowed' | 'other'
      /** Files that were written and then removed again. */
      copied: number
      /** True when every original file is back in place (or none had been moved). False means problems lists what to fix by hand. */
      restored: boolean
      /** Plain sentences about anything left in a state the person must fix. Empty when nothing needs fixing. */
      problems: string[]
    }

export interface ApplyHooks {
  /** Test hook. Runs after each file is written and before it is read back. Throwing simulates a failure. */
  afterWrite?: (path: string, index: number) => void | Promise<void>
}

/**
 * Lists the model folders on a new card: dtb/<group>/<board>/ folders with a boot.ini, and arkos4clone's
 * consoles/<device>/ folders with a boot.ini. Read-only, and never follows a link.
 * sameScreen is true when one of the folder's .dtb files has a screen key the old card uses in its files in use.
 * Matching folders come first, then by group, then by name.
 */
export async function listModels(bootMountPath: string, oldScreenKeys: string[]): Promise<ModelFolder[]> {
  const keys = new Set(oldScreenKeys.map((k) => k.toLowerCase()))
  const found: ModelFolder[] = []

  for (const group of await childDirs(bootMountPath, 'dtb')) {
    for (const board of await childDirs(bootMountPath, join('dtb', group))) {
      const folder = `dtb/${group}/${board}`
      if (!(await isModelFolder(join(bootMountPath, 'dtb', group, board)))) continue
      const sameScreen = await hasScreen(join(bootMountPath, 'dtb', group, board), keys)
      found.push({ folder, board, group: GROUP_BY_FOLDER[group] ?? null, sameScreen })
    }
  }
  for (const device of await childDirs(bootMountPath, 'consoles')) {
    if (!(await isModelFolder(join(bootMountPath, 'consoles', device)))) continue
    const sameScreen = await hasScreen(join(bootMountPath, 'consoles', device), keys)
    found.push({ folder: `consoles/${device}`, board: device, group: null, sameScreen })
  }

  found.sort((a, b) => {
    if (a.sameScreen !== b.sameScreen) return a.sameScreen ? -1 : 1
    const g = GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)
    if (g !== 0) return g
    return a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0
  })
  return found
}

/**
 * Chooses a folder without guessing. Exactly one matching screen picks that folder. Anything else returns the list
 * for the person to choose from. Even a single pick should be shown to the person before applyModel.
 */
export function pickModel(folders: ModelFolder[], cardBoard?: string | null): ModelPick {
  // With the card's board given (the move passes it), a folder must match the board AND the screen. A card whose board
  // isn't known is never picked from the screen alone: the list is shown instead.
  if (cardBoard !== undefined) {
    const wanted = cardBoard === null || cardBoard.trim() === '' ? null : normaliseBoard(cardBoard)
    if (wanted === null) return { status: 'choose', folders }
    const both = folders.filter((f) => f.sameScreen && normaliseBoard(f.board) === wanted)
    if (both.length === 1) return { status: 'picked', folder: both[0]!.folder }
    return { status: 'choose', folders }
  }
  const matches = folders.filter((f) => f.sameScreen)
  if (matches.length === 1) return { status: 'picked', folder: matches[0]!.folder }
  return { status: 'choose', folders }
}

/** The boot-image folder the script uses for a board: 1024 for ProMax/R45H/R46H, 720 for R36S-Plus, 1280 for R50H, else 640. */
export function imagesSizeFor(board: string): '640' | '720' | '1024' | '1280' {
  if (/ProMax|R45H|R46H/i.test(board)) return '1024'
  if (/R36S-Plus/i.test(board)) return '720'
  if (/R50H/i.test(board)) return '1280'
  return '640'
}

/** Works out what applying `folder` would do. Only reads. */
export async function planModel(boot: Partition, folder: string): Promise<ModelPlan> {
  let parsed = parseFolder(folder)
  if (parsed?.kind === 'dtb' && boot.mountPath) {
    // Folder names match without regard to case. The card's own spelling is used from here on.
    const names = /^dtb\/([^/]+)\/([^/]+)$/.exec(folder)
    const real = names ? await resolveDtbFolder(boot.mountPath, names[1]!, names[2]!) : null
    if (real) {
      folder = `dtb/${real.group}/${real.board}`
      parsed = parseFolder(folder)
    }
  }
  const base: Omit<ModelPlan, 'refusal'> = {
    folder,
    board: parsed?.board ?? folder,
    group: parsed?.group ?? null,
    imagesFolder: null,
    writes: [],
    moveAside: [],
    bytes: 0,
    freeBytes: null
  }
  const refuse = (refusal: string): ModelPlan => ({ ...base, refusal })

  const root = boot.mountPath
  if (!root) return refuse('The start-up partition is not readable.')
  if (boot.label && NOT_A_START_UP_LABEL.has(boot.label.toUpperCase())) {
    return refuse(`This partition is labelled ${boot.label}. It is not the start-up partition of a new card.`)
  }
  // A new card has the dtb/ tree and its r36_devices.ini. It has no boot.ini in its root until a model is chosen,
  // which is why that file isn't required here.
  if (!(await isPlainDir(join(root, 'dtb'))) || !(await isPlainFile(join(root, 'dtb', 'r36_devices.ini')))) {
    return refuse('This does not look like a new card of a known system: it has no dtb folder or no dtb/r36_devices.ini.')
  }
  if ((await freeOriginalsFolder(root)) === null) {
    return refuse('The handheld has been changed too many times on this card. Write the card again to start fresh.')
  }
  if (!parsed) return refuse('That is not a model folder this app knows.')
  if (parsed.kind === 'consoles') {
    return refuse('The consoles/ layout needs a kernel and logo picked by hand, so this app does not copy it.')
  }
  const source = join(root, ...folder.split('/'))
  if (!(await isPlainDir(source)) || !(await isPlainFile(join(source, 'boot.ini')))) {
    return refuse('That folder is not a model folder on this card: it has no boot.ini.')
  }

  // The model's own files. Subfolders and links are refused rather than guessed at.
  const modelFiles: ModelWrite[] = []
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const full = join(source, entry.name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) return refuse(`The model folder holds a link (${entry.name}), which this app does not copy.`)
    if (info.isDirectory()) return refuse(`The model folder holds a subfolder (${entry.name}), which this app does not copy.`)
    if (info.isFile()) modelFiles.push({ name: entry.name, from: full, bytes: info.size })
  }

  // The start-up file must load a hardware file this model brings. Some published folders name one they don't
  // include, and the handheld would then show nothing at all.
  const bootIni = modelFiles.find((w) => w.name.toLowerCase() === 'boot.ini')
  const brought = new Set(modelFiles.map((w) => w.name.toLowerCase()))
  const wanted = bootIni && bootIni.bytes <= 64 * 1024 ? dtbsNamedInBootIni(await readFile(bootIni.from, 'utf8')) : new Set<string>()
  const absent = [...wanted].filter((name) => !brought.has(name))
  if (absent.length > 0) {
    return refuse(`This model's own files are incomplete: its boot.ini asks for ${absent.join(', ')}, which isn't in its folder. The handheld wouldn't start. Choose another model.`)
  }

  // Boot images for the screen size, as the script copies them.
  const imagesFolder = `dtb/images/${imagesSizeFor(parsed.board)}`
  const imagesPath = join(root, ...imagesFolder.split('/'))
  if (!(await isPlainDir(imagesPath))) return refuse(`The boot image folder ${imagesFolder} is missing from this card.`)
  const imageFiles: ModelWrite[] = []
  for (const entry of await readdir(imagesPath, { withFileTypes: true })) {
    const full = join(imagesPath, entry.name)
    const info = await lstat(full)
    if (info.isFile()) imageFiles.push({ name: entry.name, from: full, bytes: info.size })
  }

  // Model files are copied after the images, so they win a name clash.
  const byName = new Map<string, ModelWrite>()
  for (const w of [...imageFiles, ...modelFiles]) byName.set(w.name, w)
  const writes = [...byName.values()]

  // Root files that would be replaced, plus every root .dtb (the script deletes those).
  const moveAside: string[] = []
  for (const w of writes) {
    const target = join(root, w.name)
    const info = await statOrNull(target)
    if (info === null) continue
    if (!info.isFile()) return refuse(`${w.name} is in the way on the card and is not a file.`)
    moveAside.push(w.name)
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!/\.dtb$/i.test(entry.name) || moveAside.includes(entry.name)) continue
    const info = await lstat(join(root, entry.name))
    if (info.isFile()) moveAside.push(entry.name)
  }

  const bytes = writes.reduce((sum, w) => sum + w.bytes, 0)
  return {
    folder,
    board: parsed.board,
    group: parsed.group,
    imagesFolder,
    writes: writes.map((w) => ({ name: w.name, from: w.from, bytes: w.bytes })),
    moveAside: moveAside.sort(),
    bytes,
    freeBytes: await freeBytesOf(root),
    refusal: null
  }
}

/**
 * Applies a model folder to a new card's start-up partition.
 * Refuses (not-allowed) when planModel refuses, and (full) when the card has too little free space.
 */
/** The first unused folder for the files being replaced: the plain name, then -2 to -20. Null when all are taken. */
async function freeOriginalsFolder(root: string): Promise<string | null> {
  for (let i = 1; i <= 20; i++) {
    const name = i === 1 ? ORIGINALS_FOLDER : `${ORIGINALS_FOLDER}-${i}`
    if (!(await exists(join(root, name)))) return name
  }
  return null
}

export async function applyModel(boot: Partition, folder: string, hooks: ApplyHooks = {}): Promise<ModelOutcome> {
  const plan = await planModel(boot, folder)
  if (plan.refusal !== null) return failed('not-allowed', 0, true, [plan.refusal])
  if (plan.freeBytes !== null && plan.freeBytes < plan.bytes) return failed('full', 0, true, [])

  const root = boot.mountPath!
  // Choosing another model, for example after a black screen, keeps each earlier set in its own folder.
  const folderName = await freeOriginalsFolder(root)
  const originals = join(root, folderName ?? ORIGINALS_FOLDER)
  try {
    await mkdir(originals)
  } catch {
    return failed('other', 0, true, [`Could not create ${folderName ?? ORIGINALS_FOLDER}/.`])
  }

  // Step 1: move the files being replaced aside. Nothing is deleted.
  const moved: string[] = []
  try {
    for (const name of plan.moveAside) {
      await rename(join(root, name), join(originals, name))
      moved.push(name)
    }
  } catch (error) {
    const back = await putBack(root, originals, moved)
    await removeIfEmpty(originals)
    return failed(reasonFor(error), 0, back.length === 0, back)
  }

  // Step 2: write each file, read it back and compare.
  const written: string[] = []
  let copied = 0
  let current: string | null = null
  try {
    for (const [index, w] of plan.writes.entries()) {
      const dst = join(root, w.name)
      current = dst
      await copyFile(w.from, dst, fsConstants.COPYFILE_EXCL)
      written.push(w.name)
      await hooks.afterWrite?.(dst, index)
      await flush(dst)
      const [wanted, got] = await Promise.all([sha256Of(w.from), sha256Of(dst)])
      const size = (await stat(dst)).size
      if (got !== wanted || size !== w.bytes) throw new VerifyError(w.name)
      current = null
      copied++
    }
  } catch (error) {
    const problems: string[] = []
    // Remove what this run wrote. The file being written when it failed is also ours.
    if (current !== null && (error as NodeJS.ErrnoException).code !== 'EEXIST') await rm(current, { force: true }).catch(() => {})
    for (const name of [...written].reverse()) {
      try {
        await rm(join(root, name), { force: true })
      } catch {
        problems.push(`Could not remove ${name} that this run wrote.`)
      }
    }
    const back = await putBack(root, originals, moved)
    await removeIfEmpty(originals)
    return failed(reasonFor(error), copied, back.length === 0 && problems.length === 0, [...problems, ...back])
  }

  return { status: 'done', copied, bytes: plan.bytes, moved }
}

/* ---------- Helpers ---------- */

class VerifyError extends Error {
  constructor(file: string) {
    super(`${file} did not read back the same as it was written.`)
  }
}

function failed(
  reason: 'full' | 'removed' | 'not-allowed' | 'other',
  copied: number,
  restored: boolean,
  problems: string[]
): ModelOutcome {
  return { status: 'failed', reason, copied, restored, problems }
}

function reasonFor(error: unknown): 'full' | 'removed' | 'other' {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'full'
  if (code === 'ENODEV' || code === 'ENXIO' || code === 'EIO') return 'removed'
  return 'other'
}

/** Moves every named file back from the originals folder. Returns the problems, empty when all came back. */
async function putBack(root: string, originals: string, names: string[]): Promise<string[]> {
  const problems: string[] = []
  for (const name of [...names].reverse()) {
    try {
      await rename(join(originals, name), join(root, name))
    } catch {
      problems.push(`Could not put ${name} back. It is in ${basename(originals)}/.`)
    }
  }
  return problems
}

async function removeIfEmpty(folder: string): Promise<void> {
  await rmdir(folder).catch(() => {})
}

async function flush(path: string): Promise<void> {
  const handle = await open(path, 'r+')
  try {
    await handle.datasync()
  } finally {
    await handle.close()
  }
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

function parseFolder(folder: string):
  | { kind: 'dtb'; group: BoardGroup | null; board: string }
  | { kind: 'consoles'; group: null; board: string }
  | null {
  if (folder.includes('\\') || folder.includes('..')) return null
  const dtb = folder.match(/^dtb\/([^/]+)\/([^/]+)$/)
  if (dtb) return { kind: 'dtb', group: GROUP_BY_FOLDER[dtb[1]!] ?? null, board: dtb[2]! }
  const consoles = folder.match(/^consoles\/([^/]+)$/)
  if (consoles) return { kind: 'consoles', group: null, board: consoles[1]! }
  return null
}

/** Finds a dtb/<group>/<board> folder whatever the case of its names. Null when not found or when the match is not unique. */
async function resolveDtbFolder(root: string, groupName: string, board: string): Promise<{ group: string; board: string } | null> {
  const groups = await childDirs(root, 'dtb')
  const group = groups.find((g) => g === groupName) ?? uniqueCaseless(groups, groupName)
  if (group === null) return null
  const boards = await childDirs(root, join('dtb', group))
  const match = boards.find((b) => b === board) ?? uniqueCaseless(boards, board)
  return match === null ? null : { group, board: match }
}

function uniqueCaseless(names: string[], wanted: string): string | null {
  const hits = names.filter((n) => n.toLowerCase() === wanted.toLowerCase())
  return hits.length === 1 ? hits[0]! : null
}

/** Names of the child folders of `relative` under the root, skipping links. */
async function childDirs(root: string, relative: string): Promise<string[]> {
  const names: string[] = []
  try {
    const dir = join(root, relative)
    if (!(await isPlainDir(dir))) return []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const info = await lstat(join(dir, entry.name))
      if (info.isDirectory()) names.push(entry.name)
    }
  } catch {
    return []
  }
  return names.sort()
}

/** A model folder has a boot.ini file of its own. */
async function isModelFolder(path: string): Promise<boolean> {
  return (await isPlainDir(path)) && (await isPlainFile(join(path, 'boot.ini')))
}

/** True when one of the folder's .dtb files reads as a screen key in `keys`. */
async function hasScreen(folder: string, keys: Set<string>): Promise<boolean> {
  if (keys.size === 0) return false
  let names: string[]
  try {
    names = await readdir(folder)
  } catch {
    return false
  }
  for (const name of names) {
    if (!/\.dtb$/i.test(name)) continue
    const path = join(folder, name)
    const info = await statOrNull(path)
    if (!info || !info.isFile() || info.size > MAX_DTB_BYTES) continue
    try {
      const key = readDtb(await readFile(path))?.screenKey
      if (key && keys.has(key.toLowerCase())) return true
    } catch {
      // An unreadable file is no match.
    }
  }
  return false
}

async function isPlainFile(path: string): Promise<boolean> {
  const info = await statOrNull(path)
  return info !== null && info.isFile()
}

async function isPlainDir(path: string): Promise<boolean> {
  const info = await statOrNull(path)
  return info !== null && info.isDirectory()
}

async function exists(path: string): Promise<boolean> {
  return (await statOrNull(path)) !== null
}

/** lstat, so a link never counts as a file or folder. */
async function statOrNull(path: string) {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}

async function freeBytesOf(root: string): Promise<number | null> {
  try {
    const s = await statfs(root)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/* ---------- What differs between folders that share a screen ---------- */

/**
 * The kinds of difference between two folders' in-use hardware files.
 * - name-only: the model name or compatible string at the root.
 * - battery, lights, controls (joypad, buttons, ADC), sound, storage, screen-timing: by node name.
 * - other: anything not sure of.
 */
export type DifferenceKind = 'name-only' | 'battery' | 'lights' | 'controls' | 'sound' | 'storage' | 'screen-timing' | 'other'

const KIND_ORDER: DifferenceKind[] = ['name-only', 'battery', 'lights', 'controls', 'sound', 'storage', 'screen-timing', 'other']

export interface FolderDifference {
  folder: string
  board: string
  /** Kinds that differ from the reference folder's in-use file, in a fixed order. Empty for the reference itself. */
  kinds: DifferenceKind[]
  /** How many properties differ from the reference. */
  differingProperties: number
  /** True when the in-use file couldn't be read in full, so `kinds` may be incomplete. 'other' is added then. */
  partial: boolean
  /** Hardware facts that match the old card's in-use file, out of those both files have. Null without an old card or with no fact in common. */
  likeOldCard: { matches: number; compared: number } | null
}

export interface DifferenceReport {
  /** The folder the others are compared with: the one that differs least from the rest. Null when there are none. */
  reference: string | null
  /**
   * Folders with the same kinds of difference. Groups with fewer kinds come first.
   * Inside a group, folders with more likeOldCard matches come first, then by folder name. The old card only orders; it never removes a folder.
   */
  groups: { kinds: DifferenceKind[]; folders: FolderDifference[] }[]
}

interface Loaded {
  folder: string
  board: string
  file: string | null
  props: DtbProperty[] | null
  complete: boolean
}

/**
 * Compares the in-use hardware files of the folders that share the old card's screen.
 * Only folders with sameScreen are compared. `oldCard` is the old card's in-use .dtb file (its bytes), or null.
 * Read-only.
 */
export async function describeDifferences(boot: Partition, folders: ModelFolder[], oldCard: Uint8Array | null = null): Promise<DifferenceReport> {
  const same = folders.filter((f) => f.sameScreen)
  if (boot.mountPath === null || same.length === 0) return { reference: null, groups: [] }
  const root = boot.mountPath

  const loaded: Loaded[] = []
  for (const f of same) loaded.push(await loadInUse(root, f))
  const oldFacts = oldCard ? factsOf(walkDtb(oldCard)?.properties ?? null) : null

  // Pairwise differences; the reference is the folder with the smallest total difference to the others.
  const diffs = new Map<string, { kinds: Set<DifferenceKind>; count: number }>()
  const keyOf = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`)
  for (let i = 0; i < loaded.length; i++) {
    for (let j = i + 1; j < loaded.length; j++) {
      diffs.set(keyOf(i, j), diffProps(loaded[i]!.props, loaded[j]!.props))
    }
  }
  // Only folders whose in-use file was read can be the reference.
  const readable = loaded.map((l, i) => i).filter((i) => loaded[i]!.props !== null)
  let reference = readable[0] ?? 0
  let best = Infinity
  for (const i of readable) {
    let total = 0
    for (const j of readable) if (i !== j) total += diffs.get(keyOf(i, j))!.count
    if (total < best || (total === best && loaded[i]!.folder < loaded[reference]!.folder)) {
      best = total
      reference = i
    }
  }

  const rows: FolderDifference[] = loaded.map((l, i) => {
    let kinds: DifferenceKind[] = []
    let count = 0
    // A folder whose in-use file can't be read has no differences we can name.
    if (l.props === null) kinds = ['other']
    else if (i !== reference) {
      const d = diffProps(loaded[reference]!.props, l.props)
      count = d.count
      kinds = KIND_ORDER.filter((k) => d.kinds.has(k))
    }
    const partial = l.props === null || !l.complete
    if (partial && !kinds.includes('other')) kinds = KIND_ORDER.filter((k) => k === 'other' || kinds.includes(k))
    let likeOldCard: FolderDifference['likeOldCard'] = null
    if (oldFacts !== null && l.props !== null) {
      const own = factsOf(l.props)
      let compared = 0
      let matches = 0
      for (const [id, value] of own) {
        const old = oldFacts.get(id)
        if (old === undefined) continue
        compared++
        if (old === value) matches++
      }
      likeOldCard = compared > 0 ? { matches, compared } : null
    }
    return { folder: l.folder, board: l.board, kinds, differingProperties: count, partial, likeOldCard }
  })

  const byKinds = new Map<string, FolderDifference[]>()
  for (const r of rows) {
    const key = r.kinds.join(',')
    byKinds.set(key, [...(byKinds.get(key) ?? []), r])
  }
  const groups = [...byKinds.entries()]
    .map(([key, members]) => ({
      kinds: key === '' ? [] : (key.split(',') as DifferenceKind[]),
      folders: members.sort((a, b) => {
        const am = a.likeOldCard?.matches ?? -1
        const bm = b.likeOldCard?.matches ?? -1
        if (am !== bm) return bm - am
        return a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0
      })
    }))
    .sort((a, b) => a.kinds.length - b.kinds.length || a.kinds.join(',').localeCompare(b.kinds.join(',')))

  return { reference: loaded[reference]!.folder, groups }
}

/** The in-use .dtb of a folder: the first file its boot.ini names that reads as a DTB. */
async function loadInUse(root: string, f: ModelFolder): Promise<Loaded> {
  const dir = join(root, ...f.folder.split('/'))
  const base = { folder: f.folder, board: f.board }
  let bootIni: string
  try {
    bootIni = await readFile(join(dir, 'boot.ini'), 'utf8')
  } catch {
    return { ...base, file: null, props: null, complete: false }
  }
  const named = dtbsNamedInBootIni(bootIni)
  const names = (await readdir(dir)).filter((n) => /\.dtb$/i.test(n) && named.has(n.toLowerCase())).sort()
  for (const name of names) {
    const info = await statOrNull(join(dir, name))
    if (!info || !info.isFile() || info.size > MAX_DTB_BYTES) continue
    const walked = walkDtb(await readFile(join(dir, name)))
    if (walked) return { ...base, file: name, props: walked.properties, complete: walked.complete }
  }
  return { ...base, file: null, props: null, complete: false }
}

function propKey(p: DtbProperty): string {
  return `${p.path}\u0000${p.name}\u0000${p.index}`
}

/** Kinds and count of differences between two property lists. A list of null (unreadable) counts as no properties. */
function diffProps(a: DtbProperty[] | null, b: DtbProperty[] | null): { kinds: Set<DifferenceKind>; count: number } {
  const kinds = new Set<DifferenceKind>()
  let count = 0
  const ma = new Map((a ?? []).map((p) => [propKey(p), p]))
  const mb = new Map((b ?? []).map((p) => [propKey(p), p]))
  for (const key of new Set([...ma.keys(), ...mb.keys()])) {
    const pa = ma.get(key)
    const pb = mb.get(key)
    const same = pa !== undefined && pb !== undefined && Buffer.from(pa.value).equals(Buffer.from(pb.value))
    if (same) continue
    count++
    const p = (pa ?? pb)!
    kinds.add(kindOf(p.path, p.name))
  }
  return { kinds, count }
}

/** The kind of a property, from its node path and name. Anything not clearly one kind is 'other'. */
export function kindOf(path: string, name: string): DifferenceKind {
  if (path === '/' && (name === 'model' || name === 'compatible')) return 'name-only'
  const p = path.toLowerCase()
  if (/joypad|keys|adc|amux|button/.test(p)) return 'controls'
  if (/backlight|led|pwm@/.test(p)) return 'lights'
  if (/battery|charger/.test(p)) return 'battery'
  if (/sound|codec|i2s@|pdm@|spdif|audio/.test(p)) return 'sound'
  if (/dwmmc|sdmmc|sdio|mmc|nandc|sfc@|flash/.test(p)) return 'storage'
  if (/display-timings|dsi@|panel|vop@|display-subsystem|lcdc/.test(p)) return 'screen-timing'
  return 'other'
}

/**
 * Hardware facts used to order folders against an old card. Each is a value the card's files hold, and each is
 * only compared when both files hold it. The list is fixed.
 */
export function factsOf(props: DtbProperty[] | null): Map<string, string> {
  const facts = new Map<string, string>()
  if (props === null) return facts
  const hex = (p: DtbProperty) => Buffer.from(p.value).toString('hex')
  const text = (p: DtbProperty) => Buffer.from(p.value).toString('latin1').replace(/\0+$/, '')
  const joypadPath = props.find((p) => p.path.split('/').pop()?.includes('joypad'))?.path.split('/').slice(0, 2).join('/')
  const under = (path: string) => joypadPath !== undefined && (path === joypadPath || path.startsWith(joypadPath + '/'))
  const named = (path: string, name: string) => props.find((p) => p.path === path && p.name === name)

  if (joypadPath !== undefined) {
    const compat = named(joypadPath, 'compatible')
    const jname = named(joypadPath, 'joypad-name')
    if (compat && jname) facts.set('joypad type', `${text(compat)}|${text(jname)}`)
    const channelNames = named(joypadPath, 'io-channel-names')
    const count = named(joypadPath, 'amux-count')
    if (channelNames && count) facts.set('joypad channels', `${text(channelNames)}|${hex(count)}`)
    const amux = ['amux-a-gpios', 'amux-b-gpios', 'amux-en-gpios']
      .map((n) => named(joypadPath, n))
      .filter((p): p is DtbProperty => p !== undefined)
      .map((p) => `${p.name}=${hex(p)}`)
    if (amux.length > 0) facts.set('amux gpios', amux.join(';'))
    const buttons = props
      .filter((p) => p.name === 'gpios' && under(p.path))
      .map((p) => {
        const label = named(p.path, 'label')
        return `${label ? text(label) : p.path}=${hex(p)}`
      })
      .sort()
    if (buttons.length > 0) facts.set('button gpios', buttons.join(';'))
  }
  const design = props.find((p) => p.name === 'design_capacity' && /battery$/.test(p.path))
  if (design) facts.set('battery design capacity', hex(design))
  return facts
}
