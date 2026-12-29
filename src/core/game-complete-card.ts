import type { FillSource, RandomFile } from './fill-source'
import { open } from 'node:fs/promises'
import { checkComplete, type CompleteVerdict } from './game-complete'
import { scanPortFolders, type PortProblem } from './ports-complete'

/*
 * Checks every game on a card for completeness (game-complete.ts). Read only: each game file is opened, its small
 * parts are read, and it is closed. Games are checked one after another, with progress and a stop.
 * Rows carry the game's id (its path inside the games partition, "/" separators) and never a computer path.
 */

/** A card file opened for reads. `size` is the file's own size at open time. */
async function openFolderFile(abs: string): Promise<RandomFile | null> {
  const handle = await open(abs, 'r').catch(() => null)
  if (!handle) return null
  return {
    size: (await handle.stat()).size,
    async read(offset, length) {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buf, 0, length, offset)
      return new Uint8Array(buf.subarray(0, bytesRead))
    },
    close: () => handle.close()
  }
}

export const MAX_CARD_GAMES = 10_000

export interface CardGame {
  /** Path inside the games partition, "/" separators. */
  id: string
  consoleFolder: string
  fileName: string
  bytes: number
}

export interface CardGameRow {
  /** Position in the list that was checked. Used to pick rows again, never a path. */
  index: number
  id: string
  consoleFolder: string
  fileName: string
  verdict: CompleteVerdict
  reason: string
  share: number | null
  /** True for a program that isn't complete: it is not set aside, the person is told to install it again. */
  reinstall: boolean
}

export interface CardCompleteResult {
  rows: CardGameRow[]
  checked: number
  stopped: boolean
  /** True when the card had more games than MAX_CARD_GAMES. The rest were not checked. */
  limited: boolean
  /** Games whose file couldn't be opened or read. They are shown as can't tell, never as complete. */
  couldNotOpen: number
}

/** Folders whose programs are installed again rather than set aside. */
const PORT_FOLDERS = new Set(['ports'])

export async function checkCardGames(
  root: string,
  games: CardGame[],
  options: { signal?: AbortSignal; progress?: (done: number, total: number) => void; source?: FillSource } = {}
): Promise<CardCompleteResult> {
  const base = root.replace(/[\\/]+$/, '')
  const list = games.slice(0, MAX_CARD_GAMES)
  const rows: CardGameRow[] = []
  // Ports: scripts and their folders are judged by ports-complete.ts (bytes on the card only).
  // A card copy has no folder to scan for ports, so its ports get the 'can't tell' verdict, never a false 'complete'.
  const portProblems: PortProblem[] = !options.source && games.some((g) => PORT_FOLDERS.has(g.consoleFolder.toLowerCase()))
    ? (await scanPortFolders([{ mountPath: base, label: 'games' }])).flatMap((f) => f.problems)
    : []
  let stopped = false
  let couldNotOpen = 0
  for (let i = 0; i < list.length; i++) {
    if (options.signal?.aborted) {
      stopped = true
      break
    }
    const game = list[i]!
    const reinstallOnly = PORT_FOLDERS.has(game.consoleFolder.toLowerCase())
    let verdict: CompleteVerdict = 'cannot-tell'
    let reason = 'The file could not be opened, so it is not checked.'
    let share: number | null = null
    if (reinstallOnly) {
      const folderName = game.fileName.replace(/\.sh$/i, '')
      const mine = portProblems.filter((p) => p.file === game.fileName || (p.file === folderName && !p.hint))
      const firm = mine.find((p) => !p.hint)
      const hint = mine.find((p) => p.hint)
      if (firm) {
        verdict = 'incomplete'
        reason = firm.text
      } else if (hint) {
        verdict = 'cannot-tell'
        reason = hint.text
      } else {
        verdict = 'cannot-tell'
        reason = 'No sign of a missing part was found in this port. This is not a full check.'
      }
      rows.push({ index: i, id: game.id, consoleFolder: game.consoleFolder, fileName: game.fileName, verdict, reason, share, reinstall: verdict === 'incomplete' })
      options.progress?.(i + 1, list.length)
      continue
    }
    // A source (a card copy) is read through its own random reads; otherwise the card's folder is read as before.
    const handle: RandomFile | null = options.source
      ? await options.source.openAt(game.id).catch(() => null)
      : await openFolderFile(`${base}/${game.id}`)
    if (handle) {
      try {
        // The size is the file's own size now, not the listing's: a file changed since the listing is judged as it is.
        const size = handle.size
        const found = await checkComplete(game.fileName, size, async (offset, length) => Buffer.from(await handle.read(offset, length)), { folder: game.consoleFolder })
        verdict = found.verdict
        reason = found.reason
        share = found.share
      } catch {
        couldNotOpen++
      } finally {
        await handle.close().catch(() => undefined)
      }
    } else {
      couldNotOpen++
    }
    rows.push({
      index: i,
      id: game.id,
      consoleFolder: game.consoleFolder,
      fileName: game.fileName,
      verdict,
      reason,
      share,
      reinstall: false
    })
    options.progress?.(i + 1, list.length)
  }
  return { rows, checked: rows.length, stopped, limited: games.length > MAX_CARD_GAMES, couldNotOpen }
}
