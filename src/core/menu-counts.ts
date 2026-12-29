/*
 * Menu counts, pure parts (issue #120): types, the two lists and the plain sentences. No file access, so the
 * window can use them too. Reading and CSV live in menu-stats.ts.
 */

const LIST_LIMIT = 100

export interface MenuRow {
  /** Index of the games partition in the card's order. Never a name or a path. */
  card: number
  console: string
  folder: string
  title: string
  fileName: string
  /** Times started, as the menu counted them. Always above 0. */
  starts: number
  /** Unix seconds read as UTC, or null when the menu's date is missing or wrong. */
  lastStarted: number | null
}

export interface MenuStatsIgnored {
  futureDates: number
  wrongDates: number
  damagedCounts: number
  duplicates: number
}

export interface MenuStats {
  /** Every game the menu has counted, in no set order. */
  rows: MenuRow[]
  /** Consoles whose list is there but can't be read, named by console and card. */
  unreadable: { console: string; card: number }[]
  /** Consoles with a list that the menu hasn't counted anything in. */
  noCounts: boolean
  /** True when at least one console has a game list on the card. */
  anyLists: boolean
  /** True when the card has a games partition. */
  hasGamesCard: boolean
  /** Second games card present: the lists cover both cards. */
  twoCards: boolean
  ignored: MenuStatsIgnored
}

/** The most-started list: highest count first, then the title. Only games with a count above 0. */
export function mostStarted(stats: MenuStats, consoleFolder: string | null = null): MenuRow[] {
  return stats.rows
    .filter((r) => consoleFolder === null || r.folder === consoleFolder)
    .sort((a, b) => b.starts - a.starts || compareTitles(a, b))
    .slice(0, LIST_LIMIT)
}

/** The recently-started list: newest date first. Only games with a valid date. */
export function recentlyStarted(stats: MenuStats, consoleFolder: string | null = null): MenuRow[] {
  return stats.rows
    .filter((r) => r.lastStarted !== null && (consoleFolder === null || r.folder === consoleFolder))
    .sort((a, b) => (b.lastStarted ?? 0) - (a.lastStarted ?? 0) || compareTitles(a, b))
    .slice(0, LIST_LIMIT)
}

export function compareTitles(a: MenuRow, b: MenuRow): number {
  return a.title < b.title ? -1 : a.title > b.title ? 1 : a.card - b.card || (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0)
}

/** One plain sentence per console whose list couldn't be read. The other consoles still show. */
export function unreadableSentences(stats: MenuStats): string[] {
  return stats.unreadable.map((u) => {
    const where = stats.twoCards ? (u.card === 0 ? ' on the first games card' : ' on the second games card') : ''
    return `The menu's list for ${u.console}${where} couldn't be read, so its counts are not shown. The other consoles still show.`
  })
}

/** Plain sentences that say why there are no counts. Empty when there are counts. */
export function whyNoCounts(stats: MenuStats): string[] {
  if (!stats.hasGamesCard) return ['No games card was found on this computer, so nothing could be read.']
  if (!stats.anyLists) return ['This card has no game lists yet. The menu makes them, so this is normal on a new card.']
  if (stats.noCounts) return ["The menu hasn't counted any game starts on this card yet. Start a game on the handheld, go back to the menu, then open this again."]
  return []
}
