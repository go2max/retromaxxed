import { constants, type Dirent } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileRefusal } from './changes'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * Mac leftover files. macOS writes hidden helper files to a card when it copies files to it. Those named "._" hold
 * extra details for a file (AppleDouble). A real one starts with the Mac marker 00 05 16 07; a "._" file without it
 * is a real file and is never touched. The others are .DS_Store (Finder's window settings) and folders macOS makes
 * for itself. The handheld lists the "._" files as broken games.
 *
 * Only reads: nothing here changes the card. Moves go through planFiles and applyPlan in changes.ts, so History can
 * put them back. Nothing is deleted.
 */

/** The first four bytes of a file written by macOS for its extra details. */
export const APPLE_DOUBLE_MARK = Buffer.from([0x00, 0x05, 0x16, 0x07])
/** macOS's own folders. Left alone: macOS makes them again. Compared in lower case. */
const SYSTEM_FOLDERS = new Set(['.spotlight-v100', '.trashes', '.fseventsd', '.temporaryitems'])
/** Folders a zip or Mac archive leaves behind. Only the leftover files inside are set aside. Compared in lower case. */
const MAC_RESOURCE_FOLDER = '__macosx'
/** The app's own holding folder on the card. Never walked, so set-aside files are not found again. */
const STUDIO_FOLDER = '.rk3326-studio'
const DS_STORE = '.ds_store'
const MAX_DEPTH = 16
/** Most entries counted when sizing a folder. Past this the size is shown as "at least". */
const MAX_SIZE_ENTRIES = 50_000

export interface LeftoverFile {
  /** Path inside the games partition, "/" separated. Card paths never leave the main process. */
  path: string
  /** The folder the file is in, relative to the games partition. Empty for the top folder. */
  folder: string
  name: string
  bytes: number
  kind: 'apple-double' | 'ds-store'
}

export interface LeftoverFolder {
  path: string
  /** The folder it is in, relative to the games partition. Empty for the top folder. */
  folder: string
  name: string
  files: number
  bytes: number
  /** True when the count stopped early, so the real size is larger. */
  partial: boolean
  kind: 'system' | 'mac-resource'
}

export interface LeftoverKept {
  path: string
  /** A full sentence for the person, saying why the file stays where it is. */
  text: string
}

export interface LeftoverScan {
  /** Files to set aside, sorted by path. */
  files: LeftoverFile[]
  folders: LeftoverFolder[]
  /** Files that look like leftovers but must stay where they are, with the reason. */
  kept: LeftoverKept[]
  /** Plain sentences about anything that couldn't be checked. */
  notes: string[]
}

interface WalkState {
  files: LeftoverFile[]
  folders: LeftoverFolder[]
  kept: LeftoverKept[]
  notes: Set<string>
  deepest: boolean
}

/**
 * Finds the leftover files on the card's games partition. Reads the card only. A card with no games partition, or
 * with more than one, is not checked, and the notes say so.
 */
export async function findMacLeftovers(drive: Drive, options: { signal?: AbortSignal } = {}): Promise<LeftoverScan> {
  const safety = checkDrive(drive)
  if (!safety.ok) return emptyScan([safety.reason])
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return emptyScan(["The games partition couldn't be found."])
  if (partitions.length > 1) return emptyScan(['This card has more than one games partition, so nothing was checked.'])
  const root = partitions[0]!.mountPath!

  const state: WalkState = { files: [], folders: [], kept: [], notes: new Set(), deepest: false }
  await walk(root, '', 0, state, options.signal)
  if (state.deepest) state.notes.add('Some folders are nested too deeply to check, so they were skipped.')
  state.files.sort((a, b) => byPath(a.path, b.path))
  state.folders.sort((a, b) => byPath(a.path, b.path))
  return { files: state.files, folders: state.folders, kept: state.kept, notes: [...state.notes] }
}

/**
 * Checks that each file from an earlier look is still a Mac leftover, and returns the paths that are. A file that
 * has changed since the look (for example, its marker is gone) is left out, and counted in `dropped`.
 */
export async function stillLeftover(drive: Drive, files: LeftoverFile[]): Promise<{ paths: string[]; dropped: number }> {
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return { paths: [], dropped: files.length }
  const root = partitions[0]!.mountPath!
  const paths: string[] = []
  let dropped = 0
  for (const file of files) {
    if (file.kind === 'ds-store') {
      paths.push(file.path)
      continue
    }
    const header = await readHeader(join(root, ...file.path.split('/')))
    if (header?.marked) paths.push(file.path)
    else dropped++
  }
  return { paths, dropped }
}

/** Plain code-unit order, so the list is the same on every computer. */
function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function emptyScan(notes: string[]): LeftoverScan {
  return { files: [], folders: [], kept: [], notes }
}

async function walk(dir: string, rel: string, depth: number, state: WalkState, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Stopped.')
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    state.notes.add(`The folder ${rel === '' ? 'at the top of the card' : rel} couldn't be read, so it was skipped.`)
    return
  }
  for (const entry of entries) {
    const name = entry.name
    const childRel = rel === '' ? name : `${rel}/${name}`
    const abs = join(dir, name)
    const lower = name.toLowerCase()
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      if (lower === STUDIO_FOLDER) continue
      if (SYSTEM_FOLDERS.has(lower) || lower === MAC_RESOURCE_FOLDER) {
        const size = await sizeOf(abs, signal)
        state.folders.push({
          path: childRel,
          folder: rel,
          name,
          files: size.files,
          bytes: size.bytes,
          partial: size.partial,
          kind: SYSTEM_FOLDERS.has(lower) ? 'system' : 'mac-resource'
        })
        // System folders are left alone entirely. Only the leftover files inside __MACOSX are looked at.
        if (SYSTEM_FOLDERS.has(lower)) continue
      }
      if (depth >= MAX_DEPTH) state.deepest = true
      else await walk(abs, childRel, depth + 1, state, signal)
      continue
    }
    if (!entry.isFile()) continue
    const isDs = lower === DS_STORE
    const isApple = name.startsWith('._')
    if (!isDs && !isApple) continue

    const refusal = fileRefusal(childRel)
    if (refusal !== null) {
      state.kept.push({ path: childRel, text: `${name} ${refusal}, so it stays where it is.` })
      continue
    }
    if (isDs) {
      const size = await readStat(abs)
      if (size === null) state.kept.push({ path: childRel, text: `${name} couldn't be checked, so it stays where it is.` })
      else state.files.push({ path: childRel, folder: rel, name, bytes: size, kind: 'ds-store' })
      continue
    }
    const header = await readHeader(abs)
    if (header === null) state.kept.push({ path: childRel, text: `${name} couldn't be checked, so it stays where it is.` })
    else if (!header.marked) {
      state.kept.push({ path: childRel, text: `${name} doesn't start with the Mac marker, so it is a real file and stays where it is.` })
    } else state.files.push({ path: childRel, folder: rel, name, bytes: header.size, kind: 'apple-double' })
  }
}

/** The file's size and whether it starts with the Mac marker. Null when it can't be read. Reads four bytes only. */
async function readHeader(abs: string): Promise<{ size: number; marked: boolean } | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const info = await handle.stat()
    if (!info.isFile()) return null
    if (info.size < APPLE_DOUBLE_MARK.length) return { size: info.size, marked: false }
    const buffer = Buffer.alloc(APPLE_DOUBLE_MARK.length)
    const { bytesRead } = await handle.read(buffer, 0, APPLE_DOUBLE_MARK.length, 0)
    return { size: info.size, marked: bytesRead === APPLE_DOUBLE_MARK.length && buffer.equals(APPLE_DOUBLE_MARK) }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function readStat(abs: string): Promise<number | null> {
  try {
    const info = await lstat(abs)
    return info.isFile() ? info.size : null
  } catch {
    return null
  }
}

/** Counts the files and bytes under a folder, without following links. */
async function sizeOf(dir: string, signal?: AbortSignal): Promise<{ files: number; bytes: number; partial: boolean }> {
  let files = 0
  let bytes = 0
  let seen = 0
  const stack = [dir]
  while (stack.length > 0) {
    if (signal?.aborted) throw new Error('Stopped.')
    const current = stack.pop()!
    let entries: Dirent[]
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return { files, bytes, partial: true }
    }
    for (const entry of entries) {
      if (++seen > MAX_SIZE_ENTRIES) return { files, bytes, partial: true }
      if (entry.isSymbolicLink()) continue
      const abs = join(current, entry.name)
      if (entry.isDirectory()) stack.push(abs)
      else if (entry.isFile()) {
        const size = await readStat(abs)
        if (size !== null) {
          files++
          bytes += size
        }
      }
    }
  }
  return { files, bytes, partial: false }
}
