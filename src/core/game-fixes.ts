/*
 * The shared list of known fixes (#301). Pure: no card, no disk, no Electron. Each entry names one exact game file
 * by size and SHA-1 or CRC-32, says what breaks, and what the app can already set for it (an emulator and core from
 * the app's own list). An entry never changes a file by itself: the panel shows it and the person chooses it.
 *
 * Matching is by the exact file only. A title is used for one thing: a short note that a fix is known for another
 * version of the same title, with its checksum different. Nothing is applied from a title.
 */

export const GAME_FIXES_FORMAT = 'rk3326-game-fixes'
export const GAME_FIXES_VERSION = 1
/** Where a fix may point to. Public pages only, so anyone can check the claim. */
export const FIX_SOURCE_HOSTS: readonly string[] = ['github.com', 'raw.githubusercontent.com', 'docs.libretro.com', 'retroarch.com', 'www.retroarch.com']
/** Most entries the list may hold. A list this large would need a look at its format first. */
export const MAX_GAME_FIXES = 5000
const MAX_ERRORS = 50

export interface GameFixHelp {
  emulator: string
  core: string | null
}

export interface GameFixEntry {
  /** The console folder, as the app names it (for example "gba"). */
  console: string
  /** The game's title, for people to read. Never used to match a file. */
  title: string
  /** The system, in words. */
  system: string
  /** The exact file's size in bytes (the whole file, or the file after its header when the entry says so). */
  size: number
  sha1: string | null
  crc32: string | null
  /** What breaks, in plain words. */
  breaks: string
  /** What the app can set for this game: an emulator and core from its own list. */
  helps: GameFixHelp
  /** A public page that names this exact version or checksum. */
  source: string
  /** The day it was written down, YYYY-MM-DD. */
  date: string
  /** 0 means reported only. */
  confirmedBy: number
}

export type FixCheck = { ok: true; entries: GameFixEntry[] } | { ok: false; errors: string[] }

/** Answers whether the app lists this emulator and core for this console. Passed in, so this file has no game code. */
export type EmulatorCheck = (console: string, emulator: string, core: string | null) => boolean

const ENTRY_KEYS = ['console', 'title', 'system', 'size', 'sha1', 'crc32', 'breaks', 'helps', 'source', 'date', 'confirmedBy'] as const
const HELP_KEYS = ['emulator', 'core'] as const
const TOP_KEYS = ['format', 'version', 'entries'] as const
const CONSOLE_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const SHA1_RE = /^[0-9a-f]{40}$/
const CRC_RE = /^[0-9a-f]{8}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const PATHISH_RE = /\\|^[A-Za-z]:|~\/|\.\.\//
const SECRETISH_RE = /password|passwd|api[_-]?key|secret|token=|bearer /i
const LINKISH_RE = /https?:\/\/|www\./i

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Text a person reads. No control characters, no path-like text, nothing that looks like a secret. */
function plainText(value: unknown, max: number, allowLinks: boolean): string | null {
  if (typeof value !== 'string') return null
  const t = value.trim()
  if (t.length === 0 || t.length > max) return null
  if (CONTROL_RE.test(t) || PATHISH_RE.test(t) || SECRETISH_RE.test(t)) return null
  if (!allowLinks && LINKISH_RE.test(t)) return null
  return t
}

/** The day must exist, in YYYY-MM-DD form. */
function realDate(value: unknown): string | null {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString().slice(0, 10) === value ? value : null
}

/** A public link on an allowed host, over https, with no login details and no port. */
function sourceOk(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 300) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '' && FIX_SOURCE_HOSTS.includes(url.hostname)
}

/** Checks one entry. Returns the list of problems (empty when it is fine) and the clean entry when there are none. */
function checkEntry(raw: unknown, at: string, emulatorOk: EmulatorCheck): { problems: string[]; entry: GameFixEntry | null } {
  const problems: string[] = []
  if (!isPlainObject(raw)) return { problems: [`${at}: not an object`], entry: null }
  for (const key of Object.keys(raw)) if (!(ENTRY_KEYS as readonly string[]).includes(key)) problems.push(`${at}.${key}: not a known field`)
  for (const key of ENTRY_KEYS) if (!(key in raw)) problems.push(`${at}.${key}: missing`)

  const consoleName = typeof raw.console === 'string' && CONSOLE_RE.test(raw.console) ? raw.console : null
  if (!consoleName) problems.push(`${at}.console: must be a console folder name such as "gba"`)
  const title = plainText(raw.title, 120, false)
  if (!title) problems.push(`${at}.title: needs 1 to 120 plain characters, no links or secrets`)
  const system = plainText(raw.system, 60, false)
  if (!system) problems.push(`${at}.system: needs 1 to 60 plain characters`)
  const size = typeof raw.size === 'number' && Number.isSafeInteger(raw.size) && raw.size > 0 ? raw.size : null
  if (size === null) problems.push(`${at}.size: must be a whole number of bytes above 0`)

  const sha1 = raw.sha1 === null || raw.sha1 === undefined ? null : typeof raw.sha1 === 'string' && SHA1_RE.test(raw.sha1) ? raw.sha1 : undefined
  if (sha1 === undefined) problems.push(`${at}.sha1: must be 40 lower-case hex digits, or null`)
  const crc32 = raw.crc32 === null || raw.crc32 === undefined ? null : typeof raw.crc32 === 'string' && CRC_RE.test(raw.crc32) ? raw.crc32 : undefined
  if (crc32 === undefined) problems.push(`${at}.crc32: must be 8 lower-case hex digits, or null`)
  if (sha1 === null && crc32 === null) problems.push(`${at}: needs a sha1 or a crc32`)

  const breaks = plainText(raw.breaks, 200, false)
  if (!breaks) problems.push(`${at}.breaks: needs 1 to 200 plain characters, no links`)

  let helps: GameFixHelp | null = null
  if (!isPlainObject(raw.helps)) problems.push(`${at}.helps: must be an object with emulator and core`)
  else {
    for (const key of Object.keys(raw.helps)) if (!(HELP_KEYS as readonly string[]).includes(key)) problems.push(`${at}.helps.${key}: not a known field`)
    const emulator = plainText(raw.helps.emulator, 60, false)
    const core = raw.helps.core === null ? null : plainText(raw.helps.core, 80, false)
    if (!emulator) problems.push(`${at}.helps.emulator: needs a name from the app's list`)
    if (core === null && raw.helps.core !== null) problems.push(`${at}.helps.core: a name, or null`)
    if (emulator && core !== undefined && consoleName && !emulatorOk(consoleName, emulator, core)) {
      problems.push(`${at}.helps: the app does not list "${emulator}"${core ? ` (${core})` : ''} for this console`)
    } else if (emulator && core !== undefined) {
      helps = { emulator, core }
    }
  }

  const source = sourceOk(raw.source) ? (raw.source as string) : null
  if (!source) problems.push(`${at}.source: needs a public https link on ${FIX_SOURCE_HOSTS.join(', ')}`)
  const date = realDate(raw.date)
  if (!date) problems.push(`${at}.date: needs a real day as YYYY-MM-DD`)
  const confirmedBy = typeof raw.confirmedBy === 'number' && Number.isInteger(raw.confirmedBy) && raw.confirmedBy >= 0 && raw.confirmedBy <= 10000 ? raw.confirmedBy : null
  if (confirmedBy === null) problems.push(`${at}.confirmedBy: a whole number, 0 when only reported`)

  if (problems.length > 0 || !consoleName || !title || !system || size === null || sha1 === undefined || crc32 === undefined || !breaks || !helps || !source || !date || confirmedBy === null) {
    return { problems, entry: null }
  }
  return { problems, entry: { console: consoleName, title, system, size, sha1, crc32, breaks, helps, source, date, confirmedBy } }
}

/**
 * Checks the whole list. Reads every entry and reports every problem it finds (up to a limit), so a fix to the list
 * can be made in one go. Never returns part of a list: either all entries are clean, or the errors are returned.
 */
export function checkGameFixes(raw: unknown, emulatorOk: EmulatorCheck): FixCheck {
  const errors: string[] = []
  if (!isPlainObject(raw)) return { ok: false, errors: ['The file must hold one object.'] }
  for (const key of Object.keys(raw)) if (!(TOP_KEYS as readonly string[]).includes(key)) errors.push(`${key}: not a known field`)
  if (raw.format !== GAME_FIXES_FORMAT) errors.push(`format: must be "${GAME_FIXES_FORMAT}"`)
  if (raw.version !== GAME_FIXES_VERSION) errors.push(`version: must be ${GAME_FIXES_VERSION}`)
  if (!Array.isArray(raw.entries)) return { ok: false, errors: [...errors, 'entries: must be a list'] }
  if (raw.entries.length > MAX_GAME_FIXES) return { ok: false, errors: [...errors, `entries: at most ${MAX_GAME_FIXES}`] }

  const entries: GameFixEntry[] = []
  const seen = new Map<string, number>()
  raw.entries.forEach((item, i) => {
    const at = `entries[${i}]`
    const { problems, entry } = checkEntry(item, at, emulatorOk)
    errors.push(...problems)
    if (!entry) return
    // The same exact file twice would make two fixes compete. The first place it is written is named.
    const key = `${entry.console}|${entry.size}|${entry.sha1 ?? ''}|${entry.crc32 ?? ''}`
    const first = seen.get(key)
    if (first !== undefined) errors.push(`${at}: the same file is already in entries[${first}]`)
    else seen.set(key, i)
    entries.push(entry)
  })
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, MAX_ERRORS) }
  return { ok: true, entries }
}

/** The checksums of one file, lower-case hex. `size` is the number of bytes these checksums cover. */
export interface FileHashes {
  size: number
  sha1: string
  crc32: string
}

export interface GameFileFacts {
  console: string
  title: string
  /** The whole file. */
  full: FileHashes
  /** The file after its header, when the app knows a header for this console and the file has one. */
  skipped: FileHashes | null
}

/** Lower-case words of a title, with brackets and punctuation removed. "Game (USA) [!]" and "Game" are the same. */
export function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function sameFile(entry: GameFixEntry, hashes: FileHashes): boolean {
  if (entry.size !== hashes.size) return false
  if (entry.sha1 === null && entry.crc32 === null) return false
  if (entry.sha1 !== null && entry.sha1 !== hashes.sha1) return false
  if (entry.crc32 !== null && entry.crc32 !== hashes.crc32) return false
  return true
}

export interface KnownFixMatch {
  /** Entries for this exact file. */
  exact: GameFixEntry[]
  /** Entries for the same title with another checksum. Only looked at when there is no exact match. */
  otherVersion: GameFixEntry[]
}

export function matchKnownFixes(entries: readonly GameFixEntry[], facts: GameFileFacts): KnownFixMatch {
  const candidates = [facts.full, facts.skipped].filter((h): h is FileHashes => h !== null)
  const exact = entries.filter((e) => e.console === facts.console && candidates.some((h) => sameFile(e, h)))
  if (exact.length > 0) return { exact, otherVersion: [] }
  const key = titleKey(facts.title)
  if (key === '') return { exact: [], otherVersion: [] }
  const otherVersion = entries.filter((e) => e.console === facts.console && titleKey(e.title) === key)
  return { exact: [], otherVersion }
}

/** The words the panel shows for one entry. Sent to the window: no checksum, no path. */
export interface KnownFixView {
  title: string
  breaks: string
  emulator: string
  core: string | null
  source: string
  date: string
  /** "reported", or "confirmed by N". */
  seen: string
}

export function seenWords(entry: GameFixEntry): string {
  return entry.confirmedBy > 0 ? `confirmed by ${entry.confirmedBy}` : 'reported'
}

export function viewOf(entry: GameFixEntry): KnownFixView {
  return {
    title: entry.title,
    breaks: entry.breaks,
    emulator: entry.helps.emulator,
    core: entry.helps.core,
    source: entry.source,
    date: entry.date,
    seen: seenWords(entry)
  }
}

export interface ReportInput {
  console: string
  system: string
  size: number
  sha1: string
  crc32: string
  emulator: string | null
  core: string | null
  /** What breaks, as the person typed it. Optional. */
  breaks: string
}

/**
 * The text for a GitHub issue that gives a fix back. Console, checksum, emulator and setting only. No file name,
 * no path and no title. The person copies it and sends it themselves.
 */
export function fixReportText(input: ReportInput): string {
  const lines = [
    'Known fix for one game file',
    '',
    `Console: ${input.console}`,
    `System: ${input.system}`,
    `Size: ${input.size} bytes`,
    `SHA-1: ${input.sha1}`,
    `CRC-32: ${input.crc32}`,
    `Emulator: ${input.emulator ?? 'not set'}`,
    `Core: ${input.core ?? 'none'}`,
    `What breaks: ${input.breaks.trim() || 'not written'}`,
    '',
    'Where to find it: (add a public link that names this version or checksum)',
    'Emulator version: (add it)',
    'Date tried: (add it)'
  ]
  return lines.join('\n')
}
