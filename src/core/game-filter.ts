import { isStyle, styleNamed, stylesOf } from './game-styles'
import { normaliseText } from './search'

/*
 * Advanced filters for the games list (issue #168). Pure: no Electron, no card access, so it can be tested alone.
 *
 * Rules:
 * - Different filters narrow (AND). Several values inside one filter widen (OR).
 * - Missing data never counts as 0, and never matches "less than". A game matches a filter only when the answer is yes.
 * - A value that can't be read ("199X" as a year) is "unknown", not "missing". Unknown never matches, and never counts as lacking.
 * - Details that come from a damaged gamelist.xml are unknown for every game in that console.
 */

/** One value from a game's details. Missing means the list has no value; unknown means it couldn't be read. */
export type Known<T> = { state: 'value'; value: T } | { state: 'missing' } | { state: 'unknown' }

export const VALUE_OF = <T>(value: T): Known<T> => ({ state: 'value', value })
export const MISSING: Known<never> = { state: 'missing' }
export const UNKNOWN: Known<never> = { state: 'unknown' }

/** Everything the filters can read about one game. Built in the main process, never sent to the window. */
export interface GameFacts {
  id: string
  title: string
  fileName: string
  consoleFolder: string
  bytes: number
  hasSave: boolean
  /** Lower case, without the dot, such as "zip". Empty when the file has none. */
  ext: string
  /** Regions named in the file name, such as "USA". Always known. */
  regions: string[]
  /** Own tags on the game, by id and name. Unknown when the tags file couldn't be read. */
  tags: Known<{ id: string; name: string }[]>
  /** Whether the console's gamelist.xml has an entry for this game. Unknown when the list is damaged. */
  entry: Known<true>
  genre: Known<string>
  developer: Known<string>
  publisher: Known<string>
  description: Known<string>
  /** A year from 1950 to 2100. */
  year: Known<number>
  /** A number of players, 1 to 99. */
  players: Known<number>
  /** Stars from 0 to 5. The list stores 0 to 1. */
  rating: Known<number>
  playCount: Known<number>
  /** Seconds since the epoch, as the list writes the date (read as UTC). */
  lastPlayed: Known<number>
  /** The list names a picture for this game. */
  picture: Known<true>
  favourite: Known<boolean>
  hidden: Known<boolean>
  /** From the header inside the game file, when "look inside" is on. Unknown otherwise. */
  innerTitle: Known<string>
  innerCode: Known<string>
  innerMaker: Known<string>
  innerRegion: Known<string>
}

export type PlayedMode = { mode: 'never' } | { mode: 'recent'; days: number } | { mode: 'older'; days: number }

/** The fields a "has" or "lacks" filter can name. */
export const FIELD_KEYS = [
  'save',
  'picture',
  'description',
  'entry',
  'genre',
  'developer',
  'publisher',
  'year',
  'players',
  'rating',
  'played'
] as const
export type FieldKey = (typeof FIELD_KEYS)[number]

export const FIELD_LABELS: Record<FieldKey, string> = {
  save: 'a save',
  picture: 'a picture',
  description: 'a description',
  entry: 'a gamelist entry',
  genre: 'a genre',
  developer: 'a developer',
  publisher: 'a publisher',
  year: 'a year',
  players: 'a players number',
  rating: 'a rating',
  played: 'a last played date'
}

/** Every filter is optional. An empty or missing field is "not on". */
export interface FilterSpec {
  consoles?: string[]
  /** Own tag ids. */
  tags?: string[]
  regions?: string[]
  fileTypes?: string[]
  genres?: string[]
  developers?: string[]
  publishers?: string[]
  yearFrom?: number
  yearTo?: number
  playersAtLeast?: number
  ratingAtLeast?: number
  played?: PlayedMode
  playCountAtLeast?: number
  /** Bytes, inclusive. */
  sizeMin?: number
  sizeMax?: number
  favourite?: boolean
  hidden?: boolean
  has?: FieldKey[]
  lacks?: FieldKey[]
  text?: string
  /** False: names only. True: names and details (description, genre, developer, publisher, own tags, region). */
  textDetails?: boolean
}

export const LIMITS = {
  listValues: 50,
  textChars: 100,
  nameChars: 60,
  maxSize: 1024 ** 4,
  maxYear: 2100,
  minYear: 1950,
  maxDays: 36500
}

export interface CleanResult {
  ok: true
  spec: FilterSpec
}
export interface RefusedResult {
  ok: false
  reason: string
}

const TAG_ID = /^[a-z0-9-]{1,32}$/
const CONSOLE = /^[A-Za-z0-9_.-]{1,64}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function listOf(value: unknown, check: (item: unknown) => string | null, max = LIMITS.listValues): string[] | null {
  if (!Array.isArray(value) || value.length > max) return null
  const out: string[] = []
  for (const item of value) {
    const cleaned = check(item)
    if (cleaned === null) return null
    if (!out.includes(cleaned)) out.push(cleaned)
  }
  return out
}

/** Free text from the window: trimmed, no control characters, within a length. */
function shortText(item: unknown, max: number): string | null {
  if (typeof item !== 'string') return null
  const text = item.trim()
  if (text.length === 0 || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return null
  return text
}

function whole(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null
}

/**
 * Checks a filter object from the window. Anything odd is refused with the reason, never silently changed.
 * Unknown keys are refused too, so a saved filter from a newer version can't be half-read.
 */
export function cleanSpec(raw: unknown): CleanResult | RefusedResult {
  if (!isPlainObject(raw)) return { ok: false, reason: 'The filter is not a list of choices.' }
  const known = new Set([
    'consoles', 'tags', 'regions', 'fileTypes', 'genres', 'developers', 'publishers', 'yearFrom', 'yearTo',
    'playersAtLeast', 'ratingAtLeast', 'played', 'playCountAtLeast', 'sizeMin', 'sizeMax', 'favourite', 'hidden', 'has', 'lacks',
    'text', 'textDetails'
  ])
  for (const key of Object.keys(raw)) if (!known.has(key)) return { ok: false, reason: `Unknown choice: ${key}.` }

  const spec: FilterSpec = {}
  const bad = (what: string): RefusedResult => ({ ok: false, reason: `Check ${what}.` })

  if (raw.consoles !== undefined) {
    const list = listOf(raw.consoles, (i) => (typeof i === 'string' && CONSOLE.test(i) ? i.toLowerCase() : null))
    if (!list) return bad('the consoles')
    if (list.length) spec.consoles = list
  }
  if (raw.tags !== undefined) {
    const list = listOf(raw.tags, (i) => (typeof i === 'string' && TAG_ID.test(i) ? i : null))
    if (!list) return bad('the tags')
    if (list.length) spec.tags = list
  }
  if (raw.regions !== undefined) {
    const list = listOf(raw.regions, (i) => shortText(i, LIMITS.nameChars))
    if (!list) return bad('the regions')
    if (list.length) spec.regions = list
  }
  if (raw.fileTypes !== undefined) {
    const list = listOf(raw.fileTypes, (i) => (typeof i === 'string' && /^[a-z0-9]{1,8}$/.test(i.toLowerCase()) ? i.toLowerCase() : null))
    if (!list) return bad('the file types')
    if (list.length) spec.fileTypes = list
  }
  for (const key of ['genres', 'developers', 'publishers'] as const) {
    if (raw[key] !== undefined) {
      const list = listOf(raw[key], (i) => shortText(i, LIMITS.nameChars))
      if (!list) return bad(key)
      if (list.length) spec[key] = list
    }
  }
  if (raw.yearFrom !== undefined) {
    const y = whole(raw.yearFrom, LIMITS.minYear, LIMITS.maxYear)
    if (y === null) return bad('the first year')
    spec.yearFrom = y
  }
  if (raw.yearTo !== undefined) {
    const y = whole(raw.yearTo, LIMITS.minYear, LIMITS.maxYear)
    if (y === null) return bad('the last year')
    spec.yearTo = y
  }
  if (spec.yearFrom !== undefined && spec.yearTo !== undefined && spec.yearFrom > spec.yearTo) return bad('the years: the first is after the last')
  if (raw.playersAtLeast !== undefined) {
    const n = whole(raw.playersAtLeast, 1, 99)
    if (n === null) return bad('the players number')
    spec.playersAtLeast = n
  }
  if (raw.ratingAtLeast !== undefined) {
    if (typeof raw.ratingAtLeast !== 'number' || !Number.isFinite(raw.ratingAtLeast) || raw.ratingAtLeast < 0 || raw.ratingAtLeast > 5) {
      return bad('the rating')
    }
    spec.ratingAtLeast = raw.ratingAtLeast
  }
  if (raw.played !== undefined) {
    const p = raw.played
    if (!isPlainObject(p)) return bad('the played choice')
    if (p.mode === 'never') spec.played = { mode: 'never' }
    else if ((p.mode === 'recent' || p.mode === 'older') && whole(p.days, 1, LIMITS.maxDays) !== null) {
      spec.played = { mode: p.mode, days: p.days as number }
    } else return bad('the played choice')
  }
  if (raw.playCountAtLeast !== undefined) {
    const n = whole(raw.playCountAtLeast, 1, 999_999)
    if (n === null) return bad('the play count')
    spec.playCountAtLeast = n
  }
  if (raw.sizeMin !== undefined) {
    const n = whole(raw.sizeMin, 0, LIMITS.maxSize)
    if (n === null) return bad('the smallest size')
    spec.sizeMin = n
  }
  if (raw.sizeMax !== undefined) {
    const n = whole(raw.sizeMax, 0, LIMITS.maxSize)
    if (n === null) return bad('the largest size')
    spec.sizeMax = n
  }
  if (spec.sizeMin !== undefined && spec.sizeMax !== undefined && spec.sizeMin > spec.sizeMax) return bad('the sizes: the smallest is larger than the largest')
  for (const key of ['favourite', 'hidden'] as const) {
    if (raw[key] !== undefined) {
      if (typeof raw[key] !== 'boolean') return bad(key)
      spec[key] = raw[key] as boolean
    }
  }
  for (const key of ['has', 'lacks'] as const) {
    if (raw[key] !== undefined) {
      const list = listOf(raw[key], (i) => ((FIELD_KEYS as readonly string[]).includes(i as string) ? (i as string) : null), FIELD_KEYS.length)
      if (!list) return bad(key)
      if (list.length) spec[key] = list as FieldKey[]
    }
  }
  if (spec.has && spec.lacks && spec.has.some((k) => spec.lacks!.includes(k))) return bad('has and lacks: the same thing is in both')
  if (raw.text !== undefined) {
    if (raw.text === '') {
      // Empty text is no filter.
    } else {
      const text = shortText(raw.text, LIMITS.textChars)
      if (text === null) return bad('the words')
      spec.text = text
    }
  }
  if (raw.textDetails !== undefined) {
    if (typeof raw.textDetails !== 'boolean') return bad('where to look for words')
    spec.textDetails = raw.textDetails
  }
  return { ok: true, spec }
}

// ---- Matching ----

type Verdict = boolean | null

/** Yes or no for a value: a missing or unknown value is not a yes. */
function valueYes<T>(known: Known<T>, test: (value: T) => boolean): boolean {
  return known.state === 'value' && test(known.value)
}

/** True when the game has the field, false when the list lacks it, null when the list couldn't be read. */
function hasField(game: GameFacts, key: FieldKey): Verdict {
  const of = (k: Known<unknown>): Verdict => (k.state === 'value' ? true : k.state === 'missing' ? false : null)
  switch (key) {
    case 'save':
      return game.hasSave
    case 'picture':
      return of(game.picture)
    case 'description':
      return of(game.description)
    case 'entry':
      return of(game.entry)
    case 'genre':
      return of(game.genre)
    case 'developer':
      return of(game.developer)
    case 'publisher':
      return of(game.publisher)
    case 'year':
      return of(game.year)
    case 'players':
      return of(game.players)
    case 'rating':
      return of(game.rating)
    case 'played':
      return of(game.lastPlayed)
  }
}

const sameText = (a: string, b: string): boolean => normaliseText(a) === normaliseText(b)

function anyOf(wanted: string[], values: Known<string>): boolean {
  return valueYes(values, (v) => wanted.some((w) => sameText(w, v)))
}

/** The styles of a game, read from its genre. Empty when it has none. */
function stylesOfGame(game: GameFacts): string[] {
  return game.genre.state === 'value' ? stylesOf(game.genre.value) : []
}

/**
 * The Style filter. A wanted value that is a style ("RPG") matches every genre text that names it, in any language.
 * Any other value, as an older saved filter may hold, matches that genre text exactly.
 */
function genreMatches(wanted: string[], genre: Known<string>): boolean {
  if (genre.state !== 'value') return false
  const styles = stylesOf(genre.value)
  return wanted.some((w) => {
    const style = isStyle(w)
    return style ? styles.includes(style) : sameText(w, genre.value)
  })
}

/** The words, each found in at least one field. Names only by default. Typing a style alone, such as "rpg", also finds games of that style. */
function textMatches(game: GameFacts, text: string, details: boolean): boolean {
  const words = normaliseText(text).split(' ').filter(Boolean)
  if (words.length === 0) return true
  const named = styleNamed(text)
  if (named && stylesOfGame(game).includes(named)) return true
  const fields: string[] = [game.title, stripExt(game.fileName)]
  if (details) {
    for (const k of [game.description, game.genre, game.developer, game.publisher] as Known<string>[]) {
      if (k.state === 'value') fields.push(k.value)
    }
    fields.push(...stylesOfGame(game))
    if (game.tags.state === 'value') fields.push(...game.tags.value.map((tag) => tag.name))
    for (const k of [game.innerTitle, game.innerCode, game.innerMaker] as Known<string>[]) {
      if (k.state === 'value') fields.push(k.value)
    }
    fields.push(...game.regions)
  }
  const haystacks = fields.map(normaliseText)
  return words.every((w) => haystacks.some((h) => h.includes(w)))
}

function stripExt(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** Whether one game matches every filter in the spec. `now` is in seconds since the epoch. */
export function matchGame(game: GameFacts, spec: FilterSpec, now: number): boolean {
  if (spec.consoles?.length && !spec.consoles.includes(game.consoleFolder)) return false
  if (spec.tags?.length) {
    if (game.tags.state !== 'value') return false
    const wanted = spec.tags
    if (!game.tags.value.some((tag) => wanted.includes(tag.id))) return false
  }
  if (spec.regions?.length && !game.regions.some((r) => spec.regions!.some((w) => sameText(w, r)))) return false
  if (spec.fileTypes?.length && !spec.fileTypes.includes(game.ext)) return false
  if (spec.genres?.length && !genreMatches(spec.genres, game.genre)) return false
  if (spec.developers?.length && !anyOf(spec.developers, game.developer)) return false
  if (spec.publishers?.length && !anyOf(spec.publishers, game.publisher)) return false
  if (spec.yearFrom !== undefined || spec.yearTo !== undefined) {
    const from = spec.yearFrom ?? -Infinity
    const to = spec.yearTo ?? Infinity
    if (!valueYes(game.year, (y) => y >= from && y <= to)) return false
  }
  if (spec.playersAtLeast !== undefined && !valueYes(game.players, (n) => n >= spec.playersAtLeast!)) return false
  if (spec.ratingAtLeast !== undefined && !valueYes(game.rating, (r) => r >= spec.ratingAtLeast!)) return false
  if (spec.played && !playedMatches(game, spec.played, now)) return false
  if (spec.playCountAtLeast !== undefined && !valueYes(game.playCount, (n) => n >= spec.playCountAtLeast!)) return false
  if (spec.sizeMin !== undefined && game.bytes < spec.sizeMin) return false
  if (spec.sizeMax !== undefined && game.bytes > spec.sizeMax) return false
  if (spec.favourite !== undefined && !valueYes(game.favourite, (f) => f === spec.favourite)) return false
  if (spec.hidden !== undefined && !valueYes(game.hidden, (h) => h === spec.hidden)) return false
  for (const key of spec.has ?? []) if (hasField(game, key) !== true) return false
  for (const key of spec.lacks ?? []) if (hasField(game, key) !== false) return false
  if (spec.text && !textMatches(game, spec.text, spec.textDetails === true)) return false
  return true
}

/** Last played and play count. "Never" is no last played date and no play count of 1 or more; unknown never matches. */
function playedMatches(game: GameFacts, mode: PlayedMode, now: number): boolean {
  if (mode.mode === 'never') {
    if (game.lastPlayed.state === 'unknown' || game.playCount.state === 'unknown') return false
    const countPlayed = game.playCount.state === 'value' && game.playCount.value > 0
    return !countPlayed && game.lastPlayed.state === 'missing'
  }
  if (game.lastPlayed.state !== 'value') return false
  const since = now - mode.days * 86400
  return mode.mode === 'recent' ? game.lastPlayed.value >= since : game.lastPlayed.value < since
}

/** Ids of the games that match, in the order given. Pure, so the window never does this work. */
export function matchIds(games: GameFacts[], spec: FilterSpec, now: number): string[] {
  const out: string[] = []
  for (const game of games) if (matchGame(game, spec, now)) out.push(game.id)
  return out
}

// ---- Naming the filters (chips and "No games match") ----

export interface Criterion {
  /** Stable key, such as "year" or "genre", for choosing which one to loosen. */
  key: string
  label: string
  part: FilterSpec
}

/** Each active choice as one labelled criterion, so each can be shown, removed, or named. */
export function criteriaOf(spec: FilterSpec, names: { console?: (folder: string) => string } = {}): Criterion[] {
  const out: Criterion[] = []
  const add = (key: string, label: string, part: FilterSpec) => out.push({ key, label, part })
  const list = (values: string[]) => values.join(' or ')
  if (spec.consoles?.length) {
    const label = spec.consoles.map((f) => names.console?.(f) ?? f).join(' or ')
    add('consoles', `Console: ${label}`, { consoles: spec.consoles })
  }
  if (spec.tags?.length) add('tags', `Tag: ${spec.tags.join(' or ')}`, { tags: spec.tags })
  if (spec.regions?.length) add('regions', `Region: ${list(spec.regions)}`, { regions: spec.regions })
  if (spec.fileTypes?.length) add('fileTypes', `File type: ${list(spec.fileTypes)}`, { fileTypes: spec.fileTypes })
  if (spec.genres?.length) add('genres', `Style: ${list(spec.genres)}`, { genres: spec.genres })
  if (spec.developers?.length) add('developers', `Developer: ${list(spec.developers)}`, { developers: spec.developers })
  if (spec.publishers?.length) add('publishers', `Publisher: ${list(spec.publishers)}`, { publishers: spec.publishers })
  if (spec.yearFrom !== undefined || spec.yearTo !== undefined) {
    const label =
      spec.yearFrom !== undefined && spec.yearTo !== undefined
        ? `${spec.yearFrom} to ${spec.yearTo}`
        : spec.yearFrom !== undefined
          ? `from ${spec.yearFrom}`
          : `up to ${spec.yearTo}`
    add('year', `Year: ${label}`, { yearFrom: spec.yearFrom, yearTo: spec.yearTo })
  }
  if (spec.playersAtLeast !== undefined) add('players', `Players: ${spec.playersAtLeast} or more`, { playersAtLeast: spec.playersAtLeast })
  if (spec.ratingAtLeast !== undefined) add('rating', `Rating: ${spec.ratingAtLeast} stars or more`, { ratingAtLeast: spec.ratingAtLeast })
  if (spec.playCountAtLeast !== undefined) {
    add('plays', `Played at least ${spec.playCountAtLeast} ${spec.playCountAtLeast === 1 ? 'time' : 'times'}`, { playCountAtLeast: spec.playCountAtLeast })
  }
  if (spec.played) {
    const p = spec.played
    const label = p.mode === 'never' ? 'Never' : p.mode === 'recent' ? `In the last ${p.days} days` : `Longer ago than ${p.days} days`
    add('played', `Played: ${label}`, { played: p })
  }
  if (spec.sizeMin !== undefined || spec.sizeMax !== undefined) {
    add('size', `Size: ${sizeWords(spec.sizeMin ?? 0)} to ${spec.sizeMax === undefined ? 'any' : sizeWords(spec.sizeMax)}`, {
      sizeMin: spec.sizeMin,
      sizeMax: spec.sizeMax
    })
  }
  if (spec.favourite !== undefined) add('favourite', `Favourite: ${spec.favourite ? 'yes' : 'no'}`, { favourite: spec.favourite })
  if (spec.hidden !== undefined) add('hidden', `Hidden: ${spec.hidden ? 'yes' : 'no'}`, { hidden: spec.hidden })
  for (const key of spec.has ?? []) add(`has:${key}`, `Has: ${FIELD_LABELS[key]}`, { has: [key] })
  for (const key of spec.lacks ?? []) add(`lacks:${key}`, `Lacks: ${FIELD_LABELS[key]}`, { lacks: [key] })
  if (spec.text) {
    add('text', `Text: “${spec.text}”${spec.textDetails ? ' (names and details)' : ''}`, {
      text: spec.text,
      textDetails: spec.textDetails
    })
  }
  return out
}

/** A size in plain words: 0 bytes, 512 KB, 3.5 MB, 1.2 GB. */
export function sizeWords(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const shown = unit === 0 ? String(value) : value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
  return `${shown} ${units[unit]}`
}

/** A spec with one criterion taken off. Used to name the filter to loosen. */
export function withoutCriterion(spec: FilterSpec, key: string): FilterSpec {
  const out: FilterSpec = { ...spec }
  const drop = (...names: (keyof FilterSpec)[]) => names.forEach((n) => delete out[n])
  switch (key) {
    case 'consoles': drop('consoles'); break
    case 'tags': drop('tags'); break
    case 'regions': drop('regions'); break
    case 'fileTypes': drop('fileTypes'); break
    case 'genres': drop('genres'); break
    case 'developers': drop('developers'); break
    case 'publishers': drop('publishers'); break
    case 'year': drop('yearFrom', 'yearTo'); break
    case 'players': drop('playersAtLeast'); break
    case 'rating': drop('ratingAtLeast'); break
    case 'played': drop('played'); break
    case 'plays': drop('playCountAtLeast'); break
    case 'size': drop('sizeMin', 'sizeMax'); break
    case 'favourite': drop('favourite'); break
    case 'hidden': drop('hidden'); break
    case 'text': drop('text', 'textDetails'); break
    default:
      if (key.startsWith('has:')) out.has = (spec.has ?? []).filter((k) => k !== key.slice(4))
      else if (key.startsWith('lacks:')) out.lacks = (spec.lacks ?? []).filter((k) => k !== key.slice(6))
  }
  if (out.has?.length === 0) delete out.has
  if (out.lacks?.length === 0) delete out.lacks
  return out
}

export interface NoMatchHint {
  /** The criterion whose removal finds the most games. Null when no single removal finds any. */
  key: string | null
  label: string | null
  count: number
  total: number
}

/** Which one filter, if taken off, finds the most games. Only counts; the window is told the label and the number. */
export function loosenHint(games: GameFacts[], spec: FilterSpec, now: number, names?: { console?: (f: string) => string }): NoMatchHint {
  const criteria = criteriaOf(spec, names)
  let best: NoMatchHint = { key: null, label: null, count: 0, total: games.length }
  for (const c of criteria) {
    const count = matchIds(games, withoutCriterion(spec, c.key), now).length
    if (count > best.count) best = { key: c.key, label: c.label, count, total: games.length }
  }
  return best
}

// ---- Option lists: values from the card, with counts ----

export interface OptionCount {
  value: string
  count: number
}

/**
 * Distinct values of one detail across the games, most common first, then A to Z. Values are cut to a length, and
 * at most `max` are returned. `total` is how many distinct values there were, so the window can say "and N more".
 */
export function optionCounts(games: GameFacts[], field: 'genre' | 'developer' | 'publisher', max = LIMITS.listValues): { options: OptionCount[]; total: number } {
  const byKey = new Map<string, { value: string; count: number }>()
  if (field === 'genre') {
    // Genres are offered as styles: one "RPG" in place of "Jogos de RPG", "Role-playing (RPG)" and "ROLE PLAYING GAMES".
    for (const game of games) {
      for (const style of stylesOfGame(game)) {
        const entry = byKey.get(style) ?? { value: style, count: 0 }
        entry.count++
        byKey.set(style, entry)
      }
    }
    const all = [...byKey.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'en', { sensitivity: 'base' }))
    return { options: all.slice(0, max), total: all.length }
  }
  for (const game of games) {
    const known = game[field]
    if (known.state !== 'value') continue
    const value = known.value.slice(0, LIMITS.nameChars)
    const key = normaliseText(value)
    if (key === '') continue
    const entry = byKey.get(key) ?? { value, count: 0 }
    entry.count++
    byKey.set(key, entry)
  }
  const all = [...byKey.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'en', { sensitivity: 'base' }))
  return { options: all.slice(0, max), total: all.length }
}

// ---- Dates and odd values, read from the list ----

/** A year from a list value: "1995", "19950101T000000" or "1995-01-01". "199X" and anything else is unknown. */
export function readYear(raw: string): Known<number> {
  const text = raw.trim()
  if (text === '') return MISSING
  const m = /^(\d{4})(?:\d{4}T\d{6}|-\d{2}-\d{2}(?:T.*)?)?$/.exec(text)
  if (!m) return UNKNOWN
  const year = Number(m[1])
  return year >= LIMITS.minYear && year <= LIMITS.maxYear ? VALUE_OF(year) : UNKNOWN
}

/** Players as a whole number from 1 to 99. */
export function readPlayers(raw: string): Known<number> {
  const text = raw.trim()
  if (text === '') return MISSING
  if (!/^\d{1,2}$/.test(text)) return UNKNOWN
  const n = Number(text)
  return n >= 1 && n <= 99 ? VALUE_OF(n) : UNKNOWN
}

/** The list stores 0 to 1. Shown as 0 to 5 stars. Anything else is unknown. */
export function readRating(raw: string): Known<number> {
  const text = raw.trim()
  if (text === '') return MISSING
  if (!/^\d+(\.\d+)?$/.test(text)) return UNKNOWN
  const v = Number(text)
  return v >= 0 && v <= 1 ? VALUE_OF(Math.round(v * 5 * 100) / 100) : UNKNOWN
}

/** A whole count from 0 up. */
export function readCount(raw: string): Known<number> {
  const text = raw.trim()
  if (text === '') return MISSING
  if (!/^\d{1,9}$/.test(text)) return UNKNOWN
  return VALUE_OF(Number(text))
}

/** A yes or no from the list: "true", "false", "1", "0". Anything else is unknown. */
export function readFlag(raw: string): Known<boolean> {
  const text = raw.trim().toLowerCase()
  if (text === '') return MISSING
  if (text === 'true' || text === '1') return VALUE_OF(true)
  if (text === 'false' || text === '0') return VALUE_OF(false)
  return UNKNOWN
}

/** Text from the list. Empty is missing. */
export function readText(raw: string): Known<string> {
  const text = raw.trim()
  return text === '' ? MISSING : VALUE_OF(text)
}
