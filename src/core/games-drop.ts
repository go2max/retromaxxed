/**
 * Checks and sorts what is dropped on the Games tab: files and folders from the computer.
 *
 * The window never sees a path. The preload reads the paths from the drop and sends them to the main process, which
 * calls the functions here. Folders are walked in the main process with the limits below. Nothing is copied here:
 * the copy is planned and done by the "Add games" engine (game-import.ts, tools/game-importer.ts).
 */
import type { ConsoleInfo } from './consoles'

/** Most entries one drop may hold (files and folders counted together). */
export const MAX_DROP_ENTRIES = 2000
/** Most files one drop may bring in, from all its folders together. */
export const MAX_DROP_FILES = 2000
/** How many folders deep a dropped folder is walked. Deeper folders are left alone and counted. */
export const MAX_DROP_DEPTH = 6
/** Longest path accepted. Longer than any path Windows or macOS hands over. */
const MAX_PATH = 4096

export type DropList = { ok: true; paths: string[] } | { ok: false; reason: string }

/** Accepts a list of plain absolute paths. Anything else is refused as a whole, with one sentence, and nothing is read. */
export function parseDropPaths(raw: unknown): DropList {
  if (!Array.isArray(raw)) return { ok: false, reason: 'Drop games from the computer.' }
  if (raw.length === 0) return { ok: false, reason: 'Nothing was dropped.' }
  if (raw.length > MAX_DROP_ENTRIES) return { ok: false, reason: `Drop ${MAX_DROP_ENTRIES} things or fewer at a time.` }
  const paths: string[] = []
  for (const p of raw) {
    if (typeof p !== 'string' || !isPlainAbsolute(p)) return { ok: false, reason: "Some of those couldn't be read, so nothing was added." }
    paths.push(p)
  }
  return { ok: true, paths }
}

/** A path that starts at a root: "/", "C:\" or "C:/", or a network share "\\". No parts that go up, no line breaks. */
export function isPlainAbsolute(p: string): boolean {
  if (p.length === 0 || p.length > MAX_PATH || p.includes('\0') || p.includes('\n') || p.includes('\r')) return false
  if (/(^|[\\/])\.\.([\\/]|$)/.test(p)) return false
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

/**
 * True when a dropped path is on the card (or is the card). Compared with "/" and lower case, so a Windows path and a
 * card path match. An empty card path would match everything, so it counts as on the card.
 */
export function isOnCard(path: string, cardRoots: string[]): boolean {
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const p = norm(path)
  return cardRoots.some((root) => {
    const r = norm(root)
    if (r === '') return true
    return p === r || p.startsWith(`${r}/`)
  })
}

/** Names of the files and folders that are never games: hidden files, system files, macOS leftovers. Null when not one. */
export function leftOutName(name: string): string | null {
  if (name.startsWith('.') || name === '__MACOSX') return 'hidden or system files'
  if (/^(thumbs\.db|desktop\.ini|\$recycle\.bin|system volume information)$/i.test(name)) return 'hidden or system files'
  return null
}

/** Letters and digits only, lower case: "Game Boy Advance" and "gameboyadvance" are the same key. */
function key(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * The console a folder name points to, such as "gba" or "Game Boy Advance". Null when no console has that name.
 * Used only to decide between consoles that share a file type; never on its own.
 */
export function consoleForFolderName(folderName: string, consoles: ConsoleInfo[]): string | null {
  const want = key(folderName)
  if (want === '') return null
  const exact = consoles.find((c) => c.folder === folderName.toLowerCase())
  if (exact) return exact.folder
  const byName = consoles.find((c) => key(c.name) === want || key(c.folder.split('/').pop() ?? '') === want)
  return byName ? byName.folder : null
}

/** Types that are mostly notes, pictures and programs of the computer, though a console or two uses them as well. */
const EVERYDAY_TYPES = new Set(['.txt', '.dat', '.conf', '.png', '.exe', '.com', '.bat', '.sh'])

/**
 * Whether a dropped file can be a game. An everyday type only counts in a folder named for a console that uses it:
 * otherwise each readme or cover picture in a dropped folder would become a question, or a game of the wrong console.
 */
export function isDroppedGame(name: string, folderHint: string | null, foldersForExt: (ext: string) => string[]): boolean {
  if (/^(readme|license|changelog)(\.|$)/i.test(name)) return false
  const dot = name.lastIndexOf('.')
  const ext = dot < 0 ? '' : name.slice(dot).toLowerCase()
  const folders = foldersForExt(ext)
  if (folders.length === 0) return false
  return !EVERYDAY_TYPES.has(ext) || (folderHint !== null && folders.includes(folderHint))
}

/** What the walk gets from the computer. Implemented with node:fs in the main process, faked in the tests. */
export interface DropIo {
  /** The kind of a path, read without following a link. Null when it can't be read. */
  lstat(path: string): Promise<{ kind: 'file' | 'dir' | 'link' | 'other' } | null>
  /** The names in a folder. Null when it can't be read. */
  readdir(path: string): Promise<string[] | null>
}

export interface StagedFile {
  /** Computer path. Kept in the main process; never sent to the window. */
  abs: string
  name: string
  /** The console folder named by the nearest folder above the file, or null. */
  folderHint: string | null
}

export interface LeftOut {
  /** A plain reason, such as "hidden or system files". */
  reason: string
  count: number
}

export interface WalkResult {
  files: StagedFile[]
  leftOut: LeftOut[]
  /** True when the walk stopped at the file limit, so more files were not looked at. */
  stoppedAtLimit: boolean
}

/**
 * Walks the dropped paths. Folders go down to MAX_DROP_DEPTH; links, devices, hidden files and files no console uses
 * are counted and left out, never reported one by one. Each file keeps the console of the nearest folder whose name
 * matches one. Reads one folder at a time, so the number of open things stays small.
 */
export async function walkDrop(
  paths: string[],
  io: DropIo,
  consoles: ConsoleInfo[],
  usable: (name: string, folderHint: string | null) => boolean
): Promise<WalkResult> {
  const files: StagedFile[] = []
  const left = new Map<string, number>()
  let stoppedAtLimit = false
  const leave = (reason: string): void => {
    left.set(reason, (left.get(reason) ?? 0) + 1)
  }

  const addFile = (abs: string, name: string, hint: string | null) => {
    if (files.length >= MAX_DROP_FILES) {
      stoppedAtLimit = true
      return
    }
    const why = leftOutName(name)
    if (why) return leave(why)
    if (!usable(name, hint)) return leave('files that are not games')
    files.push({ abs, name, folderHint: hint })
  }

  const walkFolder = async (abs: string, depth: number, hint: string | null): Promise<void> => {
    if (stoppedAtLimit) return
    if (depth > MAX_DROP_DEPTH) return leave('folders nested too deeply')
    const names = await io.readdir(abs)
    if (names === null) return leave("folders that couldn't be read")
    for (const name of names) {
      if (stoppedAtLimit) return
      const child = `${abs}/${name}`
      if (leftOutName(name)) {
        leave(leftOutName(name)!)
        continue
      }
      const info = await io.lstat(child)
      if (info === null) {
        leave("files that couldn't be read")
      } else if (info.kind === 'link') {
        leave('links, which are never followed')
      } else if (info.kind === 'other') {
        leave('devices and other special files')
      } else if (info.kind === 'dir') {
        await walkFolder(child, depth + 1, consoleForFolderName(name, consoles) ?? hint)
      } else {
        addFile(child, name, hint)
      }
    }
  }

  for (const p of paths) {
    if (stoppedAtLimit) break
    const name = p.split(/[\\/]/).pop() ?? p
    const info = await io.lstat(p)
    if (info === null) leave("files that couldn't be read")
    else if (info.kind === 'link') leave('links, which are never followed')
    else if (info.kind === 'other') leave('devices and other special files')
    else if (info.kind === 'dir') {
      const why = leftOutName(name)
      if (why) leave(why)
      else await walkFolder(p, 1, consoleForFolderName(name, consoles))
    } else addFile(p, name, null)
  }
  if (stoppedAtLimit) leave(`more than ${MAX_DROP_FILES} files, which are not looked at`)
  const leftOut = [...left].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count)
  return { files, leftOut, stoppedAtLimit }
}

/** "14 other files are left alone" and the reasons, in one plain line. Null when nothing was left out. */
export function leftOutLine(leftOut: LeftOut[]): string | null {
  const total = leftOut.reduce((n, l) => n + l.count, 0)
  if (total === 0) return null
  const noun = total === 1 ? 'file' : 'files'
  return `${total} other ${noun} ${total === 1 ? 'is' : 'are'} left alone.`
}
