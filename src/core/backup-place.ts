import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream as realCreateWriteStream } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { TEMP_SUFFIX } from './backup'
import { realpathOfNearest } from './real-path'
import type { Drive } from './types'

/**
 * Where backups and save copies are kept. The app picks the folder with the system's own window; this file
 * checks a candidate, copies the existing copies into it, and checks every file. Paths stay in the main
 * process: the window only gets a short name and the free space.
 *
 * Record paths are built with "/" and never with path.join, so they read the same on Windows.
 */

/** The file that marks a folder as belonging to one computer's app. */
export const PLACE_MARK_FILE = 'rk3326-studio-place.json'

const IGNORE_CASE = process.platform === 'win32' || process.platform === 'darwin'

/** Why a candidate folder can't be used. Each one has its own sentence in the window. */
export type PlaceProblem =
  | 'missing'
  | 'unreadable'
  | 'not-folder'
  | 'link'
  | 'on-card'
  | 'inside-app'
  | 'network'
  | 'not-writable'
  | 'other-computer'
  | 'mark-unreadable'
  | 'overlap'

export interface MountLine {
  mount: string
  type: string
}

export interface PlaceRules {
  /** Folders that are a card or a removable drive the app lists (their mount folders). */
  forbidden: string[]
  /** Folders of the app itself. Only refused when they are not an ancestor of the home folder. */
  appFolders: string[]
  /** This computer's id, from the app's own settings. */
  computer: string
  /** Linux only: the mounts in /proc/mounts, to refuse network shares. */
  mounts?: MountLine[]
  /** The home folder. Used to skip app folders that contain it. */
  home?: string
  /** The folder in use now. The new folder may not be inside it, nor it inside the new one. */
  current?: string
}

export type PlaceCheck =
  | { ok: true; folder: string; freeBytes: number | null; marked: boolean; viaLink: boolean }
  | { ok: false; reason: PlaceProblem }

/** The state of the chosen folder, as the app last found it. */
export type PlaceState =
  | { kind: 'ok'; folder: string; freeBytes: number | null }
  | { kind: 'missing'; folder: string }
  | { kind: 'unusable'; folder: string; reason: string }
  | { kind: 'settings-unreadable' }

/** Folders where a card or a removable drive is mounted, on any system. Refused even when the drive list can't say. */
export const CARD_ROOTS = ['/media', '/run/media', '/mnt', '/Volumes']

/**
 * The mount folders the app must refuse: every partition of each drive that is removable, or whose removable
 * flag is unknown. The system's own drive is never refused, nor an internal drive that says it is not removable.
 */
export function forbiddenMounts(drives: Drive[]): string[] {
  const out: string[] = []
  for (const drive of drives) {
    if (drive.system || drive.removable === false) continue
    for (const partition of drive.partitions) if (partition.mountPath) out.push(partition.mountPath)
  }
  return out
}

/**
 * The folder to use right now, or null. Checked with a plain existence test on every use, so a folder that went
 * away after the last look is never created again. Nothing is written here.
 */
export function readyVault(state: PlaceState, exists: (path: string) => boolean = existsSync): { vault: string | null; state: PlaceState } {
  if (state.kind !== 'ok') return { vault: null, state }
  if (exists(state.folder)) return { vault: state.folder, state }
  return { vault: null, state: { kind: 'missing', folder: state.folder } }
}

/** Network file-system types. A share that is not mounted is "missing"; a mounted one is refused here. */
const NETWORK_TYPES = /^(cifs|smb3?|nfs4?|sshfs|fuse\.sshfs|davfs2?|9p)$/

/** Reads /proc/mounts text into mount points and types. Lines that don't parse are skipped. */
export function parseMounts(text: string): MountLine[] {
  const rows: MountLine[] = []
  for (const line of text.split('\n')) {
    const parts = line.split(' ')
    const [, mount = '', type = ''] = parts
    if (parts.length >= 3) rows.push({ mount: mount.replace(/\\040/g, ' '), type })
  }
  return rows
}

function fold(path: string): string {
  return IGNORE_CASE ? path.toLowerCase() : path
}

/** True when child is parent or inside it. A file-system root only matches itself. */
export function within(child: string, parent: string): boolean {
  const c = fold(resolve(child))
  const p = fold(resolve(parent))
  if (c === p) return true
  if (dirname(p) === p) return false
  return c.startsWith(p.endsWith(sep) ? p : p + sep)
}

function fail(reason: PlaceProblem): PlaceCheck {
  return { ok: false, reason }
}

/** Reads the mark file. Null when there is none; 'unreadable' when it is there but can't be read. */
export async function readPlaceMark(folder: string): Promise<{ computer: string } | null | 'unreadable'> {
  let text: string
  try {
    text = await readFile(`${folder}${sep}${PLACE_MARK_FILE}`, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'
  }
  try {
    const data = JSON.parse(text) as { computer?: unknown }
    return typeof data.computer === 'string' && data.computer.length > 0 ? { computer: data.computer } : 'unreadable'
  } catch {
    return 'unreadable'
  }
}

/** Writes the mark through a temporary name and a rename, so a cut-off write leaves no half mark. */
export async function writePlaceMark(folder: string, computer: string): Promise<void> {
  const target = `${folder}${sep}${PLACE_MARK_FILE}`
  const temp = `${target}${TEMP_SUFFIX}`
  await writeFile(temp, JSON.stringify({ app: 'RK3326 Studio', computer, made: new Date().toISOString() }, null, 2) + '\n')
  await rename(temp, target)
}

/**
 * Checks one candidate folder. Refuses links, network places, folders on a card or removable drive, folders
 * inside the app, folders that can't be written, and folders another computer has marked. A folder that is
 * missing or can't be read says so; it is never treated as empty.
 */
export async function checkPlace(picked: string, rules: PlaceRules): Promise<PlaceCheck> {
  let folder = resolve(picked)
  if (process.platform === 'win32' && folder.startsWith('\\\\')) return fail('network')
  if (process.platform === 'linux' && rules.mounts) {
    const real = await realpathOfNearest(folder)
    let best: MountLine | null = null
    for (const m of rules.mounts) {
      if (within(real, m.mount) && (!best || m.mount.length > best.mount.length)) best = m
    }
    if (best && NETWORK_TYPES.test(best.type)) return fail('network')
  }

  let info
  try {
    info = await lstat(folder)
  } catch (error) {
    return fail((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable')
  }
  // A link (on a Mac, ~/Dropbox is often one) is followed to the real folder, and every check runs on that.
  const viaLink = info.isSymbolicLink()

  let real: string
  try {
    real = await realpath(folder)
    folder = real
    info = await stat(real)
  } catch (error) {
    return fail((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable')
  }
  if (!info.isDirectory()) return fail('not-folder')

  if (CARD_ROOTS.some((root) => within(real, root))) return fail('on-card')
  for (const card of rules.forbidden) {
    if (within(real, await realpathOfNearest(card))) return fail('on-card')
  }
  for (const app of rules.appFolders) {
    const appReal = await realpathOfNearest(app)
    const containsHome = rules.home ? within(rules.home, appReal) : false
    if (!containsHome && within(real, appReal)) return fail('inside-app')
  }
  if (rules.current) {
    const cur = await realpathOfNearest(resolve(rules.current))
    const same = fold(cur) === fold(real)
    if (!same && (within(real, cur) || within(cur, real))) return fail('overlap')
  }

  try {
    const probe = `${folder}${sep}.rk3326-write-${randomBytes(6).toString('hex')}.tmp`
    const handle = await open(probe, 'wx')
    await handle.writeFile('ok')
    await handle.close()
    await unlink(probe)
  } catch {
    return fail('not-writable')
  }

  const mark = await readPlaceMark(folder)
  if (mark === 'unreadable') return fail('mark-unreadable')
  if (mark && mark.computer !== rules.computer) return fail('other-computer')

  const s = await statfs(folder).catch(() => null)
  const freeBytes = s ? Number(s.bavail) * Number(s.bsize) : null
  return { ok: true, folder, freeBytes, marked: mark !== null, viaLink }
}

// ---------------------------------------------------------------- copying

export interface CopyEntry {
  /** Name relative to the old folder, with "/" between names. */
  rel: string
  size: number
}

export interface ListResult {
  files: CopyEntry[]
  /** Things that couldn't be listed or copied, each with the reason in plain words. */
  problems: { rel: string; why: string }[]
  /** Unfinished temporary files, left out on purpose. */
  unfinished: number
}

const BATCH = 200

/** Lists every file under a folder, reading in groups of 200 so thousands of files never open at once. */
export async function listCopyFiles(root: string): Promise<ListResult> {
  const result: ListResult = { files: [], problems: [], unfinished: 0 }
  const pending: { abs: string; rel: string }[] = [{ abs: root, rel: '' }]
  while (pending.length > 0) {
    const here = pending.shift()!
    let names
    try {
      names = await readdir(here.abs, { withFileTypes: true })
    } catch {
      result.problems.push({ rel: here.rel || '/', why: "couldn't read this folder" })
      continue
    }
    for (let i = 0; i < names.length; i += BATCH) {
      const group = names.slice(i, i + BATCH)
      const rows = await Promise.all(
        group.map(async (entry) => {
          const rel = here.rel ? `${here.rel}/${entry.name}` : entry.name
          const abs = `${here.abs}${sep}${entry.name}`
          if (entry.isSymbolicLink()) return { rel, abs, kind: 'link' as const, size: 0 }
          if (entry.isDirectory()) return { rel, abs, kind: 'dir' as const, size: 0 }
          if (!entry.isFile()) return { rel, abs, kind: 'other' as const, size: 0 }
          try {
            return { rel, abs, kind: 'file' as const, size: (await stat(abs)).size }
          } catch {
            return { rel, abs, kind: 'unreadable' as const, size: 0 }
          }
        })
      )
      for (const row of rows) {
        if (row.kind === 'dir') pending.push({ abs: row.abs, rel: row.rel })
        else if (row.kind === 'link') result.problems.push({ rel: row.rel, why: 'a link, not copied' })
        else if (row.kind === 'other') result.problems.push({ rel: row.rel, why: 'not a file or folder, not copied' })
        else if (row.kind === 'unreadable') result.problems.push({ rel: row.rel, why: "couldn't be read" })
        else if (row.rel.endsWith(TEMP_SUFFIX)) result.unfinished += 1
        else result.files.push({ rel: row.rel, size: row.size })
      }
    }
  }
  result.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  return result
}

/** The OS path of a "/"-separated record name under a folder. */
export function onDisk(folder: string, rel: string): string {
  return `${folder}${sep}${rel.split('/').join(sep)}`
}

/** Streams one file to a new file and returns its SHA-256 and byte count. Says which side failed. */
async function copyWithHash(
  src: string,
  dst: string,
  open: typeof realCreateWriteStream
): Promise<{ hash: string; bytes: number; from: 'read' | 'write' | null; error?: NodeJS.ErrnoException }> {
  const hash = createHash('sha256')
  let bytes = 0
  let from: 'read' | 'write' | null = null
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk)
      bytes += chunk.length
      done(null, chunk)
    }
  })
  const reader = createReadStream(src)
  const writer = open(dst)
  // The side that fails first is the cause: pipeline then destroys the other side, which reports its own error.
  reader.on('error', () => {
    if (from === null) from = 'read'
  })
  writer.on('error', () => {
    if (from === null) from = 'write'
  })
  try {
    await pipeline(reader, tap, writer)
    return { hash: hash.digest('hex'), bytes, from: null }
  } catch (error) {
    return { hash: '', bytes, from: from ?? 'write', error: error as NodeJS.ErrnoException }
  }
}

/** The SHA-256 of a whole file, read in chunks. Throws when the file can't be read. */
export async function hashFile(path: string): Promise<{ hash: string; bytes: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer)
    bytes += (chunk as Buffer).length
  }
  return { hash: hash.digest('hex'), bytes }
}

export interface CopyOptions {
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  /** Free bytes in the new place. When the copy needs more, nothing is copied. Null when unknown. */
  freeBytes?: number | null
  /** For tests: the writer used for each file. */
  openWrite?: typeof realCreateWriteStream
}

export interface CopyReport {
  /** Copied this run and checked (size and SHA-256 of the new file match the old one). */
  copied: CopyEntry[]
  /** Already in the new place with the same content, from an earlier run. */
  kept: CopyEntry[]
  problems: { rel: string; why: string }[]
  stopped: 'disk-full' | 'cancelled' | null
  unfinished: number
  files: number
  bytes: number
}

/**
 * Copies every file of the old folder into the new one. Each file is written under a temporary name, read
 * back and compared (size and SHA-256) with the source, and only then renamed. A file that is already in the
 * new place with the same content is kept; a different file there is never overwritten. The old folder is
 * not changed. Stops at the first full disk or cancel; a later run continues where this one stopped.
 */
export async function copyVerified(from: string, to: string, options: CopyOptions = {}): Promise<CopyReport> {
  const listed = await listCopyFiles(from)
  const total = listed.files.reduce((sum, f) => sum + f.size, 0)
  const report: CopyReport = {
    copied: [],
    kept: [],
    problems: [...listed.problems],
    stopped: null,
    unfinished: listed.unfinished,
    files: listed.files.length,
    bytes: total
  }
  if (options.freeBytes !== undefined && options.freeBytes !== null && total > options.freeBytes) {
    report.stopped = 'disk-full'
    return report
  }
  const open = options.openWrite ?? realCreateWriteStream
  let doneBytes = 0
  for (const entry of listed.files) {
    if (options.signal?.aborted) {
      report.stopped = 'cancelled'
      break
    }
    const src = onDisk(from, entry.rel)
    const dst = onDisk(to, entry.rel)
    const existing = await stat(dst).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : 'unreadable' as const))
    if (existing === 'unreadable') {
      report.problems.push({ rel: entry.rel, why: "the new place couldn't be read for this file" })
      continue
    }
    if (existing) {
      const same = existing.isFile() && existing.size === entry.size && (await sameContent(src, dst))
      if (same === 'unreadable') {
        report.problems.push({ rel: entry.rel, why: "couldn't be read to compare with the new copy" })
      } else if (same) {
        report.kept.push(entry)
      } else {
        report.problems.push({ rel: entry.rel, why: 'a different file is already in the new place; not overwritten' })
      }
      doneBytes += entry.size
      options.onProgress?.(doneBytes, total)
      continue
    }
    await mkdir(dirname(dst), { recursive: true })
    const temp = `${dst}${TEMP_SUFFIX}`
    const written = await copyWithHash(src, temp, open)
    if (written.error) {
      await rm(temp, { force: true }).catch(() => {})
      const code = written.error.code
      if (written.from === 'write' && (code === 'ENOSPC' || code === 'EDQUOT')) {
        report.stopped = 'disk-full'
        break
      }
      report.problems.push({
        rel: entry.rel,
        why: written.from === 'read' ? "couldn't be read (a sync app may be keeping it online only)" : "couldn't be written"
      })
      continue
    }
    if (written.bytes !== entry.size) {
      await rm(temp, { force: true }).catch(() => {})
      report.problems.push({ rel: entry.rel, why: 'changed while it was being copied' })
      continue
    }
    const back = await hashFile(temp).catch(() => null)
    if (!back || back.hash !== written.hash || back.bytes !== entry.size) {
      await rm(temp, { force: true }).catch(() => {})
      report.problems.push({ rel: entry.rel, why: "the new copy didn't match the original" })
      continue
    }
    try {
      await rename(temp, dst)
    } catch {
      await rm(temp, { force: true }).catch(() => {})
      report.problems.push({ rel: entry.rel, why: "the new copy couldn't be finished" })
      continue
    }
    report.copied.push(entry)
    doneBytes += entry.size
    options.onProgress?.(doneBytes, total)
  }
  return report
}

/** Compares two files by SHA-256. 'unreadable' when either can't be read. */
async function sameContent(a: string, b: string): Promise<boolean | 'unreadable'> {
  try {
    const [x, y] = await Promise.all([hashFile(a), hashFile(b)])
    return x.hash === y.hash && x.bytes === y.bytes
  } catch {
    return 'unreadable'
  }
}

/**
 * Removes the old copies that were copied and checked. Each one is removed only if the new copy is still
 * there with the same size. Nothing else in the old folder is touched.
 */
export async function removeCopied(oldFolder: string, newFolder: string, copied: CopyEntry[]): Promise<{ removed: number; failed: { rel: string; why: string }[] }> {
  const out = { removed: 0, failed: [] as { rel: string; why: string }[] }
  for (const entry of copied) {
    const newer = await stat(onDisk(newFolder, entry.rel)).catch(() => null)
    if (!newer || !newer.isFile() || newer.size !== entry.size) {
      out.failed.push({ rel: entry.rel, why: 'the new copy is not there any more; kept the old one' })
      continue
    }
    try {
      await unlink(onDisk(oldFolder, entry.rel))
      out.removed += 1
    } catch {
      out.failed.push({ rel: entry.rel, why: "couldn't be removed" })
    }
  }
  return out
}

/** Free bytes of a folder, or null when the system can't say. */
export async function freeSpace(folder: string): Promise<number | null> {
  const s = await statfs(folder).catch(() => null)
  return s ? Number(s.bavail) * Number(s.bsize) : null
}
