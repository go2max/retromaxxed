/*
 * The Space Saver: one list of where space could be saved, biggest first. It only calls the core checks that already
 * exist (duplicates, unused pictures and videos, Mac leftovers) and never repeats their work. Reads only.
 *
 * Every file is counted once, even when two sources could reach it. A source that can't be read says so on its line
 * and is never counted as 0. Nothing here moves or deletes anything. Set-aside files stay on the card, in the
 * archive folder, so they free no space until that folder is emptied.
 */
import { checkDrive } from './safety'
import { readLibrary } from './library'
import { extrasOf, findDuplicates } from './duplicates'
import { findUnusedMedia } from './unused-media'
import { findMacLeftovers } from './mac-leftovers'
import type { Drive } from './types'

export type Sureness = 'safe' | 'your-choice'
export type LineId = 'unused-pictures' | 'mac-leftovers' | 'unused-videos' | 'duplicates'

export interface SpaceFile {
  /** Path on the card with "/" between parts. Stays in this process; the window never receives it. */
  path: string
  bytes: number
}

/** What one source found. `files: null` means it could not be read at all. */
export interface SourceInput {
  id: LineId
  label: string
  sureness: Sureness
  /** Where to do it, in words, such as Tools: "Unused pictures and videos". */
  where: string
  /** The tool to open for this line, when there is one (its id in the Tools tab). */
  toolId?: string
  files: SpaceFile[] | null
  /** A plain sentence when something could not be checked. Null when everything was checked. */
  problem: string | null
  /** Duplicate groups where the app can't tell which copy to keep: the person chooses. Counted, not listed for putting away. */
  undecided?: number
}

export type LineStatus = 'found' | 'nothing' | 'partial' | 'unreadable'

export interface SpaceLine {
  id: LineId
  label: string
  sureness: Sureness
  where: string
  /** The tool to open for this line, or null when it is only done from another tab. */
  toolId?: string | null
  status: LineStatus
  /** Bytes this line adds to the total. Files another line already counted are left out. A partial line's bytes are a floor. */
  bytes: number
  files: number
  problem: string | null
  /** Duplicate groups with no copy suggested to keep (the person chooses). 0 for every other line. */
  undecided?: number
}

export interface SpaceSaverReport {
  /** Readable lines first, biggest first, then the ones that could not be read. */
  lines: SpaceLine[]
  /** Each file counted once. */
  totalBytes: number
  totalFiles: number
  /** Facts that apply to the whole list. */
  notes: string[]
}

export const SPACE_SAVER_NOTES = [
  'Files are set aside into the card\'s archive folder. They stay on the card, so no space comes back until that folder is emptied.',
  'Sizes are file sizes. The space the card frees can differ a little.',
  'Unpacking zipped games takes more space, not less, so it is not listed.',
  'Saves and BIOS files are never suggested.',
  'Removing a duplicate copy can leave its pictures unused. Look again after that.'
]

const SAFE_FIRST: Record<Sureness, number> = { safe: 0, 'your-choice': 1 }

/**
 * Turns what each source found into the list. Pure: no disk access, so it can be tested with made-up numbers.
 * Safe sources claim shared files first, so a file is counted under one line only.
 */
export function summariseSpaceSaver(inputs: SourceInput[]): SpaceSaverReport {
  const order = inputs
    .map((input, index) => ({ input, index }))
    .sort((a, b) => SAFE_FIRST[a.input.sureness] - SAFE_FIRST[b.input.sureness] || a.index - b.index)
  const claimed = new Set<string>()
  const byId = new Map<LineId, SpaceLine>()

  for (const { input } of order) {
    if (input.files === null) {
      byId.set(input.id, line(input, 'unreadable', 0, 0))
      continue
    }
    let bytes = 0
    let files = 0
    for (const file of input.files) {
      if (claimed.has(file.path)) continue
      claimed.add(file.path)
      bytes += file.bytes
      files++
    }
    // A problem means some of it could not be checked, so the bytes are a floor, never a full count.
    const status: LineStatus = input.problem !== null ? 'partial' : files === 0 ? 'nothing' : 'found'
    byId.set(input.id, line(input, status, bytes, files))
  }

  // Keep the lines in the order they were given, then sort: readable biggest first, unreadable last.
  const lines = inputs.map((input) => byId.get(input.id)!)
  const rank = (l: SpaceLine) => (l.status === 'unreadable' ? 2 : l.status === 'nothing' ? 1 : 0)
  lines.sort((a, b) => rank(a) - rank(b) || b.bytes - a.bytes || a.label.localeCompare(b.label))

  return {
    lines,
    totalBytes: lines.reduce((sum, l) => sum + l.bytes, 0),
    totalFiles: lines.reduce((sum, l) => sum + l.files, 0),
    notes: SPACE_SAVER_NOTES
  }
}

function line(input: SourceInput, status: LineStatus, bytes: number, files: number): SpaceLine {
  return {
    id: input.id,
    label: input.label,
    sureness: input.sureness,
    where: input.where,
    toolId: input.toolId ?? null,
    status,
    bytes,
    files,
    problem: input.problem,
    undecided: input.undecided ?? 0
  }
}

/**
 * Asks each existing check for its files. Looking changes nothing. A refused or unreadable card makes every line
 * "could not be read", never "nothing found".
 */
/** `region` is the region the person chose, or this computer's settings gave; '' or missing asks instead of guessing. */
export async function gatherSpaceSaver(drive: Drive, signal?: AbortSignal, region?: string, language?: string): Promise<SourceInput[]> {
  const safety = checkDrive(drive)
  if (!safety.ok) return allUnreadable(safety.reason)

  const inputs: SourceInput[] = []

  // Duplicates: the copies that would be set aside. The kept copy and copies with a save are never listed.
  try {
    const library = await readLibrary(drive)
    const groups = findDuplicates(library.games, region, undefined, language)
    const files: SpaceFile[] = []
    for (const group of groups) {
      for (const copy of extrasOf(group)) files.push({ path: copy.game.id, bytes: copy.game.bytes })
    }
    // Groups where the app suggests no copy to keep: none of their copies is listed, but the person still has to choose.
    const undecided = groups.filter((group) => !group.copies.some((c) => c.suggestedKeep)).length
    const problem = library.notes.length > 0 ? library.notes.join(' ') : null
    const unreadable = library.games.length === 0 && problem !== null
    inputs.push({
      id: 'duplicates',
      label: 'Duplicate copies',
      sureness: 'your-choice',
      where: 'Games tab, Duplicates',
      files: unreadable ? null : files,
      problem,
      undecided
    })
  } catch {
    inputs.push(unreadableLine('duplicates', 'Duplicate copies', 'your-choice', 'Games tab, Duplicates', "The games couldn't be read."))
  }

  // Unused pictures and videos.
  try {
    const found = await findUnusedMedia(drive, { signal })
    const problem = found.notes.length > 0 ? found.notes.join(' ') : null
    const pictures = found.candidates.filter((c) => c.kind === 'picture').map((c) => ({ path: c.path, bytes: c.bytes }))
    const videos = found.candidates.filter((c) => c.kind === 'video').map((c) => ({ path: c.path, bytes: c.bytes }))
    const unreadable = found.candidates.length === 0 && problem !== null
    inputs.push({
      id: 'unused-pictures',
      label: 'Unused pictures',
      sureness: 'safe',
      where: 'Tools, Unused pictures and videos',
      toolId: 'unused-media',
      files: unreadable ? null : pictures,
      problem
    })
    inputs.push({
      id: 'unused-videos',
      label: 'Unused videos',
      sureness: 'your-choice',
      where: 'Tools, Unused pictures and videos',
      toolId: 'unused-media',
      files: unreadable ? null : videos,
      problem
    })
  } catch {
    inputs.push(unreadableLine('unused-pictures', 'Unused pictures', 'safe', 'Tools, Unused pictures and videos', "The pictures couldn't be checked."))
    inputs.push(unreadableLine('unused-videos', 'Unused videos', 'your-choice', 'Tools, Unused pictures and videos', "The videos couldn't be checked."))
  }

  // Mac leftover files.
  try {
    const found = await findMacLeftovers(drive, { signal })
    const problem = found.notes.length > 0 ? found.notes.join(' ') : null
    const files = found.files.map((f) => ({ path: f.path, bytes: f.bytes }))
    const unreadable = files.length === 0 && problem !== null
    inputs.push({
      id: 'mac-leftovers',
      label: 'Mac leftover files',
      sureness: 'safe',
      where: 'Tools, Mac leftover files',
      toolId: 'mac-leftovers',
      files: unreadable ? null : files,
      problem
    })
  } catch {
    inputs.push(unreadableLine('mac-leftovers', 'Mac leftover files', 'safe', 'Tools, Mac leftover files', "The card's hidden files couldn't be checked."))
  }

  return inputs
}

/** The Tools-tab tool that does each line's work. Duplicates are done in the Games tab, so none. */
const TOOL_FOR: Partial<Record<LineId, string>> = { 'unused-pictures': 'unused-media', 'unused-videos': 'unused-media', 'mac-leftovers': 'mac-leftovers' }

function unreadableLine(id: LineId, label: string, sureness: Sureness, where: string, problem: string): SourceInput {
  return { id, label, sureness, where, toolId: TOOL_FOR[id], files: null, problem }
}

function allUnreadable(reason: string): SourceInput[] {
  return [
    unreadableLine('duplicates', 'Duplicate copies', 'your-choice', 'Games tab, Duplicates', reason),
    unreadableLine('unused-pictures', 'Unused pictures', 'safe', 'Tools, Unused pictures and videos', reason),
    unreadableLine('unused-videos', 'Unused videos', 'your-choice', 'Tools, Unused pictures and videos', reason),
    unreadableLine('mac-leftovers', 'Mac leftover files', 'safe', 'Tools, Mac leftover files', reason)
  ]
}
