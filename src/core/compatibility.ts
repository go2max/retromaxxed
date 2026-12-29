/**
 * The Game Compatibility Guide (issue #151): how well games ran on RK3326 handhelds, and which settings helped.
 * Data lives in data/compatibility/<console>.json, one list of entries per console. Nothing here runs a game.
 */
import { fileProblems, RATING_LABEL, type GuideEntry, type Rating } from './compatibility-format'
import { describeName } from './duplicates'
import { compareNatural } from './search'
import type { Game, SystemFamily } from './types'

/** Every bundled file, read at build time so the guide works offline. */
const bundled = import.meta.glob<unknown>('../../data/compatibility/*.json', { eager: true, import: 'default' })

/** The entries in the bundled data, file by file. Used by the app and by the data check. */
export function bundledFiles(): { fileName: string; data: unknown }[] {
  return Object.entries(bundled).map(([path, data]) => ({ fileName: path.split('/').pop()!, data }))
}

/** The family a system name belongs to, read from its words. Unknown names say nothing. */
export function systemFamilyOf(system: string): SystemFamily {
  if (/\bark|darkos/i.test(system)) return 'arkos-family'
  if (/emuelec/i.test(system)) return 'emuelec-family'
  return 'unknown'
}

/** The key that finds the same game in both lists. The title is compared the way duplicates are compared. */
function keyFor(consoleFolder: string, name: string): string {
  // A name with nothing left to compare must not match every other such name, so it is used as written.
  const title = describeName(name, consoleFolder).titleKey || `\u0001${name.trim().toLowerCase()}`
  return `${consoleFolder}\u0000${title}`
}

export interface GuideIndex {
  entries: GuideEntry[]
  byKey: Map<string, GuideEntry[]>
}

/** Groups entries by console and title. Built once per list, so a game is found without searching the list. */
export function indexEntries(entries: GuideEntry[]): GuideIndex {
  const byKey = new Map<string, GuideEntry[]>()
  for (const entry of entries) {
    const key = keyFor(entry.console, entry.game)
    const list = byKey.get(key)
    if (list) list.push(entry)
    else byKey.set(key, [entry])
  }
  return { entries, byKey }
}

/** Every entry in the bundled files, as one list. Files that fail the check are left out here; the check reports them. */
export function bundledEntries(): GuideEntry[] {
  return bundledFiles().flatMap(({ fileName, data }) =>
    Array.isArray(data) && fileProblems(fileName, data).length === 0 ? (data as GuideEntry[]) : []
  )
}

/** The results that match a game, newest first. Results are never averaged. */
export function resultsFor(index: GuideIndex, game: Pick<Game, 'consoleFolder' | 'title' | 'fileName'>): GuideEntry[] {
  const keys = new Set([keyFor(game.consoleFolder, game.fileName), keyFor(game.consoleFolder, game.title)])
  const found = new Set<GuideEntry>()
  for (const key of keys) for (const entry of index.byKey.get(key) ?? []) found.add(entry)
  return [...found].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : compareNatural(a.tester, b.tester)))
}

export interface ViewResult {
  /** "exact" when the guide's name is the game's name as written; "similar" when only the cleaned names agree. */
  match: 'exact' | 'similar'
  rating: Rating
  ratingLabel: string
  emulator: string
  core: string
  settings: string[]
  system: string
  board: string
  tester: string
  date: string
  source: string
  licence: string | null
  note: string | null
  /** True when the system named differs from the one on this card. Unknown systems are not flagged. */
  otherSystem: boolean
}

export interface ViewGame {
  title: string
  /** "none" when no result matches. "exact" when a result's name is the game's name; otherwise "similar". */
  matched: 'none' | 'exact' | 'similar'
  results: ViewResult[]
}

export interface ViewConsole {
  folder: string
  name: string
  games: ViewGame[]
}

export interface GuideView {
  /** Games on the card. */
  gameCount: number
  /** Games with at least one matching result. */
  withResults: number
  /** Results in the guide in all. */
  entryCount: number
  consoles: ViewConsole[]
}

/** Lower case, single spaces: the only change that makes a name exact. Region tags and file endings still count as different. */
function plainName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** True when the guide's name is the game's title or its file name without the ending. Anything else is a similar name. */
function isExactMatch(entry: GuideEntry, game: Pick<Game, 'title' | 'fileName'>): boolean {
  const guideName = plainName(entry.game)
  return guideName === plainName(game.title) || guideName === plainName(game.fileName.replace(/\.[^.]+$/, ''))
}

/** Builds what the screen shows. Pure: reads the card's game list and the index, and changes neither. */
export function buildGuideView(games: Game[], index: GuideIndex, cardFamily: SystemFamily): GuideView {
  const byConsole = new Map<string, ViewConsole>()
  let withResults = 0
  for (const game of games) {
    const results = resultsFor(index, game)
    if (results.length > 0) withResults++
    const group =
      byConsole.get(game.consoleFolder) ?? { folder: game.consoleFolder, name: game.consoleName, games: [] }
    byConsole.set(game.consoleFolder, group)
    const viewResults = results.map((entry) => ({ ...toViewResult(entry, cardFamily), match: isExactMatch(entry, game) ? ('exact' as const) : ('similar' as const) }))
    group.games.push({
      title: game.title,
      matched: viewResults.length === 0 ? 'none' : viewResults.some((r) => r.match === 'exact') ? 'exact' : 'similar',
      results: viewResults
    })
  }
  const consoles = [...byConsole.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((group) => ({ ...group, games: group.games.sort((a, b) => compareNatural(a.title, b.title)) }))
  return { gameCount: games.length, withResults, entryCount: index.entries.length, consoles }
}

function toViewResult(entry: GuideEntry, cardFamily: SystemFamily): Omit<ViewResult, 'match'> {
  const family = systemFamilyOf(entry.system)
  return {
    rating: entry.rating,
    ratingLabel: RATING_LABEL[entry.rating],
    emulator: entry.emulator,
    core: entry.core,
    settings: [...entry.settings],
    system: entry.system,
    board: entry.board,
    tester: entry.tester,
    date: entry.date,
    source: entry.source,
    licence: entry.licence ?? null,
    note: entry.note ?? null,
    otherSystem: cardFamily !== 'unknown' && family !== 'unknown' && family !== cardFamily
  }
}

