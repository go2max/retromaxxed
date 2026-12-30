import { lstat } from 'node:fs/promises'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import { locate } from './game-check'
import { consoleInfo } from './consoles'
import { factLines, gameReleaseOf, releaseFactsOf, type FactLines, type GameRelease } from './game-release'
import { openReleaseSource, type NotReadWhy } from './release-source'
import type { Drive } from './types'

/*
 * Reads one game's language, region and version for its details (issue #382). Called by the Games tab for the game the
 * person opened. Checks the card first, finds the game from its id, and reads only the few header bytes that
 * game-release.ts reads. Nothing is written, nothing is listed beyond the one game.
 */

export type ReleaseRead =
  | { status: 'read'; lines: FactLines; note: string | null }
  | { status: 'refused' | 'missing' | 'failed'; message: string }

const NOT_READ_TEXT: Record<NotReadWhy, string> = {
  unreadable: 'The game file could not be read, so the game itself was not read.',
  zip: 'The game is inside a zip file. The game itself is not read from zip files yet.',
  'seven-zip': 'The game is inside a 7z file. Those are not read.',
  'no-reader': 'This console has no reader for its game files yet.'
}

const NOT_ON_CARD = 'This game is not on the card any more.'

/** The game's region and version from its own bytes, or the reason they were not read. */
async function gameSide(root: string, gameId: string, consoleFolder: string, fileName: string): Promise<{ game: GameRelease | null; why: NotReadWhy | null }> {
  const source = await openReleaseSource(root, gameId, consoleFolder, fileName)
  if (!source.ok) return { game: null, why: source.why }
  try {
    return { game: await gameReleaseOf(consoleFolder, source.opened.src), why: null }
  } catch {
    return { game: null, why: 'unreadable' }
  } finally {
    await source.opened.close()
  }
}

/**
 * The details lines for one game id from the card. `status` is 'refused' when the card check stops it, 'missing' when
 * the id is not a game on the card, 'failed' when its file can't be looked at, and 'read' otherwise. When the game
 * itself was not read, the lines show "not stated" and `note` says why.
 */
export async function readReleaseOfGame(drive: Drive, gameId: string): Promise<ReleaseRead> {
  if (!checkDrive(drive).ok) return { status: 'refused', message: 'The card could not be checked.' }
  const located = locate(gamesPartitions(drive), gameId)
  if (!located) return { status: 'missing', message: NOT_ON_CARD }
  const parts = located.localId.split('/')
  const fileName = parts[parts.length - 1] ?? ''
  const consoleFolder = parts[0] ?? ''
  if (parts.length < 2 || !consoleInfo(consoleFolder) || fileName === '') return { status: 'missing', message: NOT_ON_CARD }
  // Only "no such file" means the game is gone. Any other failure is said as a failure, never as missing.
  const info = await lstat(`${located.root}/${located.localId}`).then(
    (stat) => stat,
    (error: NodeJS.ErrnoException) => (error.code === 'ENOENT' || error.code === 'ENOTDIR' ? null : ('failed' as const))
  )
  if (info === 'failed') return { status: 'failed', message: NOT_READ_TEXT.unreadable }
  if (info === null || !info.isFile()) return { status: 'missing', message: NOT_ON_CARD }

  const side = await gameSide(located.root, located.localId, consoleFolder, fileName)
  const facts = releaseFactsOf(fileName, side.game ?? { region: null, revision: null, code: null })
  const code = side.game?.code ?? null
  const note =
    side.why !== null
      ? NOT_READ_TEXT[side.why]
      : code !== null
        ? `Disc ID ${code}, from the disc’s SYSTEM.CNF. The region is the one this disc ID is usually sold for.`
        : null
  return { status: 'read', lines: factLines(facts), note }
}
