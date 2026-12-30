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
import { applyStreamedFiles } from '../../core/changes'
import { applyZipsToPlan, makeCheckedZip, percentSaved, zipOffered, type MadeZip } from '../../core/game-save-zip'
import { rm, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { freeBytesOf, isFat } from '../../core/archives'
import { checkComplete } from '../../core/game-complete'
import { consoleInfo, consoleName } from '../../core/consoles'
import {
  crc32Update,
  consolesForExt,
  folderReason,
  MAX_IMPORT_FILES,
  MAX_SHEET_BYTES,
  planImport,
  type ImportPlan,
  type IncomingFile,
} from '../../core/game-import'
import { gamesPartitions } from '../../core/scan'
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

  const picked = await context.askOpen(['*'], { many: true })
  if (picked.length === 0) return { status: 'cancelled' }
  if (picked.length > MAX_IMPORT_FILES) {
    return { status: 'refused', reason: `Pick ${MAX_IMPORT_FILES} files or fewer at a time.` }
  }

  // Reading happens here, with no card change running, so the busy flag isn't held while files are read.
  const picks: PickedFile[] = []
  const files: IncomingFile[] = []
  const warnedSha = new Map<number, string>()
  for (const abs of picked) {
    const name = abs.split(/[\\/]/).pop() ?? abs
    const info = await lstat(abs).catch(() => null)
    if (info === null) {
      files.push({ name, bytes: 0, text: null, link: false, unreadable: true })
      picks.push({ abs, bytes: 0, crc32: 0 })
      continue
    }
    if (info.isSymbolicLink()) {
      files.push({ name, bytes: 0, text: null, link: true })
      picks.push({ abs, bytes: 0, crc32: 0 })
      continue
    }
    if (!info.isFile()) {
      files.push({ name, bytes: 0, text: null, link: false, unreadable: true })
      picks.push({ abs, bytes: 0, crc32: 0 })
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
    files.push({ name, bytes: info.size, text, link: false, unreadable: unreadable || seen !== info.size, complete, safety })
    picks.push({ abs, bytes: info.size, crc32: crc })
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
    anyway: []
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
    await context.record({ action: 'import', title, items, result: 'done', ...(anywayReason ? { reason: anywayReason } : {}) })
    await dropZips(session)
    sessions.delete(drive.id)
    return { status: 'done', copied: copiedRels.size, notCopied: [], savedBytes, message: `${files(copiedRels.size)} copied.${zipNote}${anywayNote}` }
  }
  const reason = failureText(outcome.reason)
  await context.record({ action: 'import', title, items: copiedItems, result: copiedRels.size === 0 ? 'failed' : 'partly', reason: anywayReason ? `${reason} ${anywayReason}` : reason })
  await dropZips(session)
  sessions.delete(drive.id)
  return {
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

export const tool: MainTool = {
  id: 'game-importer',
  actions: { choose, plan: planAction, copy, testResults }
}
