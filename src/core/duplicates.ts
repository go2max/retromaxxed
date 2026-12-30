import rulesData from '../../data/duplicate-rules.json'
import { consoleInfo } from './consoles'
import { nameFactsOf } from './game-release'
import { compareNatural, normaliseText } from './search'
import { CLOCK_EARLIEST_MS, CLOCK_FUTURE_SLACK_MS } from './save-fill'
import type { DuplicateGroup, Game } from './types'

interface Rules {
  regionOrder: string[]
  regionCodes: Record<string, string>
  ignorableRegionCodes: string[]
  languages: string[]
}

const rules = rulesData as Rules

/** Region names a person can put first, in the default order. */
export const REGIONS: string[] = [...rules.regionOrder]

const REGION_BY_LOWER = new Map(rules.regionOrder.map((r) => [r.toLowerCase(), r]))
const LANGUAGES = new Set(rules.languages.map((l) => l.toLowerCase()))
/** Matches (...) and [...] tags, in the order they appear. */
const TAG = /\(([^()]*)\)|\[([^[\]]*)\]/g

/** A tag that doesn't make a copy different. "region" is the readable name when it names one. */
type Tag =
  | { kind: 'ignore'; region: string | null; revision: number | null; verified: boolean }
  | { kind: 'key'; text: string }

/** Works out what one tag means. Anything unclear is a "key" tag, so it keeps copies apart. */
function classify(whole: string, inner: string | undefined, square: string | undefined): Tag {
  const content = (inner ?? square ?? '').trim()
  // Brackets stay in the text, so (Disc 1) and [Disc 1] are different.
  const key: Tag = { kind: 'key', text: whole.toLowerCase().replace(/\s+/g, ' ').trim() }
  if (square !== undefined) {
    // [!] is a verified good dump. Any other square tag, such as [b] or [T+Eng], is a difference.
    return content === '!' ? { kind: 'ignore', region: null, revision: null, verified: true } : key
  }
  if (content === '') return key

  const items = content.split(',').map((i) => i.trim())
  if (items.every((i) => REGION_BY_LOWER.has(i.toLowerCase()))) {
    return { kind: 'ignore', region: REGION_BY_LOWER.get(items[0]!.toLowerCase())!, revision: null, verified: false }
  }
  if (items.length === 1 && isRegionCode(items[0]!)) {
    const code = items[0]!.toUpperCase()
    return { kind: 'ignore', region: rules.regionCodes[code[0]!] ?? null, revision: null, verified: false }
  }
  if (items.every((i) => LANGUAGES.has(i.toLowerCase()))) {
    return { kind: 'ignore', region: null, revision: null, verified: false }
  }
  const revision = /^(?:rev|v)\s*([0-9]+(?:\.[0-9]+)?|[a-z])$/i.exec(content)
  if (revision) {
    const value = revision[1]!
    const number = /^[a-z]$/i.test(value) ? value.toUpperCase().charCodeAt(0) - 64 : Number(value)
    return { kind: 'ignore', region: null, revision: number, verified: false }
  }
  return key
}

function isRegionCode(text: string): boolean {
  const letters = text.toUpperCase()
  if (!/^[A-Z]{1,3}$/.test(letters)) return false
  const allowed = new Set(rules.ignorableRegionCodes)
  return [...letters].every((c) => allowed.has(c)) && new Set(letters).size === letters.length
}

/** The parts of a file name that decide which copies match. */
interface Parsed {
  /** The title with tags removed, ", The" moved to the front, in the case it was written. */
  title: string
  /** Normalised title, the first part of the group key. */
  titleKey: string
  tags: Tag[]
}

/** Strips the extension, a leading stock number and the tags from a file name, and reads the tags. */
function parse(consoleFolder: string, fileName: string): Parsed {
  const info = consoleInfo(consoleFolder)
  let base = fileName
  const lower = base.toLowerCase()
  const known = info?.extensions.find((e) => lower.endsWith(e))
  if (known) {
    base = base.slice(0, base.length - known.length)
  } else {
    base = base.replace(/\.[A-Za-z0-9]{1,5}$/, '')
  }

  const tags: Tag[] = []
  const rest = base.replace(TAG, (whole, inner: string | undefined, square: string | undefined) => {
    tags.push(classify(whole, inner, square))
    return ' '
  })
  // A stock number such as "001 - " or "0123." is dropped only when a title is left.
  const cleaned = rest.trim()
  const withoutStock = cleaned.replace(/^\d+ - /, '').replace(/^\d{3,4}\.\s*/, '').trim()
  const titled = (withoutStock || cleaned).replace(/\s+/g, ' ')
  const moved = titled.replace(/^(.+),\s*The$/i, 'The $1')
  return { title: moved, titleKey: normaliseText(moved), tags }
}

/** Region and revision for choosing which copy to keep. */
function traits(tags: Tag[]): { region: string | null; revision: number; verified: boolean } {
  let region: string | null = null
  let revision = 0
  let verified = false
  for (const tag of tags) {
    if (tag.kind !== 'ignore') continue
    if (region === null && tag.region) region = tag.region
    if (tag.revision !== null && revision === 0) revision = tag.revision
    if (tag.verified) verified = true
  }
  return { region, revision, verified }
}

/**
 * What the duplicate rules read from one file name: the clean title (normalised as titleKey), the region
 * when there is one, and the tags that make a copy different, sorted. Shared with the artwork matcher.
 */
export function describeName(
  fileName: string,
  consoleFolder: string
): { title: string; titleKey: string; region: string | null; revision: number; differences: string[] } {
  const parsed = parse(consoleFolder, fileName)
  const found = traits(parsed.tags)
  const differences = parsed.tags.flatMap((t) => (t.kind === 'key' ? [t.text] : [])).sort()
  return { title: parsed.title, titleKey: parsed.titleKey, region: found.region, revision: found.revision, differences }
}

/**
 * Finds likely copies by name, within each console. Consoles marked arcade and "ports" are skipped.
 * Used by the window, so no Node features here.
 */
export function findDuplicates(
  games: Game[],
  preferredRegion?: string,
  listMatches?: ReadonlySet<string>,
  preferredLanguage?: string
): DuplicateGroup[] {
  const preferred = preferredRegion?.trim().toLowerCase() || null
  const language = preferredLanguage?.trim().toLowerCase() || null
  const buckets = new Map<string, { game: Game; title: string; region: string | null; revision: number; verified: boolean; languages: string[] }[]>()

  for (const game of games) {
    const info = consoleInfo(game.consoleFolder)
    if (info?.arcade || game.consoleFolder.toLowerCase() === 'ports') continue
    // Hacks sit in their own folder and are never copies of the original, whatever their name says.
    if (game.id.split('/').some((part) => part.toLowerCase() === 'hacks')) continue
    const parsed = parse(game.consoleFolder, game.fileName)
    if (parsed.titleKey === '') continue
    const found = traits(parsed.tags)
    // Other tags make a copy different. Sorting them keeps the key the same whatever order they came in.
    const differences = parsed.tags
      .flatMap((t) => (t.kind === 'key' ? [t.text] : []))
      .sort()
    const key = [game.consoleFolder.toLowerCase(), parsed.titleKey, ...differences].join('\u0000')
    const bucket = buckets.get(key) ?? []
    // Languages come from the name only; a region is never read as a language.
    const languages = nameFactsOf(game.fileName).languages
    bucket.push({ game, title: parsed.title, ...found, languages })
    buckets.set(key, bucket)
  }

  const groups: DuplicateGroup[] = []
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue
    const scored = bucket.map((c) => ({
      ...c,
      preferred: preferred !== null && c.region !== null && c.region.toLowerCase() === preferred,
      inLanguage: language !== null && c.languages.some((l) => l.toLowerCase() === language),
      onList: listMatches?.has(c.game.id) === true,
      whole: c.game.bytes > 0
    }))
    // Each rule is a step in the order. The first step that tells two copies apart decides, and the reason says which.
    // Only facts decide: a save, a whole file, a checksum list the person gave, the region the person chose, a revision
    // written in the name. The app's own region order is not used: that would be a guess about the person's region.
    const steps: { key: string; better: (a: (typeof scored)[number], b: (typeof scored)[number]) => number; why: (winner: (typeof scored)[number], other: (typeof scored)[number]) => string }[] = [
      { key: 'save', better: (a, b) => Number(b.game.hasSave) - Number(a.game.hasSave), why: () => 'It has your save, so it stays.' },
      { key: 'whole', better: (a, b) => Number(b.whole) - Number(a.whole), why: () => 'It is the only whole copy here. The others are empty files.' },
      { key: 'list', better: (a, b) => Number(b.onList) - Number(a.onList), why: () => 'It matches an entry in the checksum list you gave.' },
      { key: 'language', better: (a, b) => Number(b.inLanguage) - Number(a.inLanguage), why: () => `Its name says it is in ${preferredLanguage!.trim()}, your language.` },
      { key: 'preferred', better: (a, b) => Number(b.preferred) - Number(a.preferred), why: (w) => `It is from ${w.region}, the region you prefer.` },
      { key: 'revision', better: (a, b) => b.revision - a.revision, why: () => 'It is a newer revision of the game.' },
      { key: 'verified', better: (a, b) => Number(b.verified) - Number(a.verified), why: () => 'It is marked as a verified good dump.' }
    ]
    const ranked = [...scored].sort((a, b) => steps.reduce((sum, step) => sum || step.better(a, b), 0))
    const top = ranked[0]!
    const next = ranked[1]
    // A tie is asked, not guessed: when nothing tells the top two apart, no copy is suggested.
    const decided = next ? steps.find((step) => step.better(top, next) !== 0) : undefined
    const keep = decided ? top : null
    const keepReason = keep && decided && next ? decided.why(top, next) : ''
    const others = scored.filter((c) => c !== keep).sort((a, b) => compareNatural(a.game.fileName, b.game.fileName))
    const ordered = keep ? [keep, ...others] : [...scored].sort((a, b) => compareNatural(a.game.fileName, b.game.fileName))
    groups.push({
      consoleFolder: top.game.consoleFolder,
      consoleName: top.game.consoleName,
      title: top.title,
      keepReason: keep ? keepReason : 'Couldn\u2019t tell which copy to keep: the app finds no difference between these. Pick one to keep.',
      copies: ordered.map((c) => ({ game: c.game, region: c.region, suggestedKeep: c === keep }))
    })
  }

  return groups.sort(
    (a, b) => compareNatural(a.consoleName, b.consoleName) || compareNatural(a.title, b.title)
  )
}

/**
 * The copies that may be suggested for putting away: every copy except the suggested one and any copy with a save.
 * A group with no suggested copy (a tie) gives none: the app doesn't guess which copies to set aside.
 */
export function extrasOf(group: DuplicateGroup): DuplicateGroup['copies'] {
  if (!group.copies.some((c) => c.suggestedKeep)) return []
  return group.copies.filter((c) => !c.suggestedKeep && !c.game.hasSave)
}


/** What a search shows beside each copy. A last-played date the app can't trust is null, not shown. */
export interface CopyFacts {
  id: string
  console: string
  /** The revision written in the name, such as "Revision 2". Null when the name gives none. */
  version: string | null
  hasSave: boolean
  /** Milliseconds since 1970, only when the date is inside the range the app trusts. */
  lastPlayed: number | null
}

/**
 * Facts for each copy of one group. `lastPlayed` holds the dates the app has read for each Game.id, in milliseconds.
 * A date before 2000 or further ahead than a day is a clock that was never set, so it is not trusted.
 */
export function copyFacts(group: DuplicateGroup, lastPlayed: ReadonlyMap<string, number>, now: number = Date.now()): CopyFacts[] {
  return group.copies.map(({ game }) => {
    const { revision } = describeName(game.fileName, game.consoleFolder)
    const when = lastPlayed.get(game.id)
    const trusted = when !== undefined && Number.isFinite(when) && when >= CLOCK_EARLIEST_MS && when <= now + CLOCK_FUTURE_SLACK_MS
    return {
      id: game.id,
      console: game.consoleName,
      version: revision > 0 ? `Revision ${revision}` : null,
      hasSave: game.hasSave,
      lastPlayed: trusted ? when : null
    }
  })
}
