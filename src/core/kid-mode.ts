import { lstat, readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { allConsoles } from './consoles'
import { scanGameList } from './gamelist-edit'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * Kid mode shows the menu only the games marked for children: an entry in a console's gamelist.xml with
 * <kidgame>true</kidgame>. This module only counts them, so the Handheld tab can say how many there are before
 * anything is saved. Reading only. A list that can't be read is counted as unreadable, never as "no marked games".
 */

export const MAX_KID_LIST_BYTES = 20 * 1024 * 1024
/** Files are checked in groups of this size, so a large card never has thousands open at once. */
const BATCH = 200
const KIDGAME = /<kidgame>\s*true\s*<\/kidgame>/i

export interface KidPartitionCount {
  /** The card's name for the games partition, such as "roms" or "roms2". */
  label: string
  /** Marked games whose file is on the card. */
  marked: number
  /** How many gamelist.xml files were read on this partition. */
  lists: number
}

export type KidGamesCount =
  | {
      status: 'counted'
      /** Marked games with their file on the card, all partitions together. */
      marked: number
      /** Gamelists that exist but could not be read. When this is above 0, the count may be too low. */
      unreadable: number
      partitions: KidPartitionCount[]
    }
  | { status: 'failed' }

/** Counts the games marked for children on the card. Stops early only when the card itself is not usable. */
export async function countKidGames(drive: Drive): Promise<KidGamesCount> {
  if (!checkDrive(drive).ok) return { status: 'failed' }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { status: 'failed' }
  const counted: KidPartitionCount[] = []
  let unreadable = 0
  for (const partition of partitions) {
    const root = partition.mountPath
    if (!root) return { status: 'failed' }
    const label = partition.label ?? 'games'
    let marked = 0
    let lists = 0
    for (const info of allConsoles()) {
      const folderAbs = join(root, info.folder)
      const folder = await stat(folderAbs).catch(() => null)
      // A console folder that is not there has no games. One that is there but can't be opened was not read.
      if (folder === null || !folder.isDirectory()) continue
      const names = await readdir(folderAbs).catch(() => null)
      if (names === null) {
        unreadable += 1
        continue
      }
      const name = names.find((n) => n.toLowerCase() === 'gamelist.xml')
      if (name === undefined) continue
      lists += 1
      const text = await readList(join(folderAbs, name))
      if (text === null) {
        unreadable += 1
        continue
      }
      const rels = scanGameList(text)
        .filter((entry) => entry.path !== '' && !entry.path.split('/').includes('..') && KIDGAME.test(text.slice(entry.start, entry.end)))
        .map((entry) => entry.path)
      marked += await countPresent(folderAbs, rels)
    }
    counted.push({ label, marked, lists })
  }
  return {
    status: 'counted',
    marked: counted.reduce((sum, p) => sum + p.marked, 0),
    unreadable,
    partitions: counted
  }
}

/**
 * Why Kid mode must not be saved, or null when it may be. A count that failed or had unreadable lists is never read as
 * "no marked games": both are refused, and the reason says which.
 */
export function kidSaveRefusal(count: KidGamesCount): 'games-unreadable' | 'no-kid-games' | null {
  if (count.status !== 'counted' || count.unreadable > 0) return 'games-unreadable'
  if (count.marked === 0) return 'no-kid-games'
  return null
}

/** The text of a gamelist, or null when it is a link, too large, or can't be read. */
async function readList(path: string): Promise<string | null> {
  const info = await lstat(path).catch(() => null)
  if (info === null || !info.isFile() || info.size > MAX_KID_LIST_BYTES) return null
  return readFile(path, 'utf8').catch(() => null)
}

/** How many of these game paths are plain files in the folder. Checked in groups of BATCH. */
async function countPresent(folderAbs: string, rels: string[]): Promise<number> {
  let present = 0
  for (let i = 0; i < rels.length; i += BATCH) {
    const batch = rels.slice(i, i + BATCH)
    const results = await Promise.all(
      batch.map((rel) =>
        lstat(join(folderAbs, rel))
          .then((info) => info.isFile())
          .catch(() => false)
      )
    )
    present += results.filter(Boolean).length
  }
  return present
}
