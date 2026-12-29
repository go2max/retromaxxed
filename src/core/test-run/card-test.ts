/**
 * "Test this game" for one game on a card: finds the game in the card's list, reads its file (read only, never
 * followed through a link), and runs the quick test on a copy in the harness's own process. The card is never written.
 * Ids come from the window and are checked against the card's own list before any file is opened.
 */
import { lstat, readFile } from 'node:fs/promises'
import { readLibrary } from '../library'
import { gamesPartitions } from '../scan'
import type { Drive, Game } from '../types'
import { NOT_ON_HANDHELD, QUICK_TEST_SECONDS, quickTest } from './quick'
import { plainWords, testSystemFor, whyNotTestable } from './game-system'
import { LIMITS, type SystemId } from './rules'
import type { HarnessLookup } from './locate'

export type CardTestResult =
  | { ok: true; headline: string; lines: string[]; limit: string }
  | { ok: false; text: string }

/** The games partition folder and the path inside it, from the id the window sent. Null when the id can't be a game here. */
export function gameFileLocation(drive: Drive, gameId: string): { root: string; relative: string[] } | null {
  const parts = gameId.split('/')
  if (parts.length === 0 || parts.some((p) => p === '' || p === '.' || p === '..' || /[\\\0]/.test(p))) return null
  const partitions = gamesPartitions(drive)
  // With two games partitions the id starts with the partition's label (see library.ts).
  const partition = partitions.length > 1 ? partitions.find((p) => p.label === parts[0]) : partitions[0]
  const relative = partitions.length > 1 ? parts.slice(1) : parts
  if (!partition?.mountPath || relative.length === 0) return null
  return { root: partition.mountPath, relative }
}

/** Runs the quick test on one game of this card. Never throws: every outcome is a sentence for the window. */
export async function testCardGame(opts: {
  drive: Drive
  gameId: string
  harness: HarnessLookup
  signal?: AbortSignal
}): Promise<CardTestResult> {
  const library = await readLibrary(opts.drive)
  const game: Game | undefined = library.games.find((g) => g.id === opts.gameId)
  if (!game) return { ok: false, text: "That game isn't on this card." }

  const system: SystemId | null = testSystemFor(game.consoleFolder, game.fileName)
  if (!system) return { ok: false, text: whyNotTestable(game.consoleFolder, game.fileName) }

  const location = gameFileLocation(opts.drive, game.id)
  if (!location) return { ok: false, text: "Can't tell: the game's file couldn't be found." }
  // A link, a folder or a file over the size limit is never read.
  const full = `${location.root.replace(/[\\/]+$/, '')}/${location.relative.join('/')}`
  const info = await lstat(full).catch(() => null)
  if (!info || !info.isFile() || info.size > LIMITS.maxGameBytes) {
    return { ok: false, text: "Can't tell: the game's file couldn't be read." }
  }
  const bytes = new Uint8Array(await readFile(full))

  const run = await quickTest({ harness: opts.harness, game: bytes, system, signal: opts.signal })
  if (!run.ok) return { ok: false, text: run.text }
  const words = plainWords(run.verdict, QUICK_TEST_SECONDS)
  return { ok: true, headline: words.headline, lines: words.lines, limit: NOT_ON_HANDHELD }
}
