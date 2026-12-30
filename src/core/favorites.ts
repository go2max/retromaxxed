import { mkdir, readdir, readFile, rename, writeFile, lstat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { applyEdits, listChanges, type TextEdit } from './changes'
import { sha256 } from './game-check'
import { allConsoles } from './consoles'
import { scanGameList, type GameListEntry } from './gamelist-edit'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive, Partition } from './types'

/*
 * The Favorites Cleaner. The menu marks a game as a favorite with <favorite>true</favorite> in its folder's
 * gamelist.xml. This module lists every favorite on the card, and can clear some of them, or remove a second
 * entry for the same game. Only the favorite tag, and the duplicate <game> entries, change. Game files are never
 * touched. The change goes through applyEdits, so History can undo it.
 *
 * Favorites can come back after clearing. The menu keeps its own copy of a game's details under its home folder
 * (~/.emulationstation/recovery/<system>). When a copy exists and the gamelist.xml size is unchanged, the menu
 * reads that copy after the card's file and the old favorite returns. This app can't see that folder, so it
 * remembers what it cleared on the computer and reports any of those games that are favorites again.
 */

const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
const MAX_SELECTED = 50_000
const MEMORY_EVENTS = 20
const MEMORY_GAMES = 5000
const MEMORY_FOLDER = 'favorites-memory'

export interface FavoriteRow {
  /** Stable id for this favorite: "<console folder>/<path>", with the partition label first when a card has two. */
  id: string
  console: string
  consoleName: string
  title: string
  path: string
  /** How many <game> entries for this game the list holds. More than one means it is listed twice. */
  copies: number
  /** The game file is not on the card. */
  fileMissing: boolean
}

export interface DamagedList {
  console: string
  consoleName: string
  /** Plain words about why it can't be read. */
  reason: string
}

export interface CameBack {
  id: string
  title: string
  console: string
  /** The day it was cleared, as the computer wrote it. */
  clearedOn: string
}

export interface FavoritesView {
  rows: FavoriteRow[]
  damaged: DamagedList[]
  version: string
  cameBack: CameBack[]
}

export interface FavoritesChange {
  /** Ids of the rows the owner unticked: their favorite is cleared. */
  unticked: string[]
  /** Remove the extra entries for games listed twice. */
  tidy: boolean
  /** The version the preview showed. If the card has changed since, nothing is written. */
  version: string
}

export interface FavoritesPreviewLine {
  console: string
  title: string
  text: string
}

export interface FavoritesPreview {
  version: string
  cleared: number
  removed: number
  lines: FavoritesPreviewLine[]
  damaged: DamagedList[]
}

export type FavoritesOutcome =
  | { status: 'done'; changeId: string; cleared: number; removed: number; games: { name: string; console: string }[] }
  | { status: 'nothing' }
  | { status: 'changed' }
  | { status: 'failed'; reason: 'card-removed' | 'other' }

/** Shows what the change would do. Only reads. */
export async function previewFavorites(drive: Drive, change: Omit<FavoritesChange, 'version'>): Promise<FavoritesPreview> {
  const plan = await buildPlan(drive, change)
  return {
    version: plan.version,
    cleared: plan.cleared.length,
    removed: plan.removed,
    lines: plan.lines,
    damaged: plan.damaged
  }
}

/** The list of favorites, the lists that can't be read, and any cleared favorite that is a favorite again. */
export async function favoritesView(drive: Drive, vault: string | null): Promise<FavoritesView> {
  if (!checkDrive(drive).ok) return { rows: [], damaged: [], version: emptyVersion(), cameBack: [] }
  const built = await gather(drive)
  return {
    rows: built.rows,
    damaged: built.damaged,
    version: built.version,
    cameBack: vault ? await checkCameBack(drive, vault, built.rows) : []
  }
}

/** Carries out the change exactly as previewed, or not at all. Remembers what was cleared for the next look. */
export async function applyFavoritesChange(drive: Drive, change: FavoritesChange, vault: string | null): Promise<FavoritesOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  const plan = await buildPlan(drive, change)
  if (plan.error) return { status: 'failed', reason: 'other' }
  if (plan.version !== change.version) return { status: 'changed' }
  if (plan.edits.length === 0) return { status: 'nothing' }
  const labels = new Set(plan.labels)
  if (labels.size !== 1) return { status: 'failed', reason: 'other' }
  const cleared = plan.cleared.length
  const parts: string[] = []
  if (cleared > 0) parts.push(`clear ${cleared} ${cleared === 1 ? 'favorite' : 'favorites'}`)
  if (plan.removed > 0) parts.push(`remove ${plan.removed} repeated ${plan.removed === 1 ? 'entry' : 'entries'}`)
  const title = parts.join(' and ')
  const result = await applyEdits(drive, { label: [...labels][0] ?? null, title: title.charAt(0).toUpperCase() + title.slice(1), edits: plan.edits })
  if (result.status === 'done') {
    if (vault && cleared > 0) await rememberCleared(drive, vault, result.changeId, plan.cleared)
    const games = plan.cleared.slice(0, 200).map((row) => ({ name: row.title, console: row.consoleName }))
    return { status: 'done', changeId: result.changeId, cleared, removed: plan.removed, games }
  }
  if (result.status === 'interrupted') return { status: 'failed', reason: 'other' }
  if (result.reason === 'changed-since-preview') return { status: 'changed' }
  if (result.reason === 'card-removed') return { status: 'failed', reason: 'card-removed' }
  return { status: 'failed', reason: 'other' }
}

// ---- Plan ----

interface Copy {
  entry: GameListEntry
  favorite: boolean
  /** How many tags the entry holds. More tags means more details. */
  details: number
  length: number
}

interface ListState {
  partition: Partition
  folder: string
  name: string
  original: Buffer
  text: string
  copies: Map<string, Copy[]>
  /** Maps a path in this list to its row id. */
  idOf: (path: string) => string
}

interface Built {
  version: string
  rows: FavoriteRow[]
  damaged: DamagedList[]
  lists: ListState[]
}

interface Plan {
  version: string
  edits: TextEdit[]
  labels: (string | null)[]
  cleared: FavoriteRow[]
  removed: number
  lines: FavoritesPreviewLine[]
  damaged: DamagedList[]
}

async function buildPlan(drive: Drive, change: Omit<FavoritesChange, 'version'>): Promise<Plan & { error: boolean }> {
  const built = await gather(drive)
  const empty = { version: built.version, edits: [], labels: [], cleared: [], removed: 0, lines: [], damaged: built.damaged, error: false }
  if (!Array.isArray(change.unticked) || change.unticked.length > MAX_SELECTED) return { ...empty, error: true }
  const unticked = new Set(change.unticked.filter((id): id is string => typeof id === 'string'))
  const rowsById = new Map(built.rows.map((row) => [row.id, row]))
  const edits: TextEdit[] = []
  const labels: (string | null)[] = []
  const cleared: FavoriteRow[] = []
  const lines: FavoritesPreviewLine[] = []
  let removed = 0
  for (const list of built.lists) {
    const result = transform(list, rowsById, unticked, change.tidy === true)
    if (result === null) return { ...empty, error: true }
    if (result.next === list.text) continue
    edits.push({ path: `${list.folder}/${list.name}`, next: Buffer.from(result.next, 'utf8'), expectSha: sha256(list.original) })
    labels.push(list.partition.label)
    for (const id of result.cleared) {
      const row = rowsById.get(id)!
      cleared.push(row)
      lines.push({ console: row.consoleName, title: row.title, text: 'Favorite mark removed.' })
    }
    for (const note of result.removed) {
      removed++
      lines.push({ console: note.consoleName, title: note.title, text: 'Extra entry for this game removed. The game file is kept.' })
    }
  }
  return { version: built.version, edits, labels, cleared, removed, lines, damaged: built.damaged, error: false }
}

/** The new text of one gamelist with the chosen changes, or null if the result doesn't read back as intended. */
function transform(
  list: ListState,
  rowsById: Map<string, FavoriteRow>,
  unticked: Set<string>,
  tidy: boolean
): { next: string; cleared: string[]; removed: { title: string; consoleName: string }[] } | null {
  const spans: Span[] = []
  const masked = maskSpecial(list.text)
  const cleared: string[] = []
  const removed: { title: string; consoleName: string }[] = []
  // Paths that must hold one entry, and paths that must hold no favorite, once the change is read back.
  const oneEntry: string[] = []
  const noFavorite: string[] = []
  for (const [path, copies] of list.copies) {
    const id = list.idOf(path)
    const row = rowsById.get(id)
    if (!row) continue
    const clear = unticked.has(id)
    const anyFavorite = copies.some((c) => c.favorite)
    let keep = copies
    if (tidy && copies.length > 1) {
      const best = copies.reduce((a, b) => (b.details > a.details || (b.details === a.details && b.length > a.length) ? b : a))
      keep = [best]
      oneEntry.push(path)
      for (const copy of copies) {
        if (copy === best) continue
        spans.push(removeSpan(list.text, copy.entry))
        removed.push({ title: row.title, consoleName: row.consoleName })
      }
    }
    for (const copy of keep) {
      if (clear) {
        if (copy.favorite) spans.push(setChild(list.text, masked, copy.entry, 'false'))
      } else if (tidy && copies.length > 1 && anyFavorite && !copy.favorite) {
        spans.push(setChild(list.text, masked, copy.entry, 'true'))
      }
    }
    if (clear && anyFavorite) {
      cleared.push(id)
      noFavorite.push(path)
    }
  }
  if (spans.length === 0) return { next: list.text, cleared: [], removed: [] }
  const next = applySpans(list.text, spans)
  if (next === null) return null
  // Read back: the file must still be whole, the right number of entries must be left, and cleared games must be cleared.
  if (!wellFormed(next)) return null
  if (scanGameList(next).length !== scanGameList(list.text).length - removed.length) return null
  const after = readCopies(next)
  for (const path of oneEntry) if (after.get(path)?.length !== 1) return null
  for (const path of noFavorite) if (after.get(path)?.some((c) => c.favorite)) return null
  return { next, cleared, removed }
}

// ---- Gathering ----

async function gather(drive: Drive): Promise<Built> {
  const rows: FavoriteRow[] = []
  const damaged: DamagedList[] = []
  const lists: ListState[] = []
  const shas: string[] = []
  if (!checkDrive(drive).ok) return { version: emptyVersion(), rows, damaged, lists }
  const partitions = gamesPartitions(drive)
  for (const partition of partitions) {
    const root = partition.mountPath!
    for (const info of allConsoles()) {
      const folderAbs = join(root, info.folder)
      const names = await readdir(folderAbs).catch(() => null)
      if (names === null) continue
      const name = names.find((n) => n.toLowerCase() === 'gamelist.xml')
      if (name === undefined) continue
      const file = join(folderAbs, name)
      const original = await readBytes(file)
      if (original === null) {
        damaged.push({ console: info.folder, consoleName: info.name, reason: "The file couldn't be read, so it is left unchanged." })
        shas.push(`${partition.label}/${info.folder}:unreadable`)
        continue
      }
      shas.push(`${partition.label}/${info.folder}:${sha256(original)}`)
      const text = original.toString('utf8')
      if (!wellFormed(text)) {
        damaged.push({ console: info.folder, consoleName: info.name, reason: "The file doesn't read as a complete list, so it is left unchanged." })
        continue
      }
      const idOf = (path: string) => (partitions.length > 1 ? `${partition.label}/` : '') + `${info.folder}/${path}`
      const copies = readCopies(text)
      const list: ListState = { partition, folder: info.folder, name, original, text, copies, idOf }
      lists.push(list)
      for (const [path, group] of copies) {
        if (!group.some((c) => c.favorite)) continue
        rows.push({
          id: idOf(path),
          console: info.folder,
          consoleName: info.name,
          title: posix.basename(path).replace(/\.[^.]*$/, ''),
          path,
          copies: group.length,
          fileMissing: !(await isRegularFile(join(folderAbs, path)))
        })
      }
    }
  }
  rows.sort((a, b) => a.consoleName.localeCompare(b.consoleName) || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))
  const version = sha256(JSON.stringify([shas.sort(), rows.map((r) => [r.id, r.copies, r.fileMissing])])).slice(0, 32)
  return { version, rows, damaged, lists }
}

/** Each path in one gamelist, with every <game> entry that holds it. Entries with unsafe paths are left out. */
function readCopies(text: string): Map<string, Copy[]> {
  const masked = maskSpecial(text)
  const out = new Map<string, Copy[]>()
  for (const entry of scanGameList(text)) {
    if (!entry.path || !isSafeRelative(entry.path)) continue
    const favorite = childValue(masked, text, entry.openEnd, entry.end, 'favorite')
    const copy: Copy = {
      entry,
      favorite: favorite !== null && favorite.toLowerCase() === 'true',
      details: (masked.slice(entry.openEnd, entry.end).match(/<[A-Za-z][^<>]*(?<!\/)>/g) ?? []).length,
      length: entry.end - entry.start
    }
    out.set(entry.path, [...(out.get(entry.path) ?? []), copy])
  }
  return out
}

// ---- Text edits ----

interface Span {
  start: number
  end: number
  insert: string
}

/** Sets the favorite tag inside one entry. Adds the tag when it isn't there (only ever used with "true"). */
function setChild(text: string, masked: string, entry: GameListEntry, value: 'true' | 'false'): Span {
  const found = childSpan(masked, entry.openEnd, entry.end, 'favorite')
  if (found && found.innerStart !== null && found.innerEnd !== null) {
    return { start: found.innerStart, end: found.innerEnd, insert: value }
  }
  if (found) return { start: found.start, end: found.end, insert: `<favorite>${value}</favorite>` }
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return { start: entry.openEnd, end: entry.openEnd, insert: `${eol}\t\t<favorite>${value}</favorite>` }
}

/** Removes one <game> entry, and its whole line when the entry is alone on it. Other bytes stay as they are. */
function removeSpan(text: string, entry: GameListEntry): Span {
  let start = entry.start
  let end = entry.end
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const lineOnly = /^[ \t]*$/.test(text.slice(lineStart, start))
  if (lineOnly) start = lineStart
  if (lineOnly) {
    const trailing = /^[ \t]*(\r?\n)/.exec(text.slice(end, end + 200))
    if (trailing) end += trailing[0].length
  }
  return { start, end, insert: '' }
}

/** Applies spans of the original text. Null when two overlap. */
function applySpans(text: string, spans: Span[]): string | null {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.start < sorted[i - 1]!.end) return null
  }
  let out = ''
  let at = 0
  for (const span of sorted) {
    out += text.slice(at, span.start) + span.insert
    at = span.end
  }
  return out + text.slice(at)
}

// ---- Reading helpers ----

/** Same length as the text, with comments, CDATA, declarations and processing instructions blanked out. */
function maskSpecial(text: string): string {
  return text.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>/g, (m) => m.replace(/[^\n]/g, ' '))
}

/** The value of the first child element called `name` inside an entry, or null. */
function childValue(masked: string, text: string, from: number, to: number, name: string): string | null {
  const span = childSpan(masked, from, to, name)
  if (!span) return null
  if (span.innerStart === null || span.innerEnd === null) return ''
  return text
    .slice(span.innerStart, span.innerEnd)
    .replace(/^<!\[CDATA\[|\]\]>$/g, '')
    .trim()
}

function childSpan(
  masked: string,
  from: number,
  to: number,
  name: string
): { start: number; end: number; innerStart: number | null; innerEnd: number | null } | null {
  const slice = masked.slice(from, to)
  const re = new RegExp(`<${name}(\\s[^<>]*)?(?:(\\/>)|>([\\s\\S]*?)<\\/${name}\\s*>)`)
  const m = re.exec(slice)
  if (!m) return null
  const start = from + m.index
  if (m[2]) return { start, end: start + m[0].length, innerStart: null, innerEnd: null }
  const innerStart = start + m[0].indexOf('>') + 1
  return { start, end: start + m[0].length, innerStart, innerEnd: innerStart + m[3]!.length }
}

/** A gamelist that is one complete <gameList> element with every tag closed in order. */
function wellFormed(text: string): boolean {
  const masked = maskSpecial(text)
  const tag = /<(\/?)([A-Za-z_][\w.-]*)(?:\s[^<>]*)?(\/?)>/g
  const stack: string[] = []
  let first: string | null = null
  let count = 0
  for (const m of masked.matchAll(tag)) {
    count++
    const [, closing, name, selfClosing] = m
    if (first === null) first = name!
    if (closing) {
      if (stack.pop() !== name) return false
    } else if (!selfClosing) {
      stack.push(name!)
    }
  }
  if (count === 0 || first !== 'gameList' || stack.length !== 0) return false
  return masked.replace(tag, '').indexOf('<') === -1
}

async function readBytes(path: string): Promise<Buffer | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_GAMELIST_BYTES) return null
    return await readFile(path)
  } catch {
    return null
  }
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile()
  } catch {
    return false
  }
}

function isSafeRelative(path: string): boolean {
  if (path.length === 0 || path.length > 1000) return false
  if (/[\\:\u0000-\u001f]/.test(path) || path.startsWith('/')) return false
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function emptyVersion(): string {
  return sha256('none').slice(0, 32)
}

// ---- Memory of what was cleared (kept on the computer, in the card's vault folder) ----

interface MemoryGame {
  id: string
  title: string
  console: string
  consoleName: string
}

interface MemoryEvent {
  changeId: string
  when: string
  games: MemoryGame[]
}

/** One file per card, named from its name and size, since the card has no other id here. */
function memoryFile(drive: Drive, vault: string): string {
  const label = String(drive.name ?? '')
    .replace(/[^\p{L}\p{Nd} _-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
  return join(vault, MEMORY_FOLDER, `${label || 'Card'} ${drive.size ?? 0}.json`)
}

async function rememberCleared(drive: Drive, vault: string, changeId: string, cleared: FavoriteRow[]): Promise<void> {
  const file = memoryFile(drive, vault)
  const read = await readMemory(file)
  // A record that exists but cannot be read is never written over. A damaged one is kept under a new name first.
  if (read.state === 'unreadable') return
  if (read.state === 'damaged') {
    await rename(file, `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`).catch(() => undefined)
    if (await lstat(file).then(() => true, () => false)) return
  }
  const events = read.events
  events.push({
    changeId,
    when: new Date().toISOString(),
    games: cleared.slice(0, MEMORY_GAMES).map((row) => ({ id: row.id, title: row.title, console: row.console, consoleName: row.consoleName }))
  })
  const kept = events.slice(-MEMORY_EVENTS)
  await mkdir(join(vault, MEMORY_FOLDER), { recursive: true })
  const temp = `${file}.tmp`
  await writeFile(temp, JSON.stringify({ events: kept }, null, 2), 'utf8')
  await rename(temp, file)
}

/** What the record file is: missing, read and sound, damaged (not the record's shape), or unreadable (never written over). */
type MemoryState = 'missing' | 'ok' | 'damaged' | 'unreadable'

async function readMemory(file: string): Promise<{ state: MemoryState; events: MemoryEvent[] }> {
  let text: string
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return { state: 'unreadable', events: [] }
    text = await readFile(file, 'utf8')
  } catch (error) {
    return { state: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable', events: [] }
  }
  try {
    const value = JSON.parse(text) as { events?: unknown }
    if (!Array.isArray(value.events)) return { state: 'damaged', events: [] }
    const events = value.events.flatMap((event): MemoryEvent[] => {
      if (!event || typeof event !== 'object') return []
      const e = event as Record<string, unknown>
      if (typeof e.changeId !== 'string' || typeof e.when !== 'string' || !Array.isArray(e.games)) return []
      const games = e.games.flatMap((g): MemoryGame[] => {
        if (!g || typeof g !== 'object') return []
        const x = g as Record<string, unknown>
        if (typeof x.id !== 'string' || typeof x.title !== 'string' || typeof x.console !== 'string' || typeof x.consoleName !== 'string') return []
        return [{ id: x.id, title: x.title, console: x.console, consoleName: x.consoleName }]
      })
      return [{ changeId: e.changeId, when: e.when, games }]
    })
    return { state: 'ok', events }
  } catch {
    return { state: 'damaged', events: [] }
  }
}

/** Cleared favorites that are favorites again. Events whose change was undone don't count. */
async function checkCameBack(drive: Drive, vault: string, rows: FavoriteRow[]): Promise<CameBack[]> {
  const events = (await readMemory(memoryFile(drive, vault))).events
  if (events.length === 0) return []
  const undone = new Set((await listChanges(drive)).filter((c) => c.state === 'undone').map((c) => c.id))
  const favorites = new Set(rows.map((row) => row.id))
  const out: CameBack[] = []
  const seen = new Set<string>()
  for (const event of events) {
    if (undone.has(event.changeId)) continue
    const day = event.when.slice(0, 10)
    for (const game of event.games) {
      if (!favorites.has(game.id) || seen.has(game.id)) continue
      seen.add(game.id)
      out.push({ id: game.id, title: game.title, console: game.consoleName, clearedOn: day })
    }
  }
  return out
}
