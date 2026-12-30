import { lstat } from 'node:fs/promises'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import { locate } from './game-check'
import { consoleInfo } from './consoles'
import { openGameFile } from './game-inner'
import { factLines, gameReleaseOf, RELEASE_FOLDERS, releaseFactsOf, type FactLines, type GameRelease } from './game-release'
import type { Drive } from './types'

/*
 * Reads one game's language, region and version for its details (issue #382). Called by the Games tab for the game the
 * person opened. Checks the card first, finds the game from its id, and reads only the few header bytes that
 * game-release.ts reads. Nothing is written, nothing is listed beyond the one game.
 */

/** Why the game itself was not read. Shown to the person, never guessed. */
export type NotReadWhy = 'no-card' | 'not-on-card' | 'folder' | 'zip' | 'seven-zip' | 'no-reader' | 'unreadable'

export type ReleaseRead =
  | { status: 'read'; lines: FactLines; note: string | null }
  | { status: 'refused' | 'missing' | 'failed'; message: string }

const NOT_READ_TEXT: Record<NotReadWhy, string> = {
  'no-card': 'The card could not be checked.',
  'not-on-card': 'This game is not on the card any more.',
  folder: 'Its folder is not a link or a plain folder, so the game itself was not read.',
  zip: 'The game is inside a zip file. The game itself is not read from zip files yet.',
  'seven-zip': 'The game is inside a 7z file. Those are not read.',
  'no-reader': 'This console has no reader for its game files yet.',
  unreadable: 'The game file could not be read, so the game itself was not read.'
}

/** Reads the game's region and version from its file, by its console folder. Bounded: a few bytes at a time. */
async function gameSide(path: string, consoleFolder: string, fileName: string): Promise<{ game: GameRelease | null; why: NotReadWhy | null }> {
  if (/\.zip$/i.test(fileName)) return { game: null, why: 'zip' }
  if (/\.7z$/i.test(fileName)) return { game: null, why: 'seven-zip' }
  if (!RELEASE_FOLDERS.has(consoleFolder.toLowerCase())) return { game: null, why: 'no-reader' }
  const opened = await openGameFile(path).catch(() => null)
  if (!opened) return { game: null, why: 'unreadable' }
  try {
    return { game: await gameReleaseOf(consoleFolder, opened.src), why: null }
  } catch {
    return { game: null, why: 'unreadable' }
  } finally {
    await opened.close()
  }
}

/**
 * The details lines for one game id from the card. `status` is 'refused' when the card check stops it, 'missing' when
 * the id is not a game on the card, and 'read' otherwise. `gameRead` says whether the header could be read; when it
 * could not, the game side shows "not stated" and `why` names the reason.
 */
export async function readReleaseOfGame(drive: Drive, gameId: string): Promise<ReleaseRead> {
  const check = checkDrive(drive)
  if (!check.ok) return { status: 'refused', message: NOT_READ_TEXT['no-card'] }
  const located = locate(gamesPartitions(drive), gameId)
  if (!located) return { status: 'missing', message: NOT_READ_TEXT['not-on-card'] }
  const parts = located.localId.split('/')
  const fileName = parts[parts.length - 1] ?? ''
  const consoleFolder = parts[0] ?? ''
  if (parts.length < 2 || !consoleInfo(consoleFolder) || fileName === '') {
    return { status: 'missing', message: NOT_READ_TEXT['not-on-card'] }
  }
  const path = `${located.root}/${located.localId}`
  // Only "no such file" means the game is gone. Any other failure is said as a failure, never as missing.
  const info = await lstat(path).then(
    (stat) => stat,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' || error.code === 'ENOTDIR' ? null : 'failed' as const)
  )
  if (info === 'failed') return { status: 'failed', message: NOT_READ_TEXT.unreadable }
  if (info === null || !info.isFile()) return { status: 'missing', message: NOT_READ_TEXT['not-on-card'] }

  const side = await gameSide(path, consoleFolder, fileName)
  const facts = releaseFactsOf(fileName, side.game ?? { region: null, revision: null, code: null })
  return { status: 'read', lines: factLines(facts), note: side.why === null ? null : NOT_READ_TEXT[side.why] }
}
