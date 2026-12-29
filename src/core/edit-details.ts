/*
 * Edits the details people see for games in one console's gamelist.xml: the shown title, genre, players and year.
 *
 * Only the bytes of the tags being changed move. Everything else (comments, CDATA, spacing, line endings, the byte
 * order mark, duplicate entries, tags this module doesn't know) is kept as it was. gamelist-edit.ts only knows the
 * emulator, core, playcount and lastplayed tags, so the tags here are read and written by this module instead.
 *
 * A change is one text edit of the whole file through changes.ts (applyEdits), so History can undo it. The list is
 * checked before and after: a list that doesn't parse is reported and left alone, and a list that doesn't read back
 * as intended is never written.
 *
 * Only the card's games partition is changed. File names are never touched: only the tags inside gamelist.xml.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { applyEdits, type TextEdit } from './changes'
import { allConsoles, consoleInfo } from './consoles'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/** Bigger than any real gamelist. Larger files are left alone. */
export const MAX_LIST_BYTES = 20 * 1024 * 1024
/** A selection bigger than this is refused. A console never holds this many games in practice. */
export const MAX_SELECTED = 20_000
const MAX_TITLE = 300
const MAX_GENRE = 100
const ID = /^[0-9a-f]{16}$/
const VERSION = /^[0-9a-f]{64}$/
const FOLDER_PATTERN = /^[A-Za-z0-9_-]{1,40}$/
const CONTROL = /[\u0000-\u001f\u007f\ufffe\uffff\ud800-\udfff]/
const MIN_YEAR = 1950
const MAX_YEAR = 2100

export type DetailField = 'title' | 'genre' | 'players' | 'year' | 'rating' | 'favourite' | 'hidden'

/**
 * The tag each field lives in. Titles use <name>, years use <releasedate>, which holds a full date. Rating is stored
 * from 0 to 1 and shown as stars from 0 to 5. Favourite and hidden are "true" or "false" in the list.
 */
const TAG: Record<DetailField, string> = {
  title: 'name',
  genre: 'genre',
  players: 'players',
  year: 'releasedate',
  rating: 'rating',
  favourite: 'favorite',
  hidden: 'hidden'
}
const FIELDS: DetailField[] = ['title', 'genre', 'players', 'year', 'rating', 'favourite', 'hidden']
const FIELD_WORDS: Record<DetailField, string> = {
  title: 'title',
  genre: 'genre',
  players: 'players',
  year: 'year',
  rating: 'rating',
  favourite: 'favourite',
  hidden: 'hidden'
}
const MAX_STARS = 5

export interface ConsoleChoice {
  folder: string
  name: string
  games: number
  /** True when the list can't be read. Its games are not shown and can't be edited. */
  damaged: boolean
}

export interface GameRow {
  id: string
  title: string
  genre: string
  players: string
  year: string
  /** Stars from 0 to 5, with at most one decimal. Empty when the list has no rating. */
  rating: string
  favourite: string
  hidden: string
}

export interface GameListing {
  version: string
  damaged: boolean
  games: GameRow[]
}

/** What to do with a text detail. Each game keeps its value when the detail is left out of the request. */
export type TextChange = { mode: 'set'; value: string } | { mode: 'clear' }
/** What to do with a yes or no detail. */
export type FlagChange = 'set' | 'clear'

/** Choices from the window. A missing choice means "leave as it is" for every game. */
export interface DetailChanges {
  genre?: TextChange
  players?: TextChange
  year?: TextChange
  /** Stars from 0 to 5. "clear" removes the rating. */
  rating?: TextChange
  favourite?: FlagChange
  hidden?: FlagChange
  tidy?: boolean
}

export interface DetailRequest {
  folder: string
  ids: string[]
  changes: DetailChanges
  /** The list's version when the preview was made. Refused if the card has changed since. */
  version: string
}

export interface Pair {
  before: string
  after: string
}

export interface PreviewRow {
  id: string
  title: Pair
  genre: Pair
  players: Pair
  year: Pair
  rating: Pair
  favourite: Pair
  hidden: Pair
  changed: boolean
}

export interface Preview {
  version: string
  rows: PreviewRow[]
  /** Games that would change. */
  games: number
  /** Field changes across all games. */
  fields: number
  /** Plain sentences the person should know before applying. */
  notes: string[]
}

export interface ChangedGame {
  title: string
  folder: string
  fields: DetailField[]
}

export type DetailsOutcome =
  | { status: 'done'; changeId: string; games: number; fields: number; changed: ChangedGame[] }
  | { status: 'partly'; changeId: string; reason: string }
  | { status: 'nothing' }
  | { status: 'changed' }
  | { status: 'damaged' }
  | { status: 'failed'; reason: string }

export type RequestResult = { ok: true; value: DetailRequest } | { ok: false; reason: string }

// ---- Requests from the window ----

/** Checks every value from the window. Ids and choices only: nothing here accepts a path. */
export function parseRequest(raw: unknown): RequestResult {
  if (!isObject(raw)) return refuse('The request was not understood.')
  const { folder, ids, changes, version } = raw
  if (typeof folder !== 'string' || !FOLDER_PATTERN.test(folder) || !consoleInfo(folder)) {
    return refuse('Choose a console from the list.')
  }
  if (!Array.isArray(ids) || ids.length === 0) return refuse('Tick at least one game.')
  if (ids.length > MAX_SELECTED) return refuse(`Choose at most ${MAX_SELECTED.toLocaleString()} games at a time.`)
  const seen = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string' || !ID.test(id)) return refuse('One of the games is not recognised. Reload the list.')
    seen.add(id)
  }
  if (typeof version !== 'string' || !VERSION.test(version)) return refuse('The preview is out of date. Preview again.')
  const cleaned = parseChanges(changes)
  if (!cleaned.ok) return cleaned
  return { ok: true, value: { folder: folder.toLowerCase(), ids: [...seen], changes: cleaned.value, version } }
}

function parseChanges(raw: unknown): { ok: true; value: DetailChanges } | { ok: false; reason: string } {
  if (!isObject(raw)) return refuse('Choose at least one change.')
  const out: DetailChanges = {}
  const genre = parseText(raw.genre, 'genre')
  if (!genre.ok) return genre
  if (genre.value) out.genre = genre.value
  const players = parseText(raw.players, 'players')
  if (!players.ok) return players
  if (players.value) out.players = players.value
  const year = parseText(raw.year, 'year')
  if (!year.ok) return year
  if (year.value) out.year = year.value
  const rating = parseText(raw.rating, 'rating')
  if (!rating.ok) return rating
  if (rating.value) out.rating = rating.value
  const favourite = parseFlag(raw.favourite, 'favourite')
  if (!favourite.ok) return favourite
  if (favourite.value) out.favourite = favourite.value
  const hidden = parseFlag(raw.hidden, 'hidden')
  if (!hidden.ok) return hidden
  if (hidden.value) out.hidden = hidden.value
  if (raw.tidy !== undefined && typeof raw.tidy !== 'boolean') return refuse('Tidy titles must be yes or no.')
  if (raw.tidy === true) out.tidy = true
  if (!out.genre && !out.players && !out.year && !out.rating && !out.favourite && !out.hidden && !out.tidy) {
    return refuse('Choose at least one change.')
  }
  return { ok: true, value: out }
}

type Parsed<T> = { ok: true; value: T | undefined } | { ok: false; reason: string }

/** A text choice: absent means leave as it is, {mode:'clear'} empties it, {mode:'set', value} sets it. */
function parseText(raw: unknown, field: 'genre' | 'players' | 'year' | 'rating'): Parsed<TextChange> {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!isObject(raw)) return refuse(`Choose what to do with ${FIELD_WORDS[field]}.`)
  if (raw.mode === 'clear') return { ok: true, value: { mode: 'clear' } }
  if (raw.mode !== 'set') return refuse(`Choose what to do with ${FIELD_WORDS[field]}.`)
  const text = optionalText(raw.value)
  if (text === false || text === '') return refuse(`Type a ${FIELD_WORDS[field]}, or choose clear.`)
  if (field === 'genre') return { ok: true, value: { mode: 'set', value: text } }
  if (field === 'players') {
    if (!/^\d{1,2}$/.test(text) || Number(text) < 1) return refuse('Players must be a whole number from 1 to 99.')
    return { ok: true, value: { mode: 'set', value: String(Number(text)) } }
  }
  if (field === 'year') {
    if (!/^\d{4}$/.test(text)) return refuse(`Year must be four digits, from ${MIN_YEAR} to ${MAX_YEAR}.`)
    const n = Number(text)
    if (n < MIN_YEAR || n > MAX_YEAR) return refuse(`Year must be four digits, from ${MIN_YEAR} to ${MAX_YEAR}.`)
    return { ok: true, value: { mode: 'set', value: String(n) } }
  }
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(text) || Number(text) > MAX_STARS) {
    return refuse(`Rating must be from 0 to ${MAX_STARS} stars, such as 3.5. Values outside that are not saved.`)
  }
  return { ok: true, value: { mode: 'set', value: String(Number(text)) } }
}

/** A yes or no choice: absent means leave as it is. */
function parseFlag(raw: unknown, field: 'favourite' | 'hidden'): Parsed<FlagChange> {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (raw === 'set' || raw === 'clear') return { ok: true, value: raw }
  return refuse(`Choose yes, no or leave ${FIELD_WORDS[field]} as it is.`)
}

/** Trimmed text, '' when left empty, or false when it is not acceptable plain text. */
function optionalText(value: unknown): string | false {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text.length > MAX_GENRE || CONTROL.test(text)) return false
  return text
}

// ---- Titles ----

const REGION_TAG = /\s*\((?:USA|US|Europe|EU|Japan|JP|World|Asia|Korea|China|Taiwan|Brazil|Australia|Canada|Germany|France|Spain|Italy|Sweden|Netherlands|UK|En|Fr|De|Es|It|Ja|Ko|Zh|Pt|Ru)(?:[,\s][^()]*)?\)\s*$/i
/** "007 - " is kept: it is part of the James Bond titles. */
const LEADING_NUMBER = /^(?!007\b)\d{1,3}\s*[-.)]\s+/

/**
 * A tidier version of a shown title: a leading number with a separator ("001 - ", "12. ") and trailing region tags
 * ("(USA)", "(Europe, Japan)") are removed. A number without a separator ("3 Ninjas") is kept. If nothing usable
 * would be left, the title is returned as it was.
 */
export function tidyTitle(shown: string): string {
  let text = shown.trim()
  text = text.replace(LEADING_NUMBER, '')
  for (let i = 0; i < 10; i++) {
    const next = text.replace(REGION_TAG, '')
    if (next === text) break
    text = next
  }
  text = text.trim()
  return text.length > 0 && text.length <= MAX_TITLE ? text : shown
}

/** The title people see: the <name> tag when there is one, else the file name without its ending. */
function shownTitle(entry: Entry): string {
  const name = firstChild(entry, 'name')
  if (name && name.value) return name.value
  return posix.basename(entry.path).replace(/\.[^.]*$/, '')
}

// ---- Reading the list ----

export interface Child {
  name: string
  start: number
  end: number
  /** Where the text inside sits, for replacing it. Null for a self-closing tag. */
  innerStart: number | null
  innerEnd: number | null
  value: string
}

export interface Entry {
  path: string
  /** Which entry with this path this is, counting from 0. */
  occurrence: number
  children: Child[]
  /** Where the closing </game> starts. */
  closeStart: number
}

interface ParsedList {
  entries: Entry[]
}

/**
 * Reads every game entry in a gamelist.xml text, once. Comments, CDATA and declarations are masked first (one pass
 * over the file), so a "<game>" written inside them is never taken for an entry. Returns null when the structure
 * doesn't hold together. Reads only.
 */
export function readList(text: string): ParsedList | null {
  const mask = specialMask(text)
  const entries: Entry[] = []
  const counts = new Map<string, number>()
  let pos = 0
  for (;;) {
    const lt = find(text, mask, '<game', pos, /[\s/>]/)
    if (lt < 0) break
    const openEnd = text.indexOf('>', lt)
    if (openEnd < 0) return null
    if (text[openEnd - 1] === '/') {
      pos = openEnd + 1
      continue
    }
    const closeStart = find(text, mask, '</game', openEnd + 1, /[\s>]/)
    if (closeStart < 0) return null
    const nested = find(text, mask, '<game', openEnd + 1, /[\s/>]/)
    if (nested >= 0 && nested < closeStart) return null
    const closeEnd = text.indexOf('>', closeStart)
    if (closeEnd < 0) return null
    const children = readChildren(text, mask, openEnd + 1, closeStart)
    if (children === null) return null
    const path = normalisePath(children.find((c) => c.name === 'path')?.value ?? '')
    if (path) {
      const occurrence = counts.get(path) ?? 0
      counts.set(path, occurrence + 1)
      entries.push({ path, occurrence, children, closeStart })
    }
    pos = closeEnd + 1
  }
  return { entries }
}

function readChildren(text: string, mask: Uint8Array, from: number, to: number): Child[] | null {
  const out: Child[] = []
  let p = from
  for (;;) {
    const lt = find(text, mask, '<', p)
    if (lt < 0 || lt >= to) return out
    const name = /^<([A-Za-z_][\w.:-]*)/.exec(text.slice(lt, lt + 200))
    if (!name) return null
    const tagName = name[1]!
    const gt = text.indexOf('>', lt)
    if (gt < 0 || gt >= to) return null
    if (text[gt - 1] === '/') {
      out.push({ name: tagName, start: lt, end: gt + 1, innerStart: null, innerEnd: null, value: '' })
      p = gt + 1
      continue
    }
    const close = find(text, mask, `</${tagName}`, gt + 1, /[\s>]/)
    if (close < 0 || close >= to) return null
    const closeEnd = text.indexOf('>', close)
    if (closeEnd < 0 || closeEnd >= to) return null
    out.push({
      name: tagName,
      start: lt,
      end: closeEnd + 1,
      innerStart: gt + 1,
      innerEnd: close,
      value: decodeValue(text.slice(gt + 1, close))
    })
    p = closeEnd + 1
  }
}

/** One byte per character of the text: 1 inside a comment, CDATA section, declaration or processing instruction. */
function specialMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length)
  let i = 0
  for (;;) {
    const lt = text.indexOf('<', i)
    if (lt < 0) break
    let end = -1
    if (text.startsWith('<!--', lt)) end = closeOf(text, lt + 4, '-->', 3)
    else if (text.startsWith('<![CDATA[', lt)) end = closeOf(text, lt + 9, ']]>', 3)
    else if (text.startsWith('<?', lt)) end = closeOf(text, lt + 2, '?>', 2)
    else if (text.startsWith('<!', lt)) end = closeOf(text, lt + 2, '>', 1)
    if (end < 0) {
      i = lt + 1
      continue
    }
    mask.fill(1, lt, end)
    i = end
  }
  return mask
}

function closeOf(text: string, from: number, marker: string, length: number): number {
  const at = text.indexOf(marker, from)
  return at < 0 ? text.length : at + length
}

/** The first position of `needle` at or after `from` that isn't masked, and that `boundary` allows after it. */
function find(text: string, mask: Uint8Array, needle: string, from: number, boundary?: RegExp): number {
  let at = from
  for (;;) {
    const hit = text.indexOf(needle, at)
    if (hit < 0) return -1
    if (mask[hit] === 0 && (!boundary || boundary.test(text.charAt(hit + needle.length)))) return hit
    at = hit + 1
  }
}

function firstChild(entry: Entry, name: string): Child | undefined {
  return entry.children.find((c) => c.name === name)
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
    .replace(/&#x([0-9a-fA-F]+);/g, (whole, h: string) => characterOf(parseInt(h, 16)) ?? whole)
    .replace(/&#(\d+);/g, (whole, d: string) => characterOf(parseInt(d, 10)) ?? whole)
    .replace(/&amp;/g, '&')
    .trim()
}

/** The character for a code, or null when there is no such character, so one bad code can't stop a list from loading. */
function characterOf(code: number): string | null {
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null
}

export function escapeValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function normalisePath(value: string): string {
  let p = value.trim().replace(/\\/g, '/')
  while (p.startsWith('./')) p = p.slice(2)
  return p
}

/** A stable id for an entry: its path and which copy it is. Changes only if the list changes. */
function idOf(folder: string, entry: Entry): string {
  return createHash('sha256').update(`${folder}\u0000${entry.path}\u0000${entry.occurrence}`).digest('hex').slice(0, 16)
}

// ---- Current values ----

/** The value a person sees for a field. Yes or no for flags, stars for rating, the year alone for a date. */
/** The decoded text of one tag in an entry, with no field rules applied. Empty when the tag is absent. */
function rawValueOf(entry: Entry, tag: string): string {
  return decodeValue(firstChild(entry, tag)?.value ?? '')
}

function valueOf(entry: Entry, field: DetailField): string {
  if (field === 'title') return shownTitle(entry)
  const raw = firstChild(entry, TAG[field])?.value ?? ''
  if (field === 'year') return yearOf(raw) ?? ''
  if (field === 'rating') return starsOf(raw)
  if (field === 'favourite' || field === 'hidden') return yesOrNo(raw)
  return raw
}

/** Stars from a rating stored from 0 to 1: 0.7 shows as 3.5. Empty when the list has no number there. */
function starsOf(raw: string): string {
  const text = raw.trim()
  if (!/^\d+(\.\d+)?$/.test(text)) return ''
  return String(Math.round(Number(text) * MAX_STARS * 10) / 10)
}

/** The rating to store for stars, from 0 to 1 with two decimals. Empty clears it. */
function ratingFileValue(stars: string): string {
  return stars === '' ? '' : String(Math.round((Number(stars) / MAX_STARS) * 100) / 100)
}

function yesOrNo(raw: string): string {
  const text = raw.trim().toLowerCase()
  return text === 'true' || text === '1' ? 'yes' : 'no'
}

/** The text to write in the list for a shown value. Years keep their month and day, when the list had them. */
function fileValueFor(field: DetailField, shown: string, current: string): string {
  if (field === 'year') return shown === '' ? '' : dateWithYear(current, shown)
  if (field === 'rating') return ratingFileValue(shown)
  if (field === 'favourite' || field === 'hidden') return shown === 'yes' ? 'true' : 'false'
  return shown
}

/** The year of a list date such as 19950312T000000, or a bare year. Null when the text isn't one of those. */
function yearOf(value: string): string | null {
  const m = /^(\d{4})(\d{4}T\d{6})?$/.exec(value.trim())
  return m ? m[1]! : null
}

/** A list date with the new year: the month, day and time are kept when the list had them, else 1 January. */
function dateWithYear(current: string, year: string): string {
  const m = /^\d{4}(\d{4}T\d{6})$/.exec(current.trim())
  return m ? `${year}${m[1]}` : `${year}0101T000000`
}

// ---- Locating a console's list ----

export interface Located {
  dir: string
  listName: string
  listPath: string
  label: string | null
}

/** The one games partition's console folder and its gamelist.xml, by name. Null when there isn't exactly one. */
export async function locate(drive: Drive, folder: string): Promise<Located | null> {
  if (!checkDrive(drive).ok) return null
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return null
  const partition = partitions[0]!
  const root = partition.mountPath!
  const dirName = await childDirectory(root, folder)
  if (dirName === null) return null
  const dirAbs = join(root, dirName)
  const names = await readdir(dirAbs, { withFileTypes: true }).catch(() => null)
  const list = names?.find((n) => n.isFile() && n.name.toLowerCase() === 'gamelist.xml')
  if (!list) return null
  return { dir: dirName, listName: list.name, listPath: join(dirAbs, list.name), label: partition.label }
}

/** The folder on the card whose name matches a console folder, ignoring case. Symbolic links are never followed. */
async function childDirectory(root: string, folder: string): Promise<string | null> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => null)
  if (!entries) return null
  const hit = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === folder)
  return hit ? hit.name : null
}

/**
 * The console folder on the games partition, with or without a gamelist.xml inside it. `list` is null when the folder
 * exists but has no list yet. Null when the folder itself isn't there. Reads only.
 */
export async function locateConsoleFolder(drive: Drive, folder: string): Promise<{ dir: string; label: string | null; list: Located | null } | null> {
  if (!checkDrive(drive).ok) return null
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return null
  const partition = partitions[0]!
  const dirName = await childDirectory(partition.mountPath!, folder)
  if (dirName === null) return null
  return { dir: dirName, label: partition.label, list: await locate(drive, folder) }
}

export async function readListBytes(path: string): Promise<Buffer | null> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_LIST_BYTES) return null
    return await readFile(path)
  } catch {
    return null
  }
}

/** The text as UTF-8, or null when the bytes aren't valid UTF-8 (so they could not be written back unchanged). */
export function strictText(bytes: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

// ---- Public: lists ----

/** Consoles on the card that have a gamelist.xml, with how many games each holds. Only reads. */
export async function listConsoles(drive: Drive): Promise<{ consoles: ConsoleChoice[]; note: string | null }> {
  if (!checkDrive(drive).ok) return { consoles: [], note: 'This drive is not a card this app may change.' }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return { consoles: [], note: 'Put the games card in the computer. This tool needs exactly one games partition.' }
  const consoles: ConsoleChoice[] = []
  for (const info of allConsoles()) {
    const located = await locate(drive, info.folder)
    if (!located) continue
    const bytes = await readListBytes(located.listPath)
    if (bytes === null) {
      consoles.push({ folder: info.folder, name: info.name, games: 0, damaged: true })
      continue
    }
    const text = strictText(bytes)
    const parsed = text === null ? null : readList(text)
    consoles.push({ folder: info.folder, name: info.name, games: parsed?.entries.length ?? 0, damaged: parsed === null })
  }
  return { consoles, note: null }
}

/** The games in one console's list, as the window shows them. Ids, titles and current values only. */
export async function listGames(drive: Drive, rawFolder: unknown): Promise<GameListing | { refused: string }> {
  const folder = typeof rawFolder === 'string' ? rawFolder.toLowerCase() : ''
  if (!FOLDER_PATTERN.test(folder) || !consoleInfo(folder)) return { refused: 'Choose a console from the list.' }
  const located = await locate(drive, folder)
  if (!located) return { refused: 'That console is not on the card.' }
  const bytes = await readListBytes(located.listPath)
  if (bytes === null) return { refused: 'The list could not be read.' }
  const version = sha256Hex(bytes)
  const text = strictText(bytes)
  const parsed = text === null ? null : readList(text)
  if (!parsed) return { version, damaged: true, games: [] }
  return {
    version,
    damaged: false,
    games: parsed.entries.map((entry) => ({
      id: idOf(folder, entry),
      title: valueOf(entry, 'title'),
      genre: valueOf(entry, 'genre'),
      players: valueOf(entry, 'players'),
      year: valueOf(entry, 'year'),
      rating: valueOf(entry, 'rating'),
      favourite: valueOf(entry, 'favourite'),
      hidden: valueOf(entry, 'hidden')
    }))
  }
}

// ---- Read only: the details of every game in one console, for tag rules ----

export interface ConsoleDetail {
  genre: string
  players: string
  year: string
  /** The fields below are read for the Games filters only. Raw text as the list has it, decoded; empty when absent. */
  developer?: string
  publisher?: string
  description?: string
  rating?: string
  favourite?: string
  hidden?: string
  playCount?: string
  lastPlayed?: string
  image?: string
  /** The list's own release date text, before any year rules. An odd value reads as unknown, not missing. */
  releaseDate?: string
}

/**
 * "ok": the list was read; `entries` maps each game's path inside the console folder to its details.
 * "none": there is no gamelist.xml for this console, so its games have no details at all.
 * "unreadable": the list is there but could not be read or understood. Its games are not known to lack anything.
 */
export type ConsoleDetails =
  | { status: 'ok'; entries: Map<string, ConsoleDetail> }
  | { status: 'none' }
  | { status: 'unreadable' }

export function knownConsoleFolders(): string[] {
  return allConsoles().map((info) => info.folder)
}

/** Reads one console's gamelist.xml. Reads only. Never writes, and never follows a link. */
export async function readConsoleDetails(drive: Drive, folder: string): Promise<ConsoleDetails> {
  if (!checkDrive(drive).ok || gamesPartitions(drive).length !== 1) return { status: 'unreadable' }
  if (!FOLDER_PATTERN.test(folder) || !consoleInfo(folder)) return { status: 'none' }
  const located = await locate(drive, folder)
  if (!located) return { status: 'none' }
  const bytes = await readListBytes(located.listPath)
  if (bytes === null) return { status: 'unreadable' }
  const text = strictText(bytes)
  const parsed = text === null ? null : readList(text)
  if (!parsed) return { status: 'unreadable' }
  const entries = new Map<string, ConsoleDetail>()
  for (const entry of parsed.entries) {
    const rel = entry.path.replace(/^\.\//, '')
    if (entries.has(rel)) continue
    const detail: ConsoleDetail = {
      genre: valueOf(entry, 'genre').trim(),
      players: valueOf(entry, 'players').trim(),
      year: valueOf(entry, 'year').trim(),
      developer: rawValueOf(entry, 'developer'),
      publisher: rawValueOf(entry, 'publisher'),
      description: rawValueOf(entry, 'desc'),
      rating: rawValueOf(entry, 'rating'),
      favourite: rawValueOf(entry, 'favorite'),
      hidden: rawValueOf(entry, 'hidden'),
      playCount: rawValueOf(entry, 'playcount'),
      lastPlayed: rawValueOf(entry, 'lastplayed'),
      image: rawValueOf(entry, 'image'),
      releaseDate: rawValueOf(entry, 'releasedate')
    }
    entries.set(rel, detail)
    // The list writes "&" in a file name as "&amp;". Also key the decoded name, so the game is found by its real name.
    const decoded = decodeValue(rel)
    if (decoded !== rel && !entries.has(decoded)) entries.set(decoded, detail)
  }
  return { status: 'ok', entries }
}

// ---- Public: preview and apply ----

/** Works out, for each game ticked, what would change. Only reads. Refused when the list has changed since `version`. */
export async function previewDetails(drive: Drive, raw: unknown): Promise<Preview | DetailsOutcome | { refused: string }> {
  const request = parseRequest(raw)
  if (!request.ok) return { refused: request.reason }
  const planned = await plan(drive, request.value)
  if (planned.status !== 'ok') return planned.outcome
  return planned.preview
}

/**
 * Applies the change previewed. `version` must match the list as it is now; the ticked games and choices must be the
 * ones previewed. Undo is one step in History. Nothing is written when any check fails.
 */
export async function applyDetails(drive: Drive, raw: unknown): Promise<DetailsOutcome> {
  const request = parseRequest(raw)
  if (!request.ok) return { status: 'failed', reason: request.reason }
  const planned = await plan(drive, request.value)
  if (planned.status !== 'ok') return planned.outcome
  const { preview, located, original, next, changed } = planned
  if (next === null) return { status: 'nothing' }
  const label = located.label
  const edits: TextEdit[] = [
    { path: `${located.dir}/${located.listName}`, next: Buffer.from(next, 'utf8'), expectSha: sha256Hex(original) }
  ]
  const result = await applyEdits(drive, { label, title: changeTitle(request.value, preview), edits })
  if (result.status === 'done') {
    return { status: 'done', changeId: result.changeId, games: preview.games, fields: preview.fields, changed }
  }
  if (result.status === 'interrupted') {
    return {
      status: 'partly',
      changeId: result.changeId,
      reason: 'The change stopped part way and could not be put back yet. Use History to finish undoing it.'
    }
  }
  if (result.reason === 'changed-since-preview') return { status: 'changed' }
  if (result.reason === 'card-removed') return { status: 'failed', reason: 'The card was taken out. Nothing was changed.' }
  return { status: 'failed', reason: 'The card could not be changed. Nothing was written.' }
}

/** The shown text after a text choice: set puts the new text in, clear empties it. */
function textAfter(change: TextChange): string {
  return change.mode === 'clear' ? '' : change.value
}

function changeTitle(request: DetailRequest, preview: Preview): string {
  const fields = FIELDS.filter((f) => fieldRequested(request.changes, f)).map((f) => FIELD_WORDS[f]).join(', ')
  const games = `${preview.games} ${preview.games === 1 ? 'game' : 'games'}`
  return `Edit ${fields} of ${games} in ${request.folder}`.slice(0, MAX_TITLE)
}

function fieldRequested(changes: DetailChanges, field: DetailField): boolean {
  if (field === 'title') return changes.tidy === true
  return changes[field] !== undefined
}

type Planned =
  | { status: 'ok'; preview: Preview; located: Located; original: Buffer; next: string | null; changed: ChangedGame[] }
  | { status: 'stop'; outcome: DetailsOutcome }

/** Everything preview and apply both need. Nothing is written here. */
async function plan(drive: Drive, request: DetailRequest): Promise<Planned> {
  const stop = (outcome: DetailsOutcome): Planned => ({ status: 'stop', outcome })
  if (!checkDrive(drive).ok) return stop({ status: 'failed', reason: 'This drive is not a card this app may change.' })
  const located = await locate(drive, request.folder)
  if (!located) return stop({ status: 'failed', reason: 'That console is not on the card.' })
  const original = await readListBytes(located.listPath)
  if (original === null) return stop({ status: 'failed', reason: 'The list could not be read.' })
  const version = sha256Hex(original)
  if (version !== request.version) return stop({ status: 'changed' })
  const text = strictText(original)
  const parsed = text === null ? null : readList(text)
  if (text === null || parsed === null) return stop({ status: 'damaged' })

  const byId = new Map(parsed.entries.map((entry) => [idOf(request.folder, entry), entry] as const))
  const selected: Entry[] = []
  for (const id of request.ids) {
    const entry = byId.get(id)
    if (!entry) return stop({ status: 'changed' })
    selected.push(entry)
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const edits: { start: number; end: number; insert: string }[] = []
  const rows: PreviewRow[] = []
  const changed: ChangedGame[] = []
  const notes = new Set<string>()
  let fieldCount = 0
  const expected = new Map<Entry, Record<DetailField, string>>()

  for (const entry of selected) {
    const before = Object.fromEntries(FIELDS.map((f) => [f, valueOf(entry, f)])) as Record<DetailField, string>
    const after: Record<DetailField, string> = { ...before }
    const c = request.changes
    if (c.genre) after.genre = textAfter(c.genre)
    if (c.players) after.players = textAfter(c.players)
    if (c.year) after.year = textAfter(c.year)
    if (c.rating) after.rating = textAfter(c.rating)
    if (c.favourite) after.favourite = c.favourite === 'set' ? 'yes' : 'no'
    if (c.hidden) after.hidden = c.hidden === 'set' ? 'yes' : 'no'
    if (c.tidy) after.title = tidyTitle(before.title)

    const fields = FIELDS.filter((f) => after[f] !== before[f])
    const pairs = Object.fromEntries(FIELDS.map((f) => [f, { before: before[f], after: after[f] }])) as Record<DetailField, Pair>
    rows.push({ id: idOf(request.folder, entry), ...pairs, changed: fields.length > 0 })
    expected.set(entry, after)
    if (fields.length === 0) continue
    fieldCount += fields.length
    changed.push({ title: after.title, folder: request.folder, fields })

    const pathChild = firstChild(entry, 'path')
    const indent = pathChild ? lineIndent(text, pathChild.start) : '\t\t'
    const inserts: string[] = []
    for (const field of fields) {
      const tag = TAG[field]
      const current = firstChild(entry, tag)?.value ?? ''
      if (field === 'year' && after.year !== '' && !/T\d{6}$/.test(current)) {
        notes.add('A year is stored as 1 January, because the list keeps a full date.')
      }
      const value = field === 'title' ? after.title : fileValueFor(field, after[field], current)
      const escaped = escapeValue(value)
      const existing = entry.children.filter((child) => child.name === tag)
      if (existing.length === 0) {
        inserts.push(`${eol}${indent}<${tag}>${escaped}</${tag}>`)
        continue
      }
      for (const child of existing) {
        if (child.innerStart !== null && child.innerEnd !== null) {
          edits.push({ start: child.innerStart, end: child.innerEnd, insert: escaped })
        } else {
          edits.push({ start: child.start, end: child.end, insert: `<${tag}>${escaped}</${tag}>` })
        }
      }
    }
    if (inserts.length > 0) {
      const at = pathChild ? pathChild.end : entry.children.length ? entry.children[entry.children.length - 1]!.end : 0
      edits.push({ start: at, end: at, insert: inserts.join('') })
    }
  }

  if (request.changes.tidy) notes.add('Only the shown title changes. File names are never changed.')
  notes.add('A running handheld writes its own lists. Use this on a card in the computer, not in a handheld that is on.')

  const preview: Preview = {
    version,
    rows,
    games: changed.length,
    fields: fieldCount,
    notes: [...notes]
  }
  if (changed.length === 0) return { status: 'ok', preview, located, original, next: null, changed }

  const next = applyTo(text, edits)
  if (next === null) return stop({ status: 'failed', reason: 'The list could not be changed safely. Nothing was written.' })
  if (!readsBackAsIntended(next, parsed.entries, expected)) {
    return stop({ status: 'failed', reason: 'The list would not read back as intended, so nothing was written.' })
  }
  return { status: 'ok', preview, located, original, next, changed }
}

/** Applies span edits to the text, from the end back, so earlier positions stay valid. Null when two spans overlap. */
function applyTo(text: string, edits: { start: number; end: number; insert: string }[]): string | null {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.end > sorted[i - 1]!.start) return null
  }
  let out = text
  for (const e of sorted) out = out.slice(0, e.start) + e.insert + out.slice(e.end)
  return out
}

/** Reads the new text back: same games in the same order, and every field holds what was asked for. */
function readsBackAsIntended(next: string, before: Entry[], expected: Map<Entry, Record<DetailField, string>>): boolean {
  const after = readList(next)
  if (!after || after.entries.length !== before.length) return false
  for (let i = 0; i < before.length; i++) {
    const was = before[i]!
    const now = after.entries[i]!
    if (now.path !== was.path) return false
    const want = expected.get(was) ?? (Object.fromEntries(FIELDS.map((f) => [f, valueOf(was, f)])) as Record<DetailField, string>)
    for (const field of FIELDS) {
      if (valueOf(now, field) !== want[field]) return false
    }
  }
  return true
}

function lineIndent(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const between = text.slice(lineStart, at)
  return /^[ \t]*$/.test(between) ? between : '\t\t'
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function refuse(reason: string): { ok: false; reason: string } {
  return { ok: false, reason }
}
