import type { PatchEntry } from './patches-list'

/*
 * Known fixes for one game file (#350, step 4). Matched by file only: the entry's name, its size and its SHA-256
 * must all be the same as the game's file. Titles and words never match a file. An entry is offered as a fix only
 * when it is not an "idea" and asks for a change the app already knows how to show or make here. Everything else
 * that fits the file is shown to read only, with no button.
 */

/** The changes the panel can offer as buttons. Each one is an existing action in the app. */
export const OFFERABLE_KINDS: readonly PatchEntry['change']['kind'][] = ['cue-names', 'open-tool']

export interface GameFileFacts {
  /** The file's name, as it is on the card. Matched exactly. */
  name: string
  bytes: number
  /** The file's SHA-256, lower-case hex, when it was read. Null when the file was not read, which never matches. */
  sha256: string | null
}

export interface MatchedFixes {
  /** Fixes the panel may offer, with a button. */
  offer: PatchEntry[]
  /** Entries that fit this file but are reading only: an "idea", or a change the panel does not offer here. */
  readOnly: PatchEntry[]
}

export function matchFixesForFile(entries: PatchEntry[], file: GameFileFacts): MatchedFixes {
  const offer: PatchEntry[] = []
  const readOnly: PatchEntry[] = []
  if (file.sha256 === null) return { offer, readOnly }
  for (const entry of entries) {
    if (entry.file === null) continue
    const fits = entry.file.name === file.name && entry.file.bytes === file.bytes && entry.file.sha256 === file.sha256
    if (!fits) continue
    if (entry.state !== 'idea' && !entry.readOnly && OFFERABLE_KINDS.includes(entry.change.kind)) offer.push(entry)
    else readOnly.push(entry)
  }
  return { offer, readOnly }
}
