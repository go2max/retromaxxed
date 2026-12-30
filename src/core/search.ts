import type { ConsoleSection, Game, SearchResult } from './types'

/**
 * Lower case, no accents, punctuation and symbols as spaces, single spaces.
 * "Pokémon: Red!" becomes "pokemon red". Shared with the duplicate finder.
 */
export function normaliseText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

interface Searchable {
  title: string
  file: string
}

/** Normalised strings per game. Games are objects, so a WeakMap lets them be dropped with the list. */
const cache = new WeakMap<Game, Searchable>()

function searchable(game: Game): Searchable {
  let found = cache.get(game)
  if (!found) {
    const dot = game.fileName.lastIndexOf('.')
    found = {
      title: normaliseText(game.title),
      // The extension is left out, so typing "zip" finds nothing.
      file: normaliseText(dot > 0 ? game.fileName.slice(0, dot) : game.fileName)
    }
    cache.set(game, found)
  }
  return found
}

/** 0 for an exact title, 1 for a title that starts with the text, 2 for anything else. */
function rank(game: Searchable, text: string): number {
  if (!text) return 2
  if (game.title === text) return 0
  if (game.title.startsWith(text)) return 1
  return 2
}

/**
 * Finds games whose title or file name has every typed word, in any order.
 * An empty `consoles` list means all of them. Used by the window, so no Node features here.
 */
export function searchGames(
  games: Game[],
  query: { text: string; consoles: string[]; allowed?: ReadonlySet<string> | null; notes?: ReadonlyMap<string, string> | null }
): SearchResult {
  const text = normaliseText(query.text)
  const words = text ? text.split(' ') : []
  const onlyConsoles = query.consoles.length > 0 ? new Set(query.consoles) : null
  // Ids the advanced filters let through. Null means no advanced filter is on.
  const allowed = query.allowed ?? null
  const notes = query.notes ?? null

  const countsMap = new Map<string, { folder: string; name: string; games: number }>()
  const sections = new Map<string, { folder: string; name: string; ranked: { game: Game; rank: number }[] }>()
  let total = 0

  for (const game of games) {
    const s = searchable(game)
    const matches = (allowed === null || allowed.has(game.id)) && words.every((w) => s.title.includes(w) || s.file.includes(w) || notes?.get(game.id)?.includes(w) === true)

    const count = countsMap.get(game.consoleFolder) ?? { folder: game.consoleFolder, name: game.consoleName, games: 0 }
    countsMap.set(game.consoleFolder, count)
    if (!matches) continue
    count.games++

    if (onlyConsoles && !onlyConsoles.has(game.consoleFolder)) continue
    total++
    const section = sections.get(game.consoleFolder) ?? {
      folder: game.consoleFolder,
      name: game.consoleName,
      ranked: []
    }
    section.ranked.push({ game, rank: rank(s, text) })
    sections.set(game.consoleFolder, section)
  }

  const ordered = [...sections.values()]
    .map((section) => {
      section.ranked.sort(
        (a, b) =>
          a.rank - b.rank ||
          compareNatural(a.game.title, b.game.title) ||
          compareNatural(a.game.fileName, b.game.fileName)
      )
      const list: ConsoleSection = { folder: section.folder, name: section.name, games: section.ranked.map((r) => r.game) }
      return { list, matches: section.ranked.length }
    })
    .sort((a, b) => b.matches - a.matches || a.list.name.localeCompare(b.list.name))
    .map((entry) => entry.list)

  return {
    sections: ordered,
    total,
    countsByConsole: [...countsMap.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name))
  }
}

/**
 * The same matching as searchGames, but only the ids that match and the counts per console. No ranking or sorting,
 * so it is quick on a big list. Used where only the number or the set is needed.
 */
export function matchGames(
  games: Game[],
  query: { text: string; allowed?: ReadonlySet<string> | null; notes?: ReadonlyMap<string, string> | null }
): { ids: Set<string>; countsByConsole: { folder: string; name: string; games: number }[] } {
  const text = normaliseText(query.text)
  const words = text ? text.split(' ') : []
  const allowed = query.allowed ?? null
  const notes = query.notes ?? null
  const ids = new Set<string>()
  const countsMap = new Map<string, { folder: string; name: string; games: number }>()
  for (const game of games) {
    const s = searchable(game)
    const count = countsMap.get(game.consoleFolder) ?? { folder: game.consoleFolder, name: game.consoleName, games: 0 }
    countsMap.set(game.consoleFolder, count)
    if ((allowed === null || allowed.has(game.id)) && words.every((w) => s.title.includes(w) || s.file.includes(w) || notes?.get(game.id)?.includes(w) === true)) {
      count.games++
      ids.add(game.id)
    }
  }
  return {
    ids,
    countsByConsole: [...countsMap.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name))
  }
}

/** Numbers compare by value, so "Game 2" comes before "Game 10". */
// One collator, built once: creating one per comparison made sorting thousands of games slow.
const NATURAL = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
export function compareNatural(a: string, b: string): number {
  return NATURAL.compare(a, b)
}

/**
 * True when every typed word is in at least one of the fields. Accents, capitals and punctuation are ignored,
 * as for games. Empty text matches everything. Used by the Tools tab.
 */
export function matchesText(fields: string[], text: string): boolean {
  const words = normaliseText(text).split(' ').filter(Boolean)
  if (words.length === 0) return true
  const haystacks = fields.map(normaliseText)
  return words.every((w) => haystacks.some((h) => h.includes(w)))
}

/**
 * A plain phrase for the filters on, for the "no matches" message. For example:
 * `“zelda” on PlayStation and Game Boy`. Empty when nothing is on.
 */
export function describeFilters(text: string, consoleNames: string[]): string {
  const parts: string[] = []
  const typed = text.trim()
  if (typed) parts.push(`“${typed}”`)
  if (consoleNames.length === 1) parts.push(`on ${consoleNames[0]}`)
  else if (consoleNames.length > 1) parts.push(`on ${consoleNames.slice(0, -1).join(', ')} and ${consoleNames[consoleNames.length - 1]}`)
  return parts.join(' ')
}
