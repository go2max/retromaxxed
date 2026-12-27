import { createHash, randomBytes } from 'node:crypto'
import { constants as fsConstants, createWriteStream, type WriteStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, readdir, readFile, realpath, rm, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import * as yauzl from 'yauzl'
import * as yazl from 'yazl'
import { consoleName } from './consoles'
import { findBootPartition, gamesPartitions } from './scan'
import { isSaveFileName } from './saves'
import type {
  BackupOutcome,
  BackupPlan,
  BackupProgress,
  BackupSummary,
  Drive,
  Partition
} from './types'

/** Start-up files are small text and hardware files. Anything bigger that matches is not a start-up file. */
const BOOT_EXTENSIONS = ['.dtb', '.orig', '.tony', '.ini', '.conf', '.cfg', '.txt', '.bmp']
const MAX_BOOT_BYTES = 16 * 1024 * 1024
/** Files up to this size are read into memory, one at a time. Bigger files are listed as missed. */
const MAX_READ_BYTES = 64 * 1024 * 1024
const SAVE_FOLDERS_UNDER_PSP = new Set(['savedata', 'ppsspp_state'])
const NAME_SUFFIX = ' incomplete.zip'
const MAX_NAME_TRIES = 10_000
const RM_OPTIONS = { force: true, maxRetries: 5, retryDelay: 100 } as const

/** One file the backup will try to copy. */
interface Item {
  abs: string
  zipPath: string
}

interface Collected {
  boot: Item[]
  saves: (Item & { console: string })[]
  /** Paths that could not be listed or read. */
  missed: string[]
}

class Failure extends Error {
  constructor(readonly reason: 'card-removed' | 'disk-full' | 'unsafe-folder' | 'other') {
    super(reason)
  }
}

/** Counts what a backup would hold. Only reads. */
export async function planBackup(drive: Drive): Promise<BackupPlan> {
  const notes: string[] = []
  const collected = await collect(drive)
  if (collected.missed.length > 0) {
    notes.push("Some folders on this card couldn't be read, so these counts may be low.")
  }

  const bootBytes = sum(await sizesOf(collected.boot))
  const saveBytes = sum(await sizesOf(collected.saves))
  const byConsole = new Map<string, { folder: string; name: string; files: number }>()
  for (const save of collected.saves) {
    const entry = byConsole.get(save.console) ?? {
      folder: save.console,
      name: consoleName(save.console),
      files: 0
    }
    entry.files++
    byConsole.set(save.console, entry)
  }

  if (collected.boot.length === 0) notes.push('No start-up files were found on this card.')
  if (collected.saves.length === 0) {
    notes.push("No saves were found. Some emulators may keep them where this computer can't look.")
  }

  return {
    boot: { files: collected.boot.length, bytes: bootBytes },
    saves: {
      files: collected.saves.length,
      bytes: saveBytes,
      byConsole: [...byConsole.values()].sort((a, b) => a.name.localeCompare(b.name))
    },
    notes
  }
}

/** Saves boot files and game saves into one new zip inside vaultFolder. Never writes to the card. */
export async function createBackup(
  drive: Drive,
  vaultFolder: string,
  onProgress: (progress: BackupProgress) => void = () => {}
): Promise<BackupOutcome> {
  let partial: string | null = null
  let zip: yazl.ZipFile | null = null
  let out: WriteStream | null = null
  let written: Promise<void> | null = null
  try {
    if (await isInsideCard(vaultFolder, drive)) throw new Failure('unsafe-folder')

    const required = await requiredFolders(drive)
    const started = new Date()
    const collected = await collect(drive)
    if (await cardGone(required)) throw new Failure('card-removed')

    const items: Item[] = [...collected.boot, ...collected.saves]
    if (items.length === 0 && collected.missed.length === 0) return { status: 'nothing' }

    await mkdir(vaultFolder, { recursive: true })
    partial = join(vaultFolder, `.${randomBytes(6).toString('hex')}.partial`)

    zip = new yazl.ZipFile()
    out = createWriteStream(partial, { flags: 'wx' })
    written = pipeline(zip.outputStream, out)
    // Rejects as soon as the write fails, so waiting on a file never hangs.
    const writeFailed = new Promise<never>((_, reject) => {
      written!.catch(reject)
    })
    writeFailed.catch(() => {})

    const included: { path: string; size: number; sha256: string }[] = []
    const missed = [...collected.missed]
    let bytes = 0
    for (const [index, item] of items.entries()) {
      if (await cardGone(required)) throw new Failure('card-removed')
      const data = await readWhole(item.abs)
      if (data) {
        // Feed one file at a time: wait until yazl has taken it in before reading the next.
        const source = Readable.from([data])
        zip.addReadStream(source, item.zipPath, { compress: true })
        await Promise.race([once(source, 'end'), writeFailed])
        included.push({ path: item.zipPath, size: data.length, sha256: sha256(data) })
        bytes += data.length
      } else {
        missed.push(item.zipPath)
      }
      onProgress({ done: index + 1, total: items.length })
    }
    if (await cardGone(required)) throw new Failure('card-removed')
    // Nothing usable came off the card: no zip at all.
    if (included.length === 0) throw new Failure('other')

    const manifest = {
      version: 1,
      created: started.toISOString(),
      card: drive.name,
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
  } catch (error) {
    if (error instanceof Failure) return { status: 'failed', reason: error.reason }
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') return { status: 'failed', reason: 'disk-full' }
    return { status: 'failed', reason: 'other' }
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

/** Newest first. An absent vault folder gives an empty list. */
export async function listBackups(vaultFolder: string): Promise<BackupSummary[]> {
  let names: string[]
  try {
    names = await readdir(vaultFolder)
  } catch {
    return []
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
  return rows.map((r) => r.summary)
}

// ---- Finding files ----

/** Folders that must keep existing for the backup to carry on. */
async function requiredFolders(drive: Drive): Promise<string[]> {
  const boot = await findBootPartition(drive)
  const folders = [boot, ...gamesPartitions(drive)].map((p) => p?.mountPath)
  return folders.filter((f): f is string => typeof f === 'string')
}

/** Lists what would be backed up. Folders and files that can't be read go to `missed`; nothing here throws for them. */
async function collect(drive: Drive): Promise<Collected> {
  const missed: string[] = []
  const boot: Item[] = []
  const bootPartition: Partition | undefined = await findBootPartition(drive)
  if (bootPartition?.mountPath) {
    for (const file of await walk(bootPartition.mountPath, ['boot'], missed)) {
      const lower = file.parts[file.parts.length - 1]!.toLowerCase()
      if (!BOOT_EXTENSIONS.some((ext) => lower.endsWith(ext))) continue
      const zipPath = file.parts.join('/')
      const info = await lstat(file.abs).catch(() => null)
      if (!info) missed.push(zipPath)
      else if (!info.isFile()) continue
      else if (info.size > MAX_BOOT_BYTES) missed.push(zipPath)
      else boot.push({ abs: file.abs, zipPath })
    }
  }

  const saves: Collected['saves'] = []
  for (const partition of gamesPartitions(drive)) {
    const root = partition.mountPath!
    const label = partition.label!
    const top = await readdir(root, { withFileTypes: true }).catch(() => {
      missed.push(`saves/${label}`)
      return null
    })
    // Every top-level folder counts, known console or not. Only symbolic links and leftovers are skipped.
    for (const entry of top ?? []) {
      if (!entry.isDirectory() || skipTopFolder(entry.name)) continue
      const files = await walk(join(root, entry.name), ['saves', label, entry.name], missed)
      for (const file of files) {
        if (!isSavePath(file.parts.slice(2))) continue
        saves.push({ abs: file.abs, zipPath: file.parts.join('/'), console: entry.name })
      }
    }
  }
  return { boot, saves, missed }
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
  return name.startsWith('._') || name === '.DS_Store' || name === 'System Volume Information'
}

/** Top-level folders that are never save folders: Windows system folders and anything hidden. */
function skipTopFolder(name: string): boolean {
  const lower = name.toLowerCase()
  return name.startsWith('.') || lower === 'system volume information' || lower === '$recycle.bin'
}

/** `parts` is the path inside the console folder, starting with the console folder's own name. */
function isSavePath(parts: string[]): boolean {
  if (isSaveFileName(parts[parts.length - 1]!)) return true
  // Everything inside a SAVEDATA or PPSSPP_STATE folder under psp counts, whatever the file is called.
  const inside = parts.slice(1, -1).map((p) => p.toLowerCase())
  return parts[0]!.toLowerCase() === 'psp' && inside.some((p) => SAVE_FOLDERS_UNDER_PSP.has(p))
}

async function sizesOf(items: Item[]): Promise<number[]> {
  return Promise.all(items.map((i) => lstat(i.abs).then((s) => s.size).catch(() => 0)))
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0)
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

/** Resolves links in the longest part of a path that exists, then adds the rest back on. */
async function realpathOfNearest(path: string): Promise<string> {
  let current = path
  const rest: string[] = []
  for (;;) {
    try {
      const real = await realpath(current)
      return rest.length ? join(real, ...rest.reverse()) : real
    } catch {
      const parent = dirname(current)
      if (parent === current) return path
      rest.push(basename(current))
      current = parent
    }
  }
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
    if (!before.isFile() || before.size > MAX_READ_BYTES) return null
    const data = await readFile(path)
    const after = await stat(path)
    if (data.length !== before.size || after.size !== before.size) return null
    return data
  } catch {
    return null
  }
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
async function verify(
  path: string,
  expected: { path: string; size: number; sha256: string }[],
  manifestSha: string
): Promise<void> {
  const wanted = new Map(expected.map((f) => [f.path, f]))
  const seen = new Set<string>()
  const zip = await openZip(path)
  try {
    let entries = 0
    for (let entry = await nextEntry(zip); entry; entry = await nextEntry(zip)) {
      entries++
      const got = await hashEntry(zip, entry)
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
    try {
      zip.close()
    } catch {
      // Already closed.
    }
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

function hashEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<{ size: number; sha256: string }> {
  return new Promise((resolvePromise, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error) return reject(error)
      const hash = createHash('sha256')
      let size = 0
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length
        hash.update(chunk)
      })
      stream.on('error', reject)
      stream.on('end', () => resolvePromise({ size, sha256: hash.digest('hex') }))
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
