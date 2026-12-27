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
}

/** The tags this module knows how to set or remove inside an entry. */
export type GameTag = 'emulator' | 'core' | 'playcount' | 'lastplayed' | 'name'

export interface TagChange {
  tag: GameTag
  /** The new text, or null to remove the tag. */
  value: string | null
}

const ENTRY_TAGS = ['path', 'emulator', 'core', 'playcount', 'lastplayed', 'name'] as const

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
    entry.path = normalisePath(entry.pathTag?.value ?? '')
    out.push(entry)
    i = close.end
  }
  return out
}

function emptyEntry(start: number, end: number, openEnd: number): GameListEntry {
  return { path: '', start, end, openEnd, pathTag: null, emulator: null, core: null, playcount: null, lastplayed: null, name: null }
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
 * Sets the <name> (the title shown) of many entries in one pass. `values` maps each path to its new title.
 * Entries without a <name> are not changed, and none are added. Returns null when the result doesn't read
 * back as intended. Only the bytes of the changed names move.
 */
export function setGameNames(text: string, values: Map<string, string>): string | null {
  const entries = scanGameList(text).filter((e) => values.has(e.path) && e.name !== null)
  if (entries.length === 0) return text
  const edits: { start: number; end: number; insert: string }[] = []
  for (const entry of entries) {
    const tag = entry.name!
    const value = values.get(entry.path)!
    const escaped = escapeValue(value)
    if (tag.innerStart !== null && tag.innerEnd !== null) {
      edits.push({ start: tag.innerStart, end: tag.innerEnd, insert: escaped })
    } else {
      edits.push({ start: tag.start, end: tag.end, insert: `<name>${escaped}</name>` })
    }
  }
  const next = applyEdits(text, edits)
  if (next === null) return null
  const check = scanGameList(next)
  for (const entry of entries) {
    const found = check.filter((e) => e.path === entry.path)
    if (found.length === 0 || found.some((e) => e.name === null || e.name.value !== values.get(entry.path))) return null
  }
  return next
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
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.end > sorted[i - 1]!.start) return null
  }
  let out = text
  for (const e of sorted) out = out.slice(0, e.start) + e.insert + out.slice(e.end)
  return out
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
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&')
    .trim()
}

function normalisePath(value: string): string {
  let p = value.trim().replace(/\\/g, '/')
  while (p.startsWith('./')) p = p.slice(2)
  return p
}
