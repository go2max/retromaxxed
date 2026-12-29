/**
 * macOS Spotlight indexes every card it sees. On a card the app made or filled, that keeps the card busy and
 * blocked ejects (three times on the owner's card). An empty file named .metadata_never_index in the card's top
 * folder tells Spotlight to leave the card alone. The app writes it right after the card is mounted, on macOS only.
 *
 * It never overwrites anything: an existing empty file is left as it is, and anything else under that name is
 * refused. It never follows a link. Everywhere else in the app the file counts as a computer leftover, never as a
 * game, a save or a file to copy.
 */
import { lstat, writeFile } from 'node:fs/promises'

export const NEVER_INDEX_NAME = '.metadata_never_index'

export type NeverIndexOutcome = 'written' | 'already-there' | 'not-mac' | 'refused' | 'failed'

/** Writes the marker in the top folder of a mounted card. `root` must be a real folder, not a link. */
export async function markNeverIndex(root: string, platform: NodeJS.Platform = process.platform): Promise<NeverIndexOutcome> {
  if (platform !== 'darwin') return 'not-mac'
  const top = await lstat(root).catch(() => null)
  if (!top || !top.isDirectory()) return 'refused'
  // Card paths use "/", and this is only ever run on macOS, where the mount path is a POSIX path.
  const file = `${root.replace(/\/+$/, '')}/${NEVER_INDEX_NAME}`
  const existing = await lstat(file).catch(() => null)
  if (existing) return existing.isFile() && existing.size === 0 ? 'already-there' : 'refused'
  try {
    await writeFile(file, '', { flag: 'wx' })
    return 'written'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'already-there' : 'failed'
  }
}

/** True for the marker name, in any letter case. Used by the lists that drop computer leftovers. */
export function isNeverIndexName(name: string): boolean {
  return name.toLowerCase() === NEVER_INDEX_NAME
}
