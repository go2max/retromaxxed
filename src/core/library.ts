import type { Drive, Library } from './types'
import { gamesPartitions } from './scan'
import { listGamesIn, type ListTimings } from './listing'

/** Same wording scan.ts uses when the games partition is missing. */
const NO_PARTITION_NOTE = 'No readable games partition was found. On a two-card handheld, games may be on the other card.'
const UNREADABLE_PARTITION_NOTE = "The games partition couldn't be read."

/** Lists every game on the card. Only reads. `timings`, when given, adds up the time spent walking and opening files. */
export async function readLibrary(drive: Drive, timings?: ListTimings): Promise<Library> {
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { games: [], notes: [NO_PARTITION_NOTE] }

  const games: Library['games'] = []
  const notes: string[] = []
  for (const partition of partitions) {
    let listing
    try {
      listing = await listGamesIn(partition.mountPath!, { titles: true, timings })
    } catch {
      notes.push(UNREADABLE_PARTITION_NOTE)
      continue
    }
    // With two games partitions on one card, the label keeps every id unique.
    const prefix = partitions.length > 1 ? `${partition.label}/` : ''
    for (const game of listing.games) games.push(prefix ? { ...game, id: prefix + game.id } : game)
    notes.push(...listing.notes)
  }
  return { games, notes: [...new Set(notes)] }
}
