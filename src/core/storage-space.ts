import { lstat, readdir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { consoleInfo, consoleName } from './consoles'
import { isSaveFileName } from './saves'

/*
 * Counts what uses the space in one folder tree, by console folder and by file type. Read only.
 * Links are never followed. Hidden files (such as macOS "._" files) are counted. Sizes are file sizes
 * (what a folder's Properties window adds up), not disk blocks.
 */

export const STUDIO_FOLDER = '.rk3326-studio'
export const SPACE_TYPES = ['games', 'artwork', 'videos', 'saves', 'other'] as const
export type SpaceType = (typeof SPACE_TYPES)[number]

/** How many of the largest files are kept for each console. */
export const LARGEST_PER_CONSOLE = 20
/** Deeper than this is not counted, and the report says so. Stops a strange card from running on for ever. */
const MAX_DEPTH = 32

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.avi', '.webm', '.mov', '.m4v', '.flv', '.wmv'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tga', '.psd'])

export type TypeTotals = Record<SpaceType, number>

export interface LargeFile {
  /** Path inside the console folder, with "/". */
  name: string
  bytes: number
  type: SpaceType
}

export interface ConsoleSpace {
  folder: string
  name: string
  bytes: number
  files: number
  byType: TypeTotals
  largest: LargeFile[]
}

export interface SpaceReport {
  /** Known console folders, largest first. */
  consoles: ConsoleSpace[]
  /** Everything except the app's own folder, by type. */
  byType: TypeTotals
  /** Other folders and loose files at the top of the tree. */
  other: { bytes: number; files: number }
  /** The app's own folder: games it has set aside, and its notes. Can be put back or copied off. */
  setAside: { bytes: number; files: number } | null
  /** Everything counted, including the app's own folder. */
  total: { bytes: number; files: number }
  /** Plain sentences about anything that could not be counted, so totals are never silently short. */
  notes: string[]
  /** False when something could not be counted. */
  complete: boolean
  topFolders: number
}

/** Free and used space for the part that was measured. Null where the computer didn't say. */
export interface SpaceDisk {
  /** The whole card, or the disk that holds the folder. */
  capacity: number | null
  /** Free space on the games partition, or on the disk that holds the folder. */
  free: number | null
  used: number | null
  /** Card only: the card's capacity less the games partition. Null when either size is unknown. */
  outsideGames: number | null
}

/** What the window receives. It never carries a computer path. */
export type SpaceOutcome =
  | { status: 'done'; source: 'card' | 'folder'; disk: SpaceDisk; report: SpaceReport }
  /** The card or folder could not be read, most likely because it was taken out. */
  | { status: 'unreadable'; source: 'card' | 'folder' }
  | { status: 'no-games-partition' }
  | { status: 'nothing-chosen' }

export interface MeasureOptions {
  signal: AbortSignal
  progress?: (done: number, total: number) => void
}

/** Thrown when the top folder itself can't be read, such as when the card has been taken out. */
export class RootUnreadable extends Error {
  constructor() {
    super('The folder could not be read.')
    this.name = 'RootUnreadable'
  }
}

export function emptyTypes(): TypeTotals {
  return { games: 0, artwork: 0, videos: 0, saves: 0, other: 0 }
}

/** Which type a file counts as, from its name and the console it sits in. */
export function classify(fileName: string, folder: string | null): SpaceType {
  // A "._" file is a Mac leftover that holds the same kind of data as the file it belongs to.
  const name = fileName.startsWith('._') ? fileName.slice(2) : fileName
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot > 0 ? lower.slice(dot) : ''
  if (isSaveFileName(name)) return 'saves'
  if (VIDEO_EXTENSIONS.has(ext)) return 'videos'
  if (IMAGE_EXTENSIONS.has(ext)) return 'artwork'
  if (folder !== null && ext && consoleInfo(folder)?.extensions.includes(ext)) return 'games'
  return 'other'
}

/** Measures one folder tree. Throws RootUnreadable when the top folder can't be read. */
export async function measureSpace(root: string, options: MeasureOptions): Promise<SpaceReport> {
  const { signal, progress } = options
  let topEntries
  try {
    topEntries = await readdir(root, { withFileTypes: true })
  } catch {
    throw new RootUnreadable()
  }
  const notes: string[] = []
  const counter = { links: 0, unreadable: 0, tooDeep: 0 }
  const topFolders = topEntries.filter((e) => e.isDirectory())
  const report: SpaceReport = {
    consoles: [],
    byType: emptyTypes(),
    other: { bytes: 0, files: 0 },
    setAside: null,
    total: { bytes: 0, files: 0 },
    notes,
    complete: true,
    topFolders: topFolders.length
  }

  let done = 0
  progress?.(0, topFolders.length)
  const topLevel = [...topEntries].sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of topLevel) {
    signal.throwIfAborted()
    if (entry.isSymbolicLink()) {
      counter.links++
      continue
    }
    if (entry.isDirectory() && entry.name === STUDIO_FOLDER) {
      const tally = { bytes: 0, files: 0 }
      await walk(join(root, entry.name), '', null, tally, undefined, signal, counter, notes, `The app's folder`)
      report.setAside = tally
    } else if (entry.isDirectory()) {
      const info = consoleInfo(entry.name)
      if (info) {
        const tally = { bytes: 0, files: 0 }
        const byType = emptyTypes()
        const largest: LargeFile[] = []
        await walk(join(root, entry.name), '', entry.name, tally, { byType, largest }, signal, counter, notes, info.name)
        report.consoles.push({
          folder: entry.name,
          name: consoleName(entry.name),
          bytes: tally.bytes,
          files: tally.files,
          byType,
          largest
        })
        addTypes(report.byType, byType)
      } else {
        const tally = { bytes: 0, files: 0 }
        await walk(join(root, entry.name), '', null, tally, undefined, signal, counter, notes, 'A folder')
        report.other.bytes += tally.bytes
        report.other.files += tally.files
        report.byType.other += tally.bytes
      }
    } else if (entry.isFile()) {
      const size = await fileSize(join(root, entry.name))
      if (size === null) {
        counter.unreadable++
      } else {
        report.other.bytes += size
        report.other.files++
        report.byType.other += size
      }
    }
    done++
    progress?.(done, topFolders.length)
  }

  report.consoles.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  report.total = {
    bytes: report.consoles.reduce((s, c) => s + c.bytes, 0) + report.other.bytes + (report.setAside?.bytes ?? 0),
    files: report.consoles.reduce((s, c) => s + c.files, 0) + report.other.files + (report.setAside?.files ?? 0)
  }

  if (counter.unreadable > 0) notes.push(`${counter.unreadable.toLocaleString()} files couldn't be read, so the totals may be short.`)
  if (counter.tooDeep > 0) notes.push('Some folders are nested too deeply to count, so the totals may be short.')
  if (counter.links > 0) {
    notes.push(
      `${counter.links.toLocaleString()} links were skipped and not followed. Their files are not counted here.`
    )
  }
  report.complete = counter.unreadable === 0 && counter.tooDeep === 0
  return report
}

interface Tally {
  bytes: number
  files: number
}

interface Detail {
  byType: TypeTotals
  largest: LargeFile[]
}

/**
 * Walks one folder with a stack, so deep trees are fine. `folder` is the console folder name (for classifying),
 * or null for anything else. `detail` is only given for consoles.
 */
async function walk(
  start: string,
  startRel: string,
  folder: string | null,
  tally: Tally,
  detail: Detail | undefined,
  signal: AbortSignal,
  counter: { links: number; unreadable: number; tooDeep: number },
  notes: string[],
  label: string
): Promise<void> {
  const stack: { abs: string; rel: string; depth: number }[] = [{ abs: start, rel: startRel, depth: 0 }]
  const unreadableNoted = new Set<string>()
  while (stack.length > 0) {
    signal.throwIfAborted()
    const here = stack.pop()!
    let entries
    try {
      entries = await readdir(here.abs, { withFileTypes: true })
    } catch {
      counter.unreadable++
      if (!unreadableNoted.has(label)) {
        unreadableNoted.add(label)
        notes.push(`${label} couldn't be read in full, so its total may be short.`)
      }
      continue
    }
    for (const entry of entries) {
      signal.throwIfAborted()
      const abs = join(here.abs, entry.name)
      const rel = here.rel ? posix.join(here.rel, entry.name) : entry.name
      if (entry.isSymbolicLink()) {
        counter.links++
        continue
      }
      if (entry.isDirectory()) {
        if (here.depth + 1 > MAX_DEPTH) counter.tooDeep++
        else stack.push({ abs, rel, depth: here.depth + 1 })
        continue
      }
      if (!entry.isFile()) continue
      const size = await fileSize(abs)
      if (size === null) {
        counter.unreadable++
        continue
      }
      tally.bytes += size
      tally.files++
      if (detail) {
        const type = classify(entry.name, folder)
        detail.byType[type] += size
        insertLargest(detail.largest, { name: rel, bytes: size, type })
      }
    }
  }
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const info = await lstat(path)
    return info.isFile() ? info.size : null
  } catch {
    return null
  }
}

/** Keeps the largest files only, biggest first. */
function insertLargest(list: LargeFile[], file: LargeFile): void {
  if (list.length >= LARGEST_PER_CONSOLE && file.bytes <= list[list.length - 1]!.bytes) return
  let at = list.length
  while (at > 0 && list[at - 1]!.bytes < file.bytes) at--
  list.splice(at, 0, file)
  if (list.length > LARGEST_PER_CONSOLE) list.pop()
}

function addTypes(into: TypeTotals, from: TypeTotals): void {
  for (const type of SPACE_TYPES) into[type] += from[type]
}
