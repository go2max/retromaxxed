/**
 * The Help dictionary's entries (issue #361). Each entry is one word, one job or one problem, written in
 * data/help/*.json. The app and the web guide both read those files, so they never say different things.
 *
 * This reader is strict: a file with an unknown key, a wrong type, markup, a long line or a bad id is refused as a
 * whole, with a plain sentence saying where. Nothing is guessed or cleaned up. Format: docs/maintainers/help-texts.md.
 *
 * Electron-free and reading only, so the tests can load it. No path is built here: file names are given by the caller.
 */

export const HELP_KINDS = ['word', 'job', 'problem'] as const
export type HelpKind = (typeof HELP_KINDS)[number]

export const HELP_TRIED = ['yes', 'no'] as const
export type HelpTried = (typeof HELP_TRIED)[number]

/** Outside links: only these address starts. Anything else is refused by the reader. */
export const HELP_OUTSIDE_PREFIXES = ['https://github.com/go2max/rk3326-studio/'] as const

/** True when the address is https, has no spaces, and starts with an allowed prefix. Used by the reader and the window. */
export function isAllowedHelpLink(url: unknown): url is string {
  if (typeof url !== 'string' || /\s/.test(url)) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  // Compared after parsing: the host must be exactly github.com, and the path (with ".." already resolved) must be
  // under the project. "https://github.com/go2max/rk3326-studio/../../x" is refused; so is "rk3326-studio-other".
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return false
  return HELP_OUTSIDE_PREFIXES.some((p) => parsed.href.startsWith(p))
}

export const SHORT_MAX = 200
export const TITLE_MAX = 60
export const ALSO_MAX = 12
export const ALSO_ITEM_MAX = 60
export const BODY_MAX_BLOCKS = 24
export const BODY_LINE_MAX = 400
export const LINKS_MAX = 12
export const OUTSIDE_MAX = 4

/** Lower-case words, digits and single hyphens. */
export const HELP_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MARKUP = /<\/?[a-z!][^>]*>|&[a-z]+;|javascript:/i
const ENTRY_KEYS = ['id', 'kind', 'title', 'also', 'short', 'body', 'where', 'links', 'outside', 'tried'] as const
const OUTSIDE_KEYS = ['label', 'url'] as const

export type HelpBlock = { type: 'p'; text: string } | { type: 'list'; items: string[] }

export interface HelpOutside {
  label: string
  url: string
}

export interface HelpEntry {
  id: string
  kind: HelpKind
  title: string
  also: string[]
  short: string
  body: HelpBlock[]
  /** Id of a page or tool in the app, or null when there is no single place. */
  where: string | null
  links: string[]
  outside: HelpOutside[]
  tried: HelpTried
}

export type HelpReadResult = { ok: true; entries: HelpEntry[] } | { ok: false; problems: string[] }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Text that is a single short line: no markup, no line breaks, not empty after trimming. */
function oneLine(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  if (value.trim() === '' || value !== value.trim()) return null
  if (value.length > max || /[\r\n\t]/.test(value) || MARKUP.test(value)) return null
  return value
}

/** Reads one entry. Returns the reason it is wrong, or the entry. */
export function readHelpEntry(raw: unknown, place: string): { entry: HelpEntry } | { problem: string } {
  if (!isPlainObject(raw)) return { problem: `${place}: an entry must be an object.` }
  const extra = Object.keys(raw).filter((key) => !(ENTRY_KEYS as readonly string[]).includes(key))
  if (extra.length > 0) return { problem: `${place}: unknown field "${extra[0]}".` }
  for (const key of ENTRY_KEYS.filter((k) => k !== 'where' && k !== 'outside' && k !== 'also' && k !== 'links')) {
    if (!(key in raw)) return { problem: `${place}: missing field "${key}".` }
  }
  const id = typeof raw.id === 'string' && HELP_ID.test(raw.id) && raw.id.length <= 60 ? raw.id : null
  if (id === null) return { problem: `${place}: "id" must be lower-case words joined by hyphens, up to 60 characters.` }
  const here = `${place} (${id})`
  if (!(HELP_KINDS as readonly unknown[]).includes(raw.kind)) return { problem: `${here}: "kind" must be word, job or problem.` }
  const title = oneLine(raw.title, TITLE_MAX)
  if (title === null) return { problem: `${here}: "title" must be one short line, up to ${TITLE_MAX} characters, with no markup.` }
  if (!Array.isArray(raw.also) || raw.also.length > ALSO_MAX) return { problem: `${here}: "also" must be a list of up to ${ALSO_MAX} words.` }
  const also: string[] = []
  for (const item of raw.also) {
    const text = oneLine(item, ALSO_ITEM_MAX)
    if (text === null) return { problem: `${here}: every "also" word must be one short line.` }
    also.push(text)
  }
  const short = oneLine(raw.short, SHORT_MAX)
  if (short === null) return { problem: `${here}: "short" must be one line, up to ${SHORT_MAX} characters, with no markup.` }
  if (!Array.isArray(raw.body) || raw.body.length === 0 || raw.body.length > BODY_MAX_BLOCKS) {
    return { problem: `${here}: "body" must be a list of 1 to ${BODY_MAX_BLOCKS} blocks.` }
  }
  const body: HelpBlock[] = []
  for (const block of raw.body) {
    if (!isPlainObject(block)) return { problem: `${here}: every body block must be an object.` }
    if (block.type === 'p') {
      const keys = Object.keys(block)
      if (keys.some((k) => k !== 'type' && k !== 'text')) return { problem: `${here}: a paragraph has only "type" and "text".` }
      const text = paragraph(block.text)
      if (text === null) return { problem: `${here}: a paragraph must be text, with no markup, up to ${BODY_LINE_MAX} characters.` }
      body.push({ type: 'p', text })
    } else if (block.type === 'list') {
      const keys = Object.keys(block)
      if (keys.some((k) => k !== 'type' && k !== 'items')) return { problem: `${here}: a list has only "type" and "items".` }
      if (!Array.isArray(block.items) || block.items.length === 0 || block.items.length > 20) {
        return { problem: `${here}: a list must have 1 to 20 items.` }
      }
      const items: string[] = []
      for (const item of block.items) {
        const text = paragraph(item)
        if (text === null) return { problem: `${here}: every list item must be text, with no markup.` }
        items.push(text)
      }
      body.push({ type: 'list', items })
    } else {
      return { problem: `${here}: a body block must be "p" or "list".` }
    }
  }
  let where: string | null = null
  if (raw.where !== null) {
    if (typeof raw.where !== 'string' || !HELP_ID.test(raw.where)) return { problem: `${here}: "where" must be null or a page or tool id.` }
    where = raw.where
  }
  if (!Array.isArray(raw.links) || raw.links.length > LINKS_MAX) return { problem: `${here}: "links" must be a list of up to ${LINKS_MAX} ids.` }
  const links: string[] = []
  for (const link of raw.links) {
    if (typeof link !== 'string' || !HELP_ID.test(link)) return { problem: `${here}: every link must be an entry id.` }
    if (link === id) return { problem: `${here}: an entry cannot link to itself.` }
    links.push(link)
  }
  if (raw.outside !== undefined && !Array.isArray(raw.outside)) return { problem: `${here}: "outside" must be a list.` }
  const outside: HelpOutside[] = []
  for (const item of (raw.outside as unknown[] | undefined) ?? []) {
    if (!isPlainObject(item) || Object.keys(item).some((k) => !(OUTSIDE_KEYS as readonly string[]).includes(k))) {
      return { problem: `${here}: an outside link has only "label" and "url".` }
    }
    const label = oneLine(item.label, TITLE_MAX)
    if (label === null) return { problem: `${here}: an outside link needs a short label.` }
    if (!isAllowedHelpLink(item.url)) {
      return { problem: `${here}: an outside link must start with an address on the allow list.` }
    }
    outside.push({ label, url: item.url })
  }
  if (outside.length > OUTSIDE_MAX) return { problem: `${here}: at most ${OUTSIDE_MAX} outside links.` }
  if (!(HELP_TRIED as readonly unknown[]).includes(raw.tried)) return { problem: `${here}: "tried" must be yes or no.` }
  return {
    entry: { id, kind: raw.kind as HelpKind, title, also, short, body, where, links, outside, tried: raw.tried as HelpTried }
  }
}

function paragraph(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  if (value.length > BODY_LINE_MAX || MARKUP.test(value) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) return null
  return value
}

/** Reads the text of one data/help file. `fileName` is only used in the messages. Never throws. */
export function readHelpFile(text: string, fileName: string): HelpReadResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, problems: [`${fileName}: this file is not valid JSON.`] }
  }
  if (!Array.isArray(parsed)) return { ok: false, problems: [`${fileName}: the file must hold a list of entries.`] }
  const entries: HelpEntry[] = []
  const problems: string[] = []
  parsed.forEach((raw, index) => {
    const result = readHelpEntry(raw, `${fileName} entry ${index + 1}`)
    if ('problem' in result) problems.push(result.problem)
    else entries.push(result.entry)
  })
  // The whole file is refused when any entry is wrong, so a half-read dictionary is never shown.
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, entries }
}

/** Splits text into plain parts and inline links written as [[entry-id]]. The reader checks each id exists. */
export const INLINE_LINK = /\[\[([a-z0-9]+(?:-[a-z0-9]+)*)\]\]/g

export function inlineParts(text: string): ({ text: string } | { id: string })[] {
  const parts: ({ text: string } | { id: string })[] = []
  let last = 0
  for (const match of text.matchAll(INLINE_LINK)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) })
    parts.push({ id: match[1] ?? '' })
    last = match.index + match[0].length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
}

/** Reads several files and checks that ids are unique across them. Problems come out in one list. */
export function readHelpFiles(files: { name: string; text: string }[]): HelpReadResult {
  const entries: HelpEntry[] = []
  const problems: string[] = []
  for (const file of files) {
    const result = readHelpFile(file.text, file.name)
    if (result.ok) entries.push(...result.entries)
    else problems.push(...result.problems)
  }
  const seen = new Map<string, number>()
  for (const entry of entries) seen.set(entry.id, (seen.get(entry.id) ?? 0) + 1)
  for (const [id, count] of seen) if (count > 1) problems.push(`The id "${id}" is used ${count} times. Ids must be unique.`)
  // Inline links must name an entry that exists; a link to nothing refuses the whole set.
  const known = new Set(entries.map((e) => e.id))
  for (const entry of entries) {
    const texts = [entry.short, ...entry.body.flatMap((b) => (b.type === 'p' ? [b.text] : b.items))]
    for (const text of texts) {
      for (const part of inlineParts(text)) {
        if ('id' in part && !known.has(part.id)) problems.push(`The entry "${entry.id}" links to "${part.id}", which does not exist.`)
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, entries }
}
