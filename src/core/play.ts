import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, open, readFile, rename, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import badgeFile from '../../data/badges.json'
import { consoleName } from './consoles'
import type { Badge, GameStats, GamesRoot, HandheldOutcome, PlayReport, PlaySession } from './handheld-types'
import { readLibrary } from './library'
import { stripExtension } from './listing'
import { checkDrive } from './safety'
import { clockAsk, computerZone, knownZones } from './clock-match'
import { readHandheldReport, type HandheldReport } from './handheld'
import { gamesPartitions, otherGamesRoots } from './scan'
import type { Drive, Game } from './types'

/*
 * Play times, leaderboard boards, badges and "What next?" picks.
 * Reads the handheld's records on the card. Only writeBadges and writeSuggestions write, and only to one text file each
 * in rk3326-studio/ on the first games partition. Nothing leaves the computer.
 * The handheld's clock is often wrong, so badges that depend on order use the order of the records, not dates.
 */

export const PLAYS_FOLDER = 'rk3326-studio'
const MAX_NOT_RECORDED_SHOWN = 200

/**
 * The handheld's own report of its clock agrees with this computer: the app is on the card, its clock is set from
 * this computer, and the clock check (clock-match.ts) does not ask for a change. Days are shown only when this and
 * the play records both agree.
 */
export function handheldClockAgrees(report: HandheldReport | null, now: number): boolean {
  if (report === null || !report.helperOnCard || !report.setClock) return false
  return !clockAsk({
    now,
    computer: computerZone(),
    known: knownZones(),
    setClock: report.setClock,
    cardZone: report.timeZone,
    helperOnCard: report.helperOnCard
  }).ask
}
const PLAYS_FILE = 'plays.jsonl'
const TOTALS_FILE = 'plays-totals.jsonl'
const GAMES_FILE = 'games.jsonl'
const BADGES_FILE = 'badges.txt'
const SUGGESTIONS_FILE = 'what-next.txt'
const BADGES_MARKER = '[rk3326_studio] badges'
const SUGGESTIONS_MARKER = '[rk3326_studio] what next'
const MAX_PLAYS_BYTES = 16 * 1024 * 1024
const MAX_TEXT_FILE_BYTES = 64 * 1024
const MAX_LINE_CHARS = 2000
const MAX_UNITS = 200_000
const MIN_SESSION_SECONDS = 20
const MAX_SESSION_SECONDS = 24 * 60 * 60
const EARLIEST_TIME = 946_684_800 // 2000-01-01, anything earlier is a wrong clock
const FUTURE_SLACK_SECONDS = 24 * 60 * 60
const DAY_SECONDS = 24 * 60 * 60
const WAITING_MIN_SECONDS = 60 * 60
const WAITING_DAYS = 30
const BOARD_ROWS = 5
const LINE_WIDTH = 40
const MAX_LINES = 200
const MAX_GAME_CHARS = 300
const PORTS_FOLDER = 'ports'
const MAX_SUGGESTIONS = 50

/** Regions recognised in file names such as "Title (USA, Europe).sfc". Anything else is ignored. */
export const KNOWN_REGIONS: readonly string[] = [
  'USA', 'Europe', 'Japan', 'World', 'Korea', 'Brazil', 'Australia', 'Asia', 'China', 'Taiwan',
  'Germany', 'France', 'Spain', 'Italy', 'Sweden', 'Canada', 'UK', 'Netherlands', 'Russia', 'Hong Kong'
]

/* ---- Types ---- */

export interface PlayTotal {
  game: string
  seconds: number
  sessions: number
  longest: number
  first: number | null
  last: number | null
  root?: GamesRoot
}

/** A line of games.jsonl: a quick exit (the game dropped back to the menu) or a clean start. */
export interface GameOutcome {
  game: string
  kind: 'quick' | 'ok'
  t: number | null
  seconds: number
  root?: GamesRoot
}

export interface PlayRead {
  /** True when a plays file exists on the card. */
  recording: boolean
  /** True when a file that should be there could not be read, so the picture may be incomplete. */
  unreadable: boolean
  /** Sessions whose time was clearly wrong (the handheld's clock). Their days are not shown. */
  wrongClock: number
  sessions: PlaySession[]
  totals: PlayTotal[]
  outcomes: GameOutcome[]
  notes: string[]
}

export type StartState = { state: 'not-starting' | 'recovered'; at: number | null }

/** One badge as written in data/badges.json. Measures are fixed in code; the rest is data. */
export interface BadgeDef {
  id: string
  title: string
  how: string
  scope: 'game' | 'card'
  measure: MeasureName
  goal: number
  from?: number
  to?: number
  console?: string
  match?: string
}

export type MeasureName =
  | 'seconds'
  | 'sessions'
  | 'different-days'
  | 'hour-of-day'
  | 'weekend'
  | 'returned-after-others'
  | 'number-of-games'
  | 'number-of-consoles'
  | 'one-console-games'
  | 'one-series'
  | 'regions'
  | 'recovered-games'

export interface SuggestOptions {
  count: number
  /** Same seed, same picks. */
  seed: string
  /** Game ids suggested recently. The caller keeps them. */
  recent?: string[]
}

export interface Suggestion {
  id: string
  title: string
  console: string
}

/* ---- Small helpers ---- */

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function systemZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

const zoneCache = new Map<string, Intl.DateTimeFormat>()

/** Returns the zone when this computer knows it, else UTC. */
export function resolveZone(zone: string, notes?: string[]): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    notes?.push(`The time zone "${zone}" isn't known here, so UTC is used.`)
    return 'UTC'
  }
}

function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = zoneCache.get(zone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23'
    })
    zoneCache.set(zone, f)
  }
  return f
}

interface LocalTime {
  /** Days since 1970 of the local calendar date. Consecutive dates differ by 1, whatever the clock changes. */
  day: number
  /** Monday is 0, Sunday is 6. */
  weekday: number
  hour: number
}

/** The local calendar date, weekday and hour for a Unix time in a zone. Daylight saving changes are handled by the zone. */
export function localTime(unix: number, zone: string): LocalTime {
  let y = 1970, m = 1, d = 1, h = 0
  for (const part of formatterFor(zone).formatToParts(new Date(unix * 1000))) {
    if (part.type === 'year') y = Number(part.value)
    else if (part.type === 'month') m = Number(part.value)
    else if (part.type === 'day') d = Number(part.value)
    else if (part.type === 'hour') h = Number(part.value) % 24
  }
  const ms = Date.UTC(y, m - 1, d)
  return { day: Math.round(ms / 86400000), weekday: (new Date(ms).getUTCDay() + 6) % 7, hour: h }
}

function dateText(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_SESSION_SECONDS && value <= MAX_SESSION_SECONDS
}

/** A Unix time. null when the clock was clearly wrong; undefined when the value is not a time at all. */
function clockOf(value: unknown, now: number): number | null | undefined {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  if (value < EARLIEST_TIME || value > now + FUTURE_SLACK_SECONDS) return null
  return value
}

/** A game id from the card, relative and safe. Null when it is not one. */
function gameIdOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_GAME_CHARS) return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  const parts = value.replace(/\\/g, '/').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.includes(':'))) return null
  return parts.join('/')
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** "3 h 20 min", "12 min", "45 s". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s} s`
  const minutes = Math.floor(s / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function lstatOrNull(path: string): Promise<Stats | null> {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
}

/* ---- Parsing (untrusted text from the card) ---- */

export function parsePlaysText(
  text: string,
  kind: 'sessions' | 'totals',
  now: number
): { sessions: PlaySession[]; totals: PlayTotal[]; skipped: number; truncated: boolean } {
  const sessions: PlaySession[] = []
  const totals: PlayTotal[] = []
  let skipped = 0
  let truncated = false
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (const raw of body.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.trim() === '') continue
    if (sessions.length + totals.length >= MAX_UNITS) {
      truncated = true
      break
    }
    if (line.length > MAX_LINE_CHARS) {
      skipped++
      continue
    }
    let obj: unknown
    try {
      obj = JSON.parse(line)
    } catch {
      skipped++
      continue
    }
    if (!isRecord(obj) || obj.v !== 1) {
      skipped++
      continue
    }
    if (kind === 'sessions') {
      const s = sessionOf(obj, now)
      if (s) sessions.push(s)
      else skipped++
    } else {
      const t = totalOf(obj, now)
      if (t) totals.push(t)
      else skipped++
    }
  }
  return { sessions, totals, skipped, truncated }
}

/** The games folder named by a record's "root" field. Anything else is ignored: the line is still read. */
function rootOf(obj: Record<string, unknown>): { root?: GamesRoot } {
  return obj.root === 'roms' || obj.root === 'roms2' ? { root: obj.root } : {}
}

function sessionOf(obj: Record<string, unknown>, now: number): PlaySession | null {
  const game = gameIdOf(obj.game)
  if (game === null || !isSeconds(obj.s)) return null
  const start = clockOf(obj.t, now)
  if (start === undefined) return null
  return { game, start, seconds: obj.s, ...rootOf(obj) }
}

function totalOf(obj: Record<string, unknown>, now: number): PlayTotal | null {
  const game = gameIdOf(obj.game)
  const { s, n, max } = obj
  if (game === null) return null
  if (typeof s !== 'number' || !Number.isInteger(s) || s < 0) return null
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_UNITS) return null
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 0 || max > MAX_SESSION_SECONDS || max > s) return null
  if (s > n * MAX_SESSION_SECONDS) return null
  const first = clockOf(obj.first, now)
  const last = clockOf(obj.last, now)
  if (first === undefined || last === undefined) return null
  return { game, seconds: s, sessions: n, longest: max, first, last, ...rootOf(obj) }
}

export function parseGamesText(text: string, now: number): { outcomes: GameOutcome[]; skipped: number } {
  const outcomes: GameOutcome[] = []
  let skipped = 0
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (const raw of body.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (line.trim() === '') continue
    if (outcomes.length >= MAX_UNITS) break
    let obj: unknown
    try {
      obj = line.length > MAX_LINE_CHARS ? null : JSON.parse(line)
    } catch {
      obj = null
    }
    if (!isRecord(obj) || obj.v !== 1) {
      skipped++
      continue
    }
    const game = gameIdOf(obj.game)
    const t = clockOf(obj.t ?? null, now)
    if (game === null || t === undefined) {
      skipped++
      continue
    }
    if (obj.ok === true) {
      outcomes.push({ game, kind: 'ok', t, seconds: 0, ...rootOf(obj) })
    } else if (typeof obj.s === 'number' && Number.isInteger(obj.s) && obj.s >= 0 && obj.s <= MAX_SESSION_SECONDS) {
      outcomes.push({ game, kind: 'quick', t, seconds: obj.s, ...rootOf(obj) })
    } else {
      skipped++
    }
  }
  return { outcomes, skipped }
}

/* ---- Reading the card ---- */

type PlainFile = { kind: 'absent' } | { kind: 'bad' } | { kind: 'ok'; text: string }

async function readPlain(path: string, max: number): Promise<PlainFile> {
  const info = await lstatOrNull(path)
  if (info === null) return { kind: 'absent' }
  if (info.isSymbolicLink() || !info.isFile() || info.size > max) return { kind: 'bad' }
  const bytes = await readFile(path)
  if (bytes.length > max) return { kind: 'bad' }
  return { kind: 'ok', text: bytes.toString('utf8') }
}

/** Labels of the games partitions, when there is more than one. Game ids then start with the label. */
function labelsOf(drive: Drive): string[] {
  const partitions = gamesPartitions(drive)
  return partitions.length > 1 ? partitions.map((p) => p.label ?? '') : []
}

/**
 * Reads every play record on the card's games partitions. Only reads.
 * Bad lines are skipped and counted. Times from a clock that was clearly wrong become null.
 * With two games partitions, each game id starts with its partition's label, the same as the library's ids.
 */
export async function readPlays(drive: Drive, now: number = nowSeconds()): Promise<PlayRead> {
  const notes: string[] = []
  const read: PlayRead = { recording: false, unreadable: false, wrongClock: 0, sessions: [], totals: [], outcomes: [], notes }
  if (!checkDrive(drive).ok) {
    notes.push("Play times can only be read from the handheld's SD card.")
    read.unreadable = true
    return read
  }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) {
    notes.push('No readable games partition was found, so no play times were read.')
    read.unreadable = true
    return read
  }
  const labels = labelsOf(drive)
  let skipped = 0
  let outcomesSkipped = 0
  let otherCardRecords = 0
  for (const partition of partitions) {
    const prefix = labels.length > 0 ? `${partition.label}/` : ''
    // A record with a root is about a game on the other games folder: its label is the other partition's. With one
    // partition, there is no other partition here, so the record is counted and not matched to a file.
    const other = otherGamesRoots(partitions).has(partition.mountPath!)
      ? partitions.find((p) => p !== partition)
      : undefined
    const prefixFor = (root: GamesRoot | undefined): string | null => (root === undefined ? prefix : other ? `${other.label}/` : null)
    try {
      const folder = join(partition.mountPath!, PLAYS_FOLDER)
      const info = await lstatOrNull(folder)
      if (info === null) continue
      if (info.isSymbolicLink() || !info.isDirectory()) {
        notes.push(`The ${PLAYS_FOLDER} folder on the card isn't a plain folder, so it was not read.`)
        continue
      }
      const plays = await readPlain(join(folder, PLAYS_FILE), MAX_PLAYS_BYTES)
      if (plays.kind !== 'absent') read.recording = true
      if (plays.kind === 'bad') {
        read.unreadable = true
        notes.push(`${PLAYS_FILE} on the card couldn't be read, so it was skipped.`)
      }
      if (plays.kind === 'ok') {
        const parsed = parsePlaysText(plays.text, 'sessions', now)
        skipped += parsed.skipped
        if (parsed.truncated) notes.push(`${PLAYS_FILE} is longer than this app reads, so only its first part was used.`)
        for (const s of parsed.sessions) {
          if (s.start === null) read.wrongClock++
          const p = prefixFor(s.root)
          if (p === null) otherCardRecords++
          else read.sessions.push({ ...s, game: p + s.game })
        }
      }
      const totals = await readPlain(join(folder, TOTALS_FILE), MAX_PLAYS_BYTES)
      if (totals.kind === 'bad') {
        read.unreadable = true
        notes.push(`${TOTALS_FILE} on the card couldn't be read, so it was skipped.`)
      }
      if (totals.kind === 'ok') {
        const parsed = parsePlaysText(totals.text, 'totals', now)
        skipped += parsed.skipped
        for (const t of parsed.totals) {
          const p = prefixFor(t.root)
          if (p === null) otherCardRecords++
          else read.totals.push({ ...t, game: p + t.game })
        }
      }
      const games = await readPlain(join(folder, GAMES_FILE), MAX_PLAYS_BYTES)
      if (games.kind === 'bad') {
        read.unreadable = true
        notes.push(`${GAMES_FILE} on the card couldn't be read, so it was skipped.`)
      }
      if (games.kind === 'ok') {
        const parsed = parseGamesText(games.text, now)
        outcomesSkipped += parsed.skipped
        for (const o of parsed.outcomes) {
          const p = prefixFor(o.root)
          if (p === null) otherCardRecords++
          else read.outcomes.push({ ...o, game: p + o.game })
        }
      }
    } catch {
      read.unreadable = true
      notes.push(`The ${PLAYS_FOLDER} folder couldn't be read on one games partition.`)
    }
  }
  if (skipped > 0) {
    read.unreadable = true
    notes.push(`${plural(skipped, 'play line')} couldn't be read, so ${skipped === 1 ? 'it was' : 'they were'} skipped.`)
  }
  if (read.wrongClock > 0) {
    notes.push(`The handheld's clock was wrong when ${plural(read.wrongClock, 'play')} ${read.wrongClock === 1 ? 'was' : 'were'} recorded, so days are not shown for ${read.wrongClock === 1 ? 'it' : 'them'}.`)
  }
  if (outcomesSkipped > 0) {
    read.unreadable = true
    notes.push(`${plural(outcomesSkipped, 'start-up line')} couldn't be read, so ${outcomesSkipped === 1 ? 'it was' : 'they were'} skipped.`)
  }
  if (otherCardRecords > 0) {
    notes.push(`${plural(otherCardRecords, 'play record')} for games on your other games card, which isn't in this computer, not shown.`)
  }
  return read
}

/**
 * When each game was last played, in milliseconds, from the play records. Only when the handheld's clock agrees with
 * this computer: a session with a wrong clock has no time, and a game with no record has no entry.
 */
export function lastPlayedFrom(read: PlayRead, clockAgrees: boolean): Record<string, number> {
  if (!clockAgrees) return {}
  const out: Record<string, number> = {}
  const put = (game: string, seconds: number | null) => {
    if (seconds === null) return
    const ms = seconds * 1000
    if (out[game] === undefined || ms > out[game]!) out[game] = ms
  }
  for (const s of read.sessions) put(s.game, s.start)
  for (const t of read.totals) put(t.game, t.last)
  return out
}

/** Last-played times for the Games list: read from the card, with the handheld's clock check. Reads only. */
export async function lastPlayedByGame(drive: Drive, now: number = nowSeconds()): Promise<Record<string, number>> {
  const read = await readPlays(drive, now)
  const report = await readHandheldReport(drive).catch(() => null)
  return lastPlayedFrom(read, handheldClockAgrees(report, now))
}

/**
 * Which games are not starting, and which ones used to drop back to the menu and now work.
 * A quick exit counts as recovered when a later clean start or a later play (with a known time after it) follows.
 */
export function startStates(read: PlayRead): Map<string, StartState> {
  const lastQuick = new Map<string, { index: number; t: number | null }>()
  read.outcomes.forEach((o, index) => {
    if (o.kind === 'quick') lastQuick.set(o.game, { index, t: o.t })
  })
  const out = new Map<string, StartState>()
  for (const [game, quick] of lastQuick) {
    let okAt: number | null | undefined
    read.outcomes.forEach((o, index) => {
      if (okAt === undefined && o.game === game && o.kind === 'ok' && index > quick.index) okAt = o.t
    })
    let playAt: number | null = null
    if (quick.t !== null) {
      for (const s of read.sessions) {
        if (s.game === game && s.start !== null && s.start > quick.t && (playAt === null || s.start < playAt)) playAt = s.start
      }
    }
    if (okAt !== undefined) {
      out.set(game, { state: 'recovered', at: earliest([okAt, playAt]) })
    } else if (playAt !== null) {
      out.set(game, { state: 'recovered', at: playAt })
    } else {
      out.set(game, { state: 'not-starting', at: null })
    }
  }
  return out
}

function earliest(values: (number | null | undefined)[]): number | null {
  const known = values.filter((v): v is number => typeof v === 'number')
  return known.length === 0 ? null : Math.min(...known)
}

/* ---- Units: one play, or one totals line, with what the measures need ---- */

interface Unit {
  game: string
  title: string
  fileName: string
  folder: string
  regions: string[]
  /** Unix time, or null when unknown. */
  start: number | null
  seconds: number
  /** Sessions this unit stands for. */
  count: number
  /** Position in the plays file, across partitions. Null for totals and events. */
  seq: number | null
  /** 'recovered' marks the moment a game that dropped back to the menu started working. Not a play. */
  event: 'recovered' | null
  day: number | null
  weekday: number | null
  hour: number | null
  firstSeen: number | null
  lastSeen: number | null
}

/** Known region names in brackets of a file name. Unknown ones are ignored. */
export function regionsOf(fileName: string): string[] {
  const found = new Set<string>()
  for (const group of fileName.matchAll(/\(([^)]*)\)/g)) {
    for (const part of (group[1] ?? '').split(',')) {
      const name = part.trim()
      if (KNOWN_REGIONS.includes(name)) found.add(name)
    }
  }
  return [...found].sort(compareText)
}

function folderOf(game: string, labels: string[]): string {
  let rest = game
  for (const label of labels) {
    if (label !== '' && rest.startsWith(`${label}/`)) {
      rest = rest.slice(label.length + 1)
      break
    }
  }
  const slash = rest.indexOf('/')
  return slash < 0 ? '' : rest.slice(0, slash)
}

function baseName(game: string): string {
  return game.slice(game.lastIndexOf('/') + 1)
}

/* ---- Badge definitions ---- */

interface MeasureSpec {
  scope: 'both' | 'card'
  /** Only sessions with a known time count. */
  timed: boolean
  extra: readonly ('from' | 'to' | 'console' | 'match')[]
  goalMax: number
}

const MEASURES: Record<MeasureName, MeasureSpec> = {
  seconds: { scope: 'both', timed: false, extra: [], goalMax: 1e9 },
  sessions: { scope: 'both', timed: false, extra: [], goalMax: 1e7 },
  'different-days': { scope: 'both', timed: true, extra: [], goalMax: 100_000 },
  'hour-of-day': { scope: 'both', timed: true, extra: ['from', 'to'], goalMax: 1e7 },
  weekend: { scope: 'both', timed: true, extra: [], goalMax: 1e7 },
  'returned-after-others': { scope: 'both', timed: false, extra: [], goalMax: 1e6 },
  'number-of-games': { scope: 'card', timed: false, extra: [], goalMax: 1e6 },
  'number-of-consoles': { scope: 'card', timed: false, extra: [], goalMax: 1000 },
  'one-console-games': { scope: 'card', timed: false, extra: ['console'], goalMax: 1e6 },
  'one-series': { scope: 'card', timed: false, extra: ['match'], goalMax: 1e6 },
  regions: { scope: 'card', timed: false, extra: [], goalMax: 20 },
  'recovered-games': { scope: 'card', timed: false, extra: [], goalMax: 1e6 }
}

const COMMON_KEYS = ['id', 'title', 'how', 'scope', 'measure', 'goal', '$comment']
const MAX_BADGE_COUNT = 200

export interface BadgeCatalogue {
  defs: BadgeDef[]
  problems: string[]
}

/** Checks data/badges.json (or a test's copy). Bad entries are left out and named in `problems`. */
export function loadBadgeDefs(raw: unknown = badgeFile): BadgeCatalogue {
  const problems: string[] = []
  const defs: BadgeDef[] = []
  const list = isRecord(raw) ? raw.badges : undefined
  if (!Array.isArray(list)) return { defs, problems: ['badges.json has no list of badges.'] }
  const seen = new Set<string>()
  list.forEach((entry, index) => {
    const result = checkDef(entry, index, seen)
    if ('problem' in result) problems.push(result.problem)
    else defs.push(result.def)
  })
  if (list.length > MAX_BADGE_COUNT) problems.push(`badges.json has more than ${MAX_BADGE_COUNT} badges.`)
  return { defs, problems }
}

function checkDef(entry: unknown, index: number, seen: Set<string>): { def: BadgeDef } | { problem: string } {
  if (!isRecord(entry)) return { problem: `Badge ${index + 1} isn't an object.` }
  const label = typeof entry.id === 'string' ? `Badge ${entry.id}` : `Badge ${index + 1}`
  const fail = (why: string) => ({ problem: `${label}: ${why}` })
  const { id, title, how, scope, measure, goal } = entry
  if (typeof measure !== 'string' || !Object.prototype.hasOwnProperty.call(MEASURES, measure)) return fail('unknown measure.')
  const spec = MEASURES[measure as MeasureName]
  const allowed = new Set<string>([...COMMON_KEYS, ...spec.extra])
  for (const key of Object.keys(entry)) if (!allowed.has(key)) return fail(`"${key}" isn't used by this measure.`)
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{1,39}$/.test(id)) return fail('id must be lower case words with dashes, 2 to 40 characters.')
  if (seen.has(id)) return fail('id is used twice.')
  if (typeof title !== 'string' || !/^[ -~]+$/.test(title) || title.length < 2 || title.length > 30) {
    return fail('title must be 2 to 30 plain characters.')
  }
  if (typeof how !== 'string' || !/^[ -~]+$/.test(how) || how.length < 5 || how.length > 90) {
    return fail('how must be 5 to 90 plain characters.')
  }
  if (scope !== 'game' && scope !== 'card') return fail('scope must be "game" or "card".')
  if (scope === 'game' && spec.scope === 'card') return fail('this measure only works for the whole card.')
  if (typeof goal !== 'number' || !Number.isInteger(goal) || goal < 1 || goal > spec.goalMax) {
    return fail(`goal must be a whole number from 1 to ${spec.goalMax}.`)
  }
  const def: BadgeDef = { id, title, how, scope, measure: measure as MeasureName, goal }
  if (spec.extra.includes('from') || spec.extra.includes('to')) {
    const { from, to } = entry
    if (!isHour(from) || !isHour(to) || from === to) return fail('from and to must be different hours from 0 to 23.')
    def.from = from
    def.to = to
  }
  if (spec.extra.includes('console')) {
    const { console: folder } = entry
    if (typeof folder !== 'string' || !/^[a-z0-9-]{1,40}$/.test(folder)) return fail('console must be a console folder name.')
    def.console = folder
  }
  if (spec.extra.includes('match')) {
    const { match } = entry
    if (typeof match !== 'string' || match.length < 1 || match.length > 80) return fail('match must be 1 to 80 characters.')
    try {
      new RegExp(match, 'i')
    } catch {
      return fail('match is not a valid pattern.')
    }
    def.match = match
  }
  seen.add(id)
  return { def }
}

function isHour(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 23
}

/* ---- Measures ---- */

interface Accumulator {
  add(u: Unit): void
  value(): number
}

function accumulator(def: BadgeDef): Accumulator {
  switch (def.measure) {
    case 'seconds': {
      let total = 0
      return { add: (u) => void (total += u.seconds), value: () => total }
    }
    case 'sessions': {
      let total = 0
      return { add: (u) => void (total += u.count), value: () => total }
    }
    case 'different-days': {
      const days = new Set<number>()
      return { add: (u) => { if (u.day !== null) days.add(u.day) }, value: () => days.size }
    }
    case 'hour-of-day': {
      const from = def.from ?? 0
      const to = def.to ?? 0
      let total = 0
      const inWindow = (h: number) => (from < to ? h >= from && h < to : h >= from || h < to)
      return {
        add: (u) => { if (u.hour !== null && inWindow(u.hour)) total += u.count },
        value: () => total
      }
    }
    case 'weekend': {
      let total = 0
      return { add: (u) => { if (u.weekday !== null && u.weekday >= 5) total += u.count }, value: () => total }
    }
    case 'returned-after-others': {
      // Units arrive in the order the plays were written, so the gap in positions is the number of other plays between.
      let last: number | null = null
      let best = 0
      return {
        add: (u) => {
          if (u.seq === null || u.event) return
          if (last !== null) best = Math.max(best, u.seq - last - 1)
          last = u.seq
        },
        value: () => best
      }
    }
    case 'number-of-games':
    case 'one-console-games':
    case 'one-series': {
      const games = new Set<string>()
      const regex = def.match ? new RegExp(def.match, 'i') : null
      return {
        add: (u) => {
          if (u.event) return
          if (def.measure === 'one-console-games' && u.folder.toLowerCase() !== def.console) return
          if (regex && !regex.test(u.title)) return
          games.add(u.game)
        },
        value: () => games.size
      }
    }
    case 'number-of-consoles': {
      const folders = new Set<string>()
      return { add: (u) => { if (!u.event && u.folder !== '') folders.add(u.folder) }, value: () => folders.size }
    }
    case 'regions': {
      const regions = new Set<string>()
      return { add: (u) => { if (!u.event) for (const r of u.regions) regions.add(r) }, value: () => regions.size }
    }
    case 'recovered-games': {
      const games = new Set<string>()
      return { add: (u) => { if (u.event === 'recovered') games.add(u.game) }, value: () => games.size }
    }
  }
}

interface Result {
  value: number
  reached: boolean
  at: number | null
}

/**
 * Runs one badge over the units. Time-based measures skip sessions with no known time. `timeOrder` is the list sorted by
 * time, nulls last; `seqOrder` is the game's plays in the order they were written.
 */
function evaluate(def: BadgeDef, timeOrder: Unit[], seqOrder: Unit[]): Result {
  const acc = accumulator(def)
  const list = def.measure === 'returned-after-others' ? seqOrder : timeOrder
  const timed = MEASURES[def.measure].timed
  let reached = false
  let at: number | null = null
  for (const u of list) {
    if (u.event && def.measure !== 'recovered-games') continue
    if (!u.event && def.measure === 'recovered-games') continue
    if (timed && u.start === null) continue
    acc.add(u)
    if (!reached && acc.value() >= def.goal) {
      reached = true
      at = u.start
    }
  }
  return { value: acc.value(), reached, at }
}

function toBadge(def: BadgeDef, result: Result): Badge {
  return {
    id: def.id,
    title: def.title,
    how: def.how,
    earned: result.reached,
    earnedAt: result.reached ? result.at : null,
    progress: { now: Math.min(result.value, def.goal), goal: def.goal }
  }
}

interface Scored {
  badge: Badge
  index: number
}

/** Earned first, newest first; unknown times after known ones; then the closest to done; then data order. */
function sortBadges(list: Scored[]): Badge[] {
  return list
    .slice()
    .sort((a, b) => {
      const ea = a.badge.earned
      const eb = b.badge.earned
      if (ea !== eb) return ea ? -1 : 1
      if (ea) {
        const ta = a.badge.earnedAt
        const tb = b.badge.earnedAt
        if (ta !== tb) {
          if (ta === null) return 1
          if (tb === null) return -1
          return tb - ta
        }
      } else {
        const ra = a.badge.progress.now / a.badge.progress.goal
        const rb = b.badge.progress.now / b.badge.progress.goal
        if (ra !== rb) return rb - ra
      }
      return a.index - b.index
    })
    .map((s) => s.badge)
}

/* ---- The report ---- */

interface Agg {
  game: string
  title: string
  console: string
  seconds: number
  sessions: number
  longest: number
  first: number | null
  last: number | null
}

interface BoardRow {
  game: string
  title: string
  console: string
  value: number
  text: string
}

function rankRows(rows: BoardRow[]): { game: string; title: string; console: string; value: string }[] {
  return rows
    .slice()
    .sort((a, b) => b.value - a.value || compareText(a.title, b.title) || compareText(a.game, b.game))
    .slice(0, BOARD_ROWS)
    .map(({ game, title, console, text }) => ({ game, title, console, value: text }))
}

/**
 * The whole report: boards, badges for the card, and badges for each game played. Only reads the card.
 * `now` and `timeZone` are passed in so that tests can set them; `defs` replaces the badge file.
 */
export async function playReport(
  drive: Drive,
  now: number = nowSeconds(),
  timeZone: string = systemZone(),
  defs?: BadgeDef[]
): Promise<PlayReport> {
  const catalogue: BadgeCatalogue = defs ? { defs, problems: [] } : loadBadgeDefs()
  const read = await readPlays(drive, now)
  const notes = [...read.notes, ...catalogue.problems.map((p) => `Badge list: ${p}`)]
  const zone = resolveZone(timeZone, notes)
  const labels = labelsOf(drive)

  // The handheld's own report of its clock and whether the app is on the card. A card with no readable report is "not agreed".
  const hh = await readHandheldReport(drive).catch(() => null)
  const handheldAgrees = handheldClockAgrees(hh, now)

  const lookup = new Map<string, Game>()
  // The library is read even when nothing is recorded: its games are then listed as "not recorded".
  const library = await readLibrary(drive)
  const libraryGames: Game[] = library.games
  for (const g of libraryGames) {
    if (!lookup.has(g.id)) lookup.set(g.id, g)
    if (!lookup.has(g.id.toLowerCase())) lookup.set(g.id.toLowerCase(), g)
  }
  const found = (game: string): Game | undefined => lookup.get(game) ?? lookup.get(game.toLowerCase())

  const today = localTime(now, zone)

  const weekStart = today.day - today.weekday
  const units: Unit[] = []
  const sessionUnits: Unit[] = []
  const states = startStates(read)

  const make = (game: string, start: number | null, seconds: number, count: number, seq: number | null, first: number | null, last: number | null, event: Unit['event']): Unit => {
    const lib = found(game)
    const fileName = lib?.fileName ?? baseName(game)
    const local = start !== null ? localTime(start, zone) : null
    return {
      game,
      title: lib?.title ?? stripExtension(baseName(game)),
      fileName,
      folder: lib?.consoleFolder ?? folderOf(game, labels),
      regions: regionsOf(fileName),
      start,
      seconds,
      count,
      seq,
      event,
      day: local?.day ?? null,
      weekday: local?.weekday ?? null,
      hour: local?.hour ?? null,
      firstSeen: first,
      lastSeen: last
    }
  }

  read.sessions.forEach((s, seq) => {
    const u = make(s.game, s.start, s.seconds, 1, seq, s.start, s.start, null)
    units.push(u)
    sessionUnits.push(u)
  })
  for (const t of read.totals) units.push(make(t.game, null, t.seconds, t.sessions, null, t.first, t.last, null))
  for (const [game, state] of states) {
    if (state.state === 'recovered') units.push(make(game, state.at, 0, 0, null, state.at, state.at, 'recovered'))
  }

  const timed = units.filter((u) => u.start !== null && u.event === null).sort((a, b) => a.start! - b.start!)
  const untimed = units.filter((u) => u.start === null || u.event !== null)
  const ordered = [...timed, ...untimed]

  // Per-game aggregates.
  const aggs = new Map<string, Agg>()
  for (const u of units) {
    if (u.event) continue
    const a = aggs.get(u.game) ?? {
      game: u.game,
      title: u.title,
      console: '',
      seconds: 0,
      sessions: 0,
      longest: 0,
      first: null,
      last: null
    }
    a.seconds += u.seconds
    a.sessions += u.count
    a.longest = Math.max(a.longest, u.seconds)
    if (u.firstSeen !== null) a.first = a.first === null ? u.firstSeen : Math.min(a.first, u.firstSeen)
    if (u.lastSeen !== null) a.last = a.last === null ? u.lastSeen : Math.max(a.last, u.lastSeen)
    aggs.set(u.game, a)
  }
  for (const a of aggs.values()) {
    const lib = found(a.game)
    const folder = lib?.consoleFolder ?? folderOf(a.game, labels)
    a.console = lib ? lib.consoleName : folder ? consoleName(folder) : 'No console folder'
    if (!lib) a.title = `${stripExtension(baseName(a.game))} (not on this card)`
  }

  const consoles = new Map<string, { name: string; seconds: number }>()
  for (const u of units) {
    if (u.event || u.folder === '') continue
    const c = consoles.get(u.folder) ?? { name: consoleName(u.folder), seconds: 0 }
    c.seconds += u.seconds
    consoles.set(u.folder, c)
  }

  // Days are shown only when no record had a clearly wrong time. Otherwise the boards say "day not known".
  const clockTrusted = read.wrongClock === 0 && handheldAgrees
  if (timed.length > 0 && !handheldAgrees) {
    notes.push("The handheld's clock isn't set to match this computer, so days are not shown for play times.")
  }
  const thisWeek = new Map<string, number>()
  if (clockTrusted) {
    for (const u of timed) {
      if (u.day !== null && u.day >= weekStart && !u.event) thisWeek.set(u.game, (thisWeek.get(u.game) ?? 0) + u.seconds)
    }
  }
  const lastDay = (a: Agg): string => (clockTrusted && a.last !== null ? dateOf(a.last, zone) : 'day not known')

  const aggRow = (a: Agg, value: number, text: string): BoardRow => ({ game: a.game, title: a.title, console: a.console, value, text })
  const allAggs = [...aggs.values()]
  const boards: PlayReport['boards'] = [
    {
      id: 'longest-played',
      title: 'Longest played',
      rows: rankRows(allAggs.filter((a) => a.seconds > 0).map((a) => aggRow(a, a.seconds, formatDuration(a.seconds))))
    },
    {
      id: 'most-sessions',
      title: 'Most sessions',
      rows: rankRows(allAggs.filter((a) => a.sessions > 0).map((a) => aggRow(a, a.sessions, plural(a.sessions, 'session'))))
    },
    {
      id: 'longest-session',
      title: 'Longest single session',
      rows: rankRows(allAggs.filter((a) => a.longest > 0).map((a) => aggRow(a, a.longest, formatDuration(a.longest))))
    },
    {
      id: 'most-played-consoles',
      title: 'Most played consoles',
      rows: rankRows([...consoles.entries()].map(([folder, c]) => ({
        game: '', title: c.name, console: folder, value: c.seconds, text: formatDuration(c.seconds)
      })))
    },
    {
      id: 'this-week',
      title: 'Played this week',
      rows: rankRows([...thisWeek.entries()].filter(([, s]) => s > 0).map(([game, s]) => {
        const a = aggs.get(game)!
        return aggRow(a, s, formatDuration(s))
      }))
    },
    {
      id: 'recently-played',
      title: 'Played most recently',
      // Games with no usable day still count as played: they say "day not known", and sort last.
      rows: rankRows(allAggs
        .filter((a) => a.seconds > 0)
        .map((a) => aggRow(a, a.last ?? 0, lastDay(a))))
    },
    {
      id: 'waiting-for-you',
      title: 'Waiting for you',
      rows: rankRows(allAggs
        .filter((a) => a.seconds > WAITING_MIN_SECONDS && a.last !== null && now - a.last > WAITING_DAYS * DAY_SECONDS)
        .map((a) => aggRow(a, a.seconds, formatDuration(a.seconds))))
    }
  ]

  // Badges. Card badges see every unit; each game's badges see that game's units only.
  const timeByGame = new Map<string, Unit[]>()
  const seqByGame = new Map<string, Unit[]>()
  for (const u of ordered) {
    const list = timeByGame.get(u.game) ?? []
    list.push(u)
    timeByGame.set(u.game, list)
  }
  for (const u of sessionUnits) {
    const list = seqByGame.get(u.game) ?? []
    list.push(u)
    seqByGame.set(u.game, list)
  }
  const cardBadges: Scored[] = catalogue.defs
    .map((def, index) => ({ def, index }))
    .filter(({ def }) => def.scope === 'card')
    .map(({ def, index }) => ({ badge: toBadge(def, evaluate(def, ordered, sessionUnits)), index }))
  const games = allAggs
    .slice()
    .sort((a, b) => b.seconds - a.seconds || compareText(a.game, b.game))
    .map((a) => ({
      stats: toStats(a),
      badges: sortBadges(catalogue.defs
        .map((def, index) => ({ def, index }))
        .filter(({ def }) => def.scope === 'game')
        .map(({ def, index }) => ({
          badge: toBadge(def, evaluate(def, timeByGame.get(a.game) ?? [], seqByGame.get(a.game) ?? [])),
          index
        })))
    }))

  return {
    recording: read.recording,
    totalSeconds: units.reduce((sum, u) => sum + (u.event ? 0 : u.seconds), 0),
    boards,
    badges: sortBadges(cardBadges),
    games,
    clock: read.wrongClock > 0 ? 'wrong' : timed.length === 0 ? 'unknown' : handheldAgrees ? 'trusted' : 'handheld',
    appOnCard: hh?.helperOnCard ?? false,
    notRecorded: notRecordedOf(libraryGames, aggs, hh),
    unreadable: read.unreadable,
    notes: finishNotes(notes, read)
  }
}

/** Games on the card with no play line. Counted in full; only the first few titles are listed. */
function notRecordedOf(games: Game[], aggs: Map<string, Agg>, hh: HandheldReport | null): PlayReport['notRecorded'] {
  const played = new Set([...aggs.keys()].map((k) => k.toLowerCase()))
  const missing = games.filter((g) => !aggs.has(g.id) && !played.has(g.id.toLowerCase()))
  const reason = missing.length === 0
    ? null
    : hh === null || !hh.helperOnCard
      ? "The handheld app isn't on the card yet, so nothing is recorded for these games."
      : 'These games have no play line yet.'
  return {
    count: missing.length,
    reason,
    games: missing.slice(0, MAX_NOT_RECORDED_SHOWN).map((g) => ({ title: g.title, console: g.consoleName }))
  }
}

function finishNotes(notes: string[], read: PlayRead): string[] {
  const out = [...notes]
  if (read.totals.length > 0) {
    out.push('Plays added up in plays-totals.jsonl have no dates, so they do not count toward Played this week.')
  }
  return [...new Set(out)]
}

function toStats(a: Agg): GameStats {
  return {
    game: a.game,
    title: a.title,
    console: a.console,
    seconds: a.seconds,
    sessions: a.sessions,
    longest: a.longest,
    first: a.first,
    last: a.last
  }
}

/* ---- Text output for the handheld ---- */

function len(text: string): number {
  return Array.from(text).length
}

/** Word-wraps plain text to `width` characters. Long words are split. Control characters become spaces. */
export function wrapLines(text: string, width: number, indent = ''): string[] {
  const room = width - len(indent)
  const words = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').split(' ').filter((w) => w !== '')
  const pieces: string[] = []
  for (const w of words) {
    const chars = Array.from(w)
    for (let i = 0; i < chars.length; i += room) pieces.push(chars.slice(i, i + room).join(''))
  }
  const out: string[] = []
  let line = ''
  for (const p of pieces) {
    if (line === '') line = p
    else if (len(line) + 1 + len(p) <= room) line += ` ${p}`
    else {
      out.push(indent + line)
      line = p
    }
  }
  out.push((indent + line).trimEnd())
  return out
}

function dateOf(unix: number | null, zone: string): string {
  return unix === null ? 'date not known' : dateText(localTime(unix, zone).day)
}

/** The lines of badges.txt: newest earned first, at most 40 columns, at most 200 lines. */
export function badgeLines(report: PlayReport, zone: string): string[] {
  const entries: { badge: Badge; game: GameStats | null; index: number }[] = []
  report.badges.forEach((badge, index) => { if (badge.earned) entries.push({ badge, game: null, index }) })
  report.games.forEach((g) => {
    g.badges.forEach((badge, index) => { if (badge.earned) entries.push({ badge, game: g.stats, index: 1000 + index }) })
  })
  entries.sort((a, b) => {
    const ta = a.badge.earnedAt
    const tb = b.badge.earnedAt
    if (ta !== tb) {
      if (ta === null) return 1
      if (tb === null) return -1
      return tb - ta
    }
    return compareText(a.badge.title, b.badge.title) || compareText(a.game?.game ?? '', b.game?.game ?? '') || a.index - b.index
  })
  const out = [BADGES_MARKER, ...wrapLines(`Earned so far: ${entries.length}`, LINE_WIDTH)]
  if (entries.length === 0) {
    out.push('', ...wrapLines('No badges yet. Play a game to start.', LINE_WIDTH))
  }
  const limit = MAX_LINES - 1
  for (let i = 0; i < entries.length; i++) {
    const { badge, game } = entries[i]!
    const block = ['', ...wrapLines(badge.title, LINE_WIDTH), ...wrapLines(badge.how, LINE_WIDTH, '  ')]
    if (game) block.push(...wrapLines(`${game.title} (${game.console})`, LINE_WIDTH, '  '))
    block.push(...wrapLines(`Earned: ${dateOf(badge.earnedAt, zone)}`, LINE_WIDTH, '  '))
    if (out.length + block.length > limit) {
      out.push('', ...wrapLines(`${entries.length - i} more not shown.`, LINE_WIDTH))
      break
    }
    out.push(...block)
  }
  return out.slice(0, MAX_LINES)
}

/* ---- Safe writes (same rules as cheats.ts and ledger.ts) ---- */

class Unsafe extends Error {}
class Changed extends Error {}

type Marked = { kind: 'absent' } | { kind: 'ours'; version: string }

async function readMarked(path: string, marker: string): Promise<Marked> {
  const info = await lstatOrNull(path)
  if (info === null) return { kind: 'absent' }
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_TEXT_FILE_BYTES) throw new Unsafe()
  const bytes = await readFile(path)
  const firstLine = bytes.toString('utf8').split('\n')[0]?.replace(/\r$/, '')
  if (firstLine !== marker) throw new Unsafe()
  return { kind: 'ours', version: createHash('sha256').update(bytes).digest('hex') }
}

function sameState(a: Marked, b: Marked): boolean {
  if (a.kind === 'absent' || b.kind === 'absent') return a.kind === b.kind
  return a.version === b.version
}

function reasonOf(error: unknown): 'card-full' | 'card-removed' | 'other' {
  if (error instanceof Unsafe) return 'other'
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOSPC') return 'card-full'
  if (code === 'ENOENT' || code === 'EIO' || code === 'ENXIO' || code === 'ENODEV') return 'card-removed'
  return 'other'
}

/** Replaces one of this app's text files in rk3326-studio/. Only files that start with the marker line are replaced. */
async function writeText(partitionRoot: string, fileName: string, marker: string, bytes: Buffer): Promise<HandheldOutcome> {
  const folder = join(partitionRoot, PLAYS_FOLDER)
  const created: string[] = []
  const temp = join(folder, `.rk3326-text-${randomBytes(8).toString('hex')}.tmp`)
  try {
    const info = await lstatOrNull(folder)
    if (info === null) {
      await mkdir(folder)
      created.push(folder)
    } else if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Unsafe()
    }
    const target = join(folder, fileName)
    const before = await readMarked(target, marker)
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) throw new Unsafe()
    if (!sameState(before, await readMarked(target, marker))) throw new Changed()
    await rename(temp, target)
    return { status: 'done' }
  } catch (error) {
    await unlink(temp).catch(() => {})
    for (const dir of created.reverse()) await rmdir(dir).catch(() => {})
    if (error instanceof Changed) return { status: 'changed' }
    return { status: 'failed', reason: reasonOf(error) }
  }
}

/** Writes badges.txt on the first games partition. Only ever replaces its own file. */
export async function writeBadges(drive: Drive, report: PlayReport, timeZone: string = systemZone()): Promise<HandheldOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'invalid' }
  const first = gamesPartitions(drive)[0]
  if (!first?.mountPath) return { status: 'failed', reason: 'not-supported' }
  const zone = resolveZone(timeZone)
  const text = badgeLines(report, zone).join('\n') + '\n'
  return writeText(first.mountPath, BADGES_FILE, BADGES_MARKER, Buffer.from(text, 'utf8'))
}

/* ---- What next? ---- */

function hashSeed(seed: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** A small seeded generator (mulberry32). The same seed gives the same numbers on every computer. */
function seededRandom(seed: string): () => number {
  let a = hashSeed(seed)
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Picks games for "What next?". Never repeats a recent pick, never picks ports or games that are not starting.
 * Set-aside games are not on the card's console folders any more, so the library does not list them.
 * Each pick chooses a console at random first, so picks spread across consoles. Games never played are three times as likely.
 */
export async function suggestNext(drive: Drive, plays: PlayRead, options: SuggestOptions): Promise<Suggestion[]> {
  if (!checkDrive(drive).ok) return []
  const count = Math.max(1, Math.min(MAX_SUGGESTIONS, Math.floor(options.count)))
  const recent = new Set(options.recent ?? [])
  const played = new Set<string>()
  for (const s of plays.sessions) played.add(s.game)
  for (const t of plays.totals) played.add(t.game)
  const states = startStates(plays)
  const library = await readLibrary(drive)

  const byConsole = new Map<string, Game[]>()
  for (const g of library.games.slice().sort((a, b) => compareText(a.id, b.id))) {
    const folder = g.consoleFolder.toLowerCase()
    if (folder === PORTS_FOLDER || recent.has(g.id)) continue
    if (states.get(g.id)?.state === 'not-starting') continue
    const list = byConsole.get(g.consoleFolder) ?? []
    list.push(g)
    byConsole.set(g.consoleFolder, list)
  }
  const groups = [...byConsole.keys()].sort(compareText).map((k) => byConsole.get(k)!)
  const random = seededRandom(options.seed)
  const picks: Suggestion[] = []
  while (picks.length < count && groups.length > 0) {
    const gi = Math.floor(random() * groups.length)
    const group = groups[gi]!
    const weights = group.map((g) => (played.has(g.id) ? 1 : 3))
    const total = weights.reduce((a, b) => a + b, 0)
    let roll = random() * total
    let pick = 0
    for (let i = 0; i < group.length; i++) {
      roll -= weights[i]!
      if (roll < 0) {
        pick = i
        break
      }
    }
    const [game] = group.splice(pick, 1)
    if (game) picks.push({ id: game.id, title: game.title, console: game.consoleName })
    if (group.length === 0) groups.splice(gi, 1)
  }
  return picks
}

/** One "Title (Console)" per line, at most 40 columns, with the marker line first. Titles are cut with "..." to fit. */
export function suggestionLines(games: Suggestion[]): string[] {
  const out = [SUGGESTIONS_MARKER]
  for (const g of games.slice(0, MAX_SUGGESTIONS)) {
    const tail = ` (${g.console})`
    let line = g.title
    if (len(line) + len(tail) > LINE_WIDTH) {
      const room = LINE_WIDTH - len(tail) - 3
      line = room > 0 ? `${Array.from(g.title).slice(0, room).join('')}...` : ''
    }
    const full = `${line}${tail}`
    out.push(Array.from(full).slice(0, LINE_WIDTH).join('').replace(/[\u0000-\u001f\u007f]/g, ' '))
  }
  return out
}

/** Writes what-next.txt on the first games partition, for the handheld to show one at a time. */
export async function writeSuggestions(drive: Drive, games: Suggestion[]): Promise<HandheldOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'invalid' }
  const first = gamesPartitions(drive)[0]
  if (!first?.mountPath) return { status: 'failed', reason: 'not-supported' }
  const text = suggestionLines(games).join('\n') + '\n'
  return writeText(first.mountPath, SUGGESTIONS_FILE, SUGGESTIONS_MARKER, Buffer.from(text, 'utf8'))
}
