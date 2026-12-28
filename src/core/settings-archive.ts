import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import type { OldReason, SettingsGroup } from './types'

/**
 * Reads ArkOS's settings archive (backup/arkosbackup.tar.gz) as a stream and lists its names and sizes.
 * Nothing is unpacked to disk and no file's contents are kept or returned. Only headers are looked at;
 * the bodies are skipped. The archive can hold Wi-Fi passwords, so callers must never show or log its contents.
 */

/** More entries than this and the names are not listed. A whole RetroArch and EmulationStation setup fits well under it. */
export const MAX_ENTRIES = 200_000
/** Names longer than this, in UTF-8 bytes, are not listed. */
export const MAX_NAME_BYTES = 4096
/** The whole archive, once un-gzipped, can be at most this many bytes. More than this and the names are not listed. */
export const MAX_UNPACKED_BYTES = 4 * 1024 * 1024 * 1024
/** Each group keeps this many names. The counts stay exact. */
export const MAX_LISTED_NAMES = 200
/** Pax headers (the long-name and size records that some tars use) can be this big at most. */
const MAX_EXTENDED_BYTES = 64 * 1024
const BLOCK = 512
/** A settings backup older than this is called old. */
export const OLD_AFTER_MS = 30 * 24 * 60 * 60 * 1000

/** Faults that make the archive damaged. It is left out of the backup and reported. */
export type DamageReason = 'not-gzip' | 'cut-off' | 'corrupt' | 'checksum' | 'bad-header'

/** Limits hit or names not allowed through. The archive is still copied byte for byte and counted; only the list is missing. */
export type ListingReason = 'too-many-entries' | 'too-big' | 'name-too-long' | 'unsafe-name' | 'unreadable'

export type ArchiveProblemReason = DamageReason | ListingReason

const DAMAGE_REASONS = new Set<string>(['not-gzip', 'cut-off', 'corrupt', 'checksum', 'bad-header'])
export function isDamage(reason: ArchiveProblemReason): reason is DamageReason {
  return DAMAGE_REASONS.has(reason)
}

/** Plain sentences for the window. Never includes a file name. */
export const DAMAGE_TEXT: Record<DamageReason, string> = {
  'not-gzip': 'The file is not a compressed archive.',
  'cut-off': 'The file ends before it should. It was probably cut off.',
  corrupt: 'The compressed data is damaged.',
  checksum: 'A file header fails its check, so the archive is damaged.',
  'bad-header': 'A file header is not valid, so the archive is damaged.'
}

/** Shown after "We couldn't list what's inside: ". The archive itself is still copied. */
export const LISTING_TEXT: Record<ListingReason, string> = {
  'too-many-entries': `it holds more than ${MAX_ENTRIES.toLocaleString()} files.`,
  'too-big': `it would unpack to more than ${(MAX_UNPACKED_BYTES / 1024 ** 3).toLocaleString()} GB.`,
  'name-too-long': `a file name is longer than ${MAX_NAME_BYTES.toLocaleString()} characters.`,
  'unsafe-name': 'a file name goes up a folder with "..".',
  unreadable: 'the file could not be read while its names were listed.'
}

export interface ArchiveEntry {
  /** Cleaned name inside the archive, using "/". Never used as a path on this computer. */
  name: string
  size: number
  kind: 'file' | 'folder' | 'link' | 'other'
}

export type SettingsArchiveRead =
  | { status: 'ok'; entries: ArchiveEntry[]; unpackedBytes: number }
  /** Broken: left out of the backup. */
  | { status: 'damaged'; reason: DamageReason }
  /** Whole, but its names can't be listed: copied and counted, with no list. */
  | { status: 'unlisted'; reason: ListingReason }
  /** The caller cancelled. Nothing was decided about the archive. */
  | { status: 'stopped' }

export interface ReadOptions {
  signal?: AbortSignal
  /** Compressed bytes read so far, out of the archive's size on the card. */
  onProgress?: (done: number, total: number) => void
}

class ArchiveProblem extends Error {
  constructor(readonly reason: ArchiveProblemReason) {
    super(reason)
  }
}

class ListingStopped extends Error {}

/**
 * Reads the archive from start to end. Never throws: a damaged archive comes back as 'damaged', one whose names
 * can't be listed as 'unlisted'. Stops between chunks when options.signal is aborted.
 */
export async function readSettingsArchive(path: string, options: ReadOptions = {}): Promise<SettingsArchiveRead> {
  const scanner = new TarScanner()
  const total = await stat(path).then((s) => s.size).catch(() => 0)
  let done = 0
  try {
    await pipeline(createReadStream(path), async function* (source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        if (options.signal?.aborted) throw new ListingStopped()
        done += chunk.length
        options.onProgress?.(done, total)
        yield chunk
      }
    }, createGunzip(), async (unzipped: AsyncIterable<Buffer>) => {
      for await (const chunk of unzipped) scanner.write(chunk)
      scanner.finish()
    })
  } catch (error) {
    if (error instanceof ListingStopped) return { status: 'stopped' }
    // The scanner's own reason wins: the stream can wrap a sink's error in another one.
    const reason = scanner.failure ?? reasonOf(error)
    return isDamage(reason) ? { status: 'damaged', reason } : { status: 'unlisted', reason }
  }
  return { status: 'ok', entries: scanner.entries, unpackedBytes: scanner.total }
}

function reasonOf(error: unknown): ArchiveProblemReason {
  if (error instanceof ArchiveProblem) return error.reason
  const e = error as NodeJS.ErrnoException & { errno?: number }
  if (typeof e.code === 'string' && e.code.startsWith('Z_')) {
    if (e.code === 'Z_BUF_ERROR' || /unexpected end of file/i.test(e.message)) return 'cut-off'
    if (/incorrect header check|unknown compression method|invalid window size/i.test(e.message)) return 'not-gzip'
    return 'corrupt'
  }
  return 'unreadable'
}

/** Reads tar blocks one at a time from a stream of bytes. Throws ArchiveProblem at the first fault. */
class TarScanner {
  readonly entries: ArchiveEntry[] = []
  total = 0
  /** Set when the scanner finds a fault. The reason is kept here as well as thrown. */
  failure: ArchiveProblemReason | null = null
  private buf: Buffer = Buffer.alloc(0)
  private skipLeft = 0
  private collecting: { type: string; left: number; parts: Buffer[] } | null = null
  private ended = false
  private pendingPath: string | null = null
  private pendingSize: number | null = null

  write(chunk: Buffer): void {
    this.guard(() => {
      this.total += chunk.length
      if (this.total > MAX_UNPACKED_BYTES) throw new ArchiveProblem('too-big')
      if (this.ended) return
      this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
      this.drain()
    })
  }

  finish(): void {
    this.guard(() => {
      if (this.total === 0) throw new ArchiveProblem('cut-off')
      if (this.ended) return
      if (this.collecting || this.skipLeft > 0 || this.buf.length > 0) throw new ArchiveProblem('cut-off')
      // A file that ends exactly on a block boundary, with no end marker, is accepted as the end.
    })
  }

  /** Records the reason of any fault before it is thrown on. */
  private guard(work: () => void): void {
    try {
      work()
    } catch (error) {
      if (error instanceof ArchiveProblem) this.failure = error.reason
      throw error
    }
  }

  private drain(): void {
    for (;;) {
      if (this.ended) {
        this.buf = Buffer.alloc(0)
        return
      }
      if (this.skipLeft > 0) {
        const n = Math.min(this.skipLeft, this.buf.length)
        this.buf = this.buf.subarray(n)
        this.skipLeft -= n
        if (this.skipLeft > 0) return
      }
      if (this.collecting) {
        const c = this.collecting
        const n = Math.min(c.left, this.buf.length)
        c.parts.push(this.buf.subarray(0, n))
        this.buf = this.buf.subarray(n)
        c.left -= n
        if (c.left > 0) return
        this.collecting = null
        this.finishCollected(c.type, Buffer.concat(c.parts))
        continue
      }
      if (this.buf.length < BLOCK) return
      const header = this.buf.subarray(0, BLOCK)
      this.buf = this.buf.subarray(BLOCK)
      this.header(header)
    }
  }

  private header(h: Buffer): void {
    if (h.every((b) => b === 0)) {
      this.ended = true
      return
    }
    checkChecksum(h)
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]!)
    const size = readNumber(h, 124, 12)

    if (type === 'L' || type === 'K' || type === 'x' || type === 'g') {
      const limit = type === 'L' || type === 'K' ? MAX_NAME_BYTES + 1 : MAX_EXTENDED_BYTES
      if (size > limit) throw new ArchiveProblem(type === 'L' || type === 'K' ? 'name-too-long' : 'bad-header')
      if (size === 0) this.finishCollected(type, Buffer.alloc(0))
      else this.collecting = { type, left: size, parts: [] }
      return
    }

    const name = this.pendingPath ?? headerName(h)
    const dataSize = this.pendingSize ?? size
    this.pendingPath = null
    this.pendingSize = null
    if (dataSize > MAX_UNPACKED_BYTES) throw new ArchiveProblem('too-big')
    const clean = cleanName(name)
    if (clean !== null) {
      this.entries.push({ name: clean, size: dataSize, kind: kindOf(type) })
      if (this.entries.length > MAX_ENTRIES) throw new ArchiveProblem('too-many-entries')
    }
    this.skipLeft = dataSize + padding(dataSize)
  }

  private finishCollected(type: string, data: Buffer): void {
    this.skipLeft = padding(data.length)
    if (type === 'L') {
      this.pendingPath = cString(data)
    } else if (type === 'x') {
      const fields = paxFields(data)
      if (fields.has('path')) this.pendingPath = fields.get('path')!
      if (fields.has('size')) {
        const value = fields.get('size')!
        if (!/^\d+$/.test(value) || Number(value) > Number.MAX_SAFE_INTEGER) throw new ArchiveProblem('bad-header')
        this.pendingSize = Number(value)
      }
    }
    // K (link target) and g (global pax) do not change which files are listed.
  }
}

function kindOf(type: string): ArchiveEntry['kind'] {
  if (type === '0' || type === '\0' || type === '7') return 'file'
  if (type === '5') return 'folder'
  if (type === '1' || type === '2') return 'link'
  return 'other'
}

function padding(size: number): number {
  return (BLOCK - (size % BLOCK)) % BLOCK
}

function cString(buf: Buffer): string {
  const end = buf.indexOf(0)
  return buf.subarray(0, end === -1 ? buf.length : end).toString('utf8')
}

function headerName(h: Buffer): string {
  const name = cString(h.subarray(0, 100))
  // POSIX ustar: a prefix in bytes 345-500. GNU's own format uses those bytes for other things.
  const posix = h.toString('latin1', 257, 262) === 'ustar' && h[262] === 0
  const prefix = posix ? cString(h.subarray(345, 500)) : ''
  return prefix ? `${prefix}/${name}` : name
}

/** Octal digits, or base-256 for big sizes (first bit set). Anything else is a bad header. */
function readNumber(h: Buffer, start: number, length: number): number {
  const field = h.subarray(start, start + length)
  if (field[0]! & 0x80) {
    if (field[0]! & 0x40) throw new ArchiveProblem('bad-header')
    let value = 0n
    for (let i = 1; i < length; i++) value = (value << 8n) | BigInt(field[i]!)
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ArchiveProblem('bad-header')
    return Number(value)
  }
  const text = field.toString('latin1').replace(/[\0 ]+$/, '').replace(/^ +/, '')
  if (text === '') return 0
  if (!/^[0-7]+$/.test(text)) throw new ArchiveProblem('bad-header')
  const value = parseInt(text, 8)
  if (!Number.isSafeInteger(value)) throw new ArchiveProblem('bad-header')
  return value
}

/** The header checksum is the sum of its bytes, with the checksum field counted as spaces. Old tars use signed bytes. */
function checkChecksum(h: Buffer): void {
  let unsigned = 0
  let signed = 0
  for (let i = 0; i < BLOCK; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : h[i]!
    unsigned += b
    signed += (b << 24) >> 24
  }
  const stored = h.toString('latin1', 148, 156).replace(/[\0 ]+$/, '').replace(/^ +/, '')
  if (!/^[0-7]+$/.test(stored)) throw new ArchiveProblem('checksum')
  const value = parseInt(stored, 8)
  if (value !== unsigned && value !== signed) throw new ArchiveProblem('checksum')
}

/** Pax records: "<length> <key>=<value>\n". Only path and size are read. */
function paxFields(data: Buffer): Map<string, string> {
  const fields = new Map<string, string>()
  let pos = 0
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos)
    if (space === -1) throw new ArchiveProblem('bad-header')
    const lengthText = data.toString('latin1', pos, space)
    if (!/^\d+$/.test(lengthText)) throw new ArchiveProblem('bad-header')
    const length = Number(lengthText)
    if (length <= space - pos || pos + length > data.length || data[pos + length - 1] !== 0x0a) {
      throw new ArchiveProblem('bad-header')
    }
    const record = data.subarray(space + 1, pos + length - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (eq === -1) throw new ArchiveProblem('bad-header')
    fields.set(record.slice(0, eq), record.slice(eq + 1))
    pos += length
  }
  return fields
}

/**
 * Returns the listed name, or null for entries that name nothing (such as "./"). Backslashes are legal file-name
 * characters on Linux and a leading "/" (tar -P) is only a prefix, so both are listed. Only a ".." part is refused,
 * and nothing is ever extracted, so a refused name is just not listed. Throws for names that are too long.
 */
export function cleanName(raw: string): string | null {
  if (Buffer.byteLength(raw, 'utf8') > MAX_NAME_BYTES) throw new ArchiveProblem('name-too-long')
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.')
  if (parts.includes('..')) throw new ArchiveProblem('unsafe-name')
  return parts.length === 0 ? null : parts.join('/')
}

// ---- What the archive holds ----

const GROUP_RULES: { id: SettingsGroup['id']; label: string; test: RegExp | null }[] = [
  { id: 'wifi', label: 'Wi-Fi and network', test: /wpa_supplicant|networkmanager|connman|netplan|wifi|wireless/i },
  { id: 'retroarch', label: 'RetroArch settings', test: /retroarch/i },
  { id: 'menu', label: 'Menu settings (EmulationStation)', test: /emulationstation|es_settings|es_systems|es_input|es_features/i },
  {
    id: 'emulators',
    label: 'Emulator settings',
    test: /ppsspp|mupen|flycast|reicast|duckstation|pcsx|mgba|mednafen|dolphin|drastic|scummvm|dosbox|xroar|hatari|amiberry|uae4arm|vice|openbor|fbneo|yuzu/i
  },
  { id: 'other', label: 'Other files', test: null }
]

/**
 * Sorts the listed files into groups by their names. This is a best guess from the names, so the window says so.
 * Folders are not counted. Names are cleaned of control characters before they are returned.
 */
export function groupEntries(entries: ArchiveEntry[]): SettingsGroup[] {
  const groups: SettingsGroup[] = GROUP_RULES.map((rule) => ({ id: rule.id, label: rule.label, files: 0, bytes: 0, names: [] }))
  for (const entry of entries) {
    if (entry.kind === 'folder') continue
    const rule = GROUP_RULES.findIndex((r) => r.test === null || r.test.test(entry.name))
    const group = groups[rule]!
    group.files++
    group.bytes += entry.size
    if (group.names.length < MAX_LISTED_NAMES) group.names.push({ name: visible(entry.name), size: entry.size })
  }
  return groups
}

function visible(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 300)
}

/** Reasons an archive is old, given its own date and the newest save's date, both in milliseconds. */
export function oldReasons(madeOn: number, newestSave: number | null, now: number): OldReason[] {
  const reasons: OldReason[] = []
  if (now - madeOn > OLD_AFTER_MS) reasons.push('older-than-30-days')
  if (newestSave !== null && madeOn < newestSave) reasons.push('older-than-newest-save')
  return reasons
}
