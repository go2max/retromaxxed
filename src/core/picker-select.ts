/**
 * Chooses a small, balanced set of games from a list of candidates. Pure: no files, no Electron.
 * The same candidates and the same choices (including the seed) always give the same set.
 *
 * Size is counted one way everywhere (see countedOf): each file once, each game-list entry, a fixed allowance for
 * each console's game-list header and footer, and a fixed allowance for the saved choices. The real files are never
 * larger than the counted size.
 */

/** One file a game needs. `key` is unique on the card, so a file shared by two games counts once. */
export interface CandidateFile {
  key: string
  size: number
}

/** One game the picker may choose. Built from the card by picker-scan.ts. */
export interface Candidate {
  /** Unique on the card, such as "gba/Game.gba". */
  id: string
  title: string
  consoleFolder: string
  consoleName: string
  arcade: boolean
  favourite: boolean
  /** From gamelist.xml, 0 to 1 as the game list writes it. Null when there is none. */
  rating: number | null
  /** As the game list writes it. Null when there is none. */
  genre: string | null
  hasSave: boolean
  /** Every file the game needs: the game, its discs or tracks, its art and its saves. */
  files: CandidateFile[]
  /** Size of the game's game-list entry in bytes, copied with it. 0 when there is none. */
  entryBytes: number
  /** Games that are versions of one title share a group. Null when the title has no other version on the card. */
  group: string | null
  /** Lower is better. Decides which version of a title is kept. */
  rank: number
}

export interface Choices {
  /** Total counted size, or null for no limit. */
  totalBytes: number | null
  /** Most games per console, or null for no limit. */
  perConsole: number | null
  /** Console folders to choose from, or null for all of them. */
  consoles: string[] | null
  /** Keep one version of each title. */
  oneVersion: boolean
  /** Card ids that must be in the set when they fit. */
  always: string[]
  /** Card ids that must never be in the set. Wins over everything. */
  never: string[]
  seed: number
}

export interface Pick {
  id: string
  title: string
  consoleFolder: string
  consoleName: string
  /** The game's own files and its game-list entry. */
  bytes: number
  reason: string
  /** Plain sentences to check before copying, such as the parent and BIOS files of arcade games. */
  checks: string[]
}

export interface LeftOut {
  id: string
  title: string
  reason: string
}

export interface Proposal {
  picks: Pick[]
  /** Counted size of the whole set, the figure a size limit is checked against. */
  counted: number
  leftOut: LeftOut[]
  notes: string[]
}

/** Room kept for one console's game-list header and footer. */
export const CONSOLE_ALLOWANCE = 4096
/** Room kept for the saved choices file: its settings, plus this much for each game listed in it. */
export const CHOICES_ALLOWANCE = 4096
export const CHOICE_ID_ALLOWANCE = 64
/** How many candidates are looked at to find one from a genre not yet chosen in its console. */
const GENRE_WINDOW = 20

/** Size of a set, counted the one way every check uses. */
export function countedOf(list: Candidate[]): number {
  const seen = new Set<string>()
  const consoles = new Set<string>()
  let total = CHOICES_ALLOWANCE
  for (const c of list) {
    total += c.entryBytes + CHOICE_ID_ALLOWANCE
    consoles.add(c.consoleFolder)
    for (const f of c.files) {
      if (seen.has(f.key)) continue
      seen.add(f.key)
      total += f.size
    }
  }
  return total + consoles.size * CONSOLE_ALLOWANCE
}

/** A stable number from 0 up to, not including, 1, from the seed and the id. */
export function noiseFor(seed: number, id: string): number {
  let h = 0x811c9dc5
  const text = `${seed}\u0000${id}`
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0) / 4294967296
}

/** Half stars, as the person reads them: 0.9 becomes "4.5". */
export function ratingText(rating: number): string {
  const stars = Math.round(rating * 10) / 2
  return Number.isInteger(stars) ? String(stars) : stars.toFixed(1)
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Keeps one version of each title. An always-included version wins; otherwise the best ranked version that
 * isn't never-included. The other versions are listed as left out.
 */
function keepOneVersion(candidates: Candidate[], always: Set<string>, never: Set<string>, notes: string[]): { kept: Candidate[]; left: LeftOut[] } {
  const groups = new Map<string, Candidate[]>()
  const kept: Candidate[] = []
  const left: LeftOut[] = []
  for (const c of candidates) {
    if (c.group === null) {
      kept.push(c)
      continue
    }
    const list = groups.get(c.group) ?? []
    list.push(c)
    groups.set(c.group, list)
  }
  for (const members of groups.values()) {
    const open = members.filter((c) => !never.has(c.id))
    if (open.length === 0) continue
    const listed = open.filter((c) => always.has(c.id)).sort((a, b) => compareText(a.id, b.id))
    const winner = listed[0] ?? [...open].sort((a, b) => a.rank - b.rank || compareText(a.id, b.id))[0]!
    kept.push(winner)
    for (const c of open) {
      if (c !== winner) left.push({ id: c.id, title: c.title, reason: `Another version of ${winner.title} is picked` })
    }
    for (const extra of listed.slice(1)) {
      notes.push(`${extra.title} and ${winner.title} are versions of one title, so only ${winner.title} is included.`)
    }
  }
  return { kept, left }
}

/** Favourites first, then rated games, then the rest; each band by rating, then by the seed. */
function scoreOf(c: Candidate, seed: number): number {
  const tier = c.favourite ? 2 : c.rating !== null ? 1 : 0
  return tier * 10 + (c.rating ?? 0) * 5 + noiseFor(seed, c.id)
}

function reasonFor(c: Candidate, fills: boolean, newGenre: boolean, consoleName: string, perConsole: number | null): string {
  if (c.favourite) return 'Favourite'
  if (c.rating !== null) return `Rated ${ratingText(c.rating)}`
  if (fills && perConsole !== null) return `Fills your ${perConsole} for ${consoleName}`
  if (newGenre && c.genre !== null) return `New genre: ${c.genre}`
  return 'Picked at random'
}

/**
 * Builds the set. Always-included games go first, then the consoles take turns, so no console crowds out the others.
 * Within a console, favourites come first, then rated games, then a seeded shuffle; a genre not yet in the console is preferred.
 */
export function pickGames(candidates: Candidate[], choices: Choices): Proposal {
  const notes: string[] = []
  const always = new Set(choices.always)
  const never = new Set(choices.never)
  const allowed = choices.consoles === null ? null : new Set(choices.consoles.map((f) => f.toLowerCase()))
  for (const id of choices.always) {
    if (never.has(id)) notes.push(`${id} is in both lists, so it is left out.`)
  }

  let pool = candidates.filter((c) => !never.has(c.id) && (allowed === null || allowed.has(c.consoleFolder.toLowerCase())))
  const leftOut: LeftOut[] = []
  if (choices.oneVersion) {
    const kept = keepOneVersion(pool, always, never, notes)
    pool = kept.kept
    leftOut.push(...kept.left)
  }

  const onCard = new Set(candidates.map((c) => c.id))
  const missing = choices.always.filter((id) => !onCard.has(id) && !never.has(id)).length
  if (missing > 0) notes.push(`${missing} always-included ${missing === 1 ? 'game is' : 'games are'} not on this card.`)

  const claimed = new Set<string>()
  const consolesUsed = new Set<string>()
  const countByConsole = new Map<string, number>()
  const genresByConsole = new Map<string, Set<string>>()
  const picks: Pick[] = []
  const budget = choices.totalBytes === null ? Infinity : choices.totalBytes
  let counted = CHOICES_ALLOWANCE

  /** What adding this game adds to the counted size. */
  const costOf = (c: Candidate): number => {
    let cost = c.entryBytes + CHOICE_ID_ALLOWANCE + (consolesUsed.has(c.consoleFolder) ? 0 : CONSOLE_ALLOWANCE)
    for (const f of c.files) if (!claimed.has(f.key)) cost += f.size
    return cost
  }
  const quotaFull = (folder: string): boolean => choices.perConsole !== null && (countByConsole.get(folder) ?? 0) >= choices.perConsole
  const take = (c: Candidate, reason: string) => {
    const cost = costOf(c)
    let bytes = c.entryBytes
    for (const f of c.files) {
      if (!claimed.has(f.key)) {
        claimed.add(f.key)
        bytes += f.size
      }
    }
    counted += cost
    consolesUsed.add(c.consoleFolder)
    countByConsole.set(c.consoleFolder, (countByConsole.get(c.consoleFolder) ?? 0) + 1)
    if (c.genre !== null) {
      const set = genresByConsole.get(c.consoleFolder) ?? new Set<string>()
      set.add(c.genre)
      genresByConsole.set(c.consoleFolder, set)
    }
    picks.push({
      id: c.id,
      title: c.title,
      consoleFolder: c.consoleFolder,
      consoleName: c.consoleName,
      bytes,
      reason,
      checks: c.arcade ? ['Arcade: check that its parent and BIOS zips are on the card. This app cannot always tell which ones it needs.'] : []
    })
  }

  // Always-included games first, in title order.
  const alwaysList = pool.filter((c) => always.has(c.id)).sort((a, b) => compareText(a.title, b.title) || compareText(a.id, b.id))
  for (const c of alwaysList) {
    if (quotaFull(c.consoleFolder)) {
      leftOut.push({ id: c.id, title: c.title, reason: `${c.consoleName} is full at ${choices.perConsole}` })
    } else if (counted + costOf(c) > budget) {
      leftOut.push({ id: c.id, title: c.title, reason: 'Over the size limit' })
    } else {
      take(c, 'Always included')
    }
  }

  // The rest, one queue per console, best first.
  interface Queue {
    folder: string
    name: string
    items: Candidate[]
    taken: Uint8Array
    head: number
  }
  const byConsole = new Map<string, Candidate[]>()
  for (const c of pool) {
    if (always.has(c.id)) continue
    const list = byConsole.get(c.consoleFolder) ?? []
    list.push(c)
    byConsole.set(c.consoleFolder, list)
  }
  const queues: Queue[] = [...byConsole.keys()].sort(compareText).map((folder) => {
    const items = byConsole.get(folder)!
    const scored = items.map((c) => ({ c, s: scoreOf(c, choices.seed) }))
    scored.sort((a, b) => b.s - a.s || compareText(a.c.id, b.c.id))
    return {
      folder,
      name: items[0]!.consoleName,
      items: scored.map((x) => x.c),
      taken: new Uint8Array(items.length),
      head: 0
    }
  })

  /** The next untaken candidate: the first in the window whose genre is new to the console, else the first untaken one. */
  const nextIndex = (q: Queue): number => {
    while (q.head < q.items.length && q.taken[q.head]) q.head++
    const seen = genresByConsole.get(q.folder)
    let first = -1
    let scanned = 0
    for (let i = q.head; i < q.items.length && scanned < GENRE_WINDOW; i++) {
      if (q.taken[i]) continue
      scanned++
      if (first < 0) first = i
      const g = q.items[i]!.genre
      if (g === null || !seen?.has(g)) return i
    }
    return first
  }

  let moved = true
  while (moved) {
    moved = false
    for (const q of queues) {
      if (quotaFull(q.folder)) continue
      const i = nextIndex(q)
      if (i < 0) continue
      moved = true
      q.taken[i] = 1
      const c = q.items[i]!
      if (counted + costOf(c) > budget) continue
      const newGenre = c.genre !== null && !(genresByConsole.get(q.folder)?.has(c.genre) ?? false)
      const fills = choices.perConsole !== null && (countByConsole.get(q.folder) ?? 0) + 1 === choices.perConsole
      take(c, reasonFor(c, fills, newGenre, q.name, choices.perConsole))
    }
  }

  return { picks, counted, leftOut, notes }
}

export interface SetCheck {
  ok: boolean
  /** Counted size of the set, as countedOf counts it. */
  counted: number
  games: number
  /** Plain sentences, one per problem. Empty when ok. */
  problems: string[]
}

/**
 * Checks a set the person has built (ticks, added games) against the same limits the picker uses.
 * Used before anything is copied, so the limits are never exceeded.
 */
export function checkSet(candidates: Candidate[], choices: Choices, ids: string[]): SetCheck {
  const byId = new Map(candidates.map((c) => [c.id, c]))
  const problems: string[] = []
  const never = new Set(choices.never)
  const allowed = choices.consoles === null ? null : new Set(choices.consoles.map((f) => f.toLowerCase()))
  const seen = new Set<string>()
  const set: Candidate[] = []
  for (const id of ids) {
    const c = byId.get(id)
    if (!c) {
      problems.push(`${id} is not on this card any more.`)
      continue
    }
    if (seen.has(id)) continue
    seen.add(id)
    if (never.has(id)) problems.push(`${c.title} is in your never-include list.`)
    if (allowed !== null && !allowed.has(c.consoleFolder.toLowerCase())) problems.push(`${c.consoleName} is not one of the chosen consoles.`)
    set.push(c)
  }
  if (choices.oneVersion) {
    const groups = new Map<string, string>()
    for (const c of set) {
      if (c.group === null) continue
      const first = groups.get(c.group)
      if (first) problems.push(`${c.title} and ${first} are versions of one title. Keep one.`)
      else groups.set(c.group, c.title)
    }
  }
  if (choices.perConsole !== null) {
    const counts = new Map<string, number>()
    for (const c of set) counts.set(c.consoleFolder, (counts.get(c.consoleFolder) ?? 0) + 1)
    for (const c of set) {
      const n = counts.get(c.consoleFolder) ?? 0
      if (n > choices.perConsole) {
        problems.push(`${c.consoleName} has ${n} games. The limit is ${choices.perConsole}.`)
        break
      }
    }
  }
  const counted = countedOf(set)
  if (choices.totalBytes !== null && counted > choices.totalBytes) problems.push('The set is over the size limit. Untick a game.')
  return { ok: problems.length === 0, counted, games: set.length, problems: [...new Set(problems)] }
}
