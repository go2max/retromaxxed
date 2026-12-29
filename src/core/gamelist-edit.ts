/*
 * Reads and edits EmulationStation gamelist.xml text. Only the bytes of the tags being changed are touched:
 * every other byte (comments, CDATA, spacing, line endings, byte order mark, duplicate entries) stays the same.
 * Pure text functions. Nothing here reads or writes a file.
 */

export interface TagSpan {
  /** Where the element's "<" is. */
  start: number
  /** Just after the element's last ">". */
  end: number
  /** The text inside, decoded and trimmed. */
  value: string
  /** Where the inner text sits, for replacing it. Null for an empty or self-closing element. */
  innerStart: number | null
  innerEnd: number | null
}

export interface GameListEntry {
  /** The path as the game list writes it, without "./" and with "/" separators. */
  path: string
  /** Where the <game> element starts and ends. */
  start: number
  end: number
  /** Just after the <game ...> start tag's ">". */
  openEnd: number
  pathTag: TagSpan | null
  emulator: TagSpan | null
  core: TagSpan | null
  playcount: TagSpan | null
  lastplayed: TagSpan | null
  name: TagSpan | null
  hidden: TagSpan | null
}

/** The tags this module knows how to set or remove inside an entry. */
export type GameTag = 'emulator' | 'core' | 'playcount' | 'lastplayed' | 'name' | 'hidden'

export interface TagChange {
  tag: GameTag
  /** The new text, or null to remove the tag. */
  value: string | null
}

const ENTRY_TAGS = ['path', 'emulator', 'core', 'playcount', 'lastplayed', 'name', 'hidden'] as const

/**
 * Finds every <game> entry in a gamelist.xml text, at any depth. Comments, CDATA and declarations are skipped,
 * so a "<game>" written inside them is never taken for an entry. Reads only; the text is not changed.
 */
export function scanGameList(text: string): GameListEntry[] {
  const out: GameListEntry[] = []
  let i = 0
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt < 0) break
    const after = skipSpecial(text, lt)
    if (after !== lt) {
      i = after
      continue
    }
    if (!/^<game(?=[\s/>])/.test(text.slice(lt, lt + 8))) {
      i = lt + 1
      continue
    }
    const openEnd = text.indexOf('>', lt)
    if (openEnd < 0) break
    if (text[openEnd - 1] === '/') {
      out.push(emptyEntry(lt, openEnd + 1, openEnd + 1))
      i = openEnd + 1
      continue
    }
    const close = findClose(text, openEnd + 1, 'game')
    if (close === null) break
    const entry = emptyEntry(lt, close.end, openEnd + 1)
    const tags: Record<string, TagSpan | null> = {}
    for (const name of ENTRY_TAGS) tags[name] = findTag(text, openEnd + 1, close.start, name)
    entry.pathTag = tags.path ?? null
    entry.emulator = tags.emulator ?? null
    entry.core = tags.core ?? null
    entry.playcount = tags.playcount ?? null
    entry.lastplayed = tags.lastplayed ?? null
    entry.name = tags.name ?? null
    entry.hidden = tags.hidden ?? null
    entry.path = normalisePath(entry.pathTag?.value ?? '')
    out.push(entry)
    i = close.end
  }
  return out
}

function emptyEntry(start: number, end: number, openEnd: number): GameListEntry {
  return { path: '', start, end, openEnd, pathTag: null, emulator: null, core: null, playcount: null, lastplayed: null, name: null, hidden: null }
}

/**
 * Sets, adds or removes tags for every entry whose path matches. Adds a missing entry for a path when a tag is
 * being set. Returns null when the file has no gameList to add to, or when the result doesn't read back as
 * intended. Only the bytes of the changed tags move.
 */
export function setGameTags(text: string, path: string, changes: TagChange[]): string | null {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const entries = scanGameList(text).filter((e) => e.path === path)
  if (entries.length === 0) {
    const adding = changes.filter((c) => c.value !== null)
    if (adding.length === 0) return text
    return addEntry(text, path, adding, eol)
  }
  type Edit = { start: number; end: number; insert: string }
  const edits: Edit[] = []
  for (const entry of entries) {
    const childIndent = entry.pathTag ? lineIndent(text, entry.pathTag.start) : '\t\t'
    const inserts: string[] = []
    for (const change of changes) {
      const tag = entry[change.tag]
      if (change.value === null) {
        if (tag) edits.push({ start: lineStartIfBlank(text, tag.start), end: tagLineEnd(text, tag.end), insert: '' })
        continue
      }
      const escaped = escapeValue(change.value)
      if (tag && tag.innerStart !== null && tag.innerEnd !== null) {
        edits.push({ start: tag.innerStart, end: tag.innerEnd, insert: escaped })
      } else if (tag) {
        edits.push({ start: tag.start, end: tag.end, insert: `<${change.tag}>${escaped}</${change.tag}>` })
      } else {
        inserts.push(`${eol}${childIndent}<${change.tag}>${escaped}</${change.tag}>`)
      }
    }
    if (inserts.length > 0) {
      const at = entry.pathTag ? entry.pathTag.end : entry.openEnd
      edits.push({ start: at, end: at, insert: inserts.join('') })
    }
  }
  const next = applyEdits(text, edits)
  if (next === null) return null
  // Read back: every entry for the path must now hold the values asked for, and nothing else may have changed.
  const check = scanGameList(next).filter((e) => e.path === path)
  if (check.length !== entries.length) return null
  for (const entry of check) {
    for (const change of changes) {
      const tag = entry[change.tag]
      if (change.value === null ? tag !== null : tag === null || tag.value !== change.value) return null
    }
  }
  return next
}

/**
 * Sets the title (<name>) of many games in one pass. `values` maps each path to its title. A matching entry
 * with a <name> has it replaced. An entry without one gets a <name>. A path with no entry gets a new entry
 * (path and name) before </gameList>. Returns the new text and the paths written, or null when the result
 * doesn't read back as intended or the list has no closing tag for the new entries. Nothing else changes.
 */
export function setGameNames(text: string, values: Map<string, string>): { text: string; paths: string[] } | null {
  if (values.size === 0) return { text, paths: [] }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const byPath = new Map<string, GameListEntry[]>()
  for (const entry of scanGameList(text)) {
    if (!values.has(entry.path)) continue
    byPath.set(entry.path, [...(byPath.get(entry.path) ?? []), entry])
  }
  type Edit = { start: number; end: number; insert: string }
  const edits: Edit[] = []
  for (const [path, value] of values) {
    const found = byPath.get(path)
    if (!found) continue
    const escaped = escapeValue(value)
    for (const entry of found) {
      if (entry.name) {
        const tag = entry.name
        if (tag.innerStart !== null && tag.innerEnd !== null) edits.push({ start: tag.innerStart, end: tag.innerEnd, insert: escaped })
        else edits.push({ start: tag.start, end: tag.end, insert: `<name>${escaped}</name>` })
      } else {
        const indent = entry.pathTag ? lineIndent(text, entry.pathTag.start) : '\t\t'
        const at = entry.pathTag ? entry.pathTag.end : entry.openEnd
        edits.push({ start: at, end: at, insert: `${eol}${indent}<name>${escaped}</name>` })
      }
    }
  }
  const adds = [...values].filter(([path]) => !byPath.has(path))
  if (adds.length > 0) {
    const close = text.lastIndexOf('</gameList>')
    if (close < 0) return null
    const lineStart = text.lastIndexOf('\n', close - 1) + 1
    const blank = /^[ \t]*$/.test(text.slice(lineStart, close))
    const closeIndent = blank ? text.slice(lineStart, close) : ''
    const child = closeIndent + '\t'
    const lines: string[] = []
    for (const [path, value] of adds) {
      lines.push(`${closeIndent}\t<game>`, `${child}\t<path>${escapeValue('./' + path)}</path>`, `${child}\t<name>${escapeValue(value)}</name>`, `${closeIndent}\t</game>`)
    }
    const insertAt = blank ? lineStart : close
    const block = lines.join(eol) + eol + (insertAt === lineStart ? '' : closeIndent)
    edits.push({ start: insertAt, end: insertAt, insert: insertAt === lineStart ? block : eol + block })
  }
  const next = applyEdits(text, edits)
  if (next === null) return null
  // Read back once: every path must now have entries, each with the title asked for.
  const check = new Map<string, GameListEntry[]>()
  for (const entry of scanGameList(next)) {
    if (!values.has(entry.path)) continue
    check.set(entry.path, [...(check.get(entry.path) ?? []), entry])
  }
  for (const [path, value] of values) {
    const found = check.get(path)
    if (!found || found.length === 0) return null
    if (found.some((e) => e.name === null || e.name.value !== value.trim())) return null
  }
  return { text: next, paths: [...values.keys()] }
}

/**
 * Removes the <video> tag of every entry whose video file `isGone` says is being set aside. `isGone` gets the video
 * path as the list writes it, without "./" (such as "videos/Alpha.mp4"). Only those tag lines are removed. Returns
 * the new text and how many tags went, or null when the result doesn't read back as intended. Nothing else changes.
 */
export function removeVideoTags(text: string, isGone: (videoPath: string) => boolean): { text: string; removed: number } | null {
  const edits: { start: number; end: number; insert: string }[] = []
  const gone: { path: string; tag: TagSpan }[] = []
  for (const entry of scanGameList(text)) {
    const tag = findTag(text, entry.openEnd, entry.end, 'video')
    if (!tag) continue
    if (!isGone(normalisePath(tag.value))) continue
    edits.push({ start: lineStartIfBlank(text, tag.start), end: tagLineEnd(text, tag.end), insert: '' })
    gone.push({ path: entry.path, tag })
  }
  if (edits.length === 0) return { text, removed: 0 }
  const next = applyEdits(text, edits)
  if (next === null) return null
  // Read back: the same entries are there, and none of the removed videos is still named.
  const before = scanGameList(text)
  const after = scanGameList(next)
  if (after.length !== before.length) return null
  for (const entry of after) {
    const tag = findTag(next, entry.openEnd, entry.end, 'video')
    if (tag && isGone(normalisePath(tag.value))) return null
  }
  return { text: next, removed: gone.length }
}

/** Adds a new entry for a path before </gameList>. Null when the file has no such closing tag. */
function addEntry(text: string, path: string, changes: TagChange[], eol: string): string | null {
  const close = text.lastIndexOf('</gameList>')
  if (close < 0) return null
  const lineStart = text.lastIndexOf('\n', close - 1) + 1
  const closeIndent = /^[ \t]*$/.test(text.slice(lineStart, close)) ? text.slice(lineStart, close) : ''
  const child = closeIndent + '\t'
  const lines = [`${closeIndent}\t<game>`, `${child}\t<path>${escapeValue('./' + path)}</path>`]
  for (const c of changes) {
    if (c.value !== null) lines.push(`${child}\t<${c.tag}>${escapeValue(c.value)}</${c.tag}>`)
  }
  lines.push(`${closeIndent}\t</game>`)
  const insertAt = /^[ \t]*$/.test(text.slice(lineStart, close)) ? lineStart : close
  const block = lines.join(eol) + eol + (insertAt === lineStart ? '' : closeIndent)
  const next = text.slice(0, insertAt) + (insertAt === lineStart ? block : eol + block) + text.slice(insertAt)
  const check = scanGameList(next).filter((e) => e.path === path)
  return check.length >= 1 ? next : null
}

/** Applies edits given as spans of the original text. Returns null when two edits overlap. */
function applyEdits(text: string, edits: { start: number; end: number; insert: string }[]): string | null {
  // One pass over the text, so many edits stay quick. Overlapping spans are refused.
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  const parts: string[] = []
  let at = 0
  for (const e of sorted) {
    if (e.start < at) return null
    parts.push(text.slice(at, e.start), e.insert)
    at = e.end
  }
  parts.push(text.slice(at))
  return parts.join('')
}

/** Removing a whole line: when only indentation sits before the tag, start at the line's beginning. */
function lineStartIfBlank(text: string, at: number): number {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  return /^[ \t]*$/.test(text.slice(lineStart, at)) ? lineStart : at
}

/** Removing a whole line: include the line break that ends it, when only spaces follow the tag. */
function tagLineEnd(text: string, at: number): number {
  const m = /^[ \t]*(\r?\n)/.exec(text.slice(at, at + 200))
  return m ? at + m[0].length : at
}

function lineIndent(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const between = text.slice(lineStart, at)
  return /^[ \t]*$/.test(between) ? between : '\t\t'
}

function escapeValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** The first element called `name` between two positions, skipping comments and CDATA. */
function findTag(text: string, from: number, to: number, name: string): TagSpan | null {
  let i = from
  while (i < to) {
    const lt = text.indexOf('<', i)
    if (lt < 0 || lt >= to) return null
    const after = skipSpecial(text, lt)
    if (after !== lt) {
      i = after
      continue
    }
    if (!text.startsWith(`<${name}`, lt) || !/[\s/>]/.test(text.charAt(lt + name.length + 1))) {
      i = lt + 1
      continue
    }
    const openEnd = text.indexOf('>', lt)
    if (openEnd < 0 || openEnd >= to) return null
    if (text[openEnd - 1] === '/') return { start: lt, end: openEnd + 1, value: '', innerStart: null, innerEnd: null }
    const closeAt = text.indexOf(`</${name}`, openEnd + 1)
    if (closeAt < 0 || closeAt >= to) return null
    const closeEnd = text.indexOf('>', closeAt)
    if (closeEnd < 0 || closeEnd >= to) return null
    return {
      start: lt,
      end: closeEnd + 1,
      value: decodeValue(text.slice(openEnd + 1, closeAt)),
      innerStart: openEnd + 1,
      innerEnd: closeAt
    }
  }
  return null
}

/** The index after a comment, CDATA section, declaration or processing instruction that starts at `at`; `at` itself otherwise. */
function skipSpecial(text: string, at: number): number {
  const until = (marker: string, from: number, length: number) => {
    const end = text.indexOf(marker, from)
    return end < 0 ? text.length : end + length
  }
  if (text.startsWith('<!--', at)) return until('-->', at + 4, 3)
  if (text.startsWith('<![CDATA[', at)) return until(']]>', at + 9, 3)
  if (text.startsWith('<?', at)) return until('?>', at + 2, 2)
  if (text.startsWith('<!', at)) return until('>', at + 2, 1)
  return at
}

/** The "</game>" that closes the entry whose content starts at `from`. */
function findClose(text: string, from: number, name: string): { start: number; end: number } | null {
  let i = from
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt < 0) return null
    const after = skipSpecial(text, lt)
    if (after !== lt) {
      i = after
      continue
    }
    if (text.startsWith(`</${name}`, lt)) {
      const close = text.indexOf('>', lt)
      return close < 0 ? null : { start: lt, end: close + 1 }
    }
    i = lt + 1
  }
  return null
}

function decodeValue(raw: string): string {
  let text = raw.trim()
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(text)
  if (cdata) text = cdata[1]!
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (whole, h: string) => codePointText(parseInt(h, 16), whole))
    .replace(/&#(\d+);/g, (whole, d: string) => codePointText(parseInt(d, 10), whole))
    .replace(/&amp;/g, '&')
    .trim()
}

/** The character for a code point. A number that isn't a character (too big, or a surrogate) is left as written. */
function codePointText(n: number, written: string): string {
  if (!Number.isInteger(n) || n < 1 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return written
  return String.fromCodePoint(n)
}

function normalisePath(value: string): string {
  let p = value.trim().replace(/\\/g, '/')
  while (p.startsWith('./')) p = p.slice(2)
  return p
}

/**
 * Changes the <path> of every entry whose path is a key of `changes` to the value (paths without "./", as the list
 * reads them). Only the inner text of those path tags changes. Returns the new text and the paths changed, or null
 * when the result doesn't read back as intended. A path with no entry is reported in `missing`, not guessed at.
 */
export function repointPaths(text: string, changes: Map<string, string>): { text: string; changed: string[]; missing: string[] } | null {
  if (changes.size === 0) return { text, changed: [], missing: [] }
  const edits: { start: number; end: number; insert: string }[] = []
  const found = new Set<string>()
  for (const entry of scanGameList(text)) {
    const to = changes.get(entry.path)
    if (to === undefined) continue
    const tag = entry.pathTag
    if (!tag || tag.innerStart === null || tag.innerEnd === null) return null
    found.add(entry.path)
    edits.push({ start: tag.innerStart, end: tag.innerEnd, insert: escapeValue('./' + to) })
  }
  const next = applyEdits(text, edits)
  if (next === null) return null
  const after = new Map<string, number>()
  for (const entry of scanGameList(next)) after.set(entry.path, (after.get(entry.path) ?? 0) + 1)
  for (const [from, to] of changes) {
    if (!found.has(from)) continue
    if (!after.has(to)) return null
    if (after.has(from)) return null
  }
  return { text: next, changed: [...found], missing: [...changes.keys()].filter((k) => !found.has(k)) }
}
