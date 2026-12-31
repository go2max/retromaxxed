import { readTagScreen, cleanPath } from './game-tags'
import { archiveCollectionList, helperOnCard, readCollectionFiles, saveCollectionList, type CollectionFile } from './handheld'
import type { HandheldOutcome } from './handheld-types'
import type { LedgerItem } from './ledger'
import { searchGames } from './search'
import type { Drive, Game } from './types'

/*
 * Collections for the handheld (#59, #103). A collection is a plain list the app writes to the card, in the helper's
 * own folder: rk3326-studio/collections/<name>.list. The handheld's start-up script turns each list into the menu's
 * custom collection. The list holds card-relative paths only (snes/Game.sfc), never computer or handheld paths.
 *
 * A list made from a tag keeps the tag's id, so the screen can say "Not saved to the card yet" when the tag's games
 * change. Nothing is written until the person saves; the window sends ids and names only.
 */

export const LIST_FORMAT = 1
export const MAX_COLLECTION_NAME = 40
export const MAX_COLLECTION_GAMES = 5000
const LIST_LINE_MAX = 300
const MISSING_SHOWN = 200
const FIND_SHOWN = 200

/** Names the menu already uses for its own collections (EmulationStation-fcamod, CollectionSystemManager.cpp). */
const MENU_NAMES = [
  'all', 'recent', 'favorites', '2players', '4players', 'neverplayed', 'arcade', 'collections', 'zcps1', 'zcps2', 'zcps3',
  'zcave', 'zneogeo', 'zsega', 'zirem', 'zmidway', 'zcapcom', 'ztecmo', 'zsnk', 'znamco', 'ztaito', 'zkonami', 'zjaleco',
  'zatari', 'znintendo', 'zsammy', 'zacclaim', 'zpsiko', 'zkaneko', 'zcoleco', 'zatlus', 'zbanpresto'
]

/** Letters, digits, spaces and hyphens. The name is also the list's file name, so no path parts or commas. */
const NAME_SHAPE = /^[\p{L}\p{N}\p{M}][\p{L}\p{N}\p{M} -]*$/u

export type NameResult = { ok: true; name: string } | { ok: false; reason: string }

/** A collection name as it should be written. Capitals are kept; a clash is found ignoring them. */
export function cleanCollectionName(raw: unknown): NameResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'Type a name.' }
  const name = raw.normalize('NFC').trim().replace(/ +/g, ' ')
  if (name.length === 0) return { ok: false, reason: 'Type a name.' }
  if ([...name].length > MAX_COLLECTION_NAME) return { ok: false, reason: `Use ${MAX_COLLECTION_NAME} characters or fewer.` }
  if (!NAME_SHAPE.test(name)) return { ok: false, reason: 'Use letters, digits, spaces and hyphens only.' }
  if (MENU_NAMES.includes(name.toLowerCase())) return { ok: false, reason: 'The handheld already uses that name. Pick another.' }
  return { ok: true, name }
}

/** The text of a list file. Paths are card-relative and checked; a path that would read as a list line is refused. */
export function serialiseList(name: string, tagId: string | null, paths: string[]): string {
  const lines = [
    '# RetroMaxxed collection. Plain lines; nothing here is run.',
    `format=${LIST_FORMAT}`,
    `name=${name}`,
    `tag=${tagId ?? '-'}`,
    ...paths
  ]
  return lines.join('\n') + '\n'
}

export interface ParsedList {
  name: string
  tagId: string | null
  paths: string[]
}

/** Reads a list file. Null when it is damaged: no format line, a bad path, or too many games. */
export function parseList(text: string): ParsedList | null {
  let format = false
  let name: string | null = null
  let tagId: string | null = null
  const paths: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line === '' || line.startsWith('#')) continue
    if (line.startsWith('format=')) {
      if (line !== `format=${LIST_FORMAT}`) return null
      format = true
      continue
    }
    if (line.startsWith('name=') && name === null) {
      name = line.slice(5)
      continue
    }
    if (line.startsWith('tag=')) {
      const value = line.slice(4)
      tagId = value === '-' || value === '' ? null : value
      continue
    }
    const path = cleanPath(line)
    if (path === null || path.length > LIST_LINE_MAX || path.startsWith('#')) return null
    paths.push(path)
    if (paths.length > MAX_COLLECTION_GAMES) return null
  }
  if (!format || name === null) return null
  return { name, tagId, paths }
}

export interface CollectionView {
  name: string
  tagId: string | null
  tagName: string | null
  /** Games in the list. */
  count: number
  /** Games in the list that are not on the card now, shown by their card path. */
  missing: string[]
  /** Made from a tag, and the tag's games on the card are not the same as the list. */
  stale: boolean
  /** The file could not be read or is not in the format. It is not changed, and the handheld skips it. */
  damaged: boolean
  version: string | null
}

export interface CollectionScreen {
  ready: boolean
  reason: string | null
  /** False on a games-only card: its lists are saved, but the handheld shows them only from the system card. */
  helperOnCard: boolean
  tags: { id: string; name: string; count: number }[]
  lists: CollectionView[]
  /** The handheld's notes from its last start, as plain lines. */
  notes: string[]
  /** Set when there are more list files than the handheld reads. */
  tooMany: boolean
  /** Set when the card's lists could not be read. The reason says why. */
  listsReason: string | null
}

function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((item) => set.has(item))
}

function viewOf(file: CollectionFile, present: Set<string>, tagsById: Map<string, string>, tagged: Map<string, string[]>): CollectionView {
  const parsed = file.text === null ? null : parseList(file.text)
  if (parsed === null) {
    return { name: file.name, tagId: null, tagName: null, count: 0, missing: [], stale: false, damaged: true, version: file.version }
  }
  const missing = parsed.paths.filter((path) => !present.has(path))
  let stale = false
  if (parsed.tagId !== null) {
    const onCardNow = tagged.get(parsed.tagId) ?? []
    const onCardSaved = parsed.paths.filter((path) => present.has(path))
    stale = !sameSet(onCardNow, onCardSaved)
  }
  return {
    name: file.name,
    tagId: parsed.tagId,
    tagName: parsed.tagId === null ? null : tagsById.get(parsed.tagId) ?? null,
    count: parsed.paths.length,
    missing: missing.slice(0, MISSING_SHOWN),
    stale,
    damaged: false,
    version: file.version
  }
}

/** What the Collections screen shows. Reads only. */
export async function collectionScreen(drive: Drive): Promise<CollectionScreen> {
  const tagScreen = await readTagScreen(drive)
  if (!tagScreen.ready) {
    return { ready: false, reason: tagScreen.reason, helperOnCard: false, tags: [], lists: [], notes: [], tooMany: false, listsReason: null }
  }
  const read = await readCollectionFiles(drive)
  const onCard = await helperOnCard(drive)
  const present = new Set(tagScreen.games.map((game) => game.id))
  const tagsById = new Map(tagScreen.tags.map((tag) => [tag.id, tag.name]))
  const tagged = new Map<string, string[]>()
  for (const game of tagScreen.games) {
    for (const tagId of game.tags) tagged.set(tagId, [...(tagged.get(tagId) ?? []), game.id])
  }
  if (!read.ok) {
    return {
      ready: true,
      reason: null,
      helperOnCard: onCard,
      tags: tagScreen.tags.map((tag) => ({ id: tag.id, name: tag.name, count: tag.count })),
      lists: [],
      notes: [],
      tooMany: false,
      listsReason: read.reason
    }
  }
  return {
    ready: true,
    reason: null,
    helperOnCard: onCard,
    tags: tagScreen.tags.map((tag) => ({ id: tag.id, name: tag.name, count: tag.count })),
    lists: read.files.map((file) => viewOf(file, present, tagsById, tagged)),
    // The handheld writes its notes on the system card only. Another card's notes file is never shown.
    notes: onCard ? read.notes.split('\n').filter((line) => line.trim() !== '') : [],
    tooMany: read.tooMany,
    listsReason: null
  }
}

export interface Preview {
  ok: boolean
  reason: string | null
  games: { id: string; title: string; console: string }[]
  count: number
}

/** The games a tag would put in a collection now, from the card. Nothing is written. */
export async function previewTag(drive: Drive, tagId: string): Promise<Preview> {
  const screen = await readTagScreen(drive)
  if (!screen.ready) return { ok: false, reason: screen.reason, games: [], count: 0 }
  if (!screen.tags.some((tag) => tag.id === tagId)) return { ok: false, reason: 'That tag is gone.', games: [], count: 0 }
  const games = screen.games.filter((game) => game.tags.includes(tagId))
  return {
    ok: true,
    reason: null,
    games: games.slice(0, MAX_COLLECTION_GAMES).map((game) => ({ id: game.id, title: game.title, console: game.console })),
    count: games.length
  }
}

/** Games on the card that match the words and consoles, for picking. Uses the same search as the library. */
export async function findGames(drive: Drive, text: string, consoles: string[]): Promise<{ ok: boolean; reason: string | null; games: { id: string; title: string; console: string }[]; total: number }> {
  const screen = await readTagScreen(drive)
  if (!screen.ready) return { ok: false, reason: screen.reason, games: [], total: 0 }
  const games: Game[] = screen.games.map((game) => ({
    id: game.id,
    consoleFolder: game.consoleFolder,
    consoleName: game.console,
    fileName: game.fileName,
    title: game.title,
    bytes: 0,
    hasSave: false
  }))
  const result = searchGames(games, { text, consoles })
  const found = result.sections.flatMap((section) => section.games).slice(0, FIND_SHOWN)
  return {
    ok: true,
    reason: null,
    games: found.map((game) => ({ id: game.id, title: game.title, console: game.consoleName })),
    total: result.total
  }
}

/** The plain sentence for a card write that did not happen. */
function writeReason(outcome: Exclude<HandheldOutcome, { status: 'done' | 'changed' }>): string {
  switch (outcome.reason) {
    case 'card-full':
      return 'The card is full, so nothing was saved.'
    case 'card-removed':
      return 'The card was taken out. Put it back in and try again.'
    case 'not-supported':
      return 'This card cannot hold collections. Nothing was saved.'
    case 'invalid':
      return 'That collection could not be written. Nothing was saved.'
    default:
      return "That didn't work, so nothing was saved. Try again, and check the card is still in."
  }
}

export type SaveResult =
  | { status: 'done'; name: string; count: number; items: LedgerItem[] }
  | { status: 'refused'; reason: string }
  | { status: 'changed' }
  | { status: 'failed'; reason: string }

export interface SaveRequest {
  name: string
  /** A tag: the list takes that tag's games on the card now. Null when the list is made from picked games. */
  tagId: string | null
  /** The picked games (card paths), when there is no tag. */
  ids: string[] | null
  /** The version the screen read for this list, or null for a new one. */
  version: string | null
}

/** Saves one list on the card. Reads the card fresh, refuses a clash, and writes only through handheld.ts. */
export async function saveCollection(drive: Drive, request: SaveRequest): Promise<SaveResult> {
  const named = cleanCollectionName(request.name)
  if (!named.ok) return { status: 'refused', reason: named.reason }
  const read = await readCollectionFiles(drive)
  if (!read.ok) return { status: 'failed', reason: read.reason }
  const existing = read.files.find((file) => file.name.toLowerCase() === named.name.toLowerCase())
  if (request.version === null) {
    if (existing) return { status: 'refused', reason: 'A collection with this name is already on the card. Pick another name. To replace this list, take it off the card first.' }
  } else if (!existing || existing.version !== request.version) {
    return { status: 'changed' }
  }
  const screen = await readTagScreen(drive)
  if (!screen.ready) return { status: 'failed', reason: screen.reason ?? 'The card could not be read.' }
  let paths: string[]
  if (request.tagId !== null) {
    if (!screen.tags.some((tag) => tag.id === request.tagId)) return { status: 'refused', reason: 'That tag is gone. Pick another tag.' }
    paths = screen.games.filter((game) => game.tags.includes(request.tagId as string)).map((game) => game.id)
  } else {
    paths = [...new Set(request.ids ?? [])]
  }
  paths = [...new Set(paths)]
  if (paths.length === 0) return { status: 'refused', reason: 'Pick at least one game. A tag with no games on the card makes nothing.' }
  if (paths.length > MAX_COLLECTION_GAMES) return { status: 'refused', reason: `A collection can hold up to ${MAX_COLLECTION_GAMES} games.` }
  for (const path of paths) {
    if (cleanPath(path) === null || path.startsWith('#') || path.length > LIST_LINE_MAX) return { status: 'refused', reason: 'One of the games has a name the handheld cannot use.' }
  }
  const outcome = await saveCollectionList(drive, named.name, serialiseList(named.name, request.tagId, paths), request.version)
  if (outcome.status === 'changed') return { status: 'changed' }
  if (outcome.status !== 'done') return { status: 'failed', reason: writeReason(outcome) }
  return {
    status: 'done',
    name: named.name,
    count: paths.length,
    items: [{ name: named.name, to: `${paths.length} game${paths.length === 1 ? '' : 's'}` }]
  }
}

/** Takes a list off the card (moved to the archive). The handheld removes its collection at the next start. */
export async function removeCollection(drive: Drive, name: string, version: string): Promise<SaveResult> {
  const read = await readCollectionFiles(drive)
  if (!read.ok) return { status: 'failed', reason: read.reason }
  const existing = read.files.find((file) => file.name === name)
  if (!existing || existing.version !== version) return { status: 'changed' }
  const outcome = await archiveCollectionList(drive, name, version)
  if (outcome.status === 'changed') return { status: 'changed' }
  if (outcome.status !== 'done') return { status: 'failed', reason: writeReason(outcome) }
  return { status: 'done', name, count: 0, items: [{ name }] }
}
