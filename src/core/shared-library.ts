import { createHash } from 'node:crypto'
import { DownloadRefused, readChecked, type FetchLike } from './app-update'
import { LIBRARY_REPO } from './library-address'

/*
 * The community library: a public repository the app reads, never writes. Everything it returns is untrusted text.
 * Nothing here goes online by itself; the window asks for it when the person opens the page or presses Refresh.
 *
 * LIBRARY_REPO is empty until the public library repository exists. With it empty, no request is ever made.
 */

export { LIBRARY_REPO } from './library-address'

/** The base address the library files are read from, or '' while the library is not open. */
export function libraryBase(repo: string = LIBRARY_REPO): string {
  return repo === '' ? '' : `https://raw.githubusercontent.com/${repo}/main/`
}

export const LIBRARY_HOSTS: ReadonlySet<string> = new Set(['raw.githubusercontent.com'])

export const LIBRARY_LIMITS = {
  /** index.json and removed.json. One line is about 300 bytes, so this is about 60,000 saves. */
  indexBytes: 20 * 1024 * 1024,
  statusBytes: 20 * 1024 * 1024,
  shardBytes: 2 * 1024 * 1024,
  /** A save file is never bigger than this. Checked against the listed size as well. */
  fileBytes: 25 * 1024 * 1024,
  maxItems: 100_000,
  maxGameChars: 200,
  maxEmulatorChars: 80,
  maxProgressChars: 200,
  maxSearchChars: 200,
  stallMs: 15_000,
  overallMs: 120_000
}

export const LIBRARY_LIMIT_FOR_TESTS = LIBRARY_LIMITS

const HEX64 = /^[0-9a-f]{64}$/
const HEX16 = /^[0-9a-f]{16}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
/** The same patterns, for the indie games module. */
export const HEX64_RE = HEX64
export const HEX16_RE = HEX16
export const DAY_RE = DAY
const CONSOLE = /^[a-z0-9][a-z0-9-]{0,39}$/

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** The save's identity, the same as the robot's: folder, a line break, then the sorted SHA-256s of the save files. */
export function saveIdentity(folder: string, fileBytes: Uint8Array[]): string {
  const sorted = fileBytes.map((b) => sha256Hex(b)).sort()
  return createHash('sha256').update(folder + '\n' + sorted.join('\n')).digest('hex')
}

/**
 * Plain text from the library or from a person's own file: control characters, direction-changing characters and
 * line breaks are removed, and the length is limited in characters. Never used as a path or a link.
 */
export function plainText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(cleaned)
  return chars.length <= max ? cleaned : chars.slice(0, max - 1).join('') + '…'
}

export interface LibraryItem {
  id: string
  console: string
  game: string
  emulator: string
  progress: string
  bytes: number
  sha256: string
  save: string
  date: string
  path: string
}

export interface LoadedIndex {
  items: LibraryItem[]
  /** Entries that were not in the right shape. They are skipped and counted, never shown as if fine. */
  skipped: number
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; reason: 'bad' | 'newer' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One index entry, checked field by field. Anything odd is refused, never fixed up. */
export function checkItem(raw: unknown): LibraryItem | null {
  if (!isRecord(raw) || raw['hidden'] === true) return null
  const { id, console, game, emulator, progress, bytes, sha256, save, date, path } = raw as Record<string, unknown>
  if (typeof sha256 !== 'string' || !HEX64.test(sha256)) return null
  if (typeof save !== 'string' || !HEX64.test(save)) return null
  if (typeof id !== 'string' || !HEX16.test(id) || id !== sha256.slice(0, 16)) return null
  if (typeof console !== 'string' || !CONSOLE.test(console)) return null
  if (typeof date !== 'string' || !DAY.test(date)) return null
  if (path !== `files/${sha256}.zip`) return null
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > LIBRARY_LIMITS.fileBytes) return null
  const gameText = plainText(game, LIBRARY_LIMITS.maxGameChars)
  if (gameText === '') return null
  return {
    id,
    console,
    game: gameText,
    emulator: plainText(emulator, LIBRARY_LIMITS.maxEmulatorChars),
    progress: plainText(progress, LIBRARY_LIMITS.maxProgressChars),
    bytes,
    sha256,
    save,
    date,
    path
  }
}

export function parseIndex(text: string): ParseResult<LoadedIndex> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'bad' }
  }
  if (!isRecord(data) || !Array.isArray(data['items'])) return { ok: false, reason: 'bad' }
  if (data['format'] !== 1) return { ok: false, reason: data['format'] === undefined ? 'bad' : 'newer' }
  const raw = data['items'] as unknown[]
  if (raw.length > LIBRARY_LIMITS.maxItems) return { ok: false, reason: 'bad' }
  const items: LibraryItem[] = []
  let skipped = 0
  for (const entry of raw) {
    const item = checkItem(entry)
    if (item) items.push(item)
    // Indie games (kind "game") are read by indie-library.ts, which counts its own damaged entries.
    else if (!(isRecord(entry) && (entry['hidden'] === true || entry['kind'] === 'game'))) skipped++
  }
  return { ok: true, value: { items, skipped } }
}

/** removed.json: saves and ids the app must never show or download again. */
export function parseRemoved(text: string): ParseResult<{ saves: Set<string>; ids: Set<string> }> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'bad' }
  }
  if (!isRecord(data) || data['format'] !== 1 || !Array.isArray(data['removed'])) return { ok: false, reason: 'bad' }
  const saves = new Set<string>()
  const ids = new Set<string>()
  for (const r of data['removed'] as unknown[]) {
    if (!isRecord(r)) continue
    if (typeof r['save'] === 'string' && HEX64.test(r['save'])) saves.add(r['save'])
    if (typeof r['id'] === 'string' && HEX16.test(r['id'])) ids.add(r['id'])
  }
  return { ok: true, value: { saves, ids } }
}

export type LibStatus = 'waiting' | 'checking' | 'needs-person' | 'accepted' | 'denied' | 'removed'
const STATUSES: readonly string[] = ['waiting', 'checking', 'needs-person', 'accepted', 'denied', 'removed']

export interface StatusEntry {
  save: string
  status: LibStatus
  issue?: number
  reason?: string
  resend?: boolean
  day?: string
  item?: string
}

/** One status line, checked. A denial's reason must be one of the library's fixed words. */
export function checkStatusEntry(raw: unknown): StatusEntry | null {
  if (!isRecord(raw)) return null
  const { save, status, issue, reason, resend, day, item } = raw
  if (typeof save !== 'string' || !HEX64.test(save)) return null
  if (typeof status !== 'string' || !STATUSES.includes(status)) return null
  const entry: StatusEntry = { save, status: status as LibStatus }
  if (typeof issue === 'number' && Number.isSafeInteger(issue) && issue > 0) entry.issue = issue
  if (typeof reason === 'string' && /^[a-z-]{1,40}$/.test(reason)) entry.reason = reason
  if (typeof resend === 'boolean') entry.resend = resend
  if (typeof day === 'string' && DAY.test(day)) entry.day = day
  if (typeof item === 'string' && HEX16.test(item)) entry.item = item
  return entry
}

export interface LoadedStatus {
  /** Whole status in one file, or null when it is split into shards by the first hex character. */
  entries: Map<string, StatusEntry> | null
  split: boolean
  /** The position of each waiting or checking save, from the public order. */
  queuePos: Map<string, number>
}

export function parseStatus(text: string): ParseResult<LoadedStatus> {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'bad' }
  }
  if (!isRecord(data) || data['format'] !== 1) return { ok: false, reason: 'bad' }
  if (data['split'] === 'first-hex') return { ok: true, value: { entries: null, split: true, queuePos: new Map() } }
  if (!Array.isArray(data['entries'])) return { ok: false, reason: 'bad' }
  const entries = new Map<string, StatusEntry>()
  for (const raw of data['entries'] as unknown[]) {
    const e = checkStatusEntry(raw)
    if (e) entries.set(e.save, e)
  }
  return { ok: true, value: { entries, split: false, queuePos: queuePositions(entries.values()) } }
}

/** Shard file: the same lines for one first hex character. */
export function parseShard(text: string): ParseResult<Map<string, StatusEntry>> {
  const parsed = parseStatus(text)
  if (!parsed.ok || parsed.value.split || parsed.value.entries === null) return { ok: false, reason: 'bad' }
  return { ok: true, value: parsed.value.entries }
}

/** The public order of the queue: by issue number, then by identity. Position 1 is first. */
export function queuePositions(entries: Iterable<StatusEntry>): Map<string, number> {
  const open = [...entries]
    .filter((e) => e.status === 'waiting' || e.status === 'checking')
    .sort((a, b) => (a.issue ?? 0) - (b.issue ?? 0) || (a.save < b.save ? -1 : a.save > b.save ? 1 : 0))
  return new Map(open.map((e, i) => [e.save, i + 1]))
}

/** Fixed sentences for each denial reason. Nothing a person wrote is copied in. */
export const DENIAL_TEXT: Record<string, string> = {
  form: 'The form was not filled in correctly.',
  attachment: 'The file was not attached the way GitHub gives it.',
  download: 'The file could not be downloaded, or it is too big.',
  zip: 'The file could not be opened as a shared save.',
  shape: 'The file does not hold one shared save in the right layout.',
  json: 'The details in the file were not accepted.',
  names: 'A file name inside the save is not allowed.',
  mismatch: "The save's files do not match its list.",
  checksum: 'A file does not match its checksum or size.',
  kind: 'This kind of save is not accepted yet.',
  'save-state': 'Save states are not accepted.',
  psp: 'PSP saves are not accepted yet.',
  game: 'A game file was found, so the share was refused.',
  archive: 'An archive was found inside the share, so the share was refused.',
  program: 'A file looks like a program, so the share was refused.',
  bios: 'A file looks like a BIOS file, so the share was refused.',
  console: 'This console is not accepted yet.',
  'no-sizes': 'No size list is known for this console yet, so it was refused.',
  size: 'A file size is not one this console uses for saves.',
  notsave: 'A file in the share is not a save file.',
  link: 'The text has a link or markup, which is not accepted.',
  'limit-person': "You have reached today's limit. Please try again tomorrow.",
  'limit-day': "The library has reached today's limit. Please try again tomorrow.",
  'limit-total': "The library has reached today's limit. Please try again tomorrow.",
  age: 'Your GitHub account is too new to share yet.',
  paused: 'Publishing is paused right now.',
  removed: 'This file was removed from the library before, so it was refused.',
  flagged: 'The malware check flagged this file, so it was refused.',
  consent: 'The malware check needs your consent for a new file.'
}

export type KnownState =
  | { kind: 'not-seen' }
  | { kind: 'waiting'; day: string; position: number | null }
  | { kind: 'checking'; day: string }
  | { kind: 'needs-person'; day: string }
  | { kind: 'accepted'; day: string }
  | { kind: 'denied'; day: string; reason: string; resend: boolean }
  | { kind: 'removed'; reason: string }

/** What is known about one save, from a status line (or none). */
export function knownState(entry: StatusEntry | undefined, position: number | null): KnownState {
  if (!entry) return { kind: 'not-seen' }
  const day = entry.day ?? ''
  switch (entry.status) {
    case 'waiting':
      return { kind: 'waiting', day, position }
    case 'checking':
      return { kind: 'checking', day }
    case 'needs-person':
      return { kind: 'needs-person', day }
    case 'accepted':
      return { kind: 'accepted', day }
    case 'denied':
      return { kind: 'denied', day, reason: entry.reason ?? 'form', resend: entry.resend === true }
    case 'removed':
      return { kind: 'removed', reason: entry.reason ?? 'removed' }
  }
}

/** One plain sentence for what is known. "couldn't check" is never "not seen". */
export function knownSentence(state: KnownState | 'couldnt-check'): string {
  if (state === 'couldnt-check') return "Couldn't check the library right now, so this can't be sent yet. Try again when you are online."
  switch (state.kind) {
    case 'not-seen':
      return 'Not seen in the library before. You can share it.'
    case 'waiting':
      return `Submitted on ${state.day || 'an earlier day'}, waiting${state.position ? `. It is number ${state.position} in the queue` : ''}.`
    case 'checking':
      return 'Under review: it is being checked right now.'
    case 'needs-person':
      return 'Under review: a maintainer will look at it.'
    case 'accepted':
      return 'Already in the library. Nothing needs to be sent.'
    case 'denied':
      return `Denied on ${state.day || 'an earlier day'}: ${DENIAL_TEXT[state.reason] ?? DENIAL_TEXT.form}` +
        (state.resend ? ' A changed save can be sent.' : ' The same file will be denied again.')
    case 'removed':
      return `Taken out of the library: ${DENIAL_TEXT[state.reason] ?? 'it was removed.'}`
  }
}

/** One list line for the page. Plain text and the id only. */
export interface LibraryRow {
  id: string
  console: string
  consoleName: string
  game: string
  emulator: string
  progress: string
  bytes: number
  date: string
}

export type LibProblem = 'not-open' | 'offline' | 'too-big' | 'bad' | 'newer' | 'not-found' | 'wrong-file'

/** A read of one library file. Any failure is a problem, never an empty answer. */
export async function readLibFile(fetchFn: FetchLike, base: string, rel: string, maxBytes: number): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; problem: LibProblem }> {
  if (base === '') return { ok: false, problem: 'not-open' }
  try {
    const bytes = await readChecked(fetchFn, base + rel, { maxBytes, stallMs: LIBRARY_LIMITS.stallMs, overallMs: LIBRARY_LIMITS.overallMs }, LIBRARY_HOSTS)
    return { ok: true, bytes }
  } catch (error) {
    if (error instanceof DownloadRefused) {
      if (error.problem === 'too-large') return { ok: false, problem: 'too-big' }
      if (error.problem === 'not-found') return { ok: false, problem: 'not-found' }
    }
    return { ok: false, problem: 'offline' }
  }
}

export interface LibraryData {
  items: LibraryItem[]
  skipped: number
  removed: { saves: Set<string>; ids: Set<string> }
  status: LoadedStatus
}

/** Reads index, removed list and status. Removed items are dropped here, so they never show. */
export async function loadLibrary(fetchFn: FetchLike, base: string): Promise<{ ok: true; data: LibraryData } | { ok: false; problem: LibProblem }> {
  if (base === '') return { ok: false, problem: 'not-open' }
  const indexFile = await readLibFile(fetchFn, base, 'index.json', LIBRARY_LIMITS.indexBytes)
  if (!indexFile.ok) return indexFile
  const index = parseIndex(new TextDecoder().decode(indexFile.bytes))
  if (!index.ok) return { ok: false, problem: index.reason === 'newer' ? 'newer' : 'bad' }
  const removedFile = await readLibFile(fetchFn, base, 'removed.json', LIBRARY_LIMITS.indexBytes)
  if (!removedFile.ok) return removedFile
  const removed = parseRemoved(new TextDecoder().decode(removedFile.bytes))
  if (!removed.ok) return { ok: false, problem: 'bad' }
  const statusFile = await readLibFile(fetchFn, base, 'status.json', LIBRARY_LIMITS.statusBytes)
  if (!statusFile.ok) return statusFile
  const status = parseStatus(new TextDecoder().decode(statusFile.bytes))
  if (!status.ok) return { ok: false, problem: 'bad' }
  const items = index.value.items.filter((i) => !removed.value.saves.has(i.save) && !removed.value.ids.has(i.id))
  return { ok: true, data: { items, skipped: index.value.skipped, removed: removed.value, status: status.value } }
}

/** The status line for one save. A split status reads one shard only. */
export async function statusFor(
  fetchFn: FetchLike,
  base: string,
  status: LoadedStatus,
  save: string
): Promise<{ ok: true; entry: StatusEntry | undefined; position: number | null } | { ok: false; problem: LibProblem }> {
  if (!status.split) {
    return { ok: true, entry: status.entries?.get(save), position: status.queuePos.get(save) ?? null }
  }
  const shard = await readLibFile(fetchFn, base, `status/${save[0]}.json`, LIBRARY_LIMITS.shardBytes)
  // The robot always writes all sixteen parts, also empty ones. A missing part means "couldn't check", never "not seen".
  if (!shard.ok) return shard
  const parsed = parseShard(new TextDecoder().decode(shard.bytes))
  if (!parsed.ok) return { ok: false, problem: 'bad' }
  const entry = parsed.value.get(save)
  // A shard holds only its own lines, so the queue position across shards is not known here.
  return { ok: true, entry, position: null }
}

/**
 * A library file for one item. It is kept only if its size and SHA-256 are exactly what the list says. The caller
 * puts it through the normal shared-save checks next.
 */
export async function downloadItem(fetchFn: FetchLike, base: string, item: LibraryItem): Promise<{ ok: true; bytes: Buffer } | { ok: false; problem: LibProblem | 'wrong-hash' | 'wrong-size' }> {
  if (item.path !== `files/${item.sha256}.zip` || !HEX64.test(item.sha256)) return { ok: false, problem: 'wrong-file' }
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > LIBRARY_LIMITS.fileBytes) return { ok: false, problem: 'too-big' }
  const file = await readLibFile(fetchFn, base, item.path, item.bytes)
  if (!file.ok) return file
  if (file.bytes.byteLength !== item.bytes) return { ok: false, problem: 'wrong-size' }
  if (sha256Hex(file.bytes) !== item.sha256) return { ok: false, problem: 'wrong-hash' }
  return { ok: true, bytes: Buffer.from(file.bytes) }
}

/** What the page says when the library cannot be read. */
export function problemSentence(problem: LibProblem | 'wrong-hash' | 'wrong-size'): string {
  switch (problem) {
    case 'not-open':
      return "The shared library isn't open yet."
    case 'offline':
      return "The library couldn't be reached. Check the internet connection and press Refresh."
    case 'too-big':
      return 'The library sent something too big, so it was not used.'
    case 'newer':
      return 'The library uses a newer format than this app knows. Update the app to see it.'
    case 'not-found':
      return "The library's list isn't there yet."
    case 'wrong-file':
      return 'That entry does not point to its own file, so it was not opened.'
    case 'wrong-hash':
      return "The download did not match its checksum, so it was thrown away. Try again."
    case 'wrong-size':
      return 'The download was not the size the list says, so it was thrown away. Try again.'
    case 'bad':
      return "The library's list could not be read, so nothing was shown."
  }
}

/**
 * Before sharing: what the library already knows about this save. "Not seen" is the only answer that lets the share
 * step go on. An unreadable library is "couldn't check", never "not seen". With no library open there is nothing to
 * compare with, so the share goes on as it did before.
 */
export async function checkBeforeShare(
  fetchFn: FetchLike,
  base: string,
  save: string
): Promise<{ allowed: boolean; text: string }> {
  if (base === '') return { allowed: true, text: "The shared library isn't open yet, so there is nothing to check against." }
  const loaded = await loadLibrary(fetchFn, base)
  if (!loaded.ok) return { allowed: false, text: knownSentence('couldnt-check') }
  const found = await statusFor(fetchFn, base, loaded.data.status, save)
  if (!found.ok) return { allowed: false, text: knownSentence('couldnt-check') }
  const libraryItem = loaded.data.items.find((i) => i.save === save)
  const entry = found.entry ?? (libraryItem ? { save, status: 'accepted' as const, day: libraryItem.date, item: libraryItem.id } : undefined)
  const state = knownState(entry, found.position)
  return { allowed: state.kind === 'not-seen', text: knownSentence(state) }
}
