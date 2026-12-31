/**
 * Drag-and-drop ROM importer, "Choose files" part. Copies the person's own game files from the computer into the
 * console folders on the card.
 *
 * The window only sends a plan id, a partition number and console choices by file type. Computer paths are kept
 * here and never sent out. Card paths are never sent out either: the window gets names, sizes and reasons.
 * Copies go through applyStreamedFiles in changes.ts, so History can undo them.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { applyStreamedFiles, listChanges } from '../../core/changes'
import { undoAndRecord } from '../record'
import { applyZipsToPlan, makeCheckedZip, percentSaved, zipOffered, type MadeZip } from '../../core/game-save-zip'
import { rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { freeBytesOf, isFat } from '../../core/archives'
import { checkComplete } from '../../core/game-complete'
import { contentsFolder, discContentFolder } from '../../core/game-contents'
import { readDiscBoot } from '../../core/ps1-disc'
import { listArchive } from '../../core/archives'
import { allConsoles, consoleInfo, consoleName } from '../../core/consoles'
import {
  crc32Update,
  consolesForExt,
  folderReason,
  MAX_IMPORT_FILES,
  MAX_SHEET_BYTES,
  countsAsGame,
  planImport,
  type ImportPlan,
  type IncomingFile,
} from '../../core/game-import'
import { gamesPartitions } from '../../core/scan'
import {
  isDroppedGame,
  isOnCard,
  leftOutLine,
  MAX_DROP_FILES,
  walkDrop,
  type DropIo,
  type LeftOut,
  type StagedFile,
} from '../../core/games-drop'
import { testCardGame, type CardTestResult } from '../../core/test-run/card-test'
import { testSystemFor } from '../../core/test-run/game-system'
import { startCopyTests, type CopyTestRun } from '../../core/test-run/after-copy'
import { harnessFor } from '../test-run-harness'
import { kindOfName } from '../../core/safe-check'
import { gateFile } from '../safe-files-gate'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive, Partition } from '../../core/types'

const CHUNK = 1024 * 1024
const EXT = /^\.[a-z0-9]{1,12}$/
const FOLDER = /^[a-z0-9_.-]{1,64}$/

interface PickedFile {
  /** Computer path. Never sent to the window. */
  abs: string
  bytes: number
  crc32: number
  /** The console folder of the folder the file was dropped in, or null. */
  hint: string | null
}

/** What a drop put in front of the Add games tool, waiting for its first look. Paths stay here. */
interface Staged {
  files: StagedFile[]
  leftOut: LeftOut[]
}

/** The last copy of each card, for Undo: its change and how many games it added. Never sent to the window. */
const lastAdded = new Map<string, { changeId: string; games: number }>()

/** The last drop for each card, until the Add games tool looks at it. Never sent to the window. */
const stagedDrops = new Map<string, Staged>()

/** Reads a drop's paths with node:fs. Links are reported, never followed. */
const nodeIo: DropIo = {
  async lstat(path) {
    const info = await lstat(path).catch(() => null)
    if (info === null) return null
    if (info.isSymbolicLink()) return { kind: 'link' }
    if (info.isDirectory()) return { kind: 'dir' }
    if (info.isFile()) return { kind: 'file' }
    return { kind: 'other' }
  },
  readdir: (path) => readdir(path).catch(() => null),
}

/**
 * Walks what was dropped on a card's Games tab and keeps it for the Add games tool. The paths were checked by
 * parseDropPaths; nothing on the card is read or changed here. A second drop before the tool looks is added to the first.
 */
export async function stageDrop(drive: Drive, paths: string[]): Promise<{ ok: true; files: number; leftOut: LeftOut[] } | { ok: false; reason: string }> {
  const parts = partitionsOf(drive)
  if (parts.length === 0) return { ok: false, reason: "No games partition was found on this card." }
  const roots = parts.map((p) => p.mountPath).filter((r): r is string => typeof r === 'string')
  if (roots.length === 0) return { ok: false, reason: "No games partition was found on this card." }
  if (paths.some((p) => isOnCard(p, roots))) return { ok: false, reason: 'Those files are on the card. Drop files from the computer.' }
  const walked = await walkDrop(paths, nodeIo, allConsoles(), (name, hint) => isDroppedGame(name, hint, (ext) => consolesForExt(ext).map((c) => c.folder)))
  const before = stagedDrops.get(drive.id)
  const files = [...(before?.files ?? []), ...walked.files].slice(0, MAX_DROP_FILES)
  const leftOut = mergeLeftOut(before?.leftOut ?? [], walked.leftOut)
  stagedDrops.set(drive.id, { files, leftOut })
  return { ok: true, files: walked.files.length, leftOut: walked.leftOut }
}

function mergeLeftOut(a: LeftOut[], b: LeftOut[]): LeftOut[] {
  const m = new Map<string, number>()
  for (const l of [...a, ...b]) m.set(l.reason, (m.get(l.reason) ?? 0) + l.count)
  return [...m].map(([reason, count]) => ({ reason, count }))
}


interface Session {
  planId: string
  partition: Partition
  picks: PickedFile[]
  files: IncomingFile[]
  /** Card files seen at the time of the first look, and the free space then. */
  existing: Set<string>
  freeBytes: number
  fat: boolean
  /** Signature of the last plan the window was shown, for each choices text. */
  lastSignature: string | null
  lastChoices: string | null
  /** Consoles whose files the person chose to store as zips ("Save room"). Folder names only. */
  zipFolders: string[]
  /** Zips made for this choose, by item id. Each was unpacked and checked before it is listed here. */
  zips: Map<number, MadeZip>
  /** Items that stay as they are although zipping was asked for, with the reason. */
  zipKept: Map<number, string>
  /** Folder made for the zips, in the computer's temporary folder. Removed when this choose ends. */
  zipDir: string | null
  /** Checksum of each file that scanners warned about, by item id: the answer the choice is tied to. */
  warnedSha: Map<number, string>
  /** Files the person chose to copy anyway, by item id, for this plan only. */
  anyway: number[]
  /** Dropped things that were left out, for the one line under the plan. */
  leftOut: LeftOut[]
}

/** Removes the zips a choose made. Only the folder this app made for them. */
async function dropZips(session: Session | undefined): Promise<void> {
  if (!session?.zipDir) return
  await rm(session.zipDir, { recursive: true, force: true }).catch(() => undefined)
  session.zipDir = null
  session.zips.clear()
}

/** Most files one "copy anyway" list may hold. */
const MAX_ANYWAY = 1000

/** Checks the "copy anyway" list the window sends: a list of item ids, each a whole number in range, no repeats. */
function parseAnyway(raw: unknown, count: number): number[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > MAX_ANYWAY) return null
  const out: number[] = []
  for (const id of raw) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= count || out.includes(id)) return null
    out.push(id)
  }
  return out.sort((a, b) => a - b)
}

/** Reads a file again and returns its SHA-256, or null when it can't be read. Used only for files chosen to copy anyway. */
async function shaOfFile(abs: string): Promise<string | null> {
  const sha = createHash('sha256')
  try {
    for await (const chunk of createReadStream(abs, { highWaterMark: CHUNK })) sha.update(chunk as Uint8Array)
  } catch {
    return null
  }
  return sha.digest('hex')
}

/** The text a choice is compared with: the same choices, folders and copy-anyway list must be previewed before a copy. */
function choicesKey(choices: Record<string, string>, zipFolders: string[], anyway: number[]): string {
  return JSON.stringify({ choices, zipFolders, anyway })
}

/** The last choose for each card. Only that choice can be planned or copied. */
const sessions = new Map<string, Session>()

/** The last "test after copy" run for each card. Read by testResults; replaced by the next copy that asks for it. */
const copyTests = new Map<string, CopyTestRun>()

function partitionsOf(drive: Drive): Partition[] {
  return gamesPartitions(drive)
}

/** Checks the choices the window sends. Anything not shaped exactly right is refused. */
function parseChoices(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, string> = {}
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > 200) return null
  for (const [ext, folder] of entries) {
    if (!EXT.test(ext) || typeof folder !== 'string' || !FOLDER.test(folder)) return null
    if (!consoleInfo(folder)) return null
    if (consolesForExt(ext).every((c) => c.folder !== folder)) return null
    out[ext] = folder
  }
  return out
}

/**
 * What is on the card in the console folders these files could go to. Card paths use "/" between parts, lower-cased
 * in `existing`. Returns null when a folder can't be read or is not a plain folder, so nothing is shown as clear.
 */
async function cardListing(root: string, files: IncomingFile[]): Promise<{ existing: Set<string>; games: { folder: string; fileName: string }[] } | null> {
  const folders = new Set<string>()
  for (const file of files) for (const console of consolesForExt(extname(file.name).toLowerCase())) folders.add(console.folder)
  const existing = new Set<string>()
  const games: { folder: string; fileName: string }[] = []
  for (const folder of folders) {
    const dir = join(root, folder)
    const info = await lstat(dir).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? 'missing' : null))
    if (info === 'missing') continue
    if (info === null || !info.isDirectory()) return null
    const names = await readdir(dir).catch(() => null)
    if (names === null) return null
    for (const fileName of names) {
      existing.add(`${folder}/${fileName}`.toLowerCase())
      games.push({ folder, fileName })
    }
  }
  return { existing, games }
}

/**
 * "Save room" offers: one per console that has a ready cartridge game its list accepts as .zip. The numbers are
 * measured only for consoles the person has ticked; before that they are not shown.
 */
function zipOffers(plan: ImportPlan, session: Session, zipped: Set<number>) {
  const byFolder = new Map<string, { folder: string; files: number; beforeBytes: number; afterBytes: number; zipped: number }>()
  for (const item of plan.items) {
    if (item.status !== 'ready' || item.folder === null) continue
    if (!zipOffered(item.folder, item.name)) continue
    const entry = byFolder.get(item.folder) ?? { folder: item.folder, files: 0, beforeBytes: 0, afterBytes: 0, zipped: 0 }
    entry.files++
    const made = session.zips.get(item.id)
    if (zipped.has(item.id) && made) {
      entry.zipped++
      entry.beforeBytes += made.originalBytes
      entry.afterBytes += made.bytes
    }
    byFolder.set(item.folder, entry)
  }
  return [...byFolder.values()].map((o) => ({
    folder: o.folder,
    name: consoleName(o.folder),
    files: o.files,
    chosen: session.zipFolders.includes(o.folder),
    zippedFiles: o.zipped,
    savedBytes: o.beforeBytes - o.afterBytes,
    savedPercent: percentSaved(o.beforeBytes, o.afterBytes)
  }))
}

function publicPlan(plan: ImportPlan, planId: string, session: Session, zipped: Set<number> = new Set()) {
  return {
    status: 'ok' as const,
    planId,
    leftOut: session.leftOut,
    leftOutLine: leftOutLine(session.leftOut),
    partition: session.partition.label ?? 'Games',
    fat: session.fat,
    zipOffers: zipOffers(plan, session, zipped),
    items: plan.items.map((i) => ({
      id: i.id,
      name: i.name,
      bytes: i.bytes,
      status: i.status,
      reason: i.reason,
      zipped: zipped.has(i.id),
      zipKept: session.zipKept.get(i.id) ?? null,
      copyAnyway: i.copyAnyway,
      chosen: i.chosen,
      console: i.folder ? consoleName(i.folder) : null,
      folder: i.folder,
      folderFrom: i.folderFrom,
      folderReason: i.folder ? folderReason(i.folderFrom, extname(i.name).toLowerCase(), consoleName(i.folder)) : null,
      counts: countsAsGame(i),
      group: i.group,
      to: i.rel,
      warning: i.warning
    })),
    needChoice: plan.needChoice,
    typeChoices: plan.typeChoices.map((t) => ({
      ...t,
      name: consoleName(t.folder),
      reason: folderReason(t.from, t.ext, consoleName(t.folder))
    })),
    readyCount: plan.readyCount,
    readyBytes: plan.readyBytes,
    neededBytes: plan.neededBytes,
    freeBytes: plan.freeBytes,
    blocked: plan.blocked,
    notes: plan.notes
  }
}

const choose: ToolAction = async (context, args) => {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { status: 'refused', reason: safe.reason }
  const parts = partitionsOf(context.drive)
  if (parts.length === 0) return { status: 'refused', reason: "No games partition was found on this card." }
  const wanted = (args as { partition?: unknown } | null)?.partition
  if (parts.length > 1) {
    if (typeof wanted !== 'number' || !Number.isSafeInteger(wanted) || wanted < 0 || wanted >= parts.length) {
      return {
        status: 'choose-partition',
        partitions: parts.map((p, index) => ({ index, label: p.label ?? 'Games', size: p.size }))
      }
    }
  }
  const partition = parts[parts.length > 1 ? (wanted as number) : 0]!
  const root = partition.mountPath!

  // A drop (staged by stageDrop) or the file dialog. A drop added to a plan that is still open is planned together with it.
  const fromDrop = (args as { fromDrop?: unknown } | null)?.fromDrop === true
  let picked: { abs: string; hint: string | null }[]
  let leftOut: LeftOut[] = []
  if (fromDrop) {
    const staged = stagedDrops.get(context.drive.id)
    stagedDrops.delete(context.drive.id)
    if (!staged) return { status: 'refused', reason: 'Drop the games again. Nothing was added.' }
    if (staged.files.length === 0) {
      const line = leftOutLine(staged.leftOut)
      return { status: 'refused', reason: `No game files were found in what was dropped.${line ? ` ${line}` : ''}` }
    }
    // Only the plan on the screen now may be added to. Without its planId (a new drop, after leaving or Drop more), the drop starts fresh.
    const asPlan = (args as { planId?: unknown } | null)?.planId
    const current = sessions.get(context.drive.id)
    const open = current && typeof asPlan === 'string' && asPlan === current.planId ? current : undefined
    const before = open && open.partition.mountPath === root ? open.picks.map((p) => ({ abs: p.abs, hint: p.hint })) : []
    const seen = new Set(before.map((p) => p.abs))
    picked = [...before, ...staged.files.filter((f) => !seen.has(f.abs)).map((f) => ({ abs: f.abs, hint: f.folderHint }))]
    leftOut = mergeLeftOut(open?.leftOut ?? [], staged.leftOut)
  } else {
    const asked = await context.askOpen(['*'], { many: true })
    picked = asked.map((abs) => ({ abs, hint: null }))
  }
  if (picked.length === 0) return { status: 'cancelled' }
  const limit = fromDrop ? MAX_DROP_FILES : MAX_IMPORT_FILES
  if (picked.length > limit) {
    return { status: 'refused', reason: `Pick ${limit} files or fewer at a time.` }
  }

  // Reading happens here, with no card change running, so the busy flag isn't held while files are read.
  const picks: PickedFile[] = []
  const files: IncomingFile[] = []
  const warnedSha = new Map<number, string>()
  for (const { abs, hint } of picked) {
    const name = abs.split(/[\\/]/).pop() ?? abs
    const info = await lstat(abs).catch(() => null)
    if (info === null) {
      files.push({ name, bytes: 0, text: null, link: false, unreadable: true, folderHint: hint })
      picks.push({ abs, bytes: 0, crc32: 0, hint })
      continue
    }
    if (info.isSymbolicLink()) {
      files.push({ name, bytes: 0, text: null, link: true, folderHint: hint })
      picks.push({ abs, bytes: 0, crc32: 0, hint })
      continue
    }
    if (!info.isFile()) {
      files.push({ name, bytes: 0, text: null, link: false, unreadable: true, folderHint: hint })
      picks.push({ abs, bytes: 0, crc32: 0, hint })
      continue
    }
    const ext = extname(name).toLowerCase()
    let text: string | null = null
    if ((ext === '.cue' || ext === '.gdi' || ext === '.m3u') && info.size <= MAX_SHEET_BYTES) {
      text = await readFile(abs, 'utf8').catch(() => null)
    }
    let crc = 0
    let seen = 0
    let unreadable = false
    const sha = createHash('sha256')
    try {
      for await (const chunk of createReadStream(abs, { highWaterMark: CHUNK })) {
        if (context.signal.aborted) return { status: 'cancelled' }
        crc = crc32Update(crc, chunk as Uint8Array)
        sha.update(chunk as Uint8Array)
        seen += chunk.length
        context.progress(seen, info.size)
      }
    } catch {
      unreadable = true
    }
    const complete = unreadable || seen !== info.size ? null : await completeFor(abs, name, info.size)
    // Safe Files (#362): a checksum only. A warned file is not copied; a game with no answer goes on and says so.
    const digest = unreadable || seen !== info.size ? null : sha.digest('hex')
    const safety = digest === null ? null : await gateFile(digest, kindOfName(name))
    const contentFolder = unreadable || seen !== info.size ? null : await contentsOf(abs, name, info.size)
    files.push({ name, bytes: info.size, text, link: false, unreadable: unreadable || seen !== info.size, complete, safety, folderHint: hint, contentFolder })
    picks.push({ abs, bytes: info.size, crc32: crc, hint })
    if (digest !== null && safety?.warned) warnedSha.set(files.length - 1, digest)
  }

  const freeBytes = await freeBytesOf(root)
  if (freeBytes === null) return { status: 'refused', reason: "The card's free space couldn't be measured. Nothing was copied." }
  const fat = isFat(partition.filesystem)
  const listing = await cardListing(root, files)
  if (listing === null) return { status: 'refused', reason: "A console folder on the card couldn't be read, so nothing was checked or copied." }
  const planId = randomBytes(8).toString('hex')
  await dropZips(sessions.get(context.drive.id))
  const session: Session = {
    planId,
    partition,
    picks,
    files,
    existing: listing.existing,
    freeBytes,
    fat,
    lastSignature: null,
    lastChoices: null,
    zipFolders: [],
    zips: new Map(),
    zipKept: new Map(),
    zipDir: null,
    warnedSha,
    anyway: [],
    leftOut
  }
  sessions.set(context.drive.id, session)
  const planned = planImport({ files, choices: {}, existing: listing.existing, cardGames: listing.games, freeBytes, fat })
  // The same last step as in replan(), with nothing zipped: only then do the two fingerprints compare.
  const first = applyZipsToPlan(planned, new Map(), listing.existing, freeBytes).plan
  // This is the first preview the person sees, so Copy is checked against it. Without this, Copy right after choosing was refused.
  session.lastSignature = first.signature
  session.lastChoices = choicesKey({}, session.zipFolders, session.anyway)
  return publicPlan(first, planId, session)
}

/**
 * What a file's contents say its console is: the one kind of game inside a .zip (listed, never unpacked), or a disc's
 * boot name. Null when unclear, or when the file can't be read. Never throws.
 */
async function contentsOf(abs: string, name: string, size: number): Promise<string | null> {
  const ext = extname(name).toLowerCase()
  if (ext === '.zip') {
    const names = await listArchive(abs, 'zip', null).then((entries) => entries.map((e) => e.name)).catch(() => null)
    return names === null ? null : contentsFolder(names, allConsoles())
  }
  if (ext === '.iso' || ext === '.bin') {
    const handle = await open(abs, 'r').catch(() => null)
    if (!handle) return null
    try {
      const boot = await readDiscBoot({
        size,
        read: async (offset, length) => {
          const buf = Buffer.alloc(length)
          const { bytesRead } = await handle.read(buf, 0, length, offset)
          return buf.subarray(0, bytesRead)
        },
      }).catch(() => null)
      return discContentFolder(boot)
    } finally {
      await handle.close().catch(() => undefined)
    }
  }
  return null
}

/** Kinds of file the completeness check reads. Sheets are not here: they can't be checked without their files. */
export const COMPLETE_KINDS = new Set(['.zip', '.7z', '.iso', '.bin', '.img', '.chd', '.cso', '.pbp', '.nes', '.gb', '.gbc', '.md', '.gen', '.sfc', '.smc', '.z64', '.n64', '.v64', '.gba'])

/** Checks one picked file before anything is copied. Reads only small parts, quick mode. Never throws. */
export async function completeFor(abs: string, name: string, size: number): Promise<IncomingFile['complete']> {
  if (!COMPLETE_KINDS.has(extname(name).toLowerCase())) return null
  const handle = await open(abs, 'r').catch(() => null)
  if (!handle) return null
  try {
    const found = await checkComplete(name, size, async (offset, length) => {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buf, 0, length, offset)
      return buf.subarray(0, bytesRead)
    })
    return { verdict: found.verdict, reason: found.reason }
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/** Console folders the person ticked for "Save room". Anything not shaped right is refused, not guessed. */
function parseZipFolders(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 200) return null
  const out: string[] = []
  for (const folder of raw) {
    if (typeof folder !== 'string' || !FOLDER.test(folder) || !consoleInfo(folder)) return null
    if (!out.includes(folder)) out.push(folder)
  }
  return out
}

/**
 * Makes (once per choose) the zips of the ready cartridge games in the ticked consoles. Each is unpacked again and
 * compared with the original before it counts; a file that fails or saves too little stays as it is, with the reason.
 */
async function makeZips(context: ToolContext, session: Session, plan: ImportPlan): Promise<boolean> {
  const wanted = plan.items.filter((i) => i.status === 'ready' && i.folder !== null && session.zipFolders.includes(i.folder) && zipOffered(i.folder, i.name))
  for (const item of wanted) {
    if (session.zips.has(item.id) || session.zipKept.has(item.id)) continue
    if (context.signal.aborted) return false
    if (session.zipDir === null) session.zipDir = await mkdtemp(join(tmpdir(), 'rk3326-zip-'))
    const pick = session.picks[item.id]
    if (!pick) continue
    const zipAbs = join(session.zipDir, `${item.id}.zip`)
    const made = await makeCheckedZip(pick.abs, item.name, zipAbs)
    if ('made' in made) session.zips.set(item.id, made.made)
    else {
      session.zipKept.set(item.id, made.reason)
      await rm(zipAbs, { force: true }).catch(() => undefined)
    }
  }
  return !context.signal.aborted
}

/** Plans again with the choices given, reading the card afresh (never the computer's files again). */
async function replan(context: ToolContext, args: unknown): Promise<{ plan: ImportPlan; session: Session; choices: Record<string, string>; zipped: Set<number> } | { refused: string }> {
  const safe = checkDrive(context.drive)
  if (!safe.ok) return { refused: safe.reason }
  const a = args as { planId?: unknown; choices?: unknown } | null
  const session = sessions.get(context.drive.id)
  if (!session || typeof a?.planId !== 'string' || a.planId !== session.planId) {
    return { refused: 'Choose the files again first. The card or the files may have changed.' }
  }
  const choices = parseChoices(a.choices)
  if (choices === null) return { refused: 'Those choices are not valid. Choose again.' }
  const zipFolders = parseZipFolders((a as { zipFolders?: unknown }).zipFolders)
  if (zipFolders === null) return { refused: 'Those choices are not valid. Choose again.' }
  const anyway = parseAnyway((a as { anyway?: unknown }).anyway, session.files.length)
  if (anyway === null) return { refused: 'Those choices are not valid. Choose again.' }
  session.zipFolders = zipFolders
  const parts = partitionsOf(context.drive)
  const root = session.partition.mountPath
  if (!root || !parts.some((p) => p.mountPath === root)) return { refused: 'The games partition has changed. Choose the files again.' }
  const freeNow = await freeBytesOf(root)
  if (freeNow === null) return { refused: "The card's free space couldn't be measured. Nothing was copied." }
  const listing = await cardListing(root, session.files)
  if (listing === null) return { refused: "A console folder on the card couldn't be read. Nothing was copied." }
  const plan = planImport({ files: session.files, choices, existing: listing.existing, cardGames: listing.games, freeBytes: freeNow, fat: session.fat, anyway: new Set(anyway) })
  // Copy anyway (#362): only a file the plan offered the choice for, and only while its checksum is still the one checked.
  if (plan.invalidAnyway.length > 0) return { refused: 'That choice is not offered for this file, so nothing was copied. Choose the files again.' }
  for (const id of anyway) {
    const was = session.warnedSha.get(id)
    if (was === undefined || (await shaOfFile(session.picks[id]!.abs)) !== was) {
      return { refused: 'A file changed since it was checked, so nothing was copied. Choose the files again.' }
    }
  }
  if (!(await makeZips(context, session, plan))) return { refused: 'Cancelled. Nothing was copied.' }
  // Only the consoles still ticked count: a console un-ticked keeps its files as they are.
  const ticked = (id: number) => {
    const item = plan.items.find((i) => i.id === id)
    return item?.folder != null && session.zipFolders.includes(item.folder)
  }
  const made = new Map([...session.zips].filter(([id]) => ticked(id)))
  const kept = new Map([...session.zipKept].filter(([id]) => ticked(id)))
  const adjusted = applyZipsToPlan(plan, made, listing.existing, freeNow, kept)
  session.zipKept = adjusted.kept
  session.anyway = anyway
  return { plan: adjusted.plan, session, choices, zipped: adjusted.zipped }
}

const planAction: ToolAction = async (context, args) => {
  const result = await replan(context, args)
  if ('refused' in result) return { status: 'refused', reason: result.refused }
  const a = args as { planId: string }
  const shown = publicPlan(result.plan, a.planId, result.session, result.zipped)
  result.session.lastSignature = result.plan.signature
  result.session.lastChoices = choicesKey(result.choices, result.session.zipFolders, result.session.anyway)
  return shown
}

/** Sizes for the message: KB, MB or GB, as the window shows them. */
function mb(bytes: number): string {
  return bytes < 1e6 ? `${Math.max(1, Math.ceil(bytes / 1e3))} KB` : bytes < 1e9 ? `${Math.ceil(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`
}

/** "1 file" or "3 files". Never "file(s)". */
function files(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

/** At most ten names, then "and N more". */
export function listNames(names: string[]): string {
  const shown = names.slice(0, 10).join(', ')
  return names.length > 10 ? `${shown}, and ${names.length - 10} more` : shown
}

function failureText(reason: string): string {
  switch (reason) {
    case 'changed-since-preview':
      return 'The card changed after the preview, so nothing was copied. Preview again.'
    case 'card-removed':
      return 'The card was taken out during the copy.'
    case 'read-only':
      return 'The card is read-only, so nothing was copied.'
    default:
      return 'The copy stopped before it finished.'
  }
}

const copy: ToolAction = async (context, args) => {
  // Off unless the person ticked it. Anything other than true or false is refused, not guessed.
  const testAfter = (args as { testAfter?: unknown } | null)?.testAfter
  if (testAfter !== undefined && typeof testAfter !== 'boolean') return { status: 'refused', reason: 'Those choices are not valid. Choose again.' }
  const result = await replan(context, args)
  if ('refused' in result) return { status: 'refused', reason: result.refused }
  const { plan: now, session, choices, zipped } = result
  if (now.blocked) return { status: 'refused', reason: now.blocked }
  if (session.lastSignature === null || session.lastChoices !== choicesKey(choices, session.zipFolders, session.anyway) || session.lastSignature !== now.signature) {
    return { status: 'refused', reason: 'The card or the choices changed after the preview. Nothing was copied. Preview again.' }
  }
  const ready = now.items.filter((i) => i.status === 'ready' && i.rel !== null && i.folder !== null)
  if (ready.length === 0) return { status: 'refused', reason: 'Nothing is ready to copy.' }

  const drive = context.drive
  const single: Drive = { ...drive, partitions: [session.partition] }
  const streamed = ready.map((item) => {
    const pick = session.picks[item.id]!
    const made = zipped.has(item.id) ? session.zips.get(item.id) : undefined
    if (made) {
      // A zip made and checked at the preview. The copy reads it back and checks its size and CRC as it writes.
      return {
        path: item.rel!,
        bytes: made.bytes,
        crc32: made.crc32,
        open: async () => {
          const info = await lstat(made.abs)
          if (!info.isFile() || info.isSymbolicLink() || info.size !== made.bytes) throw new Error('changed')
          return createReadStream(made.abs, { highWaterMark: CHUNK })
        }
      }
    }
    return {
      path: item.rel!,
      bytes: pick.bytes,
      crc32: pick.crc32,
      open: async () => {
        // The file must still be the one that was looked at: same kind, same size. The CRC catches the rest.
        const info = await lstat(pick.abs)
        if (!info.isFile() || info.isSymbolicLink() || info.size !== pick.bytes) throw new Error('changed')
        return createReadStream(pick.abs, { highWaterMark: CHUNK })
      }
    }
  })
  const title = `Imported ${files(ready.length)}`
  const outcome = await context.change(() =>
    applyStreamedFiles(single, streamed, title, (p) => context.progress(p.done, p.total), context.signal)
  )
  // Say which files are on the card now, not what the copy meant to do.
  const root = session.partition.mountPath!
  // Keyed by card path, not by name: two files can share a name in different console folders.
  const notCopied: string[] = []
  const copiedRels = new Set<string>()
  for (const item of ready) {
    const info = await lstat(join(root, item.rel!)).catch(() => null)
    if (info !== null && info.isFile() && info.size === item.bytes) copiedRels.add(item.rel!)
    else notCopied.push(item.name)
  }
  // Games, not files: a set (a .cue and its .bin) is one game.
  const gamesCopied = ready.filter((i) => copiedRels.has(i.rel!) && countsAsGame(i)).length
  const items = ready.map((i) => ({ name: i.name, console: consoleName(i.folder!), to: i.rel! }))
  const copiedItems = ready.filter((i) => copiedRels.has(i.rel!)).map((i) => ({ name: i.name, console: consoleName(i.folder!), to: i.rel! }))
  // Measured saving: the original sizes minus the zips, for zips that are on the card now.
  let savedBytes = 0
  for (const item of ready) {
    const made = zipped.has(item.id) ? session.zips.get(item.id) : undefined
    if (made && copiedRels.has(item.rel!)) savedBytes += made.originalBytes - made.bytes
  }
  const zipNote = savedBytes > 0 ? ` Stored as .zip: ${mb(savedBytes)} less on the card (measured).` : ''
  // Copied anyway (#362): History says so, with the scanners' count for each file.
  const anywayCopied = ready.filter((i) => i.chosen && copiedRels.has(i.rel!))
  const anywayWhy = anywayCopied.map((i) => {
    const w = session.files[i.id]!.safety!.warned!
    return `Copied although ${w.warnings} of ${w.scanners} scanners warned: ${i.name}.`
  })
  const anywayReason = anywayWhy.length > 0 ? anywayWhy.join(' ') : null
  const anywayNote = anywayCopied.length > 0 ? ` ${files(anywayCopied.length)} ${anywayCopied.length === 1 ? 'was' : 'were'} copied although scanners warned. History says how many.` : ''
  if (testAfter === true) startTestsAfter(context, session, ready, copiedRels)
  if (outcome.status === 'done') {
    lastAdded.set(drive.id, { changeId: outcome.changeId, games: gamesCopied })
    await context.record({ action: 'import', title, items, result: 'done', ...(anywayReason ? { reason: anywayReason } : {}) })
    await dropZips(session)
    // Files that still need a console are kept, so the answer can add them: a new plan holds only those.
    const unclear = now.items.filter((i) => i.status === 'needs-choice')
    const next = unclear.length > 0 ? await keepUnclear(context, session, unclear.map((i) => i.id)) : null
    if (!next) sessions.delete(drive.id)
    const n = gamesCopied
    return {
      status: 'done',
      copied: n,
      notCopied: [],
      savedBytes,
      undoable: true,
      undoText: `Undo takes back the ${n} ${n === 1 ? 'game' : 'games'} added just now.`,
      next,
      message: [zipNote.trim(), anywayNote.trim(), unclear.length > 0 ? (unclear.length === 1 ? 'One file still needs a console.' : `${unclear.length} files still need a console.`) : ''].filter(Boolean).join(' '),
    }
  }
  const reason = failureText(outcome.reason)
  await context.record({ action: 'import', title, items: copiedItems, result: copiedRels.size === 0 ? 'failed' : 'partly', reason: anywayReason ? `${reason} ${anywayReason}` : reason })
  await dropZips(session)
  // Stopped by the person, and nothing is left on the card: the same files stay on the screen, so nobody has to drop them again.
  const again = context.signal.aborted && copiedRels.size === 0 ? await keepUnclear(unstopped(context), session, now.items.filter((i) => i.status === 'ready' || i.status === 'needs-choice').map((i) => i.id), choices) : null
  if (!again) sessions.delete(drive.id)
  return {
    next: again,
    keptChoices: again ? choices : undefined,
    status: copiedRels.size === 0 ? 'failed' : 'partly',
    copied: copiedRels.size,
    notCopied,
    savedBytes,
    message: (notCopied.length === 0 ? reason : `${reason} ${files(notCopied.length)} did not copy: ${listNames(notCopied)}.`) + zipNote + anywayNote,
    undo: outcome.status === 'interrupted' ? 'Some files are on the card and could not be taken back yet. Open History to finish undoing.' : null
  }
}

/**
 * Starts the quick test for each game that was copied and can be tested. Not awaited: the copy has already answered.
 * Only file names and ids are used; the test reads the card and writes nothing.
 */
function startTestsAfter(context: ToolContext, session: Session, ready: { name: string; rel: string | null; folder: string | null }[], copiedRels: Set<string>): void {
  const prefix = partitionsOf(context.drive).length > 1 ? `${session.partition.label}/` : ''
  const items = ready
    .filter((item) => item.rel !== null && copiedRels.has(item.rel) && item.folder !== null && testSystemFor(item.folder, item.name) !== null)
    .map((item) => ({ name: item.name, id: `${prefix}${item.rel}` }))
  if (items.length === 0) {
    copyTests.delete(context.drive.id)
    return
  }
  const drive = context.drive
  const harness = harnessFor()
  copyTests.set(
    drive.id,
    startCopyTests(items, async (id) => testCardGame({ drive, gameId: id, harness: await harness }))
  )
}

/** The state of the last "test after copy" run. Names, results and counts only. */
const testResults: ToolAction = async (context) => {
  const run = copyTests.get(context.drive.id)
  if (!run) return { status: 'none' as const }
  return {
    status: run.state,
    done: run.done,
    total: run.total,
    skipped: run.skipped,
    items: run.items.map((entry) => ({ name: entry.name, result: entry.result as CardTestResult }))
  }
}

/** The same context with a fresh signal: planning again after Stop is not part of the copy that was stopped. */
const unstopped = (context: ToolContext): ToolContext => ({ ...context, signal: new AbortController().signal })

/**
 * The files that still need a console after a copy, as a session of their own: the same files, with the same
 * choices to make. Returns the plan to show, or null when none could be planned.
 */
async function keepUnclear(context: ToolContext, session: Session, ids: number[], choices: Record<string, string> = {}): Promise<ReturnType<typeof publicPlan> | null> {
  const next: Session = {
    ...session,
    planId: randomBytes(8).toString('hex'),
    picks: ids.map((id) => session.picks[id]!),
    files: ids.map((id) => session.files[id]!),
    zipFolders: [],
    zips: new Map(),
    zipKept: new Map(),
    zipDir: null,
    // Renumbered with the files, so "Copy anyway" still knows the checksum it was offered for.
    warnedSha: new Map(ids.flatMap((id, at) => (session.warnedSha.has(id) ? [[at, session.warnedSha.get(id)!] as const] : []))),
    anyway: [],
    lastSignature: null,
    lastChoices: null,
    leftOut: [],
  }
  sessions.set(context.drive.id, next)
  const preview = await replan(context, { planId: next.planId, choices, zipFolders: [], anyway: [] })
  if ('refused' in preview) {
    sessions.delete(context.drive.id)
    return null
  }
  next.lastSignature = preview.plan.signature
  next.lastChoices = choicesKey(choices, next.zipFolders, next.anyway)
  return publicPlan(preview.plan, next.planId, next, preview.zipped)
}

/** What Undo says when History refuses: one plain sentence, and nothing is changed. */
function undoRefusalText(reason: string | undefined): string {
  switch (reason) {
    case 'freed':
      return 'The files of these games were freed, so they cannot be put back. Open History to see what is left.'
    case 'freeing':
      return 'Freeing space for these games was stopped part way, so they cannot be taken back. Open History.'
    case 'card-removed':
      return 'The card was taken out, so nothing was taken back.'
    case 'read-only':
      return 'The card is read-only, so nothing was taken back.'
    case 'card-file-list':
      return 'The card file list is damaged, so nothing was taken back. Back up the card first.'
    case 'other-card':
      return 'This is not the card the games were added to, so nothing was taken back.'
    default:
      return 'The games could not be taken back, so nothing was changed. Open History to see why.'
  }
}

/**
 * Takes back the last copy of this card, the way History does: inside the card's busy flag, recorded in History.
 * Only the newest change on the card can be taken back here; anything done since, or a change already undone, is said.
 */
const undo: ToolAction = async (context) => {
  const last = lastAdded.get(context.drive.id)
  if (!last) return { status: 'refused', reason: 'Nothing was added here to take back.' }
  const changes = await listChanges(context.drive)
  const mine = changes.find((c) => c.id === last.changeId)
  if (!mine) {
    lastAdded.delete(context.drive.id)
    return { status: 'refused', reason: 'That change is no longer in History, so nothing was taken back.' }
  }
  if (mine.state !== 'done') {
    lastAdded.delete(context.drive.id)
    return { status: 'refused', reason: 'These games were already taken back in History.' }
  }
  const newest = changes.reduce((a, b) => (b.created > a.created ? b : a))
  if (newest.id !== mine.id) {
    lastAdded.delete(context.drive.id)
    return { status: 'refused', reason: 'Something else was changed on this card since. Take that back first, or undo in History.' }
  }
  // The busy flag: throws ToolBusyError while something else writes to the card, and the tool reports it as busy.
  const outcome = await context.change(() => undoAndRecord(context.drive, context.vault, last.changeId, (p) => context.progress(p.done, p.total)))
  if (outcome.status !== 'done') {
    lastAdded.delete(context.drive.id)
    return {
      status: 'refused',
      reason: outcome.status === 'partial' ? 'Only some of these files could be taken back. Open History to finish.' : undoRefusalText(outcome.reason),
    }
  }
  lastAdded.delete(context.drive.id)
  return { status: 'done', message: `Taken back: the ${last.games} ${last.games === 1 ? 'game' : 'games'} added by the last copy.` }
}

export const tool: MainTool = {
  id: 'game-importer',
  actions: { choose, plan: planAction, copy, testResults, undo }
}
