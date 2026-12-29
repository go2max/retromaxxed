/**
 * The games card: a second card that holds only games and saves, chosen in step 7 of "Move to a new system".
 *
 * gamesCardVerdict decides whether a card may take games. It only reads the card's top folder and changes nothing.
 * The rules are strict: one exFAT partition, mounted, with no start-up files. A card made by the first start of a
 * system card always has a start-up partition or more than one partition, so an unwritten single-partition card of
 * the same size as the new system card is allowed. Two cards can share a size, so size is never enough on its own.
 */
import { readdir } from 'node:fs/promises'
import { isDifferentCard } from './flash/check'
import { checkDrive } from './safety'
import type { Drive, Partition } from './types'

/** Only what a card is recognised by: its size and its partitions. Never a path or an id. */
export interface CardShape {
  size: number | null
  partitions: Partition[]
}

export type GamesRefusal = 'not-allowed' | 'old-card' | 'written-card' | 'partitions' | 'unreadable' | 'format' | 'system-card'

export type GamesVerdict = { ok: true; notes: string[] } | { ok: false; reason: GamesRefusal; text: string }

/** Labels that mark a start-up partition. A card with one of them is a system card, never a games card. */
const START_UP_LABELS = new Set(['BOOT', 'EMUELEC'])

/** The name the dArkOSRE guide says a second card should not have. */
const GUIDE_NAME = 'EASYROMS'

export const EASYROMS_NOTE =
  'This card is named EASYROMS. The dArkOSRE guide says a second card should have another name, such as ROMS2, so the two cards do not get mixed up. It can still be used as it is.'

/** Checks a card for the games card role. Reads the card's top folder only. Never throws: an unreadable card is refused. */
export async function gamesCardVerdict(drive: Drive, old: CardShape, written: CardShape | null): Promise<GamesVerdict> {
  const safety = checkDrive(drive)
  if (!safety.ok) return refuse('not-allowed', safety.reason)
  // The old card is found by its size and layout, never by its drive id: with one reader both cards can share one.
  if (!isDifferentCard(old, drive)) return refuse('old-card', 'This is your old card. It stays exactly as it is.')
  const parts = drive.partitions
  if (parts.length === 0) return refuse('partitions', 'This card has no partition. Format it on your computer as one exFAT partition, then look again.')
  if (parts.length > 1) {
    // Only asked here. A card with one partition and no start-up files can't be the system card, and what was saved
    // about the system card can be how it looked before it was written, so a second new card of the same size could
    // match it exactly.
    if (written && written.size === drive.size && !isDifferentCard(written, drive)) {
      return refuse('written-card', 'This is the new system card this flow wrote. It stays as it is.')
    }
    return refuse('partitions', `This card has ${parts.length} partitions. A games card has one exFAT partition.`)
  }
  const part = parts[0]!
  if (START_UP_LABELS.has((part.label ?? '').toUpperCase())) {
    return refuse('system-card', 'This card holds a start-up partition, so it is a system card. Choose a card for games only.')
  }
  // A known format other than exFAT is refused first, so the reason is the format even when the part is not opened.
  if (part.filesystem && part.filesystem.toLowerCase() !== 'exfat') {
    return refuse('format', `This card is ${part.filesystem}. A games card must be exFAT.`)
  }
  if (!part.mountPath) {
    return refuse('unreadable', "This card's partition can't be opened on this computer, so it can't be checked. Plug it in again, then look again.")
  }
  if ((part.filesystem ?? '').toLowerCase() !== 'exfat') {
    return refuse('format', 'This card is a format this computer could not read. A games card must be exFAT.')
  }
  let names: string[]
  try {
    names = await readdir(part.mountPath)
  } catch {
    return refuse('unreadable', "This card's files couldn't be read, so it can't be checked. Plug it in again, then look again.")
  }
  const startUp = names.some((n) => {
    const low = n.toLowerCase()
    return low === 'boot.ini' || low.endsWith('.dtb')
  })
  if (startUp) return refuse('system-card', 'This card holds start-up files, so it is a system card. Choose a card for games only.')
  const notes = (part.label ?? '').toUpperCase() === GUIDE_NAME ? [EASYROMS_NOTE] : []
  return { ok: true, notes }
}

/**
 * Whether a card is the games card that was saved: same size, same number of partitions, same labels and sizes.
 * Used to find the saved card again. The drive id is not used.
 */
export function matchesGamesCard(saved: CardShape, drive: Drive): boolean {
  if (saved.size === null || drive.size !== saved.size) return false
  if (drive.partitions.length !== saved.partitions.length) return false
  const labels = (list: Partition[]) => list.map((p) => p.label ?? '').sort().join('\u0000')
  if (labels(drive.partitions) !== labels(saved.partitions)) return false
  return !isDifferentCard(saved, drive)
}

/** The saved form of a games card: no path, just what it is recognised by. */
export function gamesCardRef(drive: Drive): { id: string; name: string; size: number | null; partitions: Partition[] } {
  return {
    id: drive.id,
    name: drive.name,
    size: drive.size,
    partitions: drive.partitions.map((p) => ({ label: p.label, filesystem: p.filesystem, size: p.size, mountPath: null }))
  }
}

/** The one partition of a card that passed gamesCardVerdict, or undefined. */
export function gamesPartitionOf(drive: Drive): Partition | undefined {
  return drive.partitions.length === 1 && drive.partitions[0]!.mountPath ? drive.partitions[0] : undefined
}

function refuse(reason: GamesRefusal, text: string): GamesVerdict {
  return { ok: false, reason, text }
}
