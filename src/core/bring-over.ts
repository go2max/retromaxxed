/**
 * Copies games, saves, BIOS files and artwork in two ways:
 *   - saveToComputer: a games partition on the old card -> a folder on this computer (a read-only walk of the card).
 *   - bringOver: an old card (or a folder made by saveToComputer) -> a new card, after its first start.
 *
 * Rules that every copy follows:
 *   - The card is only read, except on the new card, where files are only ADDED. Nothing is replaced, deleted or renamed.
 *   - A file is written under a temporary name in this app's own folder (.rk3326-studio/bring-tmp or save-tmp),
 *     synced, read back and compared by SHA-256, its modified time is set, and then it is renamed to its real name.
 *   - The rename refuses to replace: the name is checked just before it. Node can't do an atomic no-replace rename
 *     on every system (link-then-unlink isn't available on exFAT), so a file created in the gap between the check and
 *     the rename would be replaced on Windows and macOS. This gap is tiny and is the only known one.
 *   - No symbolic link is followed, in the source or in any folder on the target.
 *   - Only the temporary files this engine makes (exact name pattern, inside its own marker folder) are removed.
 */
import { appendVerified } from './verified-write'
import { isSaveFileName } from './saves'
import type { FillSource } from './fill-source'
import { createHash, randomBytes } from 'node:crypto'
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  statfs,
  unlink,
  type FileHandle
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Stats } from 'node:fs'
import { consoleInfo } from './consoles'
import { realpathOfNearest } from './real-path'
import { identifyChip, identifySystem } from './identify'
import { listGamesIn } from './listing'
import { checkDrive } from './safety'
import { findBootPartition, gamesPartitions, scanBoot } from './scan'
import { gamesCardVerdict, gamesPartitionOf, type CardShape } from './games-card'
import type { CopyOutcome, CopyPlan } from './move-types'
import type { Drive, Partition } from './types'

// ---- Public types ----

/** Where the games are for the new card to be ready. Explained in isReadyForGames. */
export type ReadyState = 'ready' | 'not-started-yet' | 'not-a-new-system' | 'is-old-card'

export interface CopyProgress {
  files: number
  totalFiles: number
  bytes: number
  totalBytes: number
}

export interface CopyOptions {
  signal?: AbortSignal
  /** Throttled to about five reports a second, plus one at the start and one at the end. */
  onProgress?: (progress: CopyProgress) => void
}

/**
 * For the games card (a card with one games partition and no start-up part). The old card and the card this flow
 * wrote are passed so the card is checked again, here, just before anything is copied.
 */
export interface GamesBring {
  old: CardShape
  written: CardShape | null
}

export interface BringOptions extends CopyOptions {
  /** Set when the target is the games card: the target is checked by gamesCardVerdict, not by the new system card's rules. */
  games?: GamesBring
}

/** The words for a folder with too little room. The check and the copy use the same words. */
export const NO_ROOM_TEXT = 'There is not enough free space in that folder.'

export interface SaveOptions extends CopyOptions {
  /** Also copy the set-aside games (.rk3326-studio/archive). They are left out unless asked for. */
  includeSetAside?: boolean
  /**
   * Narrow the copy to part of the card. savesOnly keeps only save files (and the save folders). consoles keeps only
   * the console folders named (folder names as the card has them). Null: everything. Set by the person, never a path.
   */
  only?: { savesOnly: boolean; consoles: string[] | null }
  /** Every other drive the computer reports. A folder on any of them is refused. */
  otherDrives?: Drive[]
}

export type BringSource = { kind: 'folder'; folder: string } | { kind: 'drive'; drive: Drive }

export interface SavePlan extends CopyPlan {
  setAside: { games: number; files: number }
  /** Why nothing will be copied, in plain words. Null when the copy can go ahead. */
  refusal: string | null
  /** Plain sentences about files left out, such as names this computer can't hold. */
  notes: string[]
}

export interface BringPlan extends CopyPlan {
  refusal: string | null
  /** Files and folders left out on purpose, with the reason. */
  leftOut: string[]
  /** Plain sentences the person should read, such as the old system's settings backup being left out. */
  problems: string[]
}

type CopyFailure = Extract<CopyOutcome, { status: 'failed' }>['reason']

// ---- Constants ----

export const STUDIO = '.rk3326-studio'
const ARCHIVE = 'archive'
const HISTORY = 'history'
const BRING_TMP = 'bring-tmp'
const SAVE_TMP = 'save-tmp'
const TMP_NAME = /^rk3326-tmp-[0-9a-f]{16}\.part$/
const CHUNK = 1024 * 1024
const PROGRESS_MS = 200
/** The largest file FAT32 can hold: 4 GB less one byte. */
const FAT_MAX_FILE = 4_294_967_295
const FAT_MAGIC = 0x4d44
/** The games partition must be at least this big to count as made by the first start (the image ships about 100 MB). */
const MIN_GAMES_BYTES = 1_000_000_000
/** Known console folders that must exist on the games partition before it counts as made. */
const MIN_CONSOLE_FOLDERS = 3
/** The file the old card's list is saved as when the new card already has its own. */
const GAMELIST_OLD = 'gamelist.old-card.xml'
/** Saved and current modified times within this many ms count as the same (FAT and exFAT keep 2-second steps). */
const MTIME_TOLERANCE_MS = 2000
/** Windows device names, with or without an extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const MAX_HISTORY_NAMES = 500
/** Free space kept back on the target, on top of the files' own size. */
const SPACE_MARGIN = 256 * 1024 * 1024
/** Computer metadata, not game data. Skipped everywhere. */
const JUNK = new Set(['system volume information', '.trashes', '.spotlight-v100', '.fseventsd', '.metadata_never_index'])
/** Folders that save data lives in on a PSP or in a save-state folder. Saves are copied first. */
const SAVE_FOLDERS = new Set(['savedata', 'ppsspp_state', 'savestates'])
const SETTINGS_BACKUP = 'arkosbackup.tar.gz'
const MAX_LISTED = 20
const MAX_PROBLEMS = 200

// ---- Errors used inside the engine ----

/** A stop that is already explained in plain terms. */
class Stop extends Error {
  constructor(readonly reason: CopyFailure) {
    super(reason)
  }
}

/** A problem with the source file alone. The file is left out and the copy goes on. */
class SourceFault extends Error {}

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

// ---- Public: planning and copying to a computer folder ----

/** Works out what saveToComputer would copy. Only reads the card. */
export async function planSave(drive: Drive, folder: string, options: SaveOptions = {}): Promise<SavePlan> {
  return (await guardedSave(drive, folder, options)).plan
}

/** Turns an unexpected stop while planning into a refusal, so planning never throws. */
async function guardedSave(drive: Drive, folder: string, options: SaveOptions): Promise<SavePrep> {
  try {
    return await prepareSave(drive, folder, options)
  } catch (error) {
    const stop = await toStop(error, folder)
    const text = stop.reason === 'full' ? NO_ROOM_TEXT : "This folder couldn't be checked safely."
    return {
      plan: { files: 0, bytes: 0, existing: 0, freeBytes: null, tooBig: [], setAside: { games: 0, files: 0 }, refusal: text, notes: [] },
      refusal: { reason: stop.reason, text },
      jobs: []
    }
  }
}

/**
 * Copies every games partition on the card into <folder>/<partition label>/, all files including hidden ones.
 * Never changes the card. Running it again after a stop carries on: a manifest in <folder>/.rk3326-studio
 * says what is already there, and files already there with the same content are skipped.
 */
export async function saveToComputer(drive: Drive, folder: string, options: SaveOptions = {}): Promise<CopyOutcome> {
  const prep = await guardedSave(drive, folder, options)
  if (prep.refusal) return { status: 'failed', reason: prep.refusal.reason, copied: 0 }
  const ctx = newCtx(prep.jobs, [STUDIO, SAVE_TMP], options)
  let copied = 0
  let skipped = 0
  let bytes = 0
  const problems: string[] = [...prep.plan.notes]
  try {
    await mkdir(folder, { recursive: true })
    await requireRoot(folder)
    await ensureDirs(folder, [STUDIO])
    await ensureDirs(folder, ctx.tmp)
    await cleanStale(folder, ctx.tmp)
    const identity = await cardIdentity(drive)
    report(ctx, true)
    for (const group of groupByLabel(prep.jobs)) {
      const manifestPath = join(folder, STUDIO, `manifest-${group.folderName}.jsonl`)
      const manifest = await readManifest(manifestPath)
      if (!manifest.existed) {
        // The first line says what the old card was, so a later bring can recognise it (see cardIdentity).
        await appendVerified(manifestPath, JSON.stringify({ identity }) + '\n')
      }
      let groupOk = true
      for (const job of group.jobs) {
        throwIfCancelled(ctx)
        const dest = join(folder, ...job.rel.split('/'))
        const listed = manifest.entries.get(job.partRel)
        let replace = false
        if (listed) {
          const info = await lstatOrNull(dest)
          if (info && info.isFile() && info.size === listed.size && Math.abs(info.mtimeMs - listed.mtimeMs) <= MTIME_TOLERANCE_MS) {
            skipped++
            ctx.stats.files++
            ctx.stats.bytes += job.size
            report(ctx)
            continue
          }
          if (info !== null) {
            // This app wrote the file before, but its size or time has changed. Copy it again only if the content
            // is still what was written. Anything else was changed by someone, and is left alone.
            const still = info.isFile() && info.size === listed.size ? (await hashFile(dest, ctx)).sha256 : null
            if (still !== listed.sha256) {
              problems.push(`${job.rel} changed after it was saved, so it was left alone.`)
              groupOk = false
              ctx.stats.files++
              ctx.stats.bytes += job.size
              report(ctx)
              continue
            }
            replace = true
          }
        }
        const result = await runOne(job, ctx, folder, replace)
        if (result.kind === 'problem') {
          problems.push(result.text)
          groupOk = false
        } else {
          ctx.stats.files++
          if (result.kind === 'copied') {
            copied++
            bytes += job.size
          } else {
            skipped++
          }
          ctx.stats.bytes += job.size
          if (!listed || result.kind === 'copied') {
            await appendVerified(
              manifestPath,
              JSON.stringify({ path: job.partRel, size: job.size, sha256: result.sha256, mtimeMs: job.mtimeMs }) + '\n'
            )
          }
          report(ctx)
        }
      }
      if (groupOk) await appendVerified(manifestPath, JSON.stringify({ done: true }) + '\n')
    }
  } catch (error) {
    const stop = await toStop(error, folder)
    report(ctx, true)
    return { status: 'failed', reason: stop.reason, copied }
  }
  report(ctx, true)
  return { status: 'done', copied, skipped, bytes, problems: capped(problems) }
}

// ---- Public: planning and bringing to a new card ----

/**
 * Works out what bringOver would add to the new card. Reads both cards, changes nothing.
 * `files` counts every file that would be considered; `existing` counts those already on the new card.
 * Only files not already there are added, and `bytes` is the size of all of them.
 */
export async function planBring(source: BringSource, target: Drive, games?: GamesBring): Promise<BringPlan> {
  return (await guardedBring(source, target, games)).plan
}

/** Turns an unexpected stop while planning into a refusal, so planning never throws. */
async function guardedBring(source: BringSource, target: Drive, games?: GamesBring): Promise<BringPrep> {
  try {
    return await prepareBring(source, target, games)
  } catch (error) {
    const stop = await toStop(error, '')
    const text = "The cards couldn't be checked safely. Nothing was copied."
    return {
      plan: { files: 0, bytes: 0, existing: 0, freeBytes: null, tooBig: [], refusal: text, leftOut: [], problems: [] },
      refusal: { reason: stop.reason, text },
      jobs: []
    }
  }
}

/**
 * Adds the old card's (or saved folder's) games, saves, BIOS files and artwork to the new card.
 * Saves first, then BIOS, then everything else. Never replaces, deletes or renames anything on the new card.
 * A stop leaves no partial file under a real name, and running it again carries on.
 */
export async function bringOver(source: BringSource, target: Drive, options: BringOptions = {}): Promise<CopyOutcome> {
  const prep = await guardedBring(source, target, options.games)
  if (prep.refusal) return { status: 'failed', reason: prep.refusal.reason, copied: 0 }
  return copyJobs(prep.jobs, [...prep.plan.problems], options)
}

/** One copied file, as the copy reports it once it is whole and placed. */
export interface PlacedRecord {
  rel: string
  size: number
  sha256: string
}

export interface JobOptions extends CopyOptions {
  /** Called after each batch with the files it placed (whole, read back and renamed). Used for resume records. */
  onPlaced?: (records: PlacedRecord[]) => Promise<void> | void
}

/**
 * The copy loop shared by bringOver and the fill-from-folder flow (src/core/fill-card.ts). Takes jobs that were
 * already checked by the caller. Same rules as bringOver: temporary name, sync, read back, rename; an existing file
 * is compared and never replaced; a stop leaves no partial file under a real name.
 */
export async function copyJobs(jobs: Job[], problemsIn: string[], options: JobOptions = {}): Promise<CopyOutcome> {
  const ctx = newCtx(jobs, [STUDIO, BRING_TMP], options)
  const runId = newRunId()
  const records = new Map<string, boolean>()
  const roots = [...new Set(jobs.map((j) => j.root))]
  let copied = 0
  let skipped = 0
  let bytes = 0
  const problems: string[] = [...problemsIn]
  try {
    for (const root of roots) {
      await requireRoot(root)
      await ensureDirs(root, ctx.tmp)
      await cleanStale(root, ctx.tmp)
    }
    report(ctx, true)
    for (const batch of copyBatches(jobs)) {
      throwIfCancelled(ctx)
      for (const root of new Set(batch.map((j) => j.root))) await requireRoot(root)
      const { done: outcomes, error } = await runBatch(batch, ctx)
      const copies: { job: Job; sha256: string }[] = []
      for (const { job, placed } of outcomes) {
        if (placed.kind === 'problem') {
          problems.push(placed.text)
        } else {
          ctx.stats.files++
          ctx.stats.bytes += job.size
          if (placed.kind === 'copied') {
            copied++
            bytes += job.size
            copies.push({ job, sha256: placed.sha256 })
          } else {
            skipped++
          }
        }
      }
      // The history lines go down once per batch, after the files in it are whole and placed.
      if (copies.length) await recordAdded(copies, runId, records)
      if (copies.length && options.onPlaced) {
        await options.onPlaced(copies.map(({ job, sha256 }) => ({ rel: job.rel, size: job.size, sha256 })))
      }
      if (error) throw error
      report(ctx)
    }
  } catch (error) {
    const stop = await toStop(error, roots[0] ?? '')
    report(ctx, true)
    return { status: 'failed', reason: stop.reason, copied }
  }
  report(ctx, true)
  return { status: 'done', copied, skipped, bytes, problems: capped(problems) }
}

// ---- Public: readiness of the new card ----

/**
 * Says whether a card is ready to receive games. The first start (scripts/expandtoexfat.sh.rk3326, and the
 * dArkOS variants that ship the same script) leaves these marks. The sizes differ between dArkOSRE and dArkOSen,
 * so no size is compared with the card's size:
 *
 *   1. The start-up (BOOT) partition holds none of /boot/firstboot.sh, /boot/expandtoexfat.sh or /boot/doneit*.
 *      The script removes firstboot.sh and itself when it succeeds and when it fails, and creates doneit before its
 *      reboot and removes it at the end. Any of them means the first start hasn't finished (not-started-yet).
 *   2. The games partition is labelled EASYROMS, is exFAT, is mounted, and is over 1 GB. The script formats it
 *      exFAT with that label; the image ships a small one of about 100 MB.
 *   3. At least three known console folders exist on it. The script extracts the console folder structure.
 *
 * Checks that come first: a card that fails checkDrive, has no start-up partition, has a non-RK3326 chip in its
 * hardware files, or is an EmuELEC-type card is 'not-a-new-system'.
 *
 * 'is-old-card': the card is the old card. `old` is either the old card itself (its drive) or its identity from a
 * saved copy (cardIdentity). The card matches when it is the same card (same id or mounted folder), or when its
 * identity matches (same size, partition labels, formats and sizes, and hardware SHA-256), or when it holds a
 * change record from the old card (.rk3326-studio/history).
 *
 * Anything that can't be read or decided is 'not-started-yet', so an unprepared card never gets files.
 */
export async function isReadyForGames(drive: Drive, old?: Drive | CardIdentity): Promise<ReadyState> {
  try {
    return await decideReady(drive, old)
  } catch {
    return 'not-started-yet'
  }
}

async function decideReady(drive: Drive, old?: Drive | CardIdentity): Promise<ReadyState> {
  if (!checkDrive(drive).ok) return 'not-a-new-system'
  if (old && isDrive(old) && sameCard(drive, old)) return 'is-old-card'

  const boot = await findBootPartition(drive)
  if (!boot?.mountPath) return 'not-a-new-system'
  const { dtbs, hasBootIni } = await scanBoot(boot.mountPath)
  if (identifyChip(dtbs).chip === 'other') return 'not-a-new-system'
  if (identifySystem(drive.partitions, hasBootIni).family === 'emuelec-family') return 'not-a-new-system'

  if (old) {
    const oldIdentity = isDrive(old) ? await cardIdentity(old) : old
    const mine = await cardIdentity(drive)
    if (sameIdentity(mine, oldIdentity) || sharesHistory(mine, oldIdentity)) return 'is-old-card'
  }

  const bootNames = (await readdir(boot.mountPath)).map((n) => n.toLowerCase())
  if (bootNames.some((n) => n.startsWith('doneit') || n === 'firstboot.sh' || n === 'expandtoexfat.sh')) {
    return 'not-started-yet'
  }

  const games = gamesPartitions(drive)
  if (games.length !== 1) return 'not-started-yet'
  const partition = games[0]!
  if (!partition.mountPath || (partition.label ?? '') !== 'EASYROMS') return 'not-started-yet'
  if ((partition.filesystem ?? '').toLowerCase() !== 'exfat') return 'not-started-yet'
  if (!partition.size || partition.size <= MIN_GAMES_BYTES) return 'not-started-yet'

  const names = await readdir(partition.mountPath, { withFileTypes: true })
  const consoles = names.filter((e) => e.isDirectory() && consoleInfo(e.name) !== undefined).length
  return consoles >= MIN_CONSOLE_FOLDERS ? 'ready' : 'not-started-yet'
}

/** What a card looks like, without any computer path. Written into a saved copy so the copy can recognise the old card. */
export interface CardIdentity {
  size: number | null
  partitions: { label: string | null; filesystem: string | null; size: number | null }[]
  /** SHA-256 of the hardware files the card starts with (the ones boot.ini names, when it names any). */
  hardware: string[]
  /** File names (not paths) of the change records in .rk3326-studio/history on the games partitions. */
  historyNames: string[]
}

export async function cardIdentity(drive: Drive): Promise<CardIdentity> {
  let hardware: string[] = []
  const boot = await findBootPartition(drive)
  if (boot?.mountPath) {
    try {
      const { dtbs } = await scanBoot(boot.mountPath)
      const active = dtbs.filter((d) => d.active)
      const inUse = active.length > 0 ? active : dtbs
      hardware = inUse.map((d) => d.sha256).filter((h) => h !== '').sort()
    } catch {
      hardware = []
    }
  }
  const historyNames: string[] = []
  for (const part of gamesPartitions(drive)) {
    if (!part.mountPath) continue
    historyNames.push(...(await readdir(join(part.mountPath, STUDIO, HISTORY)).catch(() => [] as string[])))
  }
  return {
    size: drive.size,
    partitions: drive.partitions
      .map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size }))
      .sort((a, b) => ((a.label ?? '') < (b.label ?? '') ? -1 : (a.label ?? '') > (b.label ?? '') ? 1 : 0)),
    hardware,
    historyNames: [...new Set(historyNames)].sort().slice(0, MAX_HISTORY_NAMES)
  }
}

/** Same size, partition layout and hardware files. Two cards that differ in any of these are different cards. */
function sameIdentity(a: CardIdentity, b: CardIdentity): boolean {
  const key = (i: CardIdentity) => JSON.stringify([i.size, i.partitions, i.hardware])
  return key(a) === key(b)
}

function sharesHistory(mine: CardIdentity, old: CardIdentity): boolean {
  if (old.historyNames.length === 0) return false
  const theirs = new Set(old.historyNames)
  return mine.historyNames.some((n) => theirs.has(n))
}

function isDrive(value: Drive | CardIdentity): value is Drive {
  return 'partitions' in value && 'bus' in value
}

/** Why a name can't be stored on Windows (and so on exFAT), or null. Such files are left out and reported. */
export function reservedNameProblem(name: string): string | null {
  if (WINDOWS_RESERVED.test(name)) return 'a name Windows reserves'
  if (/[. ]$/.test(name)) return 'a name ending in a dot or a space'
  return null
}

// ---- Public: name rules (exported for tests and for the screens that show them) ----

export type NameRules = 'exfat' | 'win' | 'posix'

/** Why a single file or folder name can't be stored under these rules, in plain words. Null when it can. */
export function nameProblem(name: string, rules: NameRules): string | null {
  if (name === '' || name === '.' || name === '..') return 'an empty or special name'
  if (rules === 'posix') {
    if (/[\/\u0000]/.test(name)) return 'a character folder names cannot hold'
  } else {
    if (/["*\/:<>?\\|\u0000-\u001f]/.test(name)) return 'a character this format does not allow'
    if (/[. ]$/.test(name)) return 'a name ending in a dot or a space'
  }
  if (name.length > 255) return 'a name longer than 255 characters'
  return null
}

/** Pairs of names that differ only in capital letters. Such names clash on exFAT, FAT32, NTFS and most Macs. */
export function findCaseClashes(paths: string[]): string[] {
  const seen = new Map<string, string>()
  const clashes: string[] = []
  for (const path of paths) {
    const key = path.toLowerCase()
    const first = seen.get(key)
    if (first === undefined) seen.set(key, path)
    else if (first !== path) clashes.push(`${first} and ${path}`)
  }
  return clashes
}

// ---- Shared planning ----

export interface SourceFile {
  /** Path inside the games partition, with "/". */
  rel: string
  abs: string
  /** The source partition's folder (or the saved partition's folder). A vanished one means the card was pulled. */
  srcRoot: string
  size: number
  mtimeMs: number
  /** Known from a saved folder's manifest. Null when the source is the card itself. */
  sha256: string | null
  /** A card copy (or other FillSource) to read the bytes from instead of `abs`. */
  source?: FillSource
  /** The file's path inside that source. */
  sourceRel?: string
}

export interface Job {
  phase: number
  /** Path inside the destination root, with "/". */
  rel: string
  srcRoot: string
  /** Path inside its games partition, as the save manifest records it. */
  partRel: string
  label: string
  /** Folder name used for this partition inside a saved folder. */
  folderName: string
  root: string
  abs: string
  size: number
  mtimeMs: number
  sha256: string | null
  /** When set, the bytes come from this source at sourceRel, and `abs` is not used. */
  source?: FillSource
  sourceRel?: string
}

interface Refusal {
  reason: CopyFailure
  text: string
}

interface SavePrep {
  plan: SavePlan
  refusal: Refusal | null
  jobs: Job[]
}

interface BringPrep {
  plan: BringPlan
  refusal: Refusal | null
  jobs: Job[]
}

/** Lines are skipped when they are not complete JSON, such as the last line after a stop. */
interface ManifestEntry {
  size: number
  mtimeMs: number
  sha256: string
}

// ---- Save preparation ----

/** The reason a path is left out by the person's choice of saves or consoles, or null to keep it. */
export function narrowedOut(parts: string[], isDir: boolean, only: SaveOptions['only']): string | null {
  if (!only) return null
  if (only.consoles !== null && parts.length === 1) {
    const keep = new Set(only.consoles.map((c) => lower(c)))
    if (!keep.has(lower(parts[0]!))) return 'not chosen'
  }
  if (only.savesOnly && !isDir) {
    const name = parts[parts.length - 1]!
    const inSaveFolder = parts.slice(0, -1).some((p) => SAVE_FOLDERS.has(lower(p)))
    if (!inSaveFolder && !isSaveFileName(name)) return 'not chosen'
  }
  return null
}

async function prepareSave(drive: Drive, folder: string, options: SaveOptions): Promise<SavePrep> {
  const notes: string[] = []
  const empty = (refusal: Refusal | null): SavePrep => ({
    plan: { files: 0, bytes: 0, existing: 0, freeBytes: null, tooBig: [], setAside: { games: 0, files: 0 }, refusal: refusal?.text ?? null, notes },
    refusal,
    jobs: []
  })

  const safety = checkDrive(drive)
  if (!safety.ok) return empty({ reason: 'not-allowed', text: safety.reason })
  if (typeof folder !== 'string' || !isAbsolute(folder)) {
    return empty({ reason: 'not-allowed', text: 'Choose a folder on this computer.' })
  }
  const target = await realpathOrResolve(folder)
  for (const card of [drive, ...(options.otherDrives ?? [])]) {
    for (const part of card.partitions) {
      if (part.mountPath && isInside(target, await realpathOrResolve(part.mountPath))) {
        return empty({ reason: 'not-allowed', text: 'That folder is on a card. Choose a folder on this computer.' })
      }
    }
  }

  const partitions = gamesPartitions(drive).filter((p) => p.mountPath)
  if (partitions.length === 0) return empty({ reason: 'not-allowed', text: 'No games partition was found on this card.' })

  const used = new Set<string>()
  const jobs: Job[] = []
  let setAside = { games: 0, files: 0 }
  for (const part of partitions) {
    const folderName = safeFolderName(part.label ?? 'games', used)
    let walk
    try {
      walk = await walkGames(part.mountPath!, (parts, isDir) => {
        const isArchive =
          isDir && parts.length === 2 && lower(parts[0]!) === STUDIO && lower(parts[1]!) === ARCHIVE
        if (isArchive && !options.includeSetAside) return 'set aside'
        return narrowedOut(parts, isDir, options.only)
      }, notes)
    } catch (error) {
      // A card taken out while it is listed is "removed", not a damaged partition.
      const gone = !(await isDirectory(part.mountPath!))
      return empty({ reason: gone ? 'removed' : 'other', text: gone ? 'The card was taken out.' : "The games partition couldn't be read." })
    }
    if (walk.pruned.some((p) => p.reason === 'set aside')) setAside = await countSetAside(part.mountPath!)
    for (const file of walk.files) {
      const problem = file.rel
        .split('/')
        .map((p) => reservedNameProblem(p) ?? nameProblem(p, platformRules()))
        .find((p) => p !== null)
      if (problem) {
        notes.push(`${file.rel} has a name this computer can't hold (${problem}), so it was left out.`)
        continue
      }
      jobs.push(toJob(file, label(part), folderName, folder, `${folderName}/${file.rel}`))
    }
  }

  const clashes = findCaseClashes(jobs.map((j) => j.rel))
  if (clashes.length > 0) {
    return empty({ reason: 'not-allowed', text: `Some names differ only by capital letters: ${clashes.slice(0, MAX_LISTED).join('; ')}.` })
  }

  const existing = await countExisting(folder, jobs)
  const needed = jobs.reduce((sum, j) => sum + j.size, 0) - (await sizeAlreadyThere(folder, jobs))
  const space = await spaceAt(await nearestExisting(folder))
  const tooBig = space && space.type === FAT_MAGIC ? jobs.filter((j) => j.size > FAT_MAX_FILE).map((j) => j.rel) : []
  const plan: SavePlan = {
    files: jobs.length,
    bytes: jobs.reduce((sum, j) => sum + j.size, 0),
    existing,
    freeBytes: space?.free ?? null,
    tooBig,
    setAside,
    refusal: null,
    notes
  }
  if (!space) return { plan: { ...plan, refusal: "Free space in that folder couldn't be checked." }, refusal: { reason: 'other', text: "Free space in that folder couldn't be checked." }, jobs }
  if (tooBig.length > 0) {
    const text = `${tooBig.length} file(s) are bigger than 4 GB, which a FAT32 folder can't hold.`
    return { plan: { ...plan, refusal: text }, refusal: { reason: 'not-allowed', text }, jobs }
  }
  if (space.free < needed + SPACE_MARGIN) {
    const text = NO_ROOM_TEXT
    return { plan: { ...plan, refusal: text }, refusal: { reason: 'full', text }, jobs }
  }
  return { plan, refusal: null, jobs }
}

// ---- Bring preparation ----

async function prepareBring(source: BringSource, target: Drive, games?: GamesBring): Promise<BringPrep> {
  const leftOut: string[] = []
  const problems: string[] = []
  const blank = (refusal: Refusal | null, jobs: Job[] = []): BringPrep => ({
    plan: {
      files: 0,
      bytes: 0,
      existing: 0,
      freeBytes: null,
      tooBig: [],
      refusal: refusal?.text ?? null,
      leftOut,
      problems
    },
    refusal,
    jobs
  })

  const oldDrive = source.kind === 'drive' ? source.drive : undefined
  if (oldDrive) {
    const check = checkDrive(oldDrive)
    if (!check.ok) return blank({ reason: 'not-allowed', text: `The old card: ${check.reason}` })
    if (sameCard(oldDrive, target)) return blank({ reason: 'not-allowed', text: 'The old card and the new card must be different cards.' })
  }
  const targetCheck = checkDrive(target)
  if (!targetCheck.ok) return blank({ reason: 'not-allowed', text: `The new card: ${targetCheck.reason}` })

  let targets: Partition[]
  if (games) {
    // The games card: its own rules, checked again here. Its one partition is the copy's target.
    const verdict = await gamesCardVerdict(target, games.old, games.written)
    if (!verdict.ok) return blank({ reason: 'not-allowed', text: verdict.text })
    const part = gamesPartitionOf(target)
    if (!part) return blank({ reason: 'not-allowed', text: 'The games card must have one partition that can be opened.' })
    targets = [part]
  } else {
    // The old card is recognised from the drive itself, or from the identity a saved copy recorded.
    const oldId = oldDrive ?? (source.kind === 'folder' ? await folderIdentity(source.folder) : undefined)
    const ready = await isReadyForGames(target, oldId)
    if (ready !== 'ready') return blank({ reason: 'not-allowed', text: readyText(ready) })
    targets = gamesPartitions(target).filter((p) => p.mountPath)
    if (targets.length === 0) return blank({ reason: 'not-allowed', text: readyText('not-started-yet') })
  }

  if (source.kind === 'folder') {
    const folder = await realpathOrResolve(source.folder)
    for (const part of targets) {
      if (isInside(folder, await realpathOrResolve(part.mountPath!))) {
        return blank({ reason: 'not-allowed', text: 'The saved folder is on the new card. Choose a folder on this computer.' })
      }
    }
  }

  let groups: { label: string; files: SourceFile[] }[]
  try {
    groups = source.kind === 'drive'
      ? await readDriveSource(source.drive, problems, leftOut)
      : await readFolderSource(source.folder, problems)
  } catch (error) {
    if (error instanceof Stop) return blank({ reason: error.reason, text: 'That folder has no copy made by RK3326 Studio.' })
    const reason: CopyFailure = code(error) === 'ENOENT' ? 'removed' : 'other'
    return blank({ reason, text: "The old card's games couldn't be read." })
  }
  if (groups.length === 0) return blank({ reason: 'not-allowed', text: 'There are no games or saves to bring over.' })

  const mapping = mapPartitions(groups.map((g) => g.label), targets)
  if (typeof mapping === 'string') return blank({ reason: 'not-allowed', text: mapping })

  const jobs: Job[] = []
  try {
    for (const group of groups) {
      const dest = mapping.get(group.label)!
      for (const file of group.files) {
        const job = toJob(file, group.label, group.label, dest.mountPath!, file.rel)
        job.phase = phaseOf(file.rel)
        jobs.push(job)
      }
    }
    await adjustGameLists(jobs, problems)
  } catch {
    return blank({ reason: 'other', text: "The new card's folders couldn't be checked safely." })
  }

  // Names Windows reserves, and names ending in a dot or space, are left out and reported; the rest carries on.
  const usable = jobs.filter((j) => {
    const reserved = j.rel.split('/').map(reservedNameProblem).find((p) => p !== null)
    if (reserved) {
      problems.push(`${j.rel} has a name Windows can't hold (${reserved}), so it was left out.`)
      return false
    }
    return true
  })
  jobs.splice(0, jobs.length, ...usable)

  const nameIssue = jobs
    .map((j) => ({ j, problem: j.rel.split('/').map((p) => nameProblem(p, 'exfat')).find((p) => p !== null) }))
    .find((x) => x.problem)
  if (nameIssue) {
    return blank({ reason: 'not-allowed', text: `${nameIssue.j.rel} has a name the new card's format can't hold (${nameIssue.problem}).` })
  }
  // Clashes are checked per new partition: two partitions are two folders, so their names never meet.
  for (const part of targets) {
    const clashes = findCaseClashes(jobs.filter((j) => j.root === part.mountPath).map((j) => j.rel))
    if (clashes.length > 0) {
      return blank({ reason: 'not-allowed', text: `Some names differ only by capital letters: ${clashes.slice(0, MAX_LISTED).join('; ')}.` })
    }
  }
  jobs.sort((a, b) => a.phase - b.phase || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))

  let existing = 0
  let needed = 0
  const freeByRoot = new Map<string, number>()
  let tooBig: string[] = []
  for (const job of jobs) {
    const found = await entryAt(job.root, job.rel).catch(() => 'unsafe' as const)
    if (found === 'unsafe') return blank({ reason: 'other', text: "The new card's folders couldn't be checked safely." })
    if (found) existing++
    else needed += job.size
  }
  for (const part of targets) {
    if (!part.mountPath) continue
    const space = await spaceAt(part.mountPath)
    if (!space) return blank({ reason: 'other', text: "Free space on the new card couldn't be measured." })
    freeByRoot.set(part.mountPath, space.free)
    if (!KNOWN_BIG_OK.has((part.filesystem ?? '').toLowerCase())) {
      tooBig = [...tooBig, ...jobs.filter((j) => j.root === part.mountPath && j.size > FAT_MAX_FILE).map((j) => j.rel)]
    }
  }
  const roomNeeded = new Map<string, number>()
  for (const job of jobs) {
    if (!(await entryAt(job.root, job.rel).catch(() => null))) {
      roomNeeded.set(job.root, (roomNeeded.get(job.root) ?? 0) + job.size)
    }
  }
  const short = [...roomNeeded].find(([root, n]) => (freeByRoot.get(root) ?? 0) < n + SPACE_MARGIN)
  const freeBytes = freeByRoot.size > 0 ? Math.min(...freeByRoot.values()) : null
  const plan: BringPlan = {
    files: jobs.length,
    bytes: jobs.reduce((sum, j) => sum + j.size, 0),
    existing,
    freeBytes,
    tooBig,
    refusal: null,
    leftOut,
    problems
  }
  if (tooBig.length > 0) {
    const text = `${tooBig.length} file(s) are bigger than 4 GB, which the new card's format can't hold.`
    return { plan: { ...plan, refusal: text }, refusal: { reason: 'not-allowed', text }, jobs }
  }
  if (short) {
    const text = `The new card needs about ${formatBytes(needed)} more free space than it has.`
    return { plan: { ...plan, refusal: text }, refusal: { reason: 'full', text }, jobs }
  }
  return { plan, refusal: null, jobs }
}

/** Filesystems whose maximum file size is far bigger than any game, so the 4 GB check doesn't apply. */
const KNOWN_BIG_OK = new Set(['exfat', 'ntfs', 'apfs', 'hfs+', 'ext2', 'ext3', 'ext4', 'btrfs', 'xfs'])

function readyText(state: ReadyState): string {
  switch (state) {
    case 'ready':
      return ''
    case 'not-started-yet':
      return "The new card isn't ready yet. Start the handheld with it once, so it can set up the games partition, then try again. Nothing was copied."
    case 'not-a-new-system':
      return "This card doesn't look like a new handheld system. Nothing was copied."
    case 'is-old-card':
      return 'This is the old card. Choose the new card. Nothing was copied.'
  }
}

/** Which of the old card's games partitions goes to which of the new card's. */
function mapPartitions(labels: string[], targets: Partition[]): Map<string, Partition> | string {
  const map = new Map<string, Partition>()
  if (labels.length === 1 && targets.length === 1) {
    map.set(labels[0]!, targets[0]!)
    return map
  }
  for (const label of labels) {
    const match = targets.find((p) => lower(p.label ?? '') === lower(label))
    if (!match) return `The old card's ${label} games partition has no matching partition on the new card.`
    map.set(label, match)
  }
  return map
}

/** Reads the old card's games partitions. Exclusions are explained in bringPrune. */
async function readDriveSource(
  drive: Drive,
  problems: string[],
  leftOut: string[]
): Promise<{ label: string; files: SourceFile[] }[]> {
  const groups: { label: string; files: SourceFile[] }[] = []
  for (const part of gamesPartitions(drive)) {
    if (!part.mountPath) continue
    const notes: string[] = []
    const walk = await walkGames(part.mountPath, bringPrune, notes)
    problems.push(...notes)
    const name = label(part)
    for (const pruned of walk.pruned) {
      if (pruned.rel === `${STUDIO}`) {
        leftOut.push(`${name}/${pruned.rel} was left out: it belongs to the old card's own studio history and set-aside games.`)
      } else if (pruned.rel.endsWith(SETTINGS_BACKUP)) {
        problems.push(`${name}/${pruned.rel} was left out: it is ArkOS's own settings backup, made for the old system, and it can hold Wi-Fi passwords.`)
      } else {
        leftOut.push(`${name}/${pruned.rel} was left out: ${pruned.reason}.`)
      }
    }
    groups.push({ label: name, files: walk.files })
  }
  return groups
}

/**
 * gamelist.xml holds the artwork links, names, favourites, play counts and the emulator chosen per game, so losing
 * it hurts. Rules:
 *   - the new card has none at that path: it is copied like any file;
 *   - same content: nothing to do;
 *   - different content: the new card's file is kept untouched, the old card's list is saved beside it as
 *     gamelist.old-card.xml (when that name is free or already holds the old list), and a plain sentence says so.
 * A run that repeats the same steps ends in the same state with the same sentence.
 */
async function adjustGameLists(jobs: Job[], problems: string[]): Promise<void> {
  const replaced = new Map<Job, Job | null>()
  for (const job of jobs) {
    const name = job.rel.slice(job.rel.lastIndexOf('/') + 1)
    if (name.toLowerCase() !== 'gamelist.xml') continue
    const theirs = await entryAt(job.root, job.rel)
    if (!theirs) continue
    const where = job.rel
    if (!theirs.isFile()) {
      problems.push(`${where} on the new card is not a file, so the old card's game list was not brought.`)
      replaced.set(job, null)
      continue
    }
    if (theirs.size === job.size && (await hashPath(join(job.root, ...where.split('/')))) === (await hashPath(job.abs))) {
      replaced.set(job, null)
      continue
    }
    const altRel = `${where.slice(0, -name.length)}${GAMELIST_OLD}`
    const alt = await entryAt(job.root, altRel)
    if (alt === null) {
      problems.push(`${where} on the new card differs from the old card's. The new card's file was kept as it is, and the old card's list was saved beside it as ${GAMELIST_OLD}.`)
      replaced.set(job, { ...job, rel: altRel, phase: 2 })
    } else if (alt.isFile() && alt.size === job.size && (await hashPath(join(job.root, ...altRel.split('/')))) === (await hashPath(job.abs))) {
      problems.push(`${where} on the new card differs from the old card's. The new card's file was kept as it is, and the old card's list is already saved beside it as ${GAMELIST_OLD}.`)
      replaced.set(job, null)
    } else {
      problems.push(`${where} on the new card differs from the old card's. The new card's file was kept as it is, and ${GAMELIST_OLD} already holds other content, so the old card's list was not saved.`)
      replaced.set(job, null)
    }
  }
  if (replaced.size === 0) return
  const adjusted = jobs.flatMap((j) => (replaced.has(j) ? (replaced.get(j) ? [replaced.get(j)!] : []) : [j]))
  jobs.splice(0, jobs.length, ...adjusted)
}

/** SHA-256 of a whole small file. Used only for game lists, which are small. */
async function hashPath(abs: string): Promise<string> {
  return createHash('sha256').update(await readFile(abs)).digest('hex')
}

/** Each pruned path is recorded with the reason it was left out. Anything listed here is never copied. */
function bringPrune(parts: string[], isDir: boolean): string | null {
  const low = parts.map(lower)
  // The studio folder is the old card's own history and set-aside games. Copying it would let Undo on the new card
  // move files according to the old card's records. Evidence: changes.ts keeps history per card.
  if (low.includes(lower(STUDIO))) return 'the studio folder belongs to the old card and holds its own history'
  // themes: scripts/expandtoexfat.sh.rk3326 installs the new system's own themes on first start, so the old ones
  // were made for the old menus (cautious). tools: not in any script read for this work, so a cautious choice.
  if (isDir && low.length === 1 && (low[0] === 'themes' || low[0] === 'tools')) {
    return `the ${parts[0]} folder was made for the old system (a cautious choice: the new system sets up its own)`
  }
  // PortMaster installs itself into ports/PortMaster and keeps paths from the old system (cautious).
  if (isDir && low.length === 2 && low[0] === 'ports' && low[1] === 'portmaster') {
    return "PortMaster's own folder was installed for the old system (a cautious choice: PortMaster is set up again on the new one)"
  }
  if (!isDir && low.length === 2 && low[0] === 'backup' && low[1] === SETTINGS_BACKUP) {
    return 'ArkOS settings backup'
  }
  return null
}

/** Reads a folder made by saveToComputer. Only files its manifest lists, and whose size still matches, are brought. */
async function readFolderSource(
  folder: string,
  problems: string[]
): Promise<{ label: string; files: SourceFile[] }[]> {
  if (!isAbsolute(folder)) throw new Stop('not-allowed')
  const dir = join(folder, STUDIO)
  const names = await readdir(dir).catch(() => [] as string[])
  const groups: { label: string; files: SourceFile[] }[] = []
  for (const name of names.filter((n) => /^manifest-.+\.jsonl$/.test(n)).sort()) {
    const label = name.slice('manifest-'.length, -'.jsonl'.length)
    const manifest = await readManifest(join(dir, name))
    if (!manifest.done) {
      problems.push(`The saved copy of ${label} isn't finished, so only the files it has are brought.`)
    }
    const files: SourceFile[] = []
    for (const [rel, entry] of [...manifest.entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const abs = join(folder, label, ...rel.split('/'))
      const info = await lstatOrNull(abs)
      if (!info || !info.isFile() || info.size !== entry.size) {
        problems.push(`${label}/${rel} is missing or has changed in the saved copy, so it was left out.`)
        continue
      }
      files.push({ rel, abs, srcRoot: join(folder, label), size: entry.size, mtimeMs: entry.mtimeMs, sha256: entry.sha256 })
    }
    groups.push({ label, files })
  }
  if (groups.length === 0) throw new Stop('not-allowed')
  return groups
}

// ---- Walking a games partition (read only) ----

interface Walk {
  files: SourceFile[]
  pruned: { rel: string; reason: string }[]
}

/**
 * Lists every regular file under a partition root. Symbolic links are never followed; they are noted.
 * `prune` returns a reason to leave a file or folder (and everything under it) out; those come back in `pruned`.
 * Throws if the root itself can't be read. A folder below the root that can't be read is noted.
 */
async function walkGames(root: string, prune: (parts: string[], isDir: boolean) => string | null, notes: string[]): Promise<Walk> {
  const files: SourceFile[] = []
  const pruned: { rel: string; reason: string }[] = []
  const stack: string[][] = [[]]
  while (stack.length > 0) {
    const parts = stack.pop()!
    let entries
    try {
      entries = await readdir(join(root, ...parts), { withFileTypes: true })
    } catch (error) {
      if (parts.length === 0) throw error
      // When the whole card has gone, every folder fails: that is the card being taken out, not a folder to note.
      if (!(await isDirectory(root))) throw error
      notes.push(`${parts.join('/')} couldn't be read, so its files were not copied.`)
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const child = [...parts, entry.name]
      const rel = child.join('/')
      if (JUNK.has(lower(entry.name)) || entry.name.startsWith('._')) continue
      const reason = prune(child, entry.isDirectory())
      if (reason) {
        pruned.push({ rel, reason })
        continue
      }
      if (entry.isSymbolicLink()) {
        notes.push(`${rel} is a link, so it was not followed.`)
        continue
      }
      if (entry.isDirectory()) {
        stack.push(child)
        continue
      }
      if (!entry.isFile()) continue
      const abs = join(root, ...child)
      const info = await lstatOrNull(abs)
      if (!info) {
        // Listed a moment ago, gone now. If the whole card has gone, that is the card being taken out.
        if (!(await isDirectory(root))) throw new Stop('removed')
        notes.push(`${rel} couldn't be read, so it was left out.`)
        continue
      }
      if (!info.isFile()) continue
      files.push({ rel, abs, srcRoot: root, size: info.size, mtimeMs: info.mtimeMs, sha256: null })
    }
  }
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  return { files, pruned }
}

/** Counts the set-aside games and files in a partition's archive folder. Read only. */
async function countSetAside(root: string): Promise<{ games: number; files: number }> {
  const dir = join(root, STUDIO, ARCHIVE)
  const info = await lstatOrNull(dir)
  if (!info || !info.isDirectory()) return { games: 0, files: 0 }
  let games = 0
  let files = 0
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue
    const sub = join(dir, entry.name)
    games += (await listGamesIn(sub, { titles: false }).catch(() => ({ games: [] }))).games.length
    files += (await walkGames(sub, () => null, []).catch(() => ({ files: [] as SourceFile[] }))).files.length
  }
  return { games, files }
}

// ---- Copy engine ----

interface Ctx {
  signal?: AbortSignal
  onProgress?: (progress: CopyProgress) => void
  totalFiles: number
  totalBytes: number
  /** Counters shared by every worker of the run. */
  stats: { files: number; bytes: number; lastReport: number }
  /** Folders already known to be real folders this run, so each path part is checked once, not per file. */
  madeDirs: Set<string>
  /** The marker folder for temporary files, relative to each root. */
  tmp: string[]
  /** One read buffer per worker, so small files running at the same time never share one. */
  buf: Buffer
}

type Placed = { kind: 'copied' | 'same'; sha256: string } | { kind: 'problem'; text: string }

/** Files this size or smaller are copied several at a time. Bigger ones go one at a time, as before. */
const SMALL_FILE_BYTES = 1024 * 1024
/** How many small files are copied at the same time. Each has its own read buffer. */
const PARALLEL_COPIES = 8

/** Splits the jobs, in their order, into batches: runs of small files of up to PARALLEL_COPIES, and single big files. */
export function copyBatches(jobs: Job[]): Job[][] {
  const out: Job[][] = []
  let current: Job[] = []
  for (const job of jobs) {
    // A batch never spans two phases (saves, then BIOS, then the rest): every save is whole before BIOS starts.
    if (current.length && current[0]!.phase !== job.phase) {
      out.push(current)
      current = []
    }
    if (job.size > SMALL_FILE_BYTES) {
      if (current.length) out.push(current)
      current = []
      out.push([job])
      continue
    }
    current.push(job)
    if (current.length === PARALLEL_COPIES) {
      out.push(current)
      current = []
    }
  }
  if (current.length) out.push(current)
  return out
}

/**
 * Places every file of a batch at the same time. A failure in one stops the others from starting, and the first
 * failure is the one thrown. Each file is still written to a temporary name, read back and compared, and renamed
 * only when it is whole, exactly as before.
 */
async function runBatch(batch: Job[], ctx: Ctx): Promise<{ done: { job: Job; placed: Placed }[]; error: unknown | null }> {
  const stop = new AbortController()
  const onAbort = () => stop.abort()
  ctx.signal?.addEventListener('abort', onAbort)
  let firstError: unknown = null
  let failed = false
  // Results are kept in batch order. A file that finished before a failure elsewhere is still placed, so its
  // history line can be written by the caller before the error is thrown.
  const results: ({ job: Job; placed: Placed } | null)[] = batch.map(() => null)
  try {
    await Promise.all(
      batch.map(async (job, i) => {
        const worker: Ctx = { ...ctx, signal: stop.signal, buf: Buffer.allocUnsafe(CHUNK) }
        try {
          throwIfCancelled(worker)
          results[i] = { job, placed: await runOne(job, worker, job.root) }
        } catch (error) {
          if (!failed) {
            failed = true
            firstError = error
          }
          stop.abort()
        }
      })
    )
    return { done: results.filter((r): r is { job: Job; placed: Placed } => r !== null), error: failed ? firstError : null }
  } finally {
    ctx.signal?.removeEventListener('abort', onAbort)
  }
}

function newCtx(jobs: Job[], tmp: string[], options: CopyOptions): Ctx {
  return {
    signal: options.signal,
    onProgress: options.onProgress,
    totalFiles: jobs.length,
    totalBytes: jobs.reduce((sum, j) => sum + j.size, 0),
    stats: { files: 0, bytes: 0, lastReport: 0 },
    madeDirs: new Set(),
    tmp,
    buf: Buffer.allocUnsafe(CHUNK)
  }
}

function report(ctx: Ctx, force = false): void {
  if (!ctx.onProgress) return
  const now = Date.now()
  if (!force && now - ctx.stats.lastReport < PROGRESS_MS) return
  ctx.stats.lastReport = now
  ctx.onProgress({ files: ctx.stats.files, totalFiles: ctx.totalFiles, bytes: ctx.stats.bytes, totalBytes: ctx.totalBytes })
}

function throwIfCancelled(ctx: Ctx): void {
  if (ctx.signal?.aborted) throw new Stop('cancelled')
}

/** Places one file. Never replaces anything: an existing file is compared, and left alone when it differs. */
/**
 * Places one file. `replace` is only set by saveToComputer, for a file the manifest says this app wrote and whose
 * content is still that; then the new copy replaces it. A file too big for the folder's format is named and skipped.
 */
async function runOne(job: Job, ctx: Ctx, root: string, replace = false): Promise<Placed> {
  try {
    return await placeFile(job, ctx, replace)
  } catch (error) {
    if (error instanceof SourceFault) return { kind: 'problem', text: error.message }
    if (code(error) === 'EFBIG' || code(error) === 'EOVERFLOW') {
      return {
        kind: 'problem',
        text: `${job.rel} is too big for this folder's file system (FAT32 holds files up to 4 GB), so it was not copied.`
      }
    }
    throw await toStop(error, root)
  }
}

async function placeFile(job: Job, ctx: Ctx, replace: boolean): Promise<Placed> {
  throwIfCancelled(ctx)
  await requireRoot(job.root)
  const parts = job.rel.split('/')
  await ensureDirs(job.root, parts.slice(0, -1), ctx.madeDirs)
  const dest = join(job.root, ...parts)
  const found = await lstatOrNull(dest)
  if (found && !replace) return comparePlaced(job, dest, found, ctx)
  if (found && replace && !found.isFile()) {
    return { kind: 'problem', text: `${job.rel} is not a plain file any more, so it was left alone.` }
  }
  return copyNew(job, dest, ctx, replace)
}

async function comparePlaced(job: Job, dest: string, found: Stats, ctx: Ctx): Promise<Placed> {
  if (!found.isFile()) {
    return { kind: 'problem', text: `${job.rel} is already on the card as something other than a file, so it was left alone.` }
  }
  if (found.size !== job.size) {
    return { kind: 'problem', text: `${job.rel} is already there with different content, so it was left alone.` }
  }
  const theirs = await hashFile(dest, ctx)
  const ours = job.sha256 ?? (await hashSource(job, ctx)).sha256
  if (theirs.sha256 !== ours) {
    return { kind: 'problem', text: `${job.rel} is already there with different content, so it was left alone.` }
  }
  return { kind: 'same', sha256: ours }
}

async function copyNew(job: Job, dest: string, ctx: Ctx, replace: boolean): Promise<Placed> {
  await ensureDirs(job.root, ctx.tmp, ctx.madeDirs)
  const tmpAbs = join(job.root, ...ctx.tmp, `rk3326-tmp-${randomBytes(8).toString('hex')}.part`)
  let out: FileHandle | null = null
  let moved = false
  try {
    out = await open(tmpAbs, 'wx')
    const src = await openSource(job)
    let streamed: { sha256: string; size: number }
    try {
      streamed = await pump(src, out, job, ctx)
    } finally {
      await src.close().catch(() => {})
    }
    // pump counted the bytes as they were read. The file is counted once more when it is placed, so take these back:
    // the total then reads each file's size once, never twice.
    ctx.stats.bytes -= streamed.size
    if (streamed.size !== job.size || (job.sha256 !== null && streamed.sha256 !== job.sha256)) {
      throw new SourceFault(`${job.rel} changed while it was being copied, so it was left out.`)
    }
    await out.sync()
    await out.utimes(new Date(), new Date(job.mtimeMs))
    await out.close()
    out = null
    const back = await hashFile(tmpAbs, ctx)
    if (back.sha256 !== streamed.sha256 || back.size !== job.size) throw new Stop('other')
    // The last check before the rename: nothing may be there now. See the note at the top of this file.
    // A replacement is only made over a file this app wrote (checked by the caller), so it skips this check.
    if (!replace && (await lstatOrNull(dest)) !== null) {
      return { kind: 'problem', text: `${job.rel} appeared while it was being copied, so it was left alone.` }
    }
    await rename(tmpAbs, dest)
    moved = true
    return { kind: 'copied', sha256: streamed.sha256 }
  } finally {
    if (out) await out.close().catch(() => {})
    if (!moved) await unlink(tmpAbs).catch(() => {})
  }
}

/** The reads the copy needs from a source file: the same calls as a FileHandle, so one code path serves both. */
interface ReadHandle {
  read(buf: Buffer, offset: number, length: number, position: null): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

/** Turns an ordered stream of chunks into ReadHandle reads. Errors from the stream come out of read(). */
function streamHandle(stream: AsyncIterable<Uint8Array>): ReadHandle {
  const iter = stream[Symbol.asyncIterator]()
  let pending: Uint8Array | null = null
  let at = 0
  return {
    async read(buf, offset, length) {
      if (!pending || at >= pending.length) {
        const next = await iter.next()
        if (next.done) return { bytesRead: 0 }
        pending = next.value
        at = 0
      }
      const n = Math.min(length, pending.length - at)
      buf.set(pending.subarray(at, at + n), offset)
      at += n
      return { bytesRead: n }
    },
    async close() {
      await iter.return?.(undefined)
    }
  }
}

/** Opens the source file. A source folder that has vanished means the card was pulled: that stops the copy. */
async function openSource(job: Job): Promise<ReadHandle> {
  if (job.source && job.sourceRel !== undefined) return streamHandle(job.source.open(job.sourceRel))
  try {
    return (await open(job.abs, 'r')) as unknown as ReadHandle
  } catch {
    await sourceGone(job)
    throw new SourceFault(`${job.rel} couldn't be read, so it was left out.`)
  }
}

async function sourceGone(job: Job): Promise<void> {
  if (!(await isDirectory(job.srcRoot))) throw new Stop('removed')
}

/** Copies from the source handle to the temporary file, hashing as it goes. Source errors become SourceFault. */
async function pump(src: ReadHandle, out: FileHandle, job: Job, ctx: Ctx): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  const buf = ctx.buf
  let size = 0
  for (;;) {
    throwIfCancelled(ctx)
    let n: number
    try {
      n = (await src.read(buf, 0, CHUNK, null)).bytesRead
    } catch {
      await sourceGone(job)
      throw new SourceFault(`${job.rel} couldn't be read, so it was left out.`)
    }
    if (n === 0) break
    size += n
    if (size > job.size) throw new SourceFault(`${job.rel} changed while it was being copied, so it was left out.`)
    hash.update(buf.subarray(0, n))
    await writeAll(out, buf, n)
    ctx.stats.bytes += n
    report(ctx)
  }
  return { sha256: hash.digest('hex'), size }
}

async function writeAll(out: FileHandle, buf: Buffer, n: number): Promise<void> {
  let offset = 0
  while (offset < n) {
    const { bytesWritten } = await out.write(buf, offset, n - offset, null)
    if (bytesWritten <= 0) throw Object.assign(new Error('write made no progress'), { code: 'EIO' })
    offset += bytesWritten
  }
}

async function hashFile(abs: string, ctx: Ctx): Promise<{ sha256: string; size: number }> {
  const handle = await open(abs, 'r')
  try {
    return await hashStream(handle as unknown as ReadHandle, ctx)
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Hashes everything a read handle gives, in chunks. Used for the source's own bytes, folder or card copy. */
async function hashStream(handle: ReadHandle, ctx: Ctx): Promise<{ sha256: string; size: number }> {
  const hash = createHash('sha256')
  const buf = ctx.buf
  let size = 0
  for (;;) {
    throwIfCancelled(ctx)
    const { bytesRead } = await handle.read(buf, 0, CHUNK, null)
    if (bytesRead === 0) break
    size += bytesRead
    hash.update(buf.subarray(0, bytesRead))
  }
  return { sha256: hash.digest('hex'), size }
}

async function hashSource(job: Job, ctx: Ctx): Promise<{ sha256: string; size: number }> {
  try {
    if (job.source && job.sourceRel !== undefined) return await hashStream(streamHandle(job.source.open(job.sourceRel)), ctx)
    return await hashFile(job.abs, ctx)
  } catch (error) {
    if (error instanceof Stop) throw error
    await sourceGone(job)
    throw new SourceFault(`${job.rel} couldn't be read, so it was left out.`)
  }
}

/** Turns any error into the plain reason. A missing card shows as "removed", a full card as "full". */
async function toStop(error: unknown, root: string): Promise<Stop> {
  if (error instanceof Stop) return error
  const c = code(error)
  if (c === 'ENOSPC' || c === 'EDQUOT') return new Stop('full')
  if (root && !(await isDirectory(root))) return new Stop('removed')
  return new Stop('other')
}

async function isDirectory(path: string): Promise<boolean> {
  const info = await lstatOrNull(path)
  return info !== null && info.isDirectory()
}

async function requireRoot(root: string): Promise<void> {
  const info = await lstatOrNull(root)
  if (!info) throw new Stop('removed')
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Stop('other')
}

/**
 * Creates the folders in `parts` under root as needed. Refuses any link or non-folder on the way.
 * `known` remembers the folders already checked in this run, so each path part is looked at once, not per file.
 */
async function ensureDirs(root: string, parts: string[], known?: Set<string>): Promise<void> {
  let rel: string[] = []
  for (const part of parts) {
    rel = [...rel, part]
    const abs = join(root, ...rel)
    if (known?.has(abs)) continue
    const info = await lstatOrNull(abs)
    if (info === null) {
      try {
        await mkdir(abs)
      } catch (error) {
        // Another copy running at the same time may have made it first. Then it must still be a plain folder.
        if (code(error) !== 'EEXIST') throw error
        const again = await lstatOrNull(abs)
        if (!again || again.isSymbolicLink() || !again.isDirectory()) throw new Stop('other')
      }
    } else if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Stop('other')
    }
    known?.add(abs)
  }
}

/** The entry at a path under root, or null when it isn't there. Refuses links on the way. */
async function entryAt(root: string, rel: string): Promise<Stats | null> {
  const parts = rel.split('/')
  let cur = root
  for (const part of parts.slice(0, -1)) {
    cur = join(cur, part)
    const info = await lstatOrNull(cur)
    if (info === null) return null
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Stop('other')
  }
  return lstatOrNull(join(cur, parts[parts.length - 1]!))
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return null
    throw error
  }
}

/** Removes only this engine's temporary files from its marker folder. */
async function cleanStale(root: string, parts: string[]): Promise<void> {
  const dir = join(root, ...parts)
  const info = await lstatOrNull(dir)
  if (!info || !info.isDirectory()) return
  for (const name of await readdir(dir)) {
    if (TMP_NAME.test(name)) await unlink(join(dir, name)).catch(() => {})
  }
}

// ---- Manifest and history records ----

async function readManifest(path: string): Promise<{ entries: Map<string, ManifestEntry>; done: boolean; existed: boolean; identity: CardIdentity | null }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { entries: new Map(), done: false, existed: false, identity: null }
  }
  const entries = new Map<string, ManifestEntry>()
  let done = false
  let identity: CardIdentity | null = null
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let data: unknown
    try {
      data = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(data)) continue
    if (isRecord(data.identity) && identity === null) {
      const id = data.identity
      if (Array.isArray(id.partitions) && Array.isArray(id.hardware) && Array.isArray(id.historyNames)) {
        identity = id as unknown as CardIdentity
      }
      continue
    }
    if (data.done === true) {
      done = true
      continue
    }
    if (
      typeof data.path === 'string' &&
      isSafeRel(data.path) &&
      typeof data.size === 'number' &&
      Number.isSafeInteger(data.size) &&
      typeof data.mtimeMs === 'number' &&
      typeof data.sha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(data.sha256)
    ) {
      entries.set(data.path, { size: data.size, mtimeMs: data.mtimeMs, sha256: data.sha256 })
    }
  }
  return { entries, done, existed: true, identity }
}

/** The old card's identity as a saved copy recorded it, or undefined when the copy has none. */
async function folderIdentity(folder: string): Promise<CardIdentity | undefined> {
  const names = await readdir(join(folder, STUDIO)).catch(() => [] as string[])
  for (const name of names.filter((n) => /^manifest-.+\.jsonl$/.test(n)).sort()) {
    const manifest = await readManifest(join(folder, STUDIO, name))
    if (manifest.identity) return manifest.identity
  }
  return undefined
}

/**
 * Appends one line to .rk3326-studio/history/bring-<run>.jsonl on the new card. changes.ts only reads files named
 * <id>.json, so these files are invisible to History and Undo. A record can't break them.
 */
/** Writes the history lines for a batch of copied files, one append per folder root. */
async function recordAdded(records: { job: Job; sha256: string }[], runId: string, started: Map<string, boolean>): Promise<void> {
  const byRoot = new Map<string, string[]>()
  for (const { job, sha256 } of records) {
    const lines = byRoot.get(job.root) ?? []
    lines.push(JSON.stringify({ path: job.rel, bytes: job.size, sha256 }) + '\n')
    byRoot.set(job.root, lines)
  }
  for (const [root, lines] of byRoot) {
    const dir = [STUDIO, HISTORY]
    const file = join(root, ...dir, `bring-${runId}.jsonl`)
    let text = lines.join('')
    if (!started.has(root)) {
      await ensureDirs(root, dir)
      text = JSON.stringify({ format: 1, kind: 'bring-over', id: runId }) + '\n' + text
      started.set(root, true)
    }
    await appendVerified(file, text)
  }
}

// ---- Small helpers ----

export function toJob(file: SourceFile, labelText: string, folderName: string, root: string, rel: string): Job {
  return {
    phase: phaseOf(rel),
    rel,
    srcRoot: file.srcRoot,
    partRel: file.rel,
    label: labelText,
    folderName,
    root,
    abs: file.abs,
    size: file.size,
    mtimeMs: file.mtimeMs,
    sha256: file.sha256,
    source: file.source,
    sourceRel: file.sourceRel
  }
}

/** 0 for saves, 1 for BIOS files, 2 for everything else. Saves go first so they are never blocked. */
export function phaseOf(rel: string): number {
  const parts = rel.split('/')
  const name = parts[parts.length - 1]!
  if (isSaveFileName(name) || parts.slice(0, -1).some((p) => SAVE_FOLDERS.has(lower(p)))) return 0
  if (parts.length > 1 && lower(parts[0]!) === 'bios') return 1
  return 2
}

function label(part: Partition): string {
  return part.label && part.label.length > 0 ? part.label : 'games'
}

function groupByLabel(jobs: Job[]): { folderName: string; jobs: Job[] }[] {
  const groups = new Map<string, Job[]>()
  for (const job of jobs) groups.set(job.folderName, [...(groups.get(job.folderName) ?? []), job])
  return [...groups].map(([folderName, list]) => ({ folderName, jobs: list }))
}

/** A partition label that the computer can hold as a folder name. Two partitions never share one. */
function safeFolderName(labelText: string, used: Set<string>): string {
  let base = labelText.replace(/["*\/:<>?\\|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')
  if (base === '' || base === '.' || base === '..') base = 'games'
  let name = base
  for (let n = 2; used.has(lower(name)); n++) name = `${base}-${n}`
  used.add(lower(name))
  return name
}

function platformRules(): NameRules {
  return process.platform === 'win32' ? 'win' : 'posix'
}

function isSafeRel(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000) return false
  if (/[\\:\u0000-\u001f]/.test(value) || value.startsWith('/')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function lower(text: string): string {
  return text.toLowerCase()
}

/** Two drives are the same card when they share an id or any mounted folder, or their layouts match when neither has one. */
function sameCard(a: Drive, b: Drive): boolean {
  if (a.id === b.id) return true
  const mounts = new Set(a.partitions.map((p) => p.mountPath).filter((m): m is string => !!m))
  if (b.partitions.some((p) => p.mountPath && mounts.has(p.mountPath))) return true
  const layout = (d: Drive) => JSON.stringify([d.size, d.partitions.map((p) => [p.label, p.size])])
  return !mounts.size && layout(a) === layout(b)
}

function isInside(child: string, parent: string): boolean {
  const fold = process.platform === 'win32' || process.platform === 'darwin'
  const c = fold ? child.toLowerCase() : child
  const p = fold ? parent.toLowerCase() : parent
  const rel = relative(p, c)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/** The real, case-correct path of the longest existing part, plus the rest. Works for a folder not made yet. */
async function realpathOrResolve(path: string): Promise<string> {
  return realpathOfNearest(resolve(path))
}

async function nearestExisting(path: string): Promise<string> {
  let cur = resolve(path)
  while ((await lstatOrNull(cur)) === null) {
    const up = dirname(cur)
    if (up === cur) break
    cur = up
  }
  return cur
}

async function spaceAt(path: string): Promise<{ free: number; type: number } | null> {
  try {
    const info = await statfs(path)
    return { free: Number(info.bavail) * Number(info.bsize), type: Number(info.type ?? 0) }
  } catch {
    return null
  }
}

async function countExisting(folder: string, jobs: Job[]): Promise<number> {
  let n = 0
  for (const job of jobs) if (await entryAt(folder, job.rel).catch(() => null)) n++
  return n
}

async function sizeAlreadyThere(folder: string, jobs: Job[]): Promise<number> {
  let total = 0
  for (const job of jobs) {
    const info = await entryAt(folder, job.rel).catch(() => null)
    if (info && info.isFile() && info.size === job.size) total += job.size
  }
  return total
}

function capped(problems: string[]): string[] {
  if (problems.length <= MAX_PROBLEMS) return problems
  return [...problems.slice(0, MAX_PROBLEMS), `${problems.length - MAX_PROBLEMS} more problems were not listed.`]
}

function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`
  return `${bytes} bytes`
}

export function newRunId(now: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}
