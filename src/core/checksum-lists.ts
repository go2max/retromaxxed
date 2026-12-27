import { open } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'

/*
 * Reads a checksum list (a "DAT" file) that the person supplies: Logiqx XML or the ClrMamePro text form.
 * The file is read in pieces and never held whole. Entity declarations in XML are refused, not expanded.
 * Only reads. This app ships no list and says nowhere to get one.
 */

/** Lists bigger than this are refused. The largest common console lists are well under it. */
export const MAX_LIST_BYTES = 64 * 1024 * 1024
/** Lists with more entries than this are refused, so a huge file can't fill memory. */
export const MAX_LIST_ENTRIES = 200_000
/** One tag or quoted value longer than this is refused. */
const MAX_TOKEN_CHARS = 64 * 1024
const READ_BYTES = 256 * 1024
const MAX_BLOCK_DEPTH = 16

export type ListFormat = 'logiqx' | 'clrmamepro'

export interface ListEntry {
  /** The game name the list gives. */
  game: string
  /** The file name the list expects, such as "Game (USA).nes". */
  rom: string
  size: number | null
  crc: string | null
  md5: string | null
  sha1: string | null
}

export interface ListHeader {
  name: string
  description: string
  version: string
  date: string
}

export interface ChecksumList {
  format: ListFormat
  header: ListHeader
  entries: ListEntry[]
  /** Indexes, by lower-case hex. Entries without a size are kept under "crc:*". */
  bySha1: Map<string, ListEntry[]>
  byMd5: Map<string, ListEntry[]>
  byCrcSize: Map<string, ListEntry[]>
}

/** The list can't be read. The message is plain words for the person. */
export class ListError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ListError'
  }
}

/** Reads a list file in pieces. Throws ListError for anything this app doesn't read. */
export async function readChecksumList(path: string, signal?: AbortSignal): Promise<ChecksumList> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    if (size > MAX_LIST_BYTES) throw new ListError('This list is too big for this app to read.')
    const decoder = new StringDecoder('utf8')
    const buffer = Buffer.alloc(READ_BYTES)
    const builder = new ListBuilder()
    let reader: Reader | null = null
    let position = 0
    let first = true
    for (;;) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, READ_BYTES, position)
      if (bytesRead === 0) break
      position += bytesRead
      let text = decoder.write(buffer.subarray(0, bytesRead))
      if (first) {
        text = text.replace(/^\uFEFF/, '')
        reader = chooseReader(text, builder)
        first = false
      }
      reader!.feed(text, false)
    }
    const tail = decoder.end()
    if (first) throw new ListError('This file is empty.')
    reader!.feed(tail, true)
    return builder.finish(size)
  } finally {
    await handle.close()
  }
}

/** Reads one list from text. Used by tests and by readChecksumList's first piece. */
export function parseChecksumListText(text: string): ChecksumList {
  const builder = new ListBuilder()
  chooseReader(text, builder).feed(text, true)
  return builder.finish(text.length)
}

interface Reader {
  feed(text: string, final: boolean): void
}

function chooseReader(first: string, builder: ListBuilder): Reader {
  const start = first.trimStart()
  if (start.startsWith('<')) {
    builder.format = 'logiqx'
    return new XmlReader(builder)
  }
  if (/^(clrmamepro|game|resource)\s*\(/i.test(start) || /^\s*\w+\s*\(/.test(first.slice(0, 200))) {
    builder.format = 'clrmamepro'
    return new ClrReader(builder)
  }
  throw new ListError('This is not a checksum list this app can read. It needs a Logiqx XML file or a ClrMamePro text file.')
}

/** Collects entries and header fields, and builds the lookup tables once the whole list is read. */
class ListBuilder {
  format: ListFormat = 'logiqx'
  header: ListHeader = { name: '', description: '', version: '', date: '' }
  entries: ListEntry[] = []

  add(game: string, rom: string, attrs: Record<string, string>): void {
    if (rom === '') return
    const crc = hex(attrs.crc, 8)
    const md5 = hex(attrs.md5, 32)
    const sha1 = hex(attrs.sha1, 40)
    if (!crc && !md5 && !sha1) return
    if (this.entries.length >= MAX_LIST_ENTRIES) {
      throw new ListError(`This list has more than ${MAX_LIST_ENTRIES.toLocaleString()} entries, which is more than this app reads.`)
    }
    const size = attrs.size !== undefined && /^\d{1,15}$/.test(attrs.size.trim()) ? Number(attrs.size.trim()) : null
    this.entries.push({ game, rom, size, crc, md5, sha1 })
  }

  finish(_bytes: number): ChecksumList {
    const bySha1 = new Map<string, ListEntry[]>()
    const byMd5 = new Map<string, ListEntry[]>()
    const byCrcSize = new Map<string, ListEntry[]>()
    const push = (map: Map<string, ListEntry[]>, key: string, entry: ListEntry) => {
      const list = map.get(key)
      if (list) list.push(entry)
      else map.set(key, [entry])
    }
    for (const entry of this.entries) {
      if (entry.sha1) push(bySha1, entry.sha1, entry)
      if (entry.md5) push(byMd5, entry.md5, entry)
      if (entry.crc) push(byCrcSize, `${entry.crc}:${entry.size ?? '*'}`, entry)
    }
    if (this.entries.length === 0) throw new ListError('No files with checksums were found in this list.')
    return { format: this.format, header: this.header, entries: this.entries, bySha1, byMd5, byCrcSize }
  }
}

/** Keeps only the hex digits of the right length. Anything else is left out, so a bad value can't match. */
function hex(value: string | undefined, length: number): string | null {
  if (value === undefined) return null
  const v = value.trim().toLowerCase()
  return v.length === length && /^[0-9a-f]+$/.test(v) ? v : null
}

/** Decodes the five standard names and numbered characters. Nothing else is expanded. */
export function decodeXml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (match, code: string) => {
    if (code[0] !== '#') return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[code] ?? match
    const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match
  })
}

/** Reads Logiqx XML a tag at a time. Attribute values are read whole; nothing is fetched or expanded. */
class XmlReader implements Reader {
  private carry = ''
  private inHeader = false
  private field: keyof ListHeader | null = null
  private fieldRaw = ''
  private game: string | null = null
  private depth = 0

  constructor(private readonly builder: ListBuilder) {}

  feed(text: string, final: boolean): void {
    const s = this.carry + text
    this.carry = ''
    let i = 0
    while (i < s.length) {
      const lt = s.indexOf('<', i)
      if (lt < 0) {
        this.text(s.slice(i))
        break
      }
      if (lt > i) this.text(s.slice(i, lt))
      const gt = tagEnd(s, lt)
      if (gt < 0) {
        if (final) throw new ListError('This list ends in the middle of a tag, so it is damaged.')
        if (s.length - lt > MAX_TOKEN_CHARS) throw new ListError('This list has a tag too long for this app to read.')
        this.carry = s.slice(lt)
        break
      }
      this.tag(s.slice(lt + 1, gt))
      i = gt + 1
    }
  }

  private text(raw: string): void {
    if (this.field !== null) {
      this.fieldRaw += raw
      if (this.fieldRaw.length > MAX_TOKEN_CHARS) throw new ListError('This list has a value too long for this app to read.')
    }
  }

  private tag(body: string): void {
    if (body.startsWith('?') || body.startsWith('!--')) return
    if (body.startsWith('!')) {
      // A DOCTYPE with its own rules (an internal subset) can declare entities that expand. Refuse those.
      if (/^!DOCTYPE/i.test(body) && !body.includes('[') && !/ENTITY/i.test(body)) return
      throw new ListError('This list uses XML features this app does not read.')
    }
    const closing = body.startsWith('/')
    const nameMatch = /^\/?\s*([A-Za-z_][\w.:-]*)/.exec(body)
    if (!nameMatch) return
    const name = (nameMatch[1] ?? '').toLowerCase()
    if (closing) return this.close(name)
    const selfClosing = body.trimEnd().endsWith('/')
    this.open(name, parseAttrs(body))
    if (selfClosing) this.close(name)
  }

  private open(name: string, attrs: Record<string, string>): void {
    this.depth++
    if (this.depth > MAX_BLOCK_DEPTH) throw new ListError('This list is nested too deeply for this app to read.')
    if (name === 'game' || name === 'machine') {
      this.game = decodeXml(attrs.name ?? '')
    } else if (name === 'rom' && this.game !== null) {
      this.builder.add(this.game, decodeXml(attrs.name ?? ''), attrs)
    } else if (name === 'header') {
      this.inHeader = true
    } else if (this.inHeader && (name === 'name' || name === 'description' || name === 'version' || name === 'date')) {
      this.field = name as keyof ListHeader
      this.fieldRaw = ''
    }
  }

  private close(name: string): void {
    this.depth = Math.max(0, this.depth - 1)
    if (name === 'game' || name === 'machine') this.game = null
    else if (name === 'header') this.inHeader = false
    else if (this.field !== null && name === this.field) {
      this.builder.header[this.field] = decodeXml(this.fieldRaw.trim()).slice(0, 300)
      this.field = null
      this.fieldRaw = ''
    }
  }
}

/** Where a tag ends: the first ">" outside quotes. Comments end at "-->". -1 when the tag is not complete yet. */
function tagEnd(s: string, lt: number): number {
  if (s.startsWith('<!--', lt)) {
    const end = s.indexOf('-->', lt + 4)
    return end < 0 ? -1 : end + 2
  }
  let quote = ''
  for (let j = lt + 1; j < s.length; j++) {
    const c = s[j]
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c
    } else if (c === '>') {
      return j
    }
  }
  return -1
}

function parseAttrs(body: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(body)) !== null) {
    const key = (match[1] ?? '').toLowerCase()
    if (attrs[key] === undefined) attrs[key] = decodeXml(match[2] ?? match[3] ?? '')
  }
  return attrs
}

/** Reads ClrMamePro text: word, value pairs inside blocks such as game ( rom ( ... ) ). Quoted values may hold brackets. */
class ClrReader implements Reader {
  private carry = ''
  private pendingKey: string | null = null
  private stack: string[] = []
  private gameName = ''
  private romValues: Record<string, string> = {}

  constructor(private readonly builder: ListBuilder) {}

  feed(text: string, final: boolean): void {
    const s = this.carry + text
    this.carry = ''
    let i = 0
    while (i < s.length) {
      const c = s[i]
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
        i++
        continue
      }
      if (c === '(' || c === ')') {
        this.token(c, '')
        i++
        continue
      }
      if (c === '"') {
        const end = s.indexOf('"', i + 1)
        if (end < 0) {
          if (final) throw new ListError('This list has an unfinished quoted name, so it is damaged.')
          if (s.length - i > MAX_TOKEN_CHARS) throw new ListError('This list has a value too long for this app to read.')
          this.carry = s.slice(i)
          break
        }
        this.token('word', s.slice(i + 1, end))
        i = end + 1
        continue
      }
      let j = i
      while (j < s.length && !' \t\r\n()"'.includes(s.charAt(j))) j++
      if (j === s.length && !final) {
        if (s.length - i > MAX_TOKEN_CHARS) throw new ListError('This list has a value too long for this app to read.')
        this.carry = s.slice(i)
        break
      }
      this.token('word', s.slice(i, j))
      i = j
    }
  }

  private token(kind: '(' | ')' | 'word', value: string): void {
    if (kind === '(') {
      const name = (this.pendingKey ?? '').toLowerCase()
      this.pendingKey = null
      if (this.stack.length >= MAX_BLOCK_DEPTH) throw new ListError('This list is nested too deeply for this app to read.')
      this.stack.push(name)
      if (name === 'rom') this.romValues = {}
      if (name === 'game' || name === 'machine') this.gameName = ''
      return
    }
    if (kind === ')') {
      this.pendingKey = null
      const name = this.stack.pop()
      if (name === 'rom') {
        const v = this.romValues
        this.builder.add(this.gameName, v.name ?? '', v)
        this.romValues = {}
      }
      return
    }
    if (this.pendingKey === null) {
      this.pendingKey = value.toLowerCase()
      return
    }
    const key = this.pendingKey
    this.pendingKey = null
    const top = this.stack[this.stack.length - 1]
    if (top === 'rom') this.romValues[key] = value
    else if ((top === 'game' || top === 'machine') && key === 'name') this.gameName = value.slice(0, 300)
    else if (top === 'clrmamepro' || top === 'header') {
      if (key === 'name' || key === 'description' || key === 'version' || key === 'date') {
        this.builder.header[key] = value.slice(0, 300)
      }
    }
  }
}
