/**
 * The file list kept beside a card copy: one line per file, known good (path, size, SHA-256) or known damaged (path,
 * and why). It is made while copying, so a later read-back or a second card can use it without reading again.
 *
 * Format: JSON lines. Line 1 is the header {"format":"rk3326-file-list","version":1}. Every other line is one JSON
 * object with exactly the keys of its kind. The reader is strict: one bad line makes the whole list "damaged", and a
 * damaged list is never partly used.
 *
 * Paths are card paths: "/" between folders, no leading slash, no "." or ".." parts, no backslash, no control
 * characters. Names come from the card, so they are checked, not trusted.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const FILE_LIST_FORMAT = 'rk3326-file-list'
export const FILE_LIST_VERSION = 1
const MAX_BYTES = 256 * 1024 * 1024
const SHA256 = /^[a-f0-9]{64}$/

export type ListEntry =
  | { kind: 'good'; path: string; size: number; sha256: string }
  | { kind: 'damaged'; path: string; reason: string }

export type ReadOutcome = { ok: true; entries: ListEntry[] } | { ok: false; reason: 'damaged' | 'too-big' | 'not-a-list' }

/** Plain card path check. Returns the problem in plain words, or null when the path is fine. */
export function pathProblem(path: string): string | null {
  if (path.length === 0 || path.length > 4096) return 'the path is empty or too long'
  if (path.startsWith('/') || path.includes('\\')) return 'the path is not a card path'
  for (let i = 0; i < path.length; i++) {
    const c = path.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return 'the path has a control character'
  }
  for (const part of path.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'the path has an empty or dot part'
  }
  return null
}

/** One entry as a line. Throws on an entry that breaks the rules, so a bad list is never written. */
export function entryLine(entry: ListEntry): string {
  const problem = pathProblem(entry.path)
  if (problem) throw new Error(`Not written: ${problem}.`)
  if (entry.kind === 'good') {
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error('Not written: the size is not a size.')
    if (!SHA256.test(entry.sha256)) throw new Error('Not written: the SHA-256 is not 64 hex digits.')
    return JSON.stringify({ kind: 'good', path: entry.path, size: entry.size, sha256: entry.sha256 })
  }
  if (entry.reason.length === 0 || entry.reason.length > 300) throw new Error('Not written: the reason is empty or too long.')
  return JSON.stringify({ kind: 'damaged', path: entry.path, reason: entry.reason })
}

export function serializeList(entries: ListEntry[]): string {
  const header = JSON.stringify({ format: FILE_LIST_FORMAT, version: FILE_LIST_VERSION })
  return `${[header, ...entries.map(entryLine)].join('\n')}\n`
}

/** Strict reader: the header, then one exact line per entry. Anything else is "damaged". */
export function parseList(text: string): ReadOutcome {
  if (text.length > MAX_BYTES) return { ok: false, reason: 'too-big' }
  const lines = text.split('\n')
  if (lines.pop() !== '') return { ok: false, reason: 'damaged' }
  const [first, ...rest] = lines
  if (first === undefined) return { ok: false, reason: 'not-a-list' }
  let header: unknown
  try {
    header = JSON.parse(first)
  } catch {
    return { ok: false, reason: 'not-a-list' }
  }
  if (JSON.stringify(header) !== JSON.stringify({ format: FILE_LIST_FORMAT, version: FILE_LIST_VERSION })) return { ok: false, reason: 'not-a-list' }
  const entries: ListEntry[] = []
  for (const line of rest) {
    let x: unknown
    try {
      x = JSON.parse(line)
    } catch {
      return { ok: false, reason: 'damaged' }
    }
    const e = readEntry(x)
    if (!e) return { ok: false, reason: 'damaged' }
    entries.push(e)
  }
  return { ok: true, entries }
}

function readEntry(x: unknown): ListEntry | null {
  if (typeof x !== 'object' || x === null) return null
  const r = x as Record<string, unknown>
  if (typeof r.path !== 'string' || pathProblem(r.path) !== null) return null
  if (r.kind === 'good') {
    if (Object.keys(r).length !== 4) return null
    if (!Number.isSafeInteger(r.size) || (r.size as number) < 0) return null
    if (typeof r.sha256 !== 'string' || !SHA256.test(r.sha256)) return null
    return { kind: 'good', path: r.path, size: r.size as number, sha256: r.sha256 }
  }
  if (r.kind === 'damaged') {
    if (Object.keys(r).length !== 3) return null
    if (typeof r.reason !== 'string' || r.reason.length === 0 || r.reason.length > 300) return null
    return { kind: 'damaged', path: r.path, reason: r.reason }
  }
  return null
}

/** Collects entries while a copy runs. A path listed twice keeps its first entry and counts the second. */
export class ListBuilder {
  private seen = new Set<string>()
  private rows: ListEntry[] = []
  duplicates = 0

  add(entry: ListEntry): void {
    if (this.seen.has(entry.path)) {
      this.duplicates++
      return
    }
    this.seen.add(entry.path)
    this.rows.push(entry)
  }

  entries(): ListEntry[] {
    return [...this.rows]
  }
}

/** Writes the list through a temporary file and a rename, so a stop leaves the old list or the new one, never half. */
export async function writeList(file: string, entries: ListEntry[]): Promise<void> {
  const text = serializeList(entries)
  await mkdir(dirname(file), { recursive: true })
  const temp = join(dirname(file), `${randomBytes(4).toString('hex')}.tmp`)
  await writeFile(temp, text, { flag: 'wx' })
  await rename(temp, file)
}

/** Reads a list file. A missing file is "not-a-list", so the caller knows there is nothing to use. */
export async function readList(file: string): Promise<ReadOutcome> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return { ok: false, reason: 'not-a-list' }
  }
  return parseList(text)
}
