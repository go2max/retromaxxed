/**
 * Search, topics and the A to Z for the Help dictionary (issue #361). Pure functions over the entries that
 * help.ts has already read. Nothing is fetched; no internet is needed.
 *
 * Search ranks what the person typed, not what they should have typed: word parts count, a small typo is allowed in
 * longer words, and small words such as "my" or "is" are ignored when something else is typed.
 */
import type { HelpEntry, HelpKind } from './help'
import { normaliseText } from './search'

export interface HelpHit {
  entry: HelpEntry
  /** Lower is better. */
  score: number
}

/** Small words that carry no meaning in a search. Ignored unless nothing else was typed. */
export const HELP_STOP_WORDS = new Set([
  'a', 'an', 'the', 'my', 'is', 'it', 'i', 'im', 'me', 'to', 'of', 'on', 'in', 'at', 'for', 'and', 'or', 'do', 'does',
  'how', 'what', 'which', 'where', 'why', 'when', 'be', 'this', 'that', 'with', 'so', 'not', 'no', 'there', 'are', 'was'
])

/** How many single-letter changes a typed word may have, by its length. Two-letter words must match exactly. */
export function typoAllowance(length: number): number {
  if (length >= 8) return 2
  if (length >= 3) return 1
  return 0
}

/** Plain edit distance, stopping early once it is past `limit`. */
export function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const value = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost)
      current.push(value)
      rowMin = Math.min(rowMin, value)
    }
    if (rowMin > limit) return limit + 1
    previous = current
  }
  return previous[b.length] ?? limit + 1
}

/** The words of an entry's title and other names, normalised. */
function nameWords(entry: HelpEntry): string[] {
  const names = [entry.title, ...entry.also].map(normaliseText)
  return names.flatMap((name) => name.split(' ')).filter(Boolean)
}

/** Best (lowest) score for one typed word against one entry. Null when nothing matches. */
function scoreWord(entry: HelpEntry, word: string): number | null {
  const names = [entry.title, ...entry.also].map(normaliseText)
  const idText = entry.id.replace(/-/g, ' ')
  if (names.includes(word) || idText === word) return 0
  if (names.some((name) => name.startsWith(word))) return 1
  const words = nameWords(entry)
  if (words.includes(word)) return 1
  if (word.length >= 3 && words.some((w) => w.startsWith(word))) return 2
  if (word.length >= 3 && words.some((w) => w.includes(word))) return 2
  const allowance = typoAllowance(word.length)
  if (allowance > 0 && words.some((w) => editDistance(w, word, allowance) <= allowance)) return 3
  const body = normaliseText([entry.short, ...entry.body.map((block) => (block.type === 'p' ? block.text : block.items.join(' ')))].join(' '))
  if (word.length >= 3 && body.includes(word)) return 4
  return null
}

/**
 * Finds the entries for what was typed. Words of the search that are not small words must mostly be found; the
 * result is ordered best first, then by title. Never more than `limit`.
 */
export function searchHelp(entries: readonly HelpEntry[], text: string, limit = 40): HelpHit[] {
  const normal = normaliseText(text)
  if (normal === '') return []
  const allWords = normal.split(' ')
  const content = allWords.filter((w) => !HELP_STOP_WORDS.has(w))
  const words = content.length > 0 ? content : allWords
  // A search with several words finds an entry that has most of them. One word must be found in full.
  const needed = Math.max(1, Math.ceil(words.length * 0.6))
  const hits: HelpHit[] = []
  for (const entry of entries) {
    let total = 0
    let found = 0
    for (const word of words) {
      const score = scoreWord(entry, word)
      if (score !== null) {
        total += score
        found++
      } else {
        total += 5
      }
    }
    if (found < needed) continue
    // An entry that has every word counts above one that has most of them.
    hits.push({ entry, score: total + (found === words.length ? 0 : 10) })
  }
  hits.sort((a, b) => a.score - b.score || a.entry.title.localeCompare(b.entry.title))
  return hits.slice(0, limit)
}

export const HELP_KIND_TITLES: Record<HelpKind, string> = {
  word: 'Words',
  job: 'How do I…?',
  problem: 'Something is wrong'
}

/** Entries in each kind, in title order. Kinds with nothing in them are still listed, empty. */
export function topicsByKind(entries: readonly HelpEntry[]): { kind: HelpKind; title: string; entries: HelpEntry[] }[] {
  return (['job', 'problem', 'word'] as HelpKind[]).map((kind) => ({
    kind,
    title: HELP_KIND_TITLES[kind],
    entries: entries.filter((e) => e.kind === kind).sort((a, b) => a.title.localeCompare(b.title))
  }))
}

/** A to Z: letter → entries, only letters that have an entry. Titles that start with a digit go under "0-9". */
export function atoZ(entries: readonly HelpEntry[]): { letter: string; entries: HelpEntry[] }[] {
  const groups = new Map<string, HelpEntry[]>()
  for (const entry of [...entries].sort((a, b) => a.title.localeCompare(b.title))) {
    const first = normaliseText(entry.title).charAt(0).toUpperCase()
    const letter = /[A-Z]/.test(first) ? first : /[0-9]/.test(first) ? '0-9' : '#'
    const list = groups.get(letter) ?? []
    list.push(entry)
    groups.set(letter, list)
  }
  return [...groups.keys()].sort().map((letter) => ({ letter, entries: groups.get(letter) ?? [] }))
}

/** The entry that explains a page or tool, or null. When several do, the first in id order is taken. */
export function helpForPage(entries: readonly HelpEntry[], pageId: string): HelpEntry | null {
  const matches = entries.filter((e) => e.where === pageId).sort((a, b) => a.id.localeCompare(b.id))
  return matches[0] ?? null
}

/** Ids of entries that some other entry links to. */
export function linkedFrom(entries: readonly HelpEntry[], id: string): HelpEntry[] {
  return entries.filter((e) => e.links.includes(id))
}
