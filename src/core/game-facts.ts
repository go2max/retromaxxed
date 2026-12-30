import { readConsoleDetails, type ConsoleDetail } from './edit-details'
import { parseListDate } from './last-played'
import {
  MISSING,
  UNKNOWN,
  readCount,
  readFlag,
  readPlayers,
  readRating,
  readText,
  readYear,
  VALUE_OF,
  type GameFacts,
  type Known
} from './game-filter'
import { readTagScreen } from './game-tags'
import { regionsOf } from './region-names'
import type { InnerHeader, InnerResult } from './rom-header'
import type { Drive, Game } from './types'

/*
 * Reads what the Games filters need, for every game in a library: the console's gamelist.xml (read only, the same
 * reader the Tag rules and Edit details use), the own tags, and the names. Built in the main process. Nothing here
 * changes the card, and nothing here reads a game file.
 *
 * Done in small steps: after each chunk the signal is checked and the event loop gets a turn, so the window stays
 * quick. A console whose list can't be read gives unknown values for its games, never missing ones.
 */

const CHUNK = 500

/** What is known about a console's details. */
export type ConsoleState = 'ok' | 'none' | 'unreadable'

export interface FactsResult {
  facts: GameFacts[]
  /** Consoles with a gamelist.xml that could not be read. Their games' details are unknown. */
  damaged: { folder: string; name: string }[]
  /** Whether the own tags could be read. When false, the tag filter says so rather than "no tags". */
  tagsKnown: boolean
  /** Own tags on the card, for the choices: id, name, and how many games carry each. */
  tags: { id: string; name: string; count: number }[]
}

/** The part of a game's id after its console folder, such as "hacks/A.zip". Null when the id doesn't name the folder. */
export function relativeIdOf(game: Pick<Game, 'id' | 'consoleFolder'>): string | null {
  const parts = game.id.split('/')
  const at = parts.indexOf(game.consoleFolder)
  if (at === -1 || at === parts.length - 1) return null
  return parts.slice(at + 1).join('/')
}

function extOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1).toLowerCase() : ''
}

/** Reads the details for one list of games. `signal` stops it between chunks (the result is then not used). */
export async function readFacts(
  drive: Drive,
  games: Game[],
  options: {
    signal: AbortSignal
    progress?: (done: number, total: number) => void
    /** Headers read from inside the files, by game id. Absent when the switch is off. */
    inner?: Map<string, InnerResult>
  }
): Promise<FactsResult | null> {
  const { signal } = options
  const folders = [...new Map(games.map((g) => [g.consoleFolder, g.consoleName])).entries()]
  const consoles = new Map<string, { state: ConsoleState; entries: Map<string, ConsoleDetail> }>()
  for (const [folder] of folders) {
    if (signal.aborted) return null
    const read = await readConsoleDetails(drive, folder)
    if (read.status === 'ok') consoles.set(folder, { state: 'ok', entries: read.entries })
    else if (read.status === 'none') consoles.set(folder, { state: 'none', entries: new Map() })
    else consoles.set(folder, { state: 'unreadable', entries: new Map() })
  }
  if (signal.aborted) return null

  const tagScreen = await readTagScreen(drive).catch(() => null)
  const tagsKnown = tagScreen !== null && tagScreen.ready && (tagScreen.file === 'ok' || tagScreen.file === 'absent')
  const tagNames = new Map<string, string>()
  const tagsOfGame = new Map<string, { id: string; name: string }[]>()
  if (tagScreen && tagsKnown) {
    for (const tag of tagScreen.tags) tagNames.set(tag.id, tag.name)
    for (const game of tagScreen.games) {
      if (game.tags.length) tagsOfGame.set(game.id, game.tags.map((id) => ({ id, name: tagNames.get(id) ?? id })))
    }
  }

  const facts: GameFacts[] = []
  for (let i = 0; i < games.length; i++) {
    if (i % CHUNK === 0) {
      if (signal.aborted) return null
      options.progress?.(i, games.length)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    facts.push(factsFor(games[i]!, consoles.get(games[i]!.consoleFolder), tagsKnown, tagsOfGame.get(games[i]!.id) ?? [], options.inner))
  }
  if (signal.aborted) return null
  options.progress?.(games.length, games.length)

  const damaged = folders
    .filter(([folder]) => consoles.get(folder)?.state === 'unreadable')
    .map(([folder, name]) => ({ folder, name }))
  const counts = new Map<string, number>()
  if (tagsKnown) for (const list of tagsOfGame.values()) for (const tag of list) counts.set(tag.id, (counts.get(tag.id) ?? 0) + 1)
  const tags = [...tagNames].map(([id, name]) => ({ id, name, count: counts.get(id) ?? 0 }))
  return { facts, damaged, tagsKnown, tags }
}

function factsFor(
  game: Game,
  console: { state: ConsoleState; entries: Map<string, ConsoleDetail> } | undefined,
  tagsKnown: boolean,
  tagList: { id: string; name: string }[],
  inner: Map<string, InnerResult> | undefined
): GameFacts {
  const header = inner?.get(game.id)
  const fromHeader = (pick: (h: InnerHeader) => string | null): Known<string> => {
    if (!header) return UNKNOWN
    if (header.state === 'read') {
      const value = pick(header.header)
      return value ? VALUE_OF(value) : MISSING
    }
    if (header.state === 'no-title') return MISSING
    if (header.state === 'bad') return UNKNOWN
    return UNKNOWN
  }
  const innerRegion = fromHeader((h) => h.region)
  const fileRegions = regionsOf(game.fileName)
  const state: ConsoleState = console?.state ?? 'none'
  const rel = relativeIdOf(game)
  const detail = rel !== null ? console?.entries.get(rel) : undefined

  // A damaged list makes every detail unknown. A console with no list, or a game with no entry in it, lacks them.
  const pick = <T>(read: (raw: string) => Known<T>, raw: string | undefined): Known<T> => {
    if (state === 'unreadable') return UNKNOWN
    if (!detail) return MISSING
    return read(raw ?? '')
  }
  const lastPlayed = pick((raw) => {
    if (raw.trim() === '') return MISSING
    const seconds = parseListDate(raw.trim())
    return seconds === null ? UNKNOWN : VALUE_OF(seconds)
  }, detail?.lastPlayed)
  const entry: Known<true> = state === 'unreadable' ? UNKNOWN : detail ? VALUE_OF(true as const) : MISSING

  return {
    id: game.id,
    title: game.title,
    fileName: game.fileName,
    consoleFolder: game.consoleFolder,
    bytes: game.bytes,
    hasSave: game.hasSave,
    ext: extOf(game.fileName),
    regions: fileRegions.length > 0 || innerRegion.state !== 'value' ? fileRegions : [innerRegion.value],
    innerTitle: fromHeader((h) => h.title),
    innerCode: fromHeader((h) => h.code),
    innerMaker: fromHeader((h) => h.maker),
    innerRegion,
    tags: tagsKnown ? VALUE_OF(tagList) : UNKNOWN,
    entry,
    genre: pick(readText, detail?.genre),
    developer: pick(readText, detail?.developer),
    publisher: pick(readText, detail?.publisher),
    description: pick(readText, detail?.description),
    year: pick(readYear, detail?.releaseDate),
    players: pick(readPlayers, detail?.players),
    rating: pick(readRating, detail?.rating),
    playCount: pick(readCount, detail?.playCount),
    lastPlayed,
    picture: pick((raw) => (raw.trim() ? VALUE_OF(true as const) : MISSING), detail?.image),
    favourite: pick(readFlag, detail?.favourite),
    hidden: pick(readFlag, detail?.hidden)
  }
}
