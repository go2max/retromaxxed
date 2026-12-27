/*
 * Finds numbering at the start of game names ("0001 Super Game", "012 - Game", "12.Game") and works out which
 * of it to take off the title the handheld shows. The decisions are pure functions; planNumbers only reads the card.
 *
 * The file names stay as they are. Renaming a file would also need its saves, art, cheats and sheets moved
 * with it, and the changes engine can't do that in one change, so this version changes only the title in
 * gamelist.xml. Those edits go through applyEdits, so History can undo them.
 *
 * A folder is only changed when most of its games carry numbers of one style that run mostly in order.
 * Anything doubtful is shown but not chosen.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { consoleInfo } from './consoles'
import { scanGameList } from './gamelist-edit'
import { listGamesIn } from './listing'
import { checkDrive } from './safety'
import { findGamesPartition } from './scan'
import type { Drive, Partition } from './types'

/** How the number is written. */
export type PrefixStyle = 'dash' | 'dot' | 'padded'

export interface PrefixMatch {
  style: PrefixStyle
  number: number
  /** What is left after the number and its separator. Never empty. */
  rest: string
}

export interface NumberedGame {
  /** Game.id: the path from the games partition. */
  id: string
  /** The console folder, lower case as on the card. */
  folder: string
  /** The name of the game's own file, with its extension. */
  fileName: string
  /** The title the handheld shows now: from gamelist.xml, or the file name without its extension. */
  title: string
  /** True when gamelist.xml has a <name> for this file. Only then can its title be changed. */
  hasTitleEntry: boolean
}

export interface NumberedCandidate {
  id: string
  fileName: string
  /** The title shown now. */
  before: string
  /** The title that would be shown. */
  after: string
  /** Ticked by default. */
  chosen: boolean
  /** Whether the person may tick it. False when the change would be unsafe or can't be made. */
  allowed: boolean
  /** A plain sentence when the item is not ticked by default, or null. */
  note: string | null
}

export interface NumberedFolder {
  folder: string
  name: string
  /** Whether this folder's numbering is taken as numbering at all. */
  accepted: boolean
  /** Why the folder was accepted, or why it was not. Plain words. */
  reason: string
  candidates: NumberedCandidate[]
}

/** A number run more than this apart is treated as a title's number, not part of the run. */
const MAX_GAP = 20
/** Numbering normally stays near the number of games in the folder. Larger numbers are doubtful. */
const HIGH_NUMBER_SLACK = 10
const MIN_GAMES = 3
/** The reason given for a folder where no name starts with a number. Such folders are not shown. */
export const NO_NUMBERS = 'No numbers at the start of the names.'
const MAX_LIST_BYTES = 20 * 1024 * 1024

const DASH = /^(\d{1,4})\s+-\s+(?=\S)/
const DOT = /^(\d{1,4})\.\s*(?=[^\d\s])/
const PADDED = /^(0\d{1,3})\s+(?=\S)/

/**
 * The number at the start of a file name's stem (the name without its last extension), if it has one.
 * "1942" and "10-Yard Fight" have none. "0034 1942" has 34, and the rest "1942".
 */
export function matchPrefix(stem: string): PrefixMatch | null {
  for (const [style, re] of [
    ['dash', DASH],
    ['dot', DOT],
    ['padded', PADDED]
  ] as const) {
    const m = re.exec(stem)
    if (!m) continue
    // Trailing spaces are dropped: a game list read back trims its values, so they could never be kept.
    const rest = stem.slice(m[0].length).trimEnd()
    if (rest === '') continue
    return { style, number: Number(m[1]), rest }
  }
  return null
}

/** Name without its last extension, as the game list and the card's own names use it. */
function stemOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

/** Lower case key for comparing titles or names, as the card (exFAT) and most computers do. */
function keyOf(name: string): string {
  return name.toLowerCase()
}

/**
 * Decides, for one console folder, which titles would lose their number. `games` must be every game in the
 * folder, not only the numbered ones, so that "most files" can be judged. Arcade folders are never changed.
 */
export function planFolder(folder: string, name: string, games: NumberedGame[], options: { arcade: boolean }): NumberedFolder {
  const none = (reason: string): NumberedFolder => ({ folder, name, accepted: false, reason, candidates: [] })
  if (options.arcade) return none('Arcade folders are not changed. The file name is the game.')

  const matches = new Map<NumberedGame, PrefixMatch>()
  for (const game of games) {
    const m = matchPrefix(stemOf(game.fileName))
    if (m) matches.set(game, m)
  }
  if (matches.size === 0) return none(NO_NUMBERS)

  // The style most games use. Other styles are left alone.
  const byStyle = new Map<PrefixStyle, NumberedGame[]>()
  for (const [game, m] of matches) byStyle.set(m.style, [...(byStyle.get(m.style) ?? []), game])
  let members: NumberedGame[] = []
  for (const group of byStyle.values()) if (group.length > members.length) members = group

  if (games.length < MIN_GAMES) return none('Too few games here to tell numbering from titles.')
  if (members.length < MIN_GAMES || members.length * 2 <= games.length) {
    return none('Most names here do not start with a number in the same style, so nothing is changed.')
  }

  const numbers = members.map((g) => matches.get(g)!.number)
  const unique = [...new Set(numbers)].sort((a, b) => a - b)
  let inOrder = 0
  for (let i = 1; i < unique.length; i++) {
    const gap = unique[i]! - unique[i - 1]!
    if (gap >= 1 && gap <= MAX_GAP) inOrder++
  }
  const pairs = unique.length - 1
  if (pairs < 2 || inOrder < pairs * 0.7) {
    return none('The numbers do not run mostly in order, so nothing is changed.')
  }

  const counts = new Map<number, number>()
  for (const n of numbers) counts.set(n, (counts.get(n) ?? 0) + 1)
  const position = new Map<number, number>(unique.map((n, i) => [n, i]))
  const highLimit = games.length * 2 + HIGH_NUMBER_SLACK

  // Titles already taken in this folder, by any game. A new title that matches one of them is not used.
  const taken = new Map<string, number>()
  for (const game of games) {
    const key = keyOf(game.title)
    taken.set(key, (taken.get(key) ?? 0) + 1)
    const stemKey = keyOf(stemOf(game.fileName))
    if (stemKey !== key) taken.set(stemKey, (taken.get(stemKey) ?? 0) + 1)
  }
  const newTitles = new Map<NumberedGame, string>()
  for (const game of members) newTitles.set(game, matches.get(game)!.rest)
  const newCount = new Map<string, number>()
  for (const title of newTitles.values()) newCount.set(keyOf(title), (newCount.get(keyOf(title)) ?? 0) + 1)

  const candidates: NumberedCandidate[] = []
  for (const game of members) {
    const m = matches.get(game)!
    const after = m.rest
    const key = keyOf(after)
    let note: string | null = null
    let chosen = true
    let allowed = true
    if (!game.hasTitleEntry) {
      allowed = false
      chosen = false
      note = 'The game list has no title for this game, so there is nothing to change.'
    } else if ((taken.get(key) ?? 0) > 0 || (newCount.get(key) ?? 0) > 1) {
      allowed = false
      chosen = false
      note = 'Another game would get this title too, so neither is changed.'
    } else if ((counts.get(m.number) ?? 0) > 1) {
      chosen = false
      note = 'Another file has the same number, so the number may be part of the title.'
    } else if (m.number > highLimit) {
      chosen = false
      note = 'The number is much higher than the count of games here, so it may be part of the title.'
    } else if (isOutlier(m.number, unique, position)) {
      chosen = false
      note = 'The number does not fit the run, so it may be part of the title.'
    }
    candidates.push({ id: game.id, fileName: game.fileName, before: game.title, after, chosen, allowed, note })
  }
  const chosenCount = candidates.filter((c) => c.chosen).length
  return {
    folder,
    name,
    accepted: true,
    reason:
      chosenCount === candidates.length
        ? `Most names here start with a number that runs mostly in order. ${candidates.length} titles can lose it.`
        : `Most names here start with a number that runs mostly in order. ${chosenCount} of ${candidates.length} titles are ticked.`,
    candidates
  }
}

/** True when a number sits more than MAX_GAP from both of its neighbours in the sorted run. `position` maps each number to its index. */
function isOutlier(n: number, sorted: number[], position: Map<number, number>): boolean {
  const i = position.get(n)!
  const before = i > 0 ? n - sorted[i - 1]! : Infinity
  const after = i < sorted.length - 1 ? sorted[i + 1]! - n : Infinity
  return before > MAX_GAP && after > MAX_GAP && sorted.length > 2
}

/** One game list file of a folder, with the bytes it had when it was read. */
export interface GameListInput {
  folder: string
  /** The file's name on the card, with its case kept. */
  fileName: string
  text: string
  /** SHA-256 of the bytes that were read. An edit is refused if the file has changed since. */
  sha: string
}

export interface NameEdit {
  folder: string
  /** The game's file name, which is what gamelist.xml uses as its path. */
  gameFileName: string
  /** The title to write. */
  title: string
}

/**
 * Puts each title into its folder's game list text, one pass per list. Never adds an entry: a game without a
 * <name> is skipped, with a plain reason. Returns the changed list per folder, and what was skipped.
 */
export function applyNameEdits(
  lists: GameListInput[],
  edits: NameEdit[],
  setNames: (text: string, values: Map<string, string>) => string | null
): { changed: GameListInput[]; skipped: string[] } {
  const skipped: string[] = []
  const changed: GameListInput[] = []
  const byFolder = new Map<string, Map<string, string>>()
  for (const edit of edits) {
    const values = byFolder.get(edit.folder) ?? new Map<string, string>()
    values.set(edit.gameFileName, edit.title)
    byFolder.set(edit.folder, values)
  }
  for (const list of lists) {
    const values = byFolder.get(list.folder)
    if (!values) continue
    const named = new Set(scanGameList(list.text).filter((e) => e.name !== null).map((e) => e.path))
    const toSet = new Map<string, string>()
    for (const [path, title] of values) {
      if (named.has(path)) toSet.set(path, title)
      else skipped.push(`${path} has no title in the game list, so it is not changed.`)
    }
    if (toSet.size === 0) continue
    const next = setNames(list.text, toSet)
    if (next === null) {
      for (const path of toSet.keys()) skipped.push(`${path} could not be changed in the game list.`)
      continue
    }
    changed.push({ ...list, text: next })
  }
  for (const folder of byFolder.keys()) {
    if (!lists.some((l) => l.folder === folder)) {
      for (const path of byFolder.get(folder)!.keys()) skipped.push(`${path} has no game list, so it is not changed.`)
    }
  }
  return { changed, skipped }
}

export interface NumberPlan {
  /** Folders with at least one name that starts with a number, in folder order. */
  folders: NumberedFolder[]
  /** The game list of each folder that has a game to change, as it is on the card. */
  lists: GameListInput[]
  partition: Partition | null
  /** A plain sentence when nothing could be read. */
  note: string | null
}

/**
 * Reads the card's games partition and plans the change for every known console folder. Only reads.
 * Direct children of a console folder are the games; games in sub-folders are left alone.
 */
export async function planNumbers(drive: Drive): Promise<NumberPlan> {
  const empty = (note: string): NumberPlan => ({ folders: [], lists: [], partition: null, note })
  if (!checkDrive(drive).ok) return empty("This card can't be changed here.")
  const partition = (await findGamesPartition(drive)) ?? null
  if (!partition || !partition.mountPath) return empty('No games partition was found on this card.')
  let listing
  try {
    listing = await listGamesIn(partition.mountPath, { titles: true })
  } catch {
    return empty("The games partition couldn't be read.")
  }

  const byFolder = new Map<string, NumberedGame[]>()
  for (const game of listing.games) {
    const slash = game.id.indexOf('/')
    if (slash < 0 || game.id.indexOf('/', slash + 1) >= 0) continue
    const folder = game.consoleFolder
    const list = byFolder.get(folder) ?? []
    list.push({ id: game.id, folder, fileName: game.fileName, title: game.title, hasTitleEntry: false })
    byFolder.set(folder, list)
  }

  const folders: NumberedFolder[] = []
  const lists: GameListInput[] = []
  for (const [folder, games] of byFolder) {
    const info = consoleInfo(folder)
    if (!info) continue
    const read = await readGameList(partition.mountPath, folder)
    const named = new Set<string>()
    if (read) for (const e of scanGameList(read.text)) if (e.name !== null) named.add(e.path)
    for (const game of games) game.hasTitleEntry = named.has(game.fileName)
    const planned = planFolder(folder, info.name, games, { arcade: info.arcade })
    if (!planned.accepted && planned.reason === NO_NUMBERS) continue
    folders.push(planned)
    if (read && planned.candidates.some((c) => c.chosen)) lists.push(read)
  }
  return { folders, lists, partition, note: null }
}

/** The game list of one console folder, read whole. Null when there is none, or it can't be read as text. */
async function readGameList(root: string, folder: string): Promise<GameListInput | null> {
  const dir = join(root, folder)
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return null
  }
  const fileName = names.find((n) => n.toLowerCase() === 'gamelist.xml')
  if (!fileName) return null
  try {
    const info = await stat(join(dir, fileName))
    if (!info.isFile() || info.size > MAX_LIST_BYTES) return null
    const bytes = await readFile(join(dir, fileName))
    const text = bytes.toString('utf8')
    if (!Buffer.from(text, 'utf8').equals(bytes)) return null
    return { folder, fileName, text, sha: createHash('sha256').update(bytes).digest('hex') }
  } catch {
    return null
  }
}
