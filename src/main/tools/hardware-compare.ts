/**
 * Look inside hardware files: opens device tree (DTB) files from the card's start-up partition, from a backup
 * in the Backups folder, or from a file the person picks, and compares two of them. Reads only, except that
 * "save" writes a text report to a place the person picks (never onto the card).
 */
import { randomUUID } from 'node:crypto'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import * as yauzl from 'yauzl'
import { listBackups } from '../../core/backup'
import {
  compareInspections,
  inspect,
  MAX_INSPECT_BYTES,
  reportText,
  viewOf,
  whyNotDtb,
  type FileView,
  type Inspection
} from '../../core/dtb-inspect'
import rawSignatures from '../../../data/dtb-signatures.json'
import { lookupBytes, readSignatureDb, type Lookup, type SignatureTable } from '../../core/dtb-signatures'
import { findBootPartition, scanBoot } from '../../core/scan'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

/** Files kept for compare and save. The window holds handles, not bytes. */
const MAX_LOADED = 6
/** Differences sent to the window in one go. A real pair of files has a few thousand at most. */
const MAX_DIFFERENCES = 20_000
/** Zip entries we will look through in one backup. */
const MAX_ZIP_ENTRIES = 20_000
/** Start-up files listed per backup. */
const MAX_LISTED = 500

const loaded = new Map<string, Inspection>()

function remember(file: Inspection): string {
  const handle = randomUUID()
  loaded.set(handle, file)
  while (loaded.size > MAX_LOADED) {
    const oldest = loaded.keys().next()
    if (oldest.done) break
    loaded.delete(oldest.value)
  }
  return handle
}

function handleOf(value: unknown): Inspection | undefined {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) return undefined
  return loaded.get(value)
}

/** A plain file name: no folders, no dots-only names. Anything else is refused. */
function nameOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 255) return null
  if (/[\\/\0]/.test(value) || value === '.' || value === '..') return null
  return value
}

/** A file name inside a backup zip, which must be a start-up device tree. */
function isBootDtb(name: string): boolean {
  const lower = name.toLowerCase()
  return name.length <= 1024 && lower.startsWith('boot/') && lower.endsWith('.dtb') && !name.endsWith('/')
}

export type LoadProblem =
  | 'missing'
  | 'too-big'
  | 'unreadable'
  | 'not-a-file'
  | 'cut-off'
  | 'not-a-device-tree'
  | 'cancelled'
  | 'on-card'

type LoadResult = { ok: true; file: FileView } | { ok: false; reason: LoadProblem }

async function startUpNames(drive: Drive): Promise<string[]> {
  const boot = await findBootPartition(drive)
  if (!boot?.mountPath) return []
  try {
    return (await scanBoot(boot.mountPath)).dtbs.map((d) => d.name)
  } catch {
    return []
  }
}

/** Reads a plain file, refusing links, folders and anything over the size limit. */
async function readChecked(path: string): Promise<Buffer | LoadProblem> {
  const info = await lstat(path).catch(() => null)
  if (!info) return 'unreadable'
  if (info.isSymbolicLink() || !info.isFile()) return 'not-a-file'
  if (info.size > MAX_INSPECT_BYTES) return 'too-big'
  const bytes = await readFile(path).catch(() => null)
  if (!bytes) return 'unreadable'
  if (bytes.length > MAX_INSPECT_BYTES) return 'too-big'
  return bytes
}

function readAndView(bytes: Buffer, label: string): LoadResult {
  const file = inspect(bytes, label)
  if (!file) return { ok: false, reason: whyNotDtb(bytes) }
  return { ok: true, file: viewOf(file, remember(file)) }
}

// ---- Zip (backup) helpers. Entries are read by name from the zip itself; no path inside a zip is ever used on disk. ----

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

/** The start-up device trees a backup holds, by name and size. Looks at no more than MAX_ZIP_ENTRIES. */
async function backupDtbs(path: string): Promise<{ name: string; size: number }[]> {
  const zip = await openZip(path)
  const found: { name: string; size: number }[] = []
  try {
    for (let seen = 0; seen < MAX_ZIP_ENTRIES; seen++) {
      const entry = await nextEntry(zip)
      if (!entry) break
      if (isBootDtb(entry.fileName) && found.length < MAX_LISTED) found.push({ name: entry.fileName, size: entry.uncompressedSize })
    }
  } finally {
    zip.close()
  }
  return found
}

/** The bytes of one named entry, or 'too-big' when it passes the limit while it is read. */
async function backupEntry(path: string, wanted: string): Promise<Buffer | LoadProblem> {
  const zip = await openZip(path)
  try {
    for (let seen = 0; seen < MAX_ZIP_ENTRIES; seen++) {
      const entry = await nextEntry(zip)
      if (!entry) return 'missing'
      if (entry.fileName !== wanted) continue
      if (entry.uncompressedSize > MAX_INSPECT_BYTES) return 'too-big'
      return await streamEntry(zip, entry)
    }
    return 'missing'
  } finally {
    zip.close()
  }
}

function streamEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer | LoadProblem> {
  return new Promise((resolvePromise, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) return reject(error ?? new Error('entry could not be opened'))
      const chunks: Buffer[] = []
      let total = 0
      let settled = false
      const settle = (action: () => void) => {
        if (settled) return
        settled = true
        action()
      }
      stream.on('data', (chunk: Buffer) => {
        if (settled) return
        total += chunk.length
        if (total > MAX_INSPECT_BYTES) {
          stream.destroy()
          settle(() => resolvePromise('too-big'))
          return
        }
        chunks.push(chunk)
      })
      stream.on('end', () => settle(() => resolvePromise(Buffer.concat(chunks))))
      stream.on('error', (err: Error) => settle(() => reject(err)))
    })
  })
}

/** The backup's zip path, or null. Only names the backup list gives are accepted. */
async function backupPath(vault: string, value: unknown): Promise<string | null> {
  const name = nameOf(value)
  if (!name || !name.toLowerCase().endsWith('.zip')) return null
  const listed = await listBackups(vault)
  return listed.some((b) => b.name === name) ? join(vault, name) : null
}

/** True when `child` is `parent` or inside it. */
function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** One device a file's hash is listed for. Text only: the window shows it as it is. */
export interface DeviceMatch {
  board: string
  screen: string
  system: string
  file: string
  source: string
  confirmedBy: string
}

export interface ScreenFileLine {
  name: string
  status: 'known' | 'unknown' | 'unreadable'
  board?: string
  screen?: string
  /** Every device listed for this hash. Empty unless status is 'known'. */
  matches?: DeviceMatch[]
  reason?: string
}

/**
 * One line per start-up device tree: whether the community list knows it. Reads each file in turn, so only one
 * is held at a time. Returns null when the start-up partition cannot be read at all (never an empty list then).
 */
export async function screenFileStatuses(drive: Drive, table: SignatureTable): Promise<ScreenFileLine[] | null> {
  const boot = await findBootPartition(drive)
  if (!boot?.mountPath) return null
  let names: string[]
  try {
    names = (await scanBoot(boot.mountPath)).dtbs.map((d) => d.name)
  } catch {
    return null
  }
  const lines: ScreenFileLine[] = []
  for (const name of names) {
    const bytes = await readChecked(join(boot.mountPath, name))
    if (typeof bytes === 'string') {
      lines.push({ name, status: 'unreadable', reason: bytes })
      continue
    }
    const result: Lookup = lookupBytes(table, bytes)
    if (result.status === 'known') {
      const e = result.entry
      const match: DeviceMatch = {
        board: e.board,
        screen: e.screen,
        system: e.system,
        file: e.file,
        source: e.source,
        confirmedBy: e.confirmed_by
      }
      lines.push({ name, status: 'known', board: e.board, screen: e.screen, matches: [match] })
    } else if (result.status === 'unknown') {
      lines.push({ name, status: 'unknown' })
    } else {
      lines.push({ name, status: 'unreadable', reason: result.reason })
    }
  }
  return lines
}

const actions: Record<string, ToolAction> = {
  /** Checks each start-up device tree against the community list. Reads only. */
  async screenFiles(context: ToolContext) {
    let table: SignatureTable
    try {
      table = readSignatureDb(rawSignatures)
    } catch {
      return { ok: false, reason: 'database' as const }
    }
    const lines = await screenFileStatuses(context.drive, table)
    return lines ? { ok: true, lines } : { ok: false, reason: 'card-unreadable' as const }
  },

  /** What can be opened right now: the start-up device trees and the backups. Names only. */
  async sources(context: ToolContext) {
    const backups = await listBackups(context.vault)
    return {
      startUp: await startUpNames(context.drive),
      backups: backups.map((b) => ({ name: b.name, created: b.created, complete: b.complete }))
    }
  },

  /** A start-up device tree, by a name the current scan gave. */
  async loadStartUp(context: ToolContext, args: unknown): Promise<LoadResult> {
    const name = nameOf((args as { name?: unknown } | null)?.name)
    if (!name) return { ok: false, reason: 'missing' }
    if (!(await startUpNames(context.drive)).includes(name)) return { ok: false, reason: 'missing' }
    const boot = await findBootPartition(context.drive)
    if (!boot?.mountPath) return { ok: false, reason: 'missing' }
    const bytes = await readChecked(join(boot.mountPath, name))
    if (typeof bytes === 'string') return { ok: false, reason: bytes }
    return readAndView(bytes, `${name} (start-up partition)`)
  },

  /** The start-up device trees inside one backup. */
  async backupFiles(context: ToolContext, args: unknown) {
    const path = await backupPath(context.vault, (args as { backup?: unknown } | null)?.backup)
    if (!path) return { ok: false, reason: 'missing' as LoadProblem }
    return { ok: true, files: await backupDtbs(path) }
  },

  /** One device tree inside a backup, by the name the backup listing gave. */
  async loadBackupFile(context: ToolContext, args: unknown): Promise<LoadResult> {
    const input = (args ?? {}) as { backup?: unknown; file?: unknown }
    const path = await backupPath(context.vault, input.backup)
    if (!path || typeof input.file !== 'string' || !isBootDtb(input.file)) return { ok: false, reason: 'missing' }
    const bytes = await backupEntry(path, input.file)
    if (!Buffer.isBuffer(bytes)) return { ok: false, reason: bytes }
    return readAndView(bytes, `${basename(input.file)} (from a backup)`)
  },

  /** A device tree the person picks. The window never gets the path, only the name and what it holds. */
  async chooseFile(context: ToolContext): Promise<LoadResult> {
    const [picked] = await context.askOpen(['dtb'])
    if (!picked) return { ok: false, reason: 'cancelled' }
    const bytes = await readChecked(picked)
    if (typeof bytes === 'string') return { ok: false, reason: bytes }
    return readAndView(bytes, `${basename(picked)} (chosen file)`)
  },

  /** Differences between two loaded files, by entry. */
  async compare(_context: ToolContext, args: unknown) {
    const input = (args ?? {}) as { a?: unknown; b?: unknown }
    const first = handleOf(input.a)
    const second = handleOf(input.b)
    if (!first || !second) return { ok: false, reason: 'missing' as LoadProblem }
    const result = compareInspections(first, second)
    return {
      ok: true,
      same: result.same,
      total: result.differences.length,
      differences: result.differences.slice(0, MAX_DIFFERENCES)
    }
  },

  /** Saves a text report. The person picks the place; it is refused on the card itself. */
  async save(context: ToolContext, args: unknown) {
    const input = (args ?? {}) as { a?: unknown; b?: unknown }
    const first = handleOf(input.a)
    const second = input.b === undefined ? undefined : handleOf(input.b)
    if (!first || (input.b !== undefined && !second)) return { ok: false, reason: 'missing' as LoadProblem }
    const files = second ? [first, second] : [first]
    const comparison = second ? compareInspections(first, second) : null
    const now = new Date()
    const made = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const text = reportText({ made, files, comparison })
    const path = await context.askSave('hardware-report.txt', ['txt'])
    if (!path) return { ok: false, reason: 'cancelled' as LoadProblem }
    if (context.drive.partitions.some((p) => p.mountPath && isInside(path, p.mountPath))) {
      return { ok: false, reason: 'on-card' as LoadProblem }
    }
    await writeFile(path, text, 'utf8')
    return { ok: true }
  }
}

export const tool: MainTool = { id: 'hardware-compare', actions }
