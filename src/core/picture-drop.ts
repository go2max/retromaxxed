/*
 * Checks for a picture file dropped on a game. The window never sees the file's path: the preload reads it from the
 * dropped File and hands it to the main process with the game's id. This module only checks that hand-over and the
 * file's kind on disk. The picture itself is checked by picture-change.ts, the same as "Choose a picture".
 */

/** Longest path accepted from a drop. Longer than any path Windows or macOS will hand over. */
export const MAX_DROP_PATH = 4096

/** What the preload sends with a drop: the path of the one file, and how many files were dropped. */
export interface DroppedFile {
  path: string
  count: number
  /** The path of each dropped file, in order. '' where the system gave none. Only the games drop reads this. */
  paths: string[]
}

export type DropRequest = { ok: true; path: string } | { ok: false; reason: string }

/** Accepts exactly one absolute path. Several files, or none, are refused with one sentence and nothing is read. */
export function parseDrop(raw: unknown): DropRequest {
  if (typeof raw !== 'object' || raw === null) return { ok: false, reason: 'Drop one picture file.' }
  const r = raw as Record<string, unknown>
  if (r.count !== 1) return { ok: false, reason: 'Drop one picture at a time.' }
  const path = r.path
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_DROP_PATH || path.includes('\0')) {
    return { ok: false, reason: "That file couldn't be opened, so nothing was changed." }
  }
  return { ok: true, path }
}

/** The kind of thing a path names, read with lstat (a link is never followed). */
export interface PathKind {
  isFile: boolean
  isDirectory: boolean
  isSymbolicLink: boolean
}

/** Null when the path is a regular file that may be read. Otherwise the one sentence to show. */
export function pictureFileProblem(kind: PathKind | null): string | null {
  if (kind === null) return "That file couldn't be opened, so nothing was changed."
  if (kind.isSymbolicLink) return "A link can't be used. Choose or drop the picture file itself."
  if (kind.isDirectory) return 'Use one picture file, not a folder.'
  if (!kind.isFile) return "That isn't a regular file, so it wasn't used."
  return null
}
