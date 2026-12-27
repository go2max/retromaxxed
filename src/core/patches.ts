/*
 * Apply a patch to a game on this computer and save the result as a new file.
 *
 * Never writes to a card, never changes the game or the patch, and never replaces a file. The save goes to a
 * temporary file beside the target, is flushed to disk and read back, and is only then given its name.
 * Everything that can fail is checked before the first byte is written.
 */
import { createHash, randomBytes } from 'node:crypto'
import { link, lstat, open, readFile, realpath, rename, stat, statfs, unlink } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, parse, sep } from 'node:path'
import { applyPatch, describePatch, MAX_OUTPUT_BYTES, PatchError, type PatchInfo } from './patch'
import type { Drive } from './types'

/** Free space kept spare after the copy is written, so the computer does not run out. */
const SPARE_BYTES = 16 * 1024 * 1024
/** Archives are refused by name and by their first bytes. */
const ARCHIVE_NAMES = /\.(zip|7z|rar|gz|tgz|tar|xz|bz2)$/i
const ARCHIVE_STARTS = [Buffer.from('PK\x03\x04', 'latin1'), Buffer.from('7z\xbc\xaf\x27\x1c', 'latin1'), Buffer.from('Rar!', 'latin1'), Buffer.from([0x1f, 0x8b])]

/** Compare paths ignoring letter case on the systems whose file names ignore it by default. */
const IGNORE_CASE = process.platform === 'win32' || process.platform === 'darwin'

/** What the window is shown about a checked pair of files. Names only, never paths. */
export interface PatchPreview {
  game: string
  gameSize: number
  patch: string
  format: string
  checkNote: string
  outputSize: number
  /** Suggested name for the new copy: the game's name with " (patched)" added. */
  saveName: string
}

/** A pair of files that has been checked. The paths stay in the main process. */
export interface PreparedPatch {
  gamePath: string
  patchPath: string
  gameSha: string
  patchSha: string
  info: PatchInfo
  preview: PatchPreview
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function keyOf(path: string): string {
  return IGNORE_CASE ? path.toLowerCase() : path
}

function isInside(child: string, folder: string): boolean {
  const c = keyOf(child)
  const f = keyOf(folder.endsWith(sep) ? folder : folder + sep)
  return c.startsWith(f)
}

function looksArchived(name: string, bytes: Buffer): boolean {
  if (ARCHIVE_NAMES.test(name)) return true
  return ARCHIVE_STARTS.some((start) => bytes.length >= start.length && bytes.subarray(0, start.length).equals(start))
}

/** Reads one input file. Refuses links, archives and anything bigger than maxBytes, before the file is read in full. */
async function readInput(path: string, label: 'game' | 'patch', maxBytes: number): Promise<Buffer> {
  if (!isAbsolute(path)) throw new PatchError('failed', `The ${label} file can't be found.`)
  const info = await lstat(path).catch(() => null)
  if (!info) throw new PatchError('failed', `The ${label} file can't be found.`)
  if (info.isSymbolicLink()) throw new PatchError('failed', `The ${label} is a link, so it can't be used. Choose the file itself.`)
  if (!info.isFile()) throw new PatchError('failed', `The ${label} isn't a file.`)
  if (info.size > maxBytes) {
    throw new PatchError('too-big', `The ${label} is bigger than 256 MB, so it can't be patched here.`)
  }
  const bytes = await readFile(path).catch(() => null)
  if (!bytes) throw new PatchError('failed', `The ${label} file couldn't be read.`)
  if (bytes.length > maxBytes) throw new PatchError('too-big', `The ${label} is bigger than 256 MB, so it can't be patched here.`)
  if (looksArchived(basename(path), bytes)) {
    throw new PatchError(
      'unsupported',
      `This ${label} is inside a zip file or another archive, so it can't be patched here. Extract it first, then choose the file.`
    )
  }
  return bytes
}

/** Name for the new copy: the game's own name with " (patched)" before its extension. */
export function suggestedName(gameName: string): string {
  const { name, ext } = parse(gameName)
  return `${name} (patched)${ext}`
}

/**
 * Checks a game and a patch and works out what the copy will be. Reads both files and builds the copy in memory
 * to prove it can be made, then throws it away. Writes nothing. Throws PatchError with a plain sentence.
 */
export async function preparePatch(gamePath: string, patchPath: string, maxBytes = MAX_OUTPUT_BYTES): Promise<PreparedPatch> {
  const game = await readInput(gamePath, 'game', maxBytes)
  const patch = await readInput(patchPath, 'patch', maxBytes)
  const [gameReal, patchReal] = await Promise.all([realpath(gamePath), realpath(patchPath)])
  if (keyOf(gameReal) === keyOf(patchReal)) throw new PatchError('failed', 'The game and the patch are the same file.')

  const info = describePatch(patch, maxBytes)
  // Throws when the patch is damaged or the game is the wrong version. Nothing is kept from the result but its size.
  const outputSize = applyPatch(game, patch, maxBytes).length
  return {
    gamePath,
    patchPath,
    gameSha: sha256(game),
    patchSha: sha256(patch),
    info,
    preview: {
      game: basename(gamePath),
      gameSize: game.length,
      patch: basename(patchPath),
      format: info.label,
      checkNote: info.checkNote,
      outputSize,
      saveName: suggestedName(basename(gamePath))
    }
  }
}

/**
 * Saves the patched copy at savePath, which must be a new name in a folder on this computer. Re-reads both files
 * and refuses if either has changed since it was checked. Throws PatchError, and leaves no file behind on failure.
 */
export async function savePatched(
  prepared: PreparedPatch,
  savePath: string,
  drive: Drive,
  maxBytes = MAX_OUTPUT_BYTES
): Promise<{ name: string }> {
  if (!isAbsolute(savePath)) throw new PatchError('failed', 'Choose a place to save the copy.')
  const base = basename(savePath)
  if (base === '' || base === '.' || base === '..') throw new PatchError('failed', 'Choose a name for the copy.')
  const folder = await realpath(dirname(savePath)).catch(() => null)
  if (!folder || !(await stat(folder)).isDirectory()) throw new PatchError('failed', "That folder can't be found.")
  const target = join(folder, base)

  // Copies are only ever made on this computer. Anything on a card, in any of its folders, is refused.
  for (const partition of drive.partitions) {
    if (!partition.mountPath) continue
    const mount = await realpath(partition.mountPath).catch(() => partition.mountPath!)
    if (isInside(target, mount)) {
      throw new PatchError('failed', 'Copies are saved on this computer, not on the card. Choose a folder on this computer.')
    }
  }
  if (await exists(target)) {
    throw new PatchError('failed', 'A file with that name already exists, so nothing was saved. Choose another name.')
  }

  const game = await readInput(prepared.gamePath, 'game', maxBytes).catch(() => null)
  const patch = await readInput(prepared.patchPath, 'patch', maxBytes).catch(() => null)
  if (!game || !patch || sha256(game) !== prepared.gameSha || sha256(patch) !== prepared.patchSha) {
    throw new PatchError('failed', 'The game or the patch changed after it was checked. Choose them again.')
  }
  const out = applyPatch(game, patch, maxBytes)
  const outSha = sha256(out)

  const fs = await statfs(folder).catch(() => null)
  if (!fs || Number(fs.bavail) * Number(fs.bsize) < out.length + SPARE_BYTES) {
    throw new PatchError('failed', "There isn't enough free space in that folder for the copy. Free up space or choose another folder.")
  }

  const temp = join(folder, `.${base}.${randomBytes(6).toString('hex')}.partial`)
  let created = false
  try {
    const handle = await open(temp, 'wx')
    created = true
    try {
      await handle.writeFile(out)
      await handle.sync()
    } finally {
      await handle.close()
    }
    const back = await readFile(temp)
    if (back.length !== out.length || sha256(back) !== outSha) {
      throw new PatchError('failed', "The copy didn't read back the same, so it was removed. Nothing was saved.")
    }
    await putInPlace(temp, target)
    created = false
  } catch (error) {
    if (created) await unlink(temp).catch(() => {})
    if (error instanceof PatchError) throw error
    throw new PatchError('failed', "The copy couldn't be saved. Nothing was changed.")
  }
  await syncFolder(folder)
  return { name: base }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/**
 * Gives the temporary file its final name. A hard link is tried first: it fails, and never replaces, when the name is
 * taken. Where links are not allowed (some card and drive formats), the name is checked and then renamed.
 */
async function putInPlace(temp: string, target: string): Promise<void> {
  try {
    await link(temp, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') throw new PatchError('failed', 'A file with that name already exists, so nothing was saved. Choose another name.')
    if (await exists(target)) throw new PatchError('failed', 'A file with that name already exists, so nothing was saved. Choose another name.')
    await rename(temp, target)
    return
  }
  // The copy is in place now. A leftover temporary name is harmless, so a failure to remove it is not reported as a failed save.
  await unlink(temp).catch(() => {})
}

async function syncFolder(folder: string): Promise<void> {
  // Folders cannot be flushed on every system (Windows, for one). Where they can't, the file itself was already flushed.
  const handle = await open(folder, 'r').catch(() => null)
  if (!handle) return
  try {
    await handle.sync().catch(() => {})
  } finally {
    await handle.close()
  }
}

/** Extension to offer the save dialog, without the dot. Everything when the name has none. */
export function saveExtensions(name: string): string[] {
  const ext = extname(name).slice(1)
  return ext ? [ext] : ['*']
}
