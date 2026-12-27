/*
 * Reads a game list ("set list") for arcade sets: Logiqx XML, MAME XML or clrmamepro text.
 * The list is untrusted. Its text is only read, never run or expanded: XML entity declarations are refused,
 * and only the five standard entities and numeric references are decoded. Nothing is unpacked.
 * Nothing here touches the disk; the caller reads the file and passes the text in.
 */

/** Bigger lists are refused. The full MAME list is larger than this; use a per-core list instead. */
export const MAX_LIST_BYTES = 150 * 1024 * 1024
/** A list with more games than this is refused, so a huge file can't use all the memory. */
export const MAX_LIST_ENTRIES = 100_000
const MAX_ROMS_PER_ENTRY = 10_000
const MAX_NAME = 512

/** Plain words for the person. Shown as they are. */
export class ListError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ListError'
  }
}

export interface SetRom {
  name: string
  size: number | null
  /** Eight lower-case hex digits, or null when the list gives none. */
  crc: string | null
  /** The file name this file is shared under in the parent or BIOS set, when the list says so. */
  merge: string | null
  /** Known to be missing from every dump. Never required. */
  nodump: boolean
  /** Set when the file is one of several alternatives in the BIOS set. Never required. */
  bios: string | null
  /** Marked optional by the list. Never required. */
  optional: boolean
}

/** A file this set must have to run, by the list's own account. */
export function isRequired(rom: SetRom): boolean {
  return !rom.nodump && rom.bios === null && !rom.optional
}

export interface SetEntry {
  /** The set's name, which is also its zip file name without ".zip". */
  name: string
  cloneOf: string | null
  romOf: string | null
  isBios: boolean
  roms: SetRom[]
}

export interface SetList {
  format: 'logiqx' | 'mame' | 'clrmamepro'
  /** From the list's header. Null when the list doesn't say. */
  name: string | null
  version: string | null
  /** Keyed by the lower-case set name. */
  entries: Map<string, SetEntry>
  entryCount: number
  /** Sets that appeared more than once. Only the first is kept. */
  duplicates: number
}

/** Parses list text. Throws ListError with a plain sentence when the text isn't a usable list. */
export function parseSetList(text: string): SetList {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const list = body.trimStart().startsWith('<') ? parseXml(body) : parseClrMamePro(body)
  if (list.entryCount === 0) throw new ListError("No games were found in this list. It may not be a game list.")
  return list
}

// ---- Shared helpers ----

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (_, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref] ?? ''
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}

function cleanName(text: string | null | undefined): string {
  return (text ?? '').slice(0, MAX_NAME).trim()
}

function crcOf(value: string | null | undefined): string | null {
  const v = (value ?? '').trim().toLowerCase()
  return /^[0-9a-f]{8}$/.test(v) ? v : null
}

function sizeOf(value: string | null | undefined): number | null {
  const v = (value ?? '').trim()
  if (!/^\d{1,15}$/.test(v)) return null
  return Number(v)
}

/** Collects sets into one list, refusing too many and counting repeats. */
class Collector {
  readonly entries = new Map<string, SetEntry>()
  duplicates = 0

  add(entry: SetEntry): void {
    if (!entry.name) return
    if (entry.roms.length > MAX_ROMS_PER_ENTRY) throw new ListError(`The set ${entry.name} lists too many files to check.`)
    const key = entry.name.toLowerCase()
    if (this.entries.has(key)) {
      this.duplicates++
      return
    }
    if (this.entries.size >= MAX_LIST_ENTRIES) {
      throw new ListError('This list has more games than this app checks at once.')
    }
    this.entries.set(key, entry)
  }
}

// ---- XML (Logiqx and MAME) ----

/** Tags are matched only within this many characters, so a hostile list can't make matching slow. */
const TAG_SPAN = 2048
const VALUE_SPAN = 1024
const HEADER_SPAN = 64 * 1024
const XML_TAG = new RegExp(`<(\\/?)(game|machine|rom)\\b([^<>]{0,${TAG_SPAN}})>`, 'g')
const XML_ATTR = new RegExp(`([A-Za-z_][\\w:.-]{0,64})\\s*=\\s*(?:"([^"]{0,${VALUE_SPAN}})"|'([^']{0,${VALUE_SPAN}})')`, 'g')

function attributes(source: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of source.matchAll(XML_ATTR)) out[m[1]!.toLowerCase()] = decode(m[2] ?? m[3] ?? '')
  return out
}

function romFrom(a: Record<string, string>): SetRom | null {
  const name = cleanName(a.name)
  if (!name) return null
  return {
    name,
    size: sizeOf(a.size),
    crc: crcOf(a.crc),
    merge: cleanName(a.merge) || null,
    nodump: (a.status ?? '').toLowerCase() === 'nodump',
    bios: cleanName(a.bios) || null,
    optional: (a.optional ?? '').toLowerCase() === 'yes'
  }
}

/** Removes every comment. Linear: an unclosed comment is refused rather than searched for again and again. */
function stripComments(text: string): string {
  let out = ''
  let i = 0
  for (;;) {
    const start = text.indexOf('<!--', i)
    if (start < 0) return out + text.slice(i)
    const end = text.indexOf('-->', start + 4)
    if (end < 0) throw new ListError('This list has a comment that is never closed.')
    out += text.slice(i, start)
    i = end + 3
  }
}

/**
 * Removes the internal declaration block of a DOCTYPE (ELEMENT and ATTLIST lines, as MAME writes). Nothing in it is
 * expanded: its contents are simply skipped. Entity declarations are refused before this runs.
 */
function skipDoctypeBlock(text: string): string {
  const start = text.indexOf('<!DOCTYPE')
  if (start < 0) return text
  const bracket = text.indexOf('[', start)
  const gt = text.indexOf('>', start)
  if (bracket < 0 || (gt >= 0 && gt < bracket)) return text
  const close = /\]\s*>/g
  close.lastIndex = bracket
  const found = close.exec(text)
  if (!found) throw new ListError("This list's declaration block is never closed.")
  return text.slice(0, start) + text.slice(found.index + found[0].length)
}

function parseXml(text: string): SetList {
  if (/<!ENTITY/i.test(text)) throw new ListError("This list declares its own entities, so it can't be read safely.")
  const body = stripComments(skipDoctypeBlock(text))
  const isMame = /<mame\b/i.test(body)
  if (!isMame && !/<datafile\b/i.test(body) && !/<game\b|<machine\b/i.test(body)) {
    throw new ListError("This doesn't look like a game list.")
  }

  // Only the start of the file is searched for the header and build, so repeated tags can't slow this down.
  const head = body.slice(0, HEADER_SPAN)
  const header = head.match(/<header\b[\s\S]*?<\/header>/i)?.[0] ?? ''
  const mameTag = isMame ? head.match(/<mame\b[^<>]*>/i)?.[0] : undefined
  const name = cleanName(decode(header.match(/<name>([\s\S]*?)<\/name>/i)?.[1] ?? '')) || (isMame ? 'MAME' : null)
  const version =
    cleanName(decode(header.match(/<version>([\s\S]*?)<\/version>/i)?.[1] ?? '')) ||
    (mameTag ? cleanName(decode(attributes(mameTag).build ?? '')) || null : null)

  const collector = new Collector()
  let current: SetEntry | null = null
  for (const m of body.matchAll(XML_TAG)) {
    const closing = m[1] === '/'
    const tag = m[2]!.toLowerCase()
    const attrs = m[3] ?? ''
    if (tag === 'rom') {
      if (current && !closing) {
        const rom = romFrom(attributes(attrs))
        if (rom) current.roms.push(rom)
      }
      continue
    }
    if (closing) {
      if (current) collector.add(current)
      current = null
      continue
    }
    const a = attributes(attrs)
    const entry: SetEntry = {
      name: cleanName(a.name),
      cloneOf: cleanName(a.cloneof) || null,
      romOf: cleanName(a.romof) || null,
      isBios: (a.isbios ?? '').toLowerCase() === 'yes',
      roms: []
    }
    if (attrs.trimEnd().endsWith('/')) collector.add(entry)
    else current = entry
  }
  if (current) collector.add(current)

  return {
    format: isMame ? 'mame' : 'logiqx',
    name,
    version,
    entries: collector.entries,
    entryCount: collector.entries.size,
    duplicates: collector.duplicates
  }
}

// ---- clrmamepro text ----

interface Token {
  text: string
  quoted: boolean
}

interface Node {
  key: string
  /** A single word or quoted string, or the nodes inside a bracketed block. */
  value: string | Node[]
}

function tokenize(text: string): Token[] {
  const out: Token[] = []
  let i = 0
  const n = text.length
  while (i < n) {
    const code = text.charCodeAt(i)
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      i++
    } else if (code === 40 || code === 41) {
      out.push({ text: text[i]!, quoted: false })
      i++
    } else if (code === 34) {
      const end = text.indexOf('"', i + 1)
      if (end < 0) throw new ListError('A quoted name in this list is never closed.')
      out.push({ text: text.slice(i + 1, end), quoted: true })
      i = end + 1
    } else {
      let j = i
      while (j < n) {
        const c = text.charCodeAt(j)
        if (c === 32 || c === 9 || c === 10 || c === 13 || c === 40 || c === 41 || c === 34) break
        j++
      }
      out.push({ text: text.slice(i, j), quoted: false })
      i = j
    }
  }
  return out
}

const isOpen = (t: Token | undefined) => t !== undefined && !t.quoted && t.text === '('
const isClose = (t: Token | undefined) => t !== undefined && !t.quoted && t.text === ')'

/** Reads nodes until the closing bracket. Returns the index of that bracket. */
function readBlock(tokens: Token[], start: number, depth: number): { nodes: Node[]; end: number } {
  if (depth > 8) throw new ListError('This list nests its entries too deeply to read.')
  const nodes: Node[] = []
  let pos = start
  while (pos < tokens.length && !isClose(tokens[pos])) {
    const key = tokens[pos]!
    if (key.quoted || isOpen(key)) throw new ListError('This list has a part that could not be read.')
    const next = tokens[pos + 1]
    if (isOpen(next)) {
      const inner = readBlock(tokens, pos + 2, depth + 1)
      nodes.push({ key: key.text.toLowerCase(), value: inner.nodes })
      pos = inner.end + 1
    } else {
      nodes.push({ key: key.text.toLowerCase(), value: next && !isClose(next) ? next.text : '' })
      pos += next && !isClose(next) ? 2 : 1
    }
  }
  if (pos >= tokens.length) throw new ListError('A bracket in this list is never closed.')
  return { nodes, end: pos }
}

function textOf(nodes: Node[], key: string): string | null {
  const found = nodes.find((n) => n.key === key)
  return found && typeof found.value === 'string' ? found.value : null
}

function parseClrMamePro(text: string): SetList {
  const tokens = tokenize(text)
  const top: Node[] = []
  let pos = 0
  while (pos < tokens.length) {
    const key = tokens[pos]!
    if (key.quoted || isOpen(key) || isClose(key)) throw new ListError("This doesn't look like a game list.")
    if (!isOpen(tokens[pos + 1])) throw new ListError("This doesn't look like a game list.")
    const inner = readBlock(tokens, pos + 2, 0)
    top.push({ key: key.text.toLowerCase(), value: inner.nodes })
    pos = inner.end + 1
  }

  let name: string | null = null
  let version: string | null = null
  const collector = new Collector()
  for (const node of top) {
    if (typeof node.value === 'string') continue
    if (node.key === 'clrmamepro' || node.key === 'header') {
      name = cleanName(textOf(node.value, 'name')) || name
      version = cleanName(textOf(node.value, 'version')) || version
    } else if (node.key === 'game' || node.key === 'machine' || node.key === 'resource') {
      const roms: SetRom[] = []
      for (const child of node.value) {
        if (child.key !== 'rom' || typeof child.value === 'string') continue
        const rom = romFrom(clrRomAttributes(child.value))
        if (rom) roms.push(rom)
      }
      collector.add({
        name: cleanName(textOf(node.value, 'name')),
        cloneOf: cleanName(textOf(node.value, 'cloneof')) || null,
        romOf: cleanName(textOf(node.value, 'romof')) || null,
        isBios: node.key === 'resource' || (textOf(node.value, 'isbios') ?? '').toLowerCase() === 'yes',
        roms
      })
    }
  }

  return { format: 'clrmamepro', name, version, entries: collector.entries, entryCount: collector.entries.size, duplicates: collector.duplicates }
}

function clrRomAttributes(nodes: Node[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of nodes) if (typeof n.value === 'string') out[n.key] = n.value
  return out
}
