/**
 * What is inside a dropped file decides its console, when the file type alone does not: one kind of game inside a
 * .zip, or a PlayStation disc. Only a sure answer counts. A file with two kinds of game, or a disc that can't be read,
 * stays a question (planImport asks). Nothing is unpacked: the zip is only listed (archives.ts listArchive).
 */
import { extname } from 'node:path'
import type { ConsoleInfo } from './consoles'
import { consolesForExt } from './game-import'
import { discIdOf } from './ps1-disc'

/** Extensions that are never the game itself, so they never decide anything. */
const NOT_A_GAME = new Set(['.txt', '.nfo', '.jpg', '.jpeg', '.png', '.gif', '.pdf', '.md', '.htm', '.html', '.url', '.srm', '.sav', '.state'])

/**
 * The one console that every game file in an archive can go to, from the names listed inside it. Null when there is
 * no game inside, when the kinds differ, or when no single console takes all of them.
 */
export function contentsFolder(names: string[], consoles: ConsoleInfo[]): string | null {
  const kinds = new Set<string>()
  for (const name of names) {
    const base = name.split('/').pop() ?? name
    if (base.startsWith('.') || base === '__MACOSX') continue
    const ext = extname(base).toLowerCase()
    if (ext === '' || NOT_A_GAME.has(ext)) continue
    kinds.add(ext)
  }
  if (kinds.size === 0) return null
  let candidates: string[] | null = null
  for (const ext of kinds) {
    const folders = new Set(consolesForExt(ext, consoles).map((c) => c.folder))
    candidates = candidates === null ? [...folders] : candidates.filter((f) => folders.has(f))
    if (candidates.length === 0) return null
  }
  return candidates !== null && candidates.length === 1 ? candidates[0]! : null
}

/**
 * The console of a disc from its boot name (SYSTEM.CNF, read by ps1-disc.ts readDiscBoot). Only a PlayStation disc
 * id counts. Null otherwise: a disc whose boot name is not a PlayStation id is not guessed.
 */
export function discContentFolder(bootName: string | null): string | null {
  return discIdOf(bootName) !== null ? 'psx' : null
}
