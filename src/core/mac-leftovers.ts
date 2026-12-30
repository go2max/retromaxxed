import { constants, type Dirent } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileRefusal } from './changes'
import { TEMP_SUFFIX } from './backup'
import { HALF_RENAMED_NAME } from './ps1-cards'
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
/** The first eight bytes of a .DS_Store written by Finder: 00 00 00 01, then "Bud1". */
export const DS_STORE_MARK = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x42, 0x75, 0x64, 0x31])
/** A "._" file this big or bigger is never treated as a leftover. */
export const MAX_APPLE_DOUBLE_BYTES = 1024 * 1024
/** The exact name Finder uses. Other spellings are not checked. */
const DS_STORE = '.DS_Store'
/** macOS's own folders. Left alone: macOS makes them again. Compared in lower case. */
const SYSTEM_FOLDERS = new Set(['.spotlight-v100', '.trashes', '.fseventsd', '.temporaryitems', 'system volume information', '$recycle.bin'])

/** True for a folder macOS or Windows makes on every card (".Spotlight-V100", "System Volume Information"). */
export function isSystemFolderName(name: string): boolean {
  return SYSTEM_FOLDERS.has(name.toLowerCase())
}
/** Folders a zip or Mac archive leaves behind. Only the leftover files inside are set aside. Compared in lower case. */
const MAC_RESOURCE_FOLDER = '__macosx'
/** The app's own holding folder on the card. Never walked, so set-aside files are not found again. */
const STUDIO_FOLDER = '.rk3326-studio'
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
  /** The file's identity (device and inode) when it was looked at. A file swapped since then is not the same file. */
  ident: string
}

/** An unfinished temporary file this app left behind. Only found when asked for. */
export interface TempFile {
  path: string
  folder: string
  name: string
  bytes: number
  ident: string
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
  /** This app's unfinished temporary files. Empty unless `withTemps` was asked for. */
  temps: TempFile[]
}

interface WalkState {
  files: LeftoverFile[]
  folders: LeftoverFolder[]
  kept: LeftoverKept[]
  temps: TempFile[]
  notes: Set<string>
  deepest: boolean
  withTemps: boolean
  quick: boolean
}

/**
 * Finds the leftover files on the card's games partition. Reads the card only. A card with no games partition, or
 * with more than one, is not checked, and the notes say so.
 */
export async function findMacLeftovers(
  drive: Drive,
  options: { signal?: AbortSignal; withTemps?: boolean; quick?: boolean } = {}
): Promise<LeftoverScan> {
  const safety = checkDrive(drive)
  if (!safety.ok) return emptyScan([safety.reason])
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return emptyScan(["The games partition couldn't be found."])
  if (partitions.length > 1) return emptyScan(['This card has more than one games partition, so nothing was checked.'])
  const root = partitions[0]!.mountPath!

  const state: WalkState = {
    files: [],
    folders: [],
    kept: [],
    temps: [],
    notes: new Set(),
    deepest: false,
    withTemps: options.withTemps === true,
    quick: options.quick === true
  }
  await walk(root, '', 0, state, options.signal)
  if (state.deepest) state.notes.add('Some folders are nested too deeply to check, so they were skipped.')
  state.files.sort((a, b) => byPath(a.path, b.path))
  state.folders.sort((a, b) => byPath(a.path, b.path))
  state.temps.sort((a, b) => byPath(a.path, b.path))
  return { files: state.files, folders: state.folders, kept: state.kept, notes: [...state.notes], temps: state.temps }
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
    const judged = await judgeFile(join(root, ...file.path.split('/')), file.kind)
    // Gone, changed size, or no longer marked: left out, and counted.
    if (judged.ok && judged.bytes === file.bytes) paths.push(file.path)
    else dropped++
  }
  return { paths, dropped }
}

/** Plain code-unit order, so the list is the same on every computer. */
function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function emptyScan(notes: string[]): LeftoverScan {
  return { files: [], folders: [], kept: [], notes, temps: [] }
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
    const leftoverName = name.startsWith('._') || name === DS_STORE
    if (entry.isSymbolicLink()) {
      if (leftoverName) state.kept.push({ path: childRel, text: `${name} is a link, so it is left alone.` })
      continue
    }
    // A memory card left half renamed by the PS1 tool is a person's save: it is put back by that tool, never swept away.
    if (state.withTemps && entry.isFile() && name.endsWith(TEMP_SUFFIX) && !HALF_RENAMED_NAME.test(name) && fileRefusal(childRel) === null) {
      const ident = await identOf(abs)
      if (ident !== null) state.temps.push({ path: childRel, folder: rel, name, bytes: ident.bytes, ident: ident.ident })
      continue
    }
    if (entry.isDirectory()) {
      if (lower === STUDIO_FOLDER) continue
      if (leftoverName) state.kept.push({ path: childRel, text: `${name} is a folder, so it is left alone.` })
      if (SYSTEM_FOLDERS.has(lower) || lower === MAC_RESOURCE_FOLDER) {
        const size = state.quick ? { files: 0, bytes: 0, partial: true } : await sizeOf(abs, signal)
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
    if (!leftoverName) continue
    if (!entry.isFile()) {
      state.kept.push({ path: childRel, text: `${name} is not a plain file, so it is left alone.` })
      continue
    }
    const kind: LeftoverFile['kind'] = name === DS_STORE ? 'ds-store' : 'apple-double'
    const refusal = fileRefusal(childRel)
    if (refusal !== null) {
      state.kept.push({ path: childRel, text: `${name} ${refusal}, so it stays where it is.` })
      continue
    }
    const judged = await judgeFile(abs, kind)
    if (judged.ok) state.files.push({ path: childRel, folder: rel, name, bytes: judged.bytes, kind, ident: judged.ident })
    else state.kept.push({ path: childRel, text: `${name} ${judged.text}, so it is left alone.` })
  }
}

/**
 * Checks one file that has a leftover name. Returns its size when it is a leftover, or the reason (as a phrase)
 * when it must stay. Opens the file without following links, and reads only the first bytes.
 */
async function judgeFile(
  abs: string,
  kind: LeftoverFile['kind']
): Promise<{ ok: true; bytes: number; ident: string } | { ok: false; text: string }> {
  const mark = kind === 'ds-store' ? DS_STORE_MARK : APPLE_DOUBLE_MARK
  const head = await readHead(abs, mark.length)
  if (head === null) return { ok: false, text: "couldn't be checked" }
  if (kind === 'apple-double' && head.size >= MAX_APPLE_DOUBLE_BYTES) return { ok: false, text: 'is 1 MB or bigger' }
  if (!head.bytes.subarray(0, mark.length).equals(mark) || head.bytes.length < mark.length) {
    return { ok: false, text: kind === 'ds-store' ? "doesn't have Finder's marker" : "doesn't start with the Mac marker" }
  }
  return { ok: true, bytes: head.size, ident: head.ident }
}

/** Device and inode as one text, so a swapped file can be told apart from the one that was looked at. */
export function identText(info: { dev: number | bigint; ino: number | bigint }): string {
  return `${info.dev}:${info.ino}`
}

/** A plain file's size and identity, opened without following links. Null when it isn't a plain file. */
export async function identOf(abs: string): Promise<{ bytes: number; ident: string } | null> {
  const head = await readHead(abs, 0)
  return head === null ? null : { bytes: head.size, ident: head.ident }
}

/** The file's size and its first bytes. Null when it can't be opened as a plain file. */
async function readHead(abs: string, length: number): Promise<{ size: number; bytes: Buffer; ident: string } | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const info = await handle.stat()
    if (!info.isFile()) return null
    const buffer = Buffer.alloc(Math.min(length, info.size))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return { size: info.size, bytes: buffer.subarray(0, bytesRead), ident: identText(info) }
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
