import { isNeverIndexName } from './never-index'
import { isSystemFolderName } from './mac-leftovers'
import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants, createReadStream, createWriteStream, type WriteStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, readdir, readFile, rm, stat, unlink } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { realpathOfNearest } from './real-path'
import { cardKeyOf } from './save-vault'

/** Shared with bring-over and the flashing code, so every folder check compares the same way. */
export { realpathOfNearest }
import { Readable, Transform } from 'node:stream'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import * as yauzl from 'yauzl'
import * as yazl from 'yazl'
import { consoleName } from './consoles'
import { findBootPartition, gamesPartitions } from './scan'
import { isSaveFileName, PSP_SAVE_FOLDERS } from './saves'
import { DAMAGE_TEXT, LISTING_TEXT, groupEntries, isDamage, oldReasons, readSettingsArchive, type ReadOptions } from './settings-archive'
import type {
  BackupCheck,
  BackupOutcome,
  BackupPlan,
  BackupProgress,
  BackupSummary,
  BiosTotals,
  Drive,
  Partition,
  SettingsArchive
} from './types'

/** Start-up files are small text and hardware files. Anything bigger that matches is still taken, if it is under the file limit. */
const BOOT_EXTENSIONS = ['.dtb', '.orig', '.tony', '.ini', '.conf', '.cfg', '.txt', '.bmp']
/** Files up to this size are read into memory, one at a time. Bigger files are streamed into the zip while they are hashed. */
const MAX_BUFFER_BYTES = 16 * 1024 * 1024
/** The largest file any kind of backup takes. Bigger files are listed as missed. */
const MAX_FILE_BYTES = 256 * 1024 * 1024
/** A manifest is a short list. Anything bigger than this inside a zip is not a manifest. */
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const MAX_PROBLEMS = 20
const MANIFEST_VERSION = 2
const BIOS_FOLDER = 'bios'
const SETTINGS_FOLDER = 'backup'
const SETTINGS_FILES = ['arkosbackup.tar.gz', 'arkosbackup.log']
const NAME_SUFFIX = ' incomplete.zip'
const MAX_NAME_TRIES = 10_000
const RM_OPTIONS = { force: true, maxRetries: 5, retryDelay: 100 } as const
const CANT_OPEN = "This backup can't be opened."
/** Saves kept on the Linux partition are not on the games partitions, so this computer can't read them. Shown on every plan. */
export const LINUX_SAVES_NOTE = "Saves kept on the Linux partition can't be read from this computer, so they are not in this backup."

/** Temporary files written by this app end with this. They are never saves, so every walk skips them. */
export const TEMP_SUFFIX = '.rk3326-tmp'

/** Which part of the backup a file belongs to. Each kind has its own folder in the zip. */
export type Kind = 'boot' | 'save' | 'bios' | 'settings'

/** One file the backup will try to copy. */
export interface Item {
  abs: string
  zipPath: string
  kind: Kind
  /** Size when the file was listed. */
  size: number
  /** Last change, in milliseconds since 1970, when the file was listed. */
  modified: number
  /** The console folder, for saves only. */
  folder: string | null
}

export interface Collected {
  items: Item[]
  /** Paths that could not be listed or read. */
  missed: string[]
  /** Zip paths of settings files left out because their archive is damaged. Not the same as unreadable. */
  damagedSettings: string[]
  /** One entry per settings archive found, readable or not. */
  settingsArchives: SettingsArchive[]
}

interface Included {
  path: string
  size: number
  sha256: string
  kind: Kind
}

interface ManifestFile {
  path: string
  size: number
  sha256: string
}

interface EntryRead {
  size: number
  sha256: string
  /** True when the entry passed its listed size. Reading stopped there. */
  tooBig: boolean
  data: Buffer | null
}

class Failure extends Error {
  constructor(readonly reason: 'card-removed' | 'disk-full' | 'unsafe-folder' | 'only-damaged-settings' | 'other') {
    super(reason)
  }
}

/** A streamed file failed or changed while it was copied, so the zip being written can't be trusted. */
class StreamFailed extends Error {
  constructor(readonly zipPath: string) {
    super('stream-failed')
  }
}

/** The person pressed Stop during a check. Not a damage result. */
class CheckStopped extends Error {
  constructor() {
    super('stopped')
  }
}

export interface CheckOptions {
  /** Aborting stops the check between chunks. */
  signal?: AbortSignal
  /** Bytes read so far, out of the total the backup's list promises. */
  onProgress?: (progress: BackupProgress) => void
}

/** Thrown when the caller cancels a plan while an archive is being listed. Nothing was decided. */
export class PlanStopped extends Error {
  constructor() {
    super('stopped')
  }
}

/** Counts what a backup would hold. Only reads. Stops between chunks of an archive when options.signal is aborted. */
export async function planBackup(drive: Drive, options: ReadOptions = {}): Promise<BackupPlan> {
  const notes: string[] = []
  const collected = await collect(drive, options)
  if (collected.missed.length > 0) {
    notes.push("Some folders on this card couldn't be read, so these counts may be low.")
  }

  const boot = ofKind(collected.items, 'boot')
  const saves = ofKind(collected.items, 'save')
  const byConsole = new Map<string, { folder: string; name: string; files: number }>()
  for (const save of saves) {
    const folder = save.folder ?? ''
    const entry = byConsole.get(folder) ?? { folder, name: consoleName(folder), files: 0 }
    entry.files++
    byConsole.set(folder, entry)
  }

  const bios = ofKind(collected.items, 'bios')
  if (boot.length === 0) notes.push('No start-up files were found on this card.')
  if (bios.length === 0) {
    notes.push('No BIOS files were found in a bios folder on this card.')
  }
  if (saves.length === 0) {
    notes.push("No saves were found. Some emulators may keep them where this computer can't look.")
  }
  notes.push(LINUX_SAVES_NOTE)

  return {
    boot: totalOf(boot),
    bios: totalOf(ofKind(collected.items, 'bios')),
    settings: {
      ...totalOf(ofKind(collected.items, 'settings')),
      archives: collected.settingsArchives
    },
    saves: {
      ...totalOf(saves),
      byConsole: [...byConsole.values()].sort((a, b) => a.name.localeCompare(b.name))
    },
    notes
  }
}

/** Saves boot files, saves, BIOS files and ArkOS settings into one new zip inside vaultFolder. Never writes to the card. */
export async function createBackup(
  drive: Drive,
  vaultFolder: string,
  onProgress: (progress: BackupProgress) => void = () => {}
): Promise<BackupOutcome> {
  try {
    if (await isInsideCard(vaultFolder, drive)) throw new Failure('unsafe-folder')
    return await runWithOneRetry(drive, vaultFolder, onProgress)
  } catch (error) {
    if (error instanceof Failure) return { status: 'failed', reason: error.reason }
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') return { status: 'failed', reason: 'disk-full' }
    return { status: 'failed', reason: 'other' }
  }
}

/**
 * Runs the whole backup. If a streamed file fails or changes half-way, the zip is thrown away and the
 * backup starts again once, with that file listed as missed. A second such failure is an "other" failure.
 */
async function runWithOneRetry(
  drive: Drive,
  vaultFolder: string,
  onProgress: (progress: BackupProgress) => void
): Promise<BackupOutcome> {
  try {
    return await attempt(drive, vaultFolder, onProgress, [])
  } catch (error) {
    if (!(error instanceof StreamFailed)) throw error
    try {
      return await attempt(drive, vaultFolder, onProgress, [error.zipPath])
    } catch (second) {
      if (second instanceof StreamFailed) throw new Failure('other')
      throw second
    }
  }
}

/** One complete try at the backup. `skip` lists zip paths to leave out and record as missed. */
async function attempt(
  drive: Drive,
  vaultFolder: string,
  onProgress: (progress: BackupProgress) => void,
  skip: string[]
): Promise<BackupOutcome> {
  let partial: string | null = null
  let out: WriteStream | null = null
  let written: Promise<void> | null = null
  try {
    const required = await requiredFolders(drive)
    const started = new Date()
    const collected = await collect(drive)
    if (await cardGone(required)) throw new Failure('card-removed')

    const skipped = new Set(skip)
    const missed = [...collected.missed, ...collected.damagedSettings]
    const items: Item[] = []
    for (const item of collected.items) {
      if (skipped.has(item.zipPath)) missed.push(item.zipPath)
      else items.push(item)
    }
    if (items.length === 0 && missed.length === 0) return { status: 'nothing' }

    await mkdir(vaultFolder, { recursive: true })
    partial = join(vaultFolder, `.${randomBytes(6).toString('hex')}.partial`)

    const zip = new yazl.ZipFile()
    out = createWriteStream(partial, { flags: 'wx' })
    written = pipeline(zip.outputStream, out)
    // Rejects as soon as the write fails, so waiting on a file never hangs.
    const writeFailed = new Promise<never>((_, reject) => {
      written!.catch(reject)
    })
    writeFailed.catch(() => {})

    const included: Included[] = []
    let bytes = 0
    for (const [index, item] of items.entries()) {
      if (await cardGone(required)) throw new Failure('card-removed')
      if (item.size > MAX_BUFFER_BYTES) {
        try {
          const copied = await streamInto(zip, item, writeFailed)
          included.push({ path: item.zipPath, size: copied.size, sha256: copied.sha256, kind: item.kind })
          bytes += copied.size
        } catch (error) {
          if (error instanceof StreamFailed && (await cardGone(required))) throw new Failure('card-removed')
          throw error
        }
      } else {
        const data = await readWhole(item.abs)
        if (data) {
          // Feed one file at a time: wait until yazl has taken it in before reading the next.
          const source = Readable.from([data])
          zip.addReadStream(source, item.zipPath, { compress: true })
          await Promise.race([once(source, 'end'), writeFailed])
          included.push({ path: item.zipPath, size: data.length, sha256: sha256(data), kind: item.kind })
          bytes += data.length
        } else {
          missed.push(item.zipPath)
        }
      }
      onProgress({ done: index + 1, total: items.length })
    }
    if (await cardGone(required)) throw new Failure('card-removed')
    // Nothing usable came off the card: no zip at all.
    if (included.length === 0) {
      // Only a damaged settings archive was on the card: say so, rather than a general failure.
      throw new Failure(collected.damagedSettings.length > 0 ? 'only-damaged-settings' : 'other')
    }

    // cardKey: which card this is (sizes and volume ids), so two cards of one size can be told apart. Older readers ignore it.
    const manifest = {
      version: MANIFEST_VERSION,
      created: started.toISOString(),
      card: drive.name,
      cardKey: cardKeyOf(drive),
      cardSize: drive.size,
      partitions: drive.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size })),
      files: included,
      missed
    }
    const manifestText = JSON.stringify(manifest, null, 2)
    zip.addBuffer(Buffer.from(manifestText, 'utf8'), 'manifest.json', { compress: true })
    zip.end()
    await Promise.race([written, writeFailed])

    await verify(partial, included, sha256(Buffer.from(manifestText, 'utf8')))

    const incomplete = missed.length > 0
    const name = await publish(partial, vaultFolder, `${stampOf(started)} ${cardLabel(drive.name)}`, incomplete)

    return incomplete
      ? { status: 'incomplete', name, files: included.length, bytes, missed }
      : { status: 'complete', name, files: included.length, bytes }
  } finally {
    // Close the writer before removing the file: Windows will not delete an open file.
    if (out && !out.closed) {
      out.destroy()
      await once(out, 'close').catch(() => {})
    }
    if (written) await written.catch(() => {})
    if (partial) await rm(partial, RM_OPTIONS).catch(() => {})
  }
}

/**
 * How many BIOS files an earlier backup holds, and their total size, from its manifest only.
 * 'unreadable' when the manifest can't be read: that is not the same as zero files.
 */
export async function biosTotals(vaultFolder: string, name: string): Promise<BiosTotals | 'unreadable'> {
  if (!isPlainName(name)) return 'unreadable'
  try {
    const files = (await readManifest(join(vaultFolder, name))).filter((f) => f.path.startsWith(`${BIOS_FOLDER}/`))
    return { files: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0) }
  } catch {
    return 'unreadable'
  }
}

/** Newest first. An absent vault folder gives an empty list. */
export async function listBackups(vaultFolder: string): Promise<BackupSummary[]> {
  const listed = await listBackupsStatus(vaultFolder)
  return listed.readable ? listed.rows : []
}

/** As listBackups, but says when the folder exists and can't be read, so a caller never shows that as "no backups". */
export async function listBackupsStatus(vaultFolder: string): Promise<{ readable: true; rows: BackupSummary[] } | { readable: false }> {
  let names: string[]
  try {
    names = await readdir(vaultFolder)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { readable: true, rows: [] } : { readable: false }
  }
  const rows: { summary: BackupSummary; ms: number; attempt: number }[] = []
  for (const name of names) {
    if (!name.endsWith('.zip')) continue
    const info = await stat(join(vaultFolder, name)).catch(() => null)
    if (!info?.isFile()) continue
    const created = parseStamp(name) ?? info.mtime
    rows.push({
      summary: {
        name,
        bytes: info.size,
        created: created.toISOString(),
        complete: !name.endsWith(NAME_SUFFIX)
      },
      ms: created.getTime(),
      attempt: Number(/ \((\d+)\)(?: incomplete)?\.zip$/.exec(name)?.[1] ?? 1)
    })
  }
  rows.sort((a, b) => b.ms - a.ms || b.attempt - a.attempt)
  return { readable: true, rows: rows.map((r) => r.summary) }
}

// ---- Finding files ----

/** Folders that must keep existing for the backup to carry on. */
async function requiredFolders(drive: Drive): Promise<string[]> {
  const boot = await findBootPartition(drive)
  const folders = [boot, ...gamesPartitions(drive)].map((p) => p?.mountPath)
  return folders.filter((f): f is string => typeof f === 'string')
}

/**
 * Lists everything a backup would take. Folders and files that can't be read, or are over the file
 * limit, go to `missed`. Nothing here throws for them. Only reads.
 */
/** The files a backup of this card would hold now (boot, saves, BIOS, settings), with paths as the backup names them. Only reads. */
export async function collect(drive: Drive, options: ReadOptions = {}): Promise<Collected> {
  const missed: string[] = []
  const items: Item[] = []

  const bootPartition: Partition | undefined = await findBootPartition(drive)
  if (bootPartition?.mountPath) {
    for (const file of await walk(bootPartition.mountPath, ['boot'], missed)) {
      const lower = file.parts[file.parts.length - 1]!.toLowerCase()
      if (!BOOT_EXTENSIONS.some((ext) => lower.endsWith(ext))) continue
      const item = await listed(file.abs, file.parts.join('/'), 'boot', null, missed)
      if (item) items.push(item)
    }
  }

  const games = await collectGameFiles(drive, { bios: true, settings: true })
  const settings = await checkSettingsArchives([...items, ...games.items], options)
  return {
    items: settings.items,
    missed: [...missed, ...games.missed],
    damagedSettings: settings.damaged,
    settingsArchives: settings.archives
  }
}

/**
 * Reads each ArkOS settings archive once, to see whether it is whole. A damaged archive, and its log, are left out
 * of the backup and named in `damaged`. Each archive's date is its file's date; "old" is worked out from it.
 */
async function checkSettingsArchives(
  all: Item[],
  options: ReadOptions
): Promise<{ items: Item[]; damaged: string[]; archives: SettingsArchive[] }> {
  const saves = all.filter((i) => i.kind === 'save')
  const newestSave = saves.length === 0 ? null : Math.max(...saves.map((i) => i.modified))
  const now = Date.now()
  const archives: SettingsArchive[] = []
  const damaged: string[] = []
  const dropped = new Set<string>()
  for (const item of all) {
    if (item.kind !== 'settings' || !item.zipPath.endsWith(`/${SETTINGS_FILES[0]}`)) continue
    const label = item.zipPath.split('/')[1]!
    const read = await readSettingsArchive(item.abs, options)
    if (read.status === 'stopped') throw new PlanStopped()
    const base = {
      label,
      madeOn: new Date(item.modified).toISOString(),
      oldReasons: oldReasons(item.modified, newestSave, now),
      newestSave: newestSave === null ? null : new Date(newestSave).toISOString()
    }
    if (read.status === 'ok') {
      archives.push({
        ...base,
        state: 'ok',
        damage: null,
        listing: null,
        groups: groupEntries(read.entries),
        entries: read.entries.length
      })
    } else if (read.status === 'unlisted') {
      // Whole, so it is copied byte for byte and counted. Only its list is missing.
      archives.push({
        ...base,
        state: 'unlisted',
        damage: null,
        listing: LISTING_TEXT[read.reason],
        groups: [],
        entries: 0
      })
    } else {
      // Broken: left out, and reported.
      if (!isDamage(read.reason)) throw new Error('unexpected archive reason')
      archives.push({ ...base, state: 'damaged', damage: DAMAGE_TEXT[read.reason], listing: null, groups: [], entries: 0 })
      // The archive and its log go together: a log without its archive is not a settings backup either.
      for (const other of all) {
        if (other.kind === 'settings' && other.zipPath.startsWith(`settings/${label}/`)) {
          dropped.add(other.zipPath)
          damaged.push(other.zipPath)
        }
      }
    }
  }
  return { items: all.filter((i) => !dropped.has(i.zipPath)), damaged, archives }
}

/** Which extra kinds collectGameFiles also lists. Saves are always listed. */
export interface GameFileOptions {
  bios: boolean
  settings: boolean
}

/**
 * Lists the save files of every games partition, and optionally BIOS files and ArkOS settings. The backup and the
 * Saves tab both use this, so they always agree on what a save is. Only reads. Unreadable folders and files go to `missed`.
 */
export async function collectGameFiles(drive: Drive, options: GameFileOptions): Promise<{ items: Item[]; missed: string[] }> {
  const missed: string[] = []
  const items: Item[] = []
  // BIOS paths already taken. Two folders that differ only in case would give the same zip path.
  const biosPaths = new Set<string>()
  for (const partition of gamesPartitions(drive)) {
    const root = partition.mountPath!
    const label = partition.label!
    const top = await readdir(root, { withFileTypes: true }).catch(() => {
      missed.push(`saves/${label}`)
      return null
    })
    // Every top-level folder counts as a save folder, known console or not. Only symbolic links and leftovers are skipped.
    for (const entry of top ?? []) {
      if (!entry.isDirectory() || skipTopFolder(entry.name)) continue
      const isBios = entry.name.toLowerCase() === BIOS_FOLDER
      for (const file of await walk(join(root, entry.name), ['saves', label, entry.name], missed)) {
        // A file that is a save is stored once, as a save, even when it sits in the BIOS folder.
        if (isSavePath(file.parts.slice(2))) {
          const item = await listed(file.abs, file.parts.join('/'), 'save', entry.name, missed)
          if (item) items.push(item)
        } else if (isBios && options.bios) {
          const zipPath = ['bios', label, ...file.parts.slice(3)].join('/')
          if (biosPaths.has(zipPath)) {
            missed.push(zipPath)
            continue
          }
          biosPaths.add(zipPath)
          const item = await listed(file.abs, zipPath, 'bios', null, missed)
          if (item) items.push(item)
        }
      }
    }

    for (const name of options.settings ? SETTINGS_FILES : []) {
      const abs = join(root, SETTINGS_FOLDER, name)
      // ArkOS's own settings backup is optional: a missing file is simply not there.
      if (!(await lstat(abs).catch(() => null))) continue
      const item = await listed(abs, `settings/${label}/${name}`, 'settings', null, missed)
      if (item) items.push(item)
    }
  }
  return { items, missed }
}

/** Describes a file for the backup. Symbolic links and folders give null. Unreadable or too big goes to `missed`. */
async function listed(
  abs: string,
  zipPath: string,
  kind: Kind,
  folder: string | null,
  missed: string[]
): Promise<Item | null> {
  const info = await lstat(abs).catch(() => null)
  if (!info) {
    missed.push(zipPath)
    return null
  }
  if (!info.isFile()) return null
  if (info.size > MAX_FILE_BYTES) {
    missed.push(zipPath)
    return null
  }
  return { abs, zipPath, kind, size: info.size, modified: info.mtimeMs, folder }
}

/** Every regular file under a folder. Symbolic links and leftovers are never followed or listed. An unreadable folder goes to `missed`. */
async function walk(
  folder: string,
  prefix: string[],
  missed: string[]
): Promise<{ abs: string; parts: string[] }[]> {
  const out: { abs: string; parts: string[] }[] = []
  let entries
  try {
    entries = await readdir(folder, { withFileTypes: true })
  } catch {
    missed.push(prefix.join('/'))
    return out
  }
  for (const entry of entries) {
    if (skipName(entry.name) || entry.isSymbolicLink()) continue
    const abs = join(folder, entry.name)
    const parts = [...prefix, entry.name]
    if (entry.isDirectory()) out.push(...(await walk(abs, parts, missed)))
    else if (entry.isFile()) out.push({ abs, parts })
  }
  return out
}

function skipName(name: string): boolean {
  // macOS and Windows make these on every card and often lock them. They never hold the card's own files.
  return name.startsWith('._') || name === '.DS_Store' || isNeverIndexName(name) || isSystemFolderName(name) || name.endsWith(TEMP_SUFFIX)
}

/**
 * Top-level folders that are never save folders: Windows system folders, anything hidden, and the handheld app's own
 * folder, whose save copies (rk3326-studio/save-copies) are copies of saves, not saves of their own.
 */
function skipTopFolder(name: string): boolean {
  const lower = name.toLowerCase()
  return name.startsWith('.') || lower === 'system volume information' || lower === '$recycle.bin' || lower === 'rk3326-studio'
}

/** `parts` is the path inside the console folder, starting with the console folder's own name. */
function isSavePath(parts: string[]): boolean {
  if (isSaveFileName(parts[parts.length - 1]!)) return true
  // Everything inside a SAVEDATA or PPSSPP_STATE folder under psp counts, whatever the file is called.
  const inside = parts.slice(1, -1).map((p) => p.toLowerCase())
  return parts[0]!.toLowerCase() === 'psp' && inside.some((p) => PSP_SAVE_FOLDERS.has(p))
}

function ofKind(items: Item[], kind: Kind): Item[] {
  return items.filter((i) => i.kind === kind)
}

function totalOf(items: Item[]): { files: number; bytes: number } {
  return { files: items.length, bytes: items.reduce((sum, i) => sum + i.size, 0) }
}

// ---- Safety ----

/** True when the vault folder is the card, or inside one of its mounted folders. */
async function isInsideCard(vaultFolder: string, drive: Drive): Promise<boolean> {
  const ignoreCase = process.platform === 'win32' || process.platform === 'darwin'
  const fold = (p: string) => (ignoreCase ? p.toLowerCase() : p)
  const vault = fold(await realpathOfNearest(resolve(vaultFolder)))
  for (const partition of drive.partitions) {
    if (!partition.mountPath) continue
    const mount = fold(await realpathOfNearest(resolve(partition.mountPath)))
    if (vault === mount || vault.startsWith(mount.endsWith(sep) ? mount : mount + sep)) return true
  }
  return false
}

async function cardGone(required: string[]): Promise<boolean> {
  for (const folder of required) {
    const info = await stat(folder).catch(() => null)
    if (!info?.isDirectory()) return true
  }
  return false
}

// ---- Reading and writing ----

/** Reads a whole file, or returns null if it can't be read or changes size while being read. */
async function readWhole(path: string): Promise<Buffer | null> {
  try {
    const before = await stat(path)
    if (!before.isFile() || before.size > MAX_BUFFER_BYTES) return null
    const data = await readFile(path)
    const after = await stat(path)
    if (data.length !== before.size || after.size !== before.size) return null
    return data
  } catch {
    return null
  }
}

/**
 * Copies one big file into the zip while hashing it. Reads exactly the size seen before the copy,
 * then checks size and time again. Throws StreamFailed if the file can't be read whole or changed.
 */
async function streamInto(
  zip: yazl.ZipFile,
  item: Item,
  writeFailed: Promise<never>
): Promise<{ size: number; sha256: string }> {
  const before = await stat(item.abs).catch(() => null)
  if (!before?.isFile() || before.size === 0 || before.size > MAX_FILE_BYTES) {
    throw new StreamFailed(item.zipPath)
  }

  const hash = createHash('sha256')
  let read = 0
  const source = createReadStream(item.abs, { start: 0, end: before.size - 1 })
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk)
      read += chunk.length
      callback(null, chunk)
    }
  })
  // The error is handled by the race below. These stop an unhandled error from crashing the app.
  tap.on('error', () => {})
  source.on('error', (error) => tap.destroy(error))
  source.on('close', () => {
    if (!source.readableEnded) tap.destroy(new Error('file closed early'))
  })
  source.pipe(tap)
  zip.addReadStream(tap, item.zipPath, { compress: true })

  // Resolves with null when yazl has taken the whole file, or with the error if the read failed first.
  const readFailure = await Promise.race([
    once(tap, 'end').then(
      () => null,
      (error: unknown) => error ?? new Error('file read failed')
    ),
    writeFailed
  ])
  if (readFailure !== null) throw new StreamFailed(item.zipPath)

  const after = await stat(item.abs).catch(() => null)
  if (!after || read !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw new StreamFailed(item.zipPath)
  }
  return { size: read, sha256: hash.digest('hex') }
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

/** Creates the final zip without overwriting anything. Returns the name used. */
async function publish(partial: string, vault: string, base: string, incomplete: boolean): Promise<string> {
  const suffix = incomplete ? ' incomplete' : ''
  for (let attempt = 1; attempt <= MAX_NAME_TRIES; attempt++) {
    const count = attempt === 1 ? '' : ` (${attempt})`
    const name = `${base}${count}${suffix}.zip`
    const target = join(vault, name)
    try {
      await link(partial, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      // Hard links are not supported on every drive. Copy instead, and never overwrite.
      try {
        await copyFile(partial, target, fsConstants.COPYFILE_EXCL)
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue
        // The copy failed part-way and the target is ours. Remove it. Nothing that existed before is touched.
        await rm(target, RM_OPTIONS).catch(() => {})
        throw copyError
      }
    }
    // The zip is published. If the partial can't be removed now, the caller's cleanup tries again.
    await unlink(partial).catch(() => {})
    return name
  }
  throw new Failure('other')
}

/** Reopens the zip and checks every entry against the manifest. */
async function verify(path: string, expected: Included[], manifestSha: string): Promise<void> {
  const wanted = new Map(expected.map((f) => [f.path, f]))
  const seen = new Set<string>()
  const zip = await openZip(path)
  try {
    let entries = 0
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      entries++
      const got = await readEntry(zip, entry, Number.POSITIVE_INFINITY, false)
      if (entry.fileName === 'manifest.json') {
        if (got.sha256 !== manifestSha) throw new Failure('other')
        continue
      }
      const want = wanted.get(entry.fileName)
      if (!want || want.size !== got.size || want.sha256 !== got.sha256) throw new Failure('other')
      seen.add(entry.fileName)
    }
    if (seen.size !== wanted.size || entries !== wanted.size + 1) throw new Failure('other')
  } finally {
    closeZip(zip)
  }
}

function openZip(path: string): Promise<yauzl.ZipFile> {
  return new Promise((resolvePromise, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error('zip could not be opened'))
      else resolvePromise(zip)
    })
  })
}

function closeZip(zip: yauzl.ZipFile): void {
  try {
    zip.close()
  } catch {
    // Already closed.
  }
}

function nextEntry(zip: yauzl.ZipFile): Promise<yauzl.Entry | null> {
  return new Promise((resolvePromise, reject) => {
    const onEntry = (entry: yauzl.Entry) => {
      cleanup()
      resolvePromise(entry)
    }
    const onEnd = () => {
      cleanup()
      resolvePromise(null)
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const cleanup = () => {
      zip.off('entry', onEntry)
      zip.off('end', onEnd)
      zip.off('error', onError)
    }
    zip.on('entry', onEntry)
    zip.on('end', onEnd)
    zip.on('error', onError)
    zip.readEntry()
  })
}

/**
 * Reads one zip entry, hashing it as it goes. Stops as soon as it passes `limit` bytes, so a zip bomb
 * can't fill memory or run on forever. `keep` also returns the bytes, for small entries such as the manifest.
 */
function readEntry(
  zip: yauzl.ZipFile,
  entry: yauzl.Entry,
  limit: number,
  keep: boolean,
  onChunk?: (bytes: number) => boolean
): Promise<EntryRead> {
  return new Promise((resolvePromise, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) return reject(error ?? new Error('entry could not be opened'))
      const hash = createHash('sha256')
      const chunks: Buffer[] = []
      let size = 0
      let settled = false
      const settle = (action: () => void) => {
        if (settled) return
        settled = true
        action()
      }
      stream.on('error', (err: Error) => settle(() => reject(err)))
      stream.on('close', () => settle(() => reject(new Error('entry closed early'))))
      stream.on('data', (chunk: Buffer) => {
        if (settled) return
        size += chunk.length
        if (onChunk && !onChunk(chunk.length)) {
          settle(() => reject(new CheckStopped()))
          stream.destroy()
          return
        }
        if (size > limit) {
          settle(() => resolvePromise({ size, sha256: '', tooBig: true, data: null }))
          stream.destroy()
          return
        }
        hash.update(chunk)
        if (keep) chunks.push(chunk)
      })
      stream.on('end', () =>
        settle(() =>
          resolvePromise({
            size,
            sha256: hash.digest('hex'),
            tooBig: false,
            data: keep ? Buffer.concat(chunks) : null
          })
        )
      )
    })
  })
}

// ---- Names ----

/** Letters, digits, spaces, "-" and "_" only, at most 40 characters. */
function cardLabel(name: string): string {
  const cleaned = name
    .replace(/[^\p{L}\p{Nd} _-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim()
  return cleaned || 'Card'
}

/** Local time, as "YYYY-MM-DD HH.mm.ss". */
function stampOf(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}.${p(date.getMinutes())}.${p(date.getSeconds())}`
}

function parseStamp(name: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})\.(\d{2}) /.exec(name)
  if (!match) return null
  const [y, mo, d, h, mi, s] = match.slice(1).map(Number) as [number, number, number, number, number, number]
  return new Date(y, mo - 1, d, h, mi, s)
}

// ---- Checking an earlier backup ----

/**
 * Re-reads an earlier backup and compares every file with the list inside it. `name` comes from listBackups.
 * Only reads: never writes to the backup or the card. Stops between chunks when `options.signal` is aborted.
 */
export async function checkBackup(vaultFolder: string, name: string, options: CheckOptions = {}): Promise<BackupCheck> {
  if (!isPlainName(name)) return { status: 'missing' }
  const listed = await listBackups(vaultFolder)
  if (!listed.some((b) => b.name === name)) return { status: 'missing' }
  const path = join(vaultFolder, name)
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile()) return { status: 'missing' }

  try {
    if (options.signal?.aborted) return { status: 'stopped' }
    let expected: ManifestFile[]
    try {
      expected = await readManifest(path)
    } catch (error) {
      if (error instanceof CheckStopped) throw error
      if (error instanceof Error && error.message === 'no manifest') return { status: 'no-record' }
      return { status: 'damaged', problems: [CANT_OPEN] }
    }

    let problems: string[]
    try {
      problems = await compareEntries(path, expected, options)
    } catch (error) {
      if (error instanceof CheckStopped) throw error
      return { status: 'damaged', problems: [CANT_OPEN] }
    }
    if (problems.length === 0) return { status: 'good', files: expected.length }
    return { status: 'damaged', problems: limitProblems(problems) }
  } catch (error) {
    if (error instanceof CheckStopped) return { status: 'stopped' }
    throw error
  }
}

/**
 * The SHA-256 of each top-level start-up file (boot/...) in a backup, keyed by lower-case file name.
 * Reads the backup's manifest only, not the files. Null when the backup isn't listed or its manifest can't be read.
 */
export async function bootFileHashes(vaultFolder: string, name: string): Promise<Map<string, string> | null> {
  if (!isPlainName(name)) return null
  const listed = await listBackups(vaultFolder)
  if (!listed.some((b) => b.name === name)) return null
  let expected: ManifestFile[]
  try {
    expected = await readManifest(join(vaultFolder, name))
  } catch {
    return null
  }
  const hashes = new Map<string, string>()
  for (const file of expected) {
    if (!file.path.startsWith('boot/')) continue
    const base = file.path.slice('boot/'.length)
    if (base.length === 0 || base.includes('/')) continue
    hashes.set(base.toLowerCase(), file.sha256)
  }
  return hashes
}

export type BackupFilesResult =
  | { status: 'ok'; files: Map<string, Buffer> }
  | { status: 'refused'; reason: 'missing' | 'no-record' | 'damaged' | 'too-big' }

/**
 * Reads the bytes of the listed files whose paths pass `keep`, from one backup. Each file is checked against the
 * manifest's size and SHA-256 as it is read; any mismatch refuses the whole read. Refuses when the selected files
 * add up to more than `maxBytes`. Only reads. The caller checks the whole backup first with checkBackup.
 */
export async function readBackupFiles(
  vaultFolder: string,
  name: string,
  keep: (path: string) => boolean,
  maxBytes: number
): Promise<BackupFilesResult> {
  if (!isPlainName(name)) return { status: 'refused', reason: 'missing' }
  const listed = await listBackups(vaultFolder)
  if (!listed.some((b) => b.name === name)) return { status: 'refused', reason: 'missing' }
  const path = join(vaultFolder, name)
  let expected: ManifestFile[]
  try {
    expected = await readManifest(path)
  } catch (error) {
    if (error instanceof Error && error.message === 'no manifest') return { status: 'refused', reason: 'no-record' }
    return { status: 'refused', reason: 'damaged' }
  }
  const wanted = new Map(expected.filter((f) => keep(f.path)).map((f) => [f.path, f]))
  const total = [...wanted.values()].reduce((sum, f) => sum + f.size, 0)
  if (total > maxBytes) return { status: 'refused', reason: 'too-big' }
  const files = new Map<string, Buffer>()
  let zip: yauzl.ZipFile | null = null
  try {
    zip = await openZip(path)
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      const want = wanted.get(entry.fileName)
      if (!want || files.has(entry.fileName)) continue
      const read = await readEntry(zip, entry, want.size, true)
      if (read.tooBig || read.size !== want.size || read.sha256 !== want.sha256 || !read.data) {
        return { status: 'refused', reason: 'damaged' }
      }
      files.set(entry.fileName, read.data)
    }
  } catch {
    return { status: 'refused', reason: 'damaged' }
  } finally {
    if (zip) closeZip(zip)
  }
  if (files.size !== wanted.size) return { status: 'refused', reason: 'damaged' }
  return { status: 'ok', files }
}

function isPlainName(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..' && !/[\\/\0]/.test(name)
}

/** Twenty problems at most, then a line saying how many more there were. */
function limitProblems(problems: string[]): string[] {
  if (problems.length <= MAX_PROBLEMS) return problems
  return [...problems.slice(0, MAX_PROBLEMS), `and ${problems.length - MAX_PROBLEMS} more.`]
}

/** Reads the manifest. Throws when the zip can't be opened or has no valid manifest. Version 1 and 2 are both accepted. */
async function readManifest(path: string): Promise<ManifestFile[]> {
  return parseManifest(await readManifestText(path))
}

async function readManifestText(path: string): Promise<string> {
  const zip = await openZip(path)
  try {
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      if (entry.fileName !== 'manifest.json') continue
      const read = await readEntry(zip, entry, MAX_MANIFEST_BYTES, true)
      if (read.tooBig || !read.data) throw new Error('manifest too big')
      return read.data.toString('utf8')
    }
    throw new Error('no manifest')
  } finally {
    closeZip(zip)
  }
}

/** Which card a backup was made from, by its sizes, and the files it lists. */
export interface BackupIdentity {
  /** The time the manifest was written, as ISO 8601 with milliseconds. Null when the manifest has none. */
  created: string | null
  /** The card's name as the card had it. Null for an older backup that doesn't say. */
  cardName: string | null
  /** The card key (see cardKeyOf in save-vault). Null for a backup made before this version, or when the card had none. */
  cardKey: string | null
  cardSize: number | null
  partitionSizes: (number | null)[]
  files: ManifestFile[]
}

/**
 * Reads the card sizes and file list of one backup. Only reads the manifest. Null when the backup isn't listed or its
 * manifest can't be read. A backup with no card sizes gives cardSize null, so it never matches a card.
 */
export async function readBackupIdentity(vaultFolder: string, name: string): Promise<BackupIdentity | null> {
  if (!isPlainName(name)) return null
  const listed = await listBackups(vaultFolder)
  if (!listed.some((b) => b.name === name)) return null
  try {
    const text = await readManifestText(join(vaultFolder, name))
    const data: unknown = JSON.parse(text)
    const cardSize = isRecord(data) && typeof data.cardSize === 'number' ? data.cardSize : null
    const partitions = isRecord(data) && Array.isArray(data.partitions) ? data.partitions : []
    const partitionSizes = partitions.map((p) => (isRecord(p) && typeof p.size === 'number' ? p.size : null))
    const created = isRecord(data) && typeof data.created === 'string' && !Number.isNaN(Date.parse(data.created)) ? data.created : null
    const cardName = isRecord(data) && typeof data.card === 'string' && data.card.length > 0 ? data.card : null
    const cardKey = isRecord(data) && typeof data.cardKey === 'string' && data.cardKey.length > 0 ? data.cardKey : null
    return { created, cardName, cardKey, cardSize, partitionSizes, files: parseManifest(text) }
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseManifest(text: string): ManifestFile[] {
  const data: unknown = JSON.parse(text)
  if (!isRecord(data) || (data.version !== 1 && data.version !== 2) || !Array.isArray(data.files)) {
    throw new Error('not a manifest')
  }
  const files = data.files.map((f: unknown): ManifestFile => {
    if (
      !isRecord(f) ||
      typeof f.path !== 'string' ||
      typeof f.size !== 'number' ||
      !Number.isSafeInteger(f.size) ||
      f.size < 0 ||
      typeof f.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(f.sha256)
    ) {
      throw new Error('bad manifest entry')
    }
    return { path: f.path, size: f.size, sha256: f.sha256 }
  })
  if (new Set(files.map((f) => f.path)).size !== files.length) throw new Error('duplicate path')
  return files
}

/** Compares every zip entry with the manifest. Returns plain sentences, one per problem. Throws if the zip can't be read as a whole. */
async function compareEntries(path: string, expected: ManifestFile[], options: CheckOptions): Promise<string[]> {
  const wanted = new Map(expected.map((f) => [f.path, f]))
  const seen = new Set<string>()
  const problems: string[] = []
  let manifestSeen = false
  const total = expected.reduce((sum, f) => sum + f.size, 0)
  let done = 0
  const onChunk = (bytes: number): boolean => {
    if (options.signal?.aborted) return false
    done += bytes
    options.onProgress?.({ done, total })
    return true
  }
  const zip = await openZip(path)
  try {
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      if (options.signal?.aborted) throw new CheckStopped()
      const name = entry.fileName
      if (name.endsWith('/')) continue
      if (name === 'manifest.json' && !manifestSeen) {
        manifestSeen = true
        continue
      }
      const want = wanted.get(name)
      if (!want) {
        problems.push(`"${name}" is in the backup but not on its list.`)
        continue
      }
      if (seen.has(name)) {
        problems.push(`"${name}" is in the backup more than once.`)
        continue
      }
      seen.add(name)

      let read: EntryRead
      try {
        read = await readEntry(zip, entry, want.size, false, onChunk)
      } catch (error) {
        if (error instanceof CheckStopped) throw error
        problems.push(`"${name}" can't be read.`)
        continue
      }
      if (read.tooBig) problems.push(`"${name}" is bigger than its list says.`)
      else if (read.size !== want.size) problems.push(`"${name}" is ${read.size} bytes, but its list says ${want.size}.`)
      else if (read.sha256 !== want.sha256) problems.push(`"${name}" has changed since the backup was made.`)
    }
  } finally {
    closeZip(zip)
  }
  for (const file of expected) {
    if (!seen.has(file.path)) problems.push(`"${file.path}" is missing from the backup.`)
  }
  return problems
}
