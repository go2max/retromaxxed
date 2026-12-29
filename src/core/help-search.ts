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
  'how', 'what', 'which', 'where', 'why', 'when', 'be', 'this', 'that', 'with', 'so', 'not', 'there', 'are', 'was',
  'without', 'off', 'get', 'got', 'up', 'shows', 'show', 'won', 'don', 'doesn', 'can', 'cant', 'wont', 'then', 'some', 'any', 't', 's', 'just'
])

/** Words that mean the same thing here. Both sides of a match go through this, so "gone" finds "lost". */
const SAME_AS: Record<string, string> = {
  lost: 'lose', losing: 'lose', loses: 'lose', gone: 'lose', missing: 'lose', disappeared: 'lose', vanished: 'lose',
  disappear: 'lose', vanish: 'lose'
}

/** A very small stemmer: "games" and "game", "losing" and "lose" meet. Applied to both sides of a match. */
export function stem(word: string): string {
  let w = SAME_AS[word] ?? word
  for (const suffix of ['ing', 'ed', 'es', 's', 'e']) {
    if (w.length > suffix.length + 2 && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length)
      break
    }
  }
  return w
}

/** How many single-letter changes a typed word may have, by its length. Two-letter words must match exactly. */
export function typoAllowance(length: number): number {
  if (length >= 8) return 2
  if (length >= 3) return 1
  return 0
}

/** Plain edit distance, stopping early once it is past `limit`. */
export function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  // Optimal string alignment: a swap of two neighbouring letters ("agian") counts as one change.
  const rows: number[][] = []
  for (let i = 0; i <= a.length; i++) rows.push([])
  for (let i = 0; i <= a.length; i++) {
    for (let j = 0; j <= b.length; j++) {
      if (i === 0 || j === 0) {
        rows[i]![j] = i + j
        continue
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let value = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2]![j - 2]! + 1)
      rows[i]![j] = value
    }
  }
  const result = rows[a.length]![b.length]!
  return result > limit ? limit + 1 : result
}

/** Letters without vowels: "gmes" and "games" both become "gms", "agian" and "again" both "gn". */
export function skeleton(word: string): string {
  return word.replace(/s$/, '').replace(/[aeiou]/g, '').replace(/(.)\1+/g, '$1')
}

/** Words people type for a sound or a shorthand, mapped to the word the app means. */
const SOUNDS: Record<string, string> = { wont: 'cannot', dont: 'not', cant: 'cannot', '4': 'for', '2': 'to', u: 'you', ur: 'your' }

/** Verbs that ask for something to be done: they lean the result to a job. */
const JOB_VERBS = new Set(['copy', 'back', 'add', 'make', 'find', 'check', 'fix', 'shut', 'set', 'put', 'change', 'remove', 'free', 'keep', 'undo', 'restore', 'move', 'install', 'unpack', 'join', 'apply', 'tag', 'search', 'do', 'help', 'connect'])

/** The words of an entry's title and other names, normalised. */
function nameWords(entry: HelpEntry): string[] {
  const names = [entry.title, ...entry.also].map(normaliseText)
  return names.flatMap((name) => name.split(' ')).filter(Boolean)
}

/** Best (lowest) score for one typed word against one entry. Null when nothing matches. */
function scoreWord(entry: HelpEntry, typed: string): number | null {
  const names = [entry.title, ...entry.also].map(normaliseText)
  const idText = entry.id.replace(/-/g, ' ')
  const word = typed
  const root = stem(typed)
  if (names.includes(word) || idText === word) return 0
  if (names.some((name) => name.startsWith(word))) return 1
  const words = nameWords(entry)
  if (words.includes(word)) return 1
  if (words.some((w) => stem(w) === root)) return 1
  if (word.length >= 3 && words.some((w) => w.length >= 3 && skeleton(w) === skeleton(word))) return 3
  if (word.length >= 3 && words.some((w) => w.startsWith(word))) return 2
  if (word.length >= 3 && words.some((w) => w.includes(word))) return 2
  const allowance = typoAllowance(word.length)
  if (allowance > 0 && words.some((w) => editDistance(w, word, allowance) <= allowance)) return 3
  const body = normaliseText([entry.short, ...entry.body.map((block) => (block.type === 'p' ? block.text : block.items.join(' ')))].join(' '))
  if (word.length >= 3 && body.includes(word)) return 4
  if (word.length >= 3 && body.split(' ').some((w) => stem(w) === root)) return 4
  return null
}

/**
 * Finds the entries for what was typed. Words of the search that are not small words must mostly be found; the
 * result is ordered best first, then by title. Never more than `limit`.
 */
export function searchHelp(entries: readonly HelpEntry[], text: string, limit = 40): HelpHit[] {
  const normal = normaliseText(text)
  if (normal === '') return []
  const allWords = normal.split(' ').map((w) => SOUNDS[w] ?? w)
  const content = allWords.filter((w) => !HELP_STOP_WORDS.has(w))
  const words = content.length > 0 ? content : allWords
  // A search with several words finds an entry that has most of them. One word must be found in full.
  const needed = Math.max(1, Math.ceil(words.length * 0.5))
  // A name the person typed in full (or inside the search) counts most: "black screen" finds the entry called that.
  const padded = ` ${normal} `
  // A question word leans the result: "what is" and "where" favour words, "how" favours jobs.
  const asks = new Set(allWords)
  const lean = (kind: HelpKind): number => {
    if ((asks.has('what') || asks.has('where')) && kind === 'word') return -4
    if (asks.has('how') && kind === 'job') return -1
    if (asks.has('why') && kind === 'job') return -2
    if (kind === 'job' && JOB_VERBS.has(allWords[0] ?? '')) return -2
    return 0
  }
  const hits: { entry: HelpEntry; found: number; score: number }[] = []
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
    let bonus = 0
    for (const name of [entry.title, ...entry.also].map(normaliseText)) {
      const parts = name.split(" ").length
      if (parts >= 2 && padded.includes(` ${name} `)) bonus = Math.max(bonus, 1 + parts)
    }
    hits.push({ entry, found, score: total + (found === words.length ? 0 : 10) - bonus + lean(entry.kind) })
  }
  // More of the typed words found comes first; then the lower score; then the title.
  // Then the shorter name first: "ROM" before "Artwork tab" when both only share a word.
  hits.sort(
    (a, b) =>
      b.found - a.found || a.score - b.score || a.entry.title.length - b.entry.title.length || a.entry.title.localeCompare(b.entry.title)
  )
  return hits.slice(0, limit).map(({ entry, score }) => ({ entry, score }))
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
