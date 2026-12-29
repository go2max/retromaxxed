/*
 * Find missing pictures. For games with no picture yet, looks up box art, title screens or in-game shots in the
 * Libretro thumbnail collection and, after the person approves, points each game's gamelist.xml at a new PNG.
 *
 * Only the console names and picture names are sent, to one fixed https host, with no login and no cookies.
 * Nothing here runs until the person presses the button (see src/main/tools/find-missing-pictures.ts).
 *
 * Pictures that are already there are never replaced. A game with a picture that is listed but missing is left alone too.
 * Matching never guesses: an exact file name is used; the same title in another region is only offered; two equal matches
 * give nothing.
 */
import { createHash } from 'node:crypto'
import { join, posix } from 'node:path'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import artIndexJson from '../../data/art/index.json'
import { indexList, libretroName, type ArtListIndex } from './art-index'
import { checkArtworkWith } from './artwork'
import { describeName } from './duplicates'
import { readList, readListBytes, locate, normalisePath, strictText, type Entry, type Located } from './edit-details'
import { applyPictureBatch, MAX_PICTURE_BATCH, type TextEdit } from './changes'
import { MAX_SIDE, pictureSize, pointAt, type PictureSize } from './picture-change'
import { readLibrary } from './library'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, Drive, Game } from './types'

export const LIBRETRO_HOST = 'thumbnails.libretro.com'

/** The three kinds of picture, and the folder each one has in the collection. */
export const KINDS = { boxart: 'Named_Boxarts', title: 'Named_Titles', snap: 'Named_Snaps' } as const
export type ArtKind = keyof typeof KINDS

export const KIND_LABELS: Record<ArtKind, string> = { boxart: 'box art', title: 'title screen', snap: 'in-game shot' }

export function isArtKind(value: unknown): value is ArtKind {
  return typeof value === 'string' && Object.hasOwn(KINDS, value)
}

export const MAX_LIST_BYTES = 16 * 1024 * 1024
export const MAX_PICTURE_BYTES = 8 * 1024 * 1024
export const MAX_NAMES = 60_000
const LIST_MS = 30_000
const PICTURE_MS = 20_000
const CACHE_MS = 7 * 24 * 60 * 60 * 1000
const CONCURRENCY = 2
const PAUSE_MS = 250
/** Picture bytes held at once in one run. Larger runs need a second press. */
export const MAX_RUN_BYTES = 48 * 1024 * 1024

/** Why something was not found or not written. Each one has plain words in PROBLEM_TEXT. */
export type Problem =
  | 'no-card'
  | 'no-partition'
  | 'no-name'
  | 'no-network'
  | 'missing'
  | 'too-big'
  | 'too-many-requests'
  | 'redirected'
  | 'failed'
  | 'unreadable'
  | 'not-a-picture'
  | 'cancelled'
  | 'stopped'
  | 'no-match'
  | 'ambiguous'
  | 'no-list'
  | 'unreadable-list'
  | 'damaged-list'
  | 'no-entry'
  | 'duplicate-entry'
  | 'changed-since-preview'
  | 'bad-name'
  | 'too-much'
  | 'choose-games'

export const PROBLEM_TEXT: Record<Problem, string> = {
  'no-card': 'The card is not one this app may change.',
  'no-partition': "The games part of the card couldn't be found, so nothing was looked up.",
  'no-name': "This console isn't in the Libretro collection, so its pictures can't be found.",
  'no-network': "Couldn't reach Libretro's picture server. Check the internet connection and try again.",
  missing: 'The server has no pictures of this kind for this console.',
  'too-big': "The server's list for this console is too big to read here.",
  'too-many-requests': 'The server asked us to slow down, so the rest were not looked up. Try again later.',
  redirected: 'The server sent us somewhere else, so this picture was left alone.',
  failed: "The server's answer couldn't be used.",
  unreadable: "The server's list couldn't be read.",
  'not-a-picture': "The file from the server isn't a PNG or JPEG picture, so it wasn't used.",
  cancelled: 'Stopped before this one.',
  stopped: 'Not looked up: the server asked us to slow down.',
  'no-match': 'No picture with this name is on the server.',
  ambiguous: 'Two pictures match equally well, so neither was picked.',
  'no-list': "This console has no game list on the card, so a picture can't be pointed at its games.",
  'unreadable-list': "This console's game list couldn't be read, so it was left alone.",
  'damaged-list': "This console's game list is damaged, so it was left alone. Fix it first.",
  'no-entry': "This game isn't in its console's game list.",
  'duplicate-entry': 'This game is listed more than once in its console list, so it was left alone.',
  'changed-since-preview': 'The game list changed after the look-up, so it was left alone. Look again.',
  'bad-name': "A picture file name couldn't be made for this game.",
  'too-much': 'Too many pictures at once. Press the button again for the rest.',
  'choose-games': 'Choose games from the list first.'
}

// ---- Console names and addresses ----

/** Console folder -> Libretro system name, from the names of the collection's own repositories (see data/art). */
const SYSTEM_FILES = artIndexJson as Record<string, string>

/** The Libretro system name for a console folder, such as "Nintendo - Super Nintendo Entertainment System". Null when unknown. */
export function systemFor(folder: string): string | null {
  const key = folder.toLowerCase()
  if (!Object.hasOwn(SYSTEM_FILES, key)) return null
  return SYSTEM_FILES[key]!.replace(/\.json$/, '').replace(/_/g, ' ')
}

export function listAddress(system: string, kind: ArtKind): string {
  return `https://${LIBRETRO_HOST}/${encodeURIComponent(system)}/${KINDS[kind]}/`
}

export function pictureAddress(system: string, kind: ArtKind, name: string): string {
  return `${listAddress(system, kind)}${encodeURIComponent(name)}.png`
}

/** True only for https on the one fixed host, with no port, login, query or fragment. */
export function isLibretroAddress(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.hostname === LIBRETRO_HOST &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === ''
  )
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' }

/** The picture names in a server folder listing (nginx "Index of" page). Null when the page isn't a listing at all. */
export function parseListing(html: string): string[] | null {
  if (!/<html[\s>]|<a\s/i.test(html)) return null
  const names = new Set<string>()
  for (const match of html.matchAll(/<a\s[^>]*?href="([^"]*)"/gi)) {
    const raw = match[1]!.replace(/&(amp|quot|#39|lt|gt);/g, (e) => ENTITIES[e] ?? e)
    if (raw === '' || raw.endsWith('/') || raw.startsWith('?')) continue
    let decoded: string
    try {
      decoded = decodeURIComponent(raw)
    } catch {
      continue
    }
    if (!/\.png$/i.test(decoded)) continue
    const name = decoded.slice(0, -4)
    if (name === '' || /[/\\\u0000-\u001f]/.test(name)) continue
    names.add(name)
    if (names.size > MAX_NAMES) return null
  }
  return [...names].sort()
}

// ---- Network: one request at a time per slot, a pause after each, stop on "too many requests" ----

export interface FinderDeps {
  /** The network. Main passes Electron's fetch. Tests pass a fake. Only ever called with a Libretro address. */
  fetch: (url: string, init: RequestInit) => Promise<Response>
  /** Folder for cached lists. Null means no cache. */
  cacheDir: string | null
  now?: () => number
  pauseMs?: number
  pause?: (ms: number) => Promise<void>
}

/** Two requests at a time, each followed by a short pause before the slot is free again. */
class Gate {
  private active = 0
  private queue: (() => void)[] = []
  constructor(
    private readonly limit: number,
    private readonly pauseMs: number,
    private readonly pause: (ms: number) => Promise<void>
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active < this.limit) this.active++
    else await new Promise<void>((resolve) => this.queue.push(resolve))
    try {
      return await task()
    } finally {
      await this.pause(this.pauseMs)
      const next = this.queue.shift()
      if (next) next()
      else this.active--
    }
  }
}

export interface Runtime {
  fetch: FinderDeps['fetch']
  cacheDir: string | null
  now: () => number
  gate: Gate
  /** Set when the server says "too many requests": nothing more is asked this run. */
  polite: { stopped: boolean }
}

/** One runtime is shared by every look-up, thumbnail and apply in a session, so the two-at-a-time limit holds across them. */
export function createRuntime(deps: FinderDeps): Runtime {
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  return {
    fetch: deps.fetch,
    cacheDir: deps.cacheDir,
    now: deps.now ?? Date.now,
    gate: new Gate(CONCURRENCY, deps.pauseMs ?? PAUSE_MS, pause),
    polite: { stopped: false }
  }
}

type Net = { ok: true; bytes: Uint8Array } | { ok: false; reason: Problem }

function isRedirectError(error: unknown): boolean {
  const e = error as { message?: unknown; cause?: { message?: unknown } } | null
  return /redirect/i.test(`${String(e?.message ?? '')} ${String(e?.cause?.message ?? '')}`)
}

/** One GET from the Libretro host. Any redirect is refused. Reads at most `maxBytes`. */
async function getBytes(rt: Runtime, url: string, maxBytes: number, timeoutMs: number, signal?: AbortSignal): Promise<Net> {
  if (!isLibretroAddress(url)) return { ok: false, reason: 'failed' }
  if (signal?.aborted) return { ok: false, reason: 'cancelled' }
  if (rt.polite.stopped) return { ok: false, reason: 'stopped' }
  return rt.gate.run(async (): Promise<Net> => {
    if (signal?.aborted) return { ok: false, reason: 'cancelled' }
    if (rt.polite.stopped) return { ok: false, reason: 'stopped' }
    const timer = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timer]) : timer
    let response: Response
    try {
      response = await rt.fetch(url, { redirect: 'error', credentials: 'omit', signal: combined })
    } catch (error) {
      if (signal?.aborted) return { ok: false, reason: 'cancelled' }
      return { ok: false, reason: isRedirectError(error) ? 'redirected' : 'no-network' }
    }
    const body = response.body
    const discard = async () => {
      await body?.cancel().catch(() => {})
    }
    if (response.status === 429) {
      rt.polite.stopped = true
      await discard()
      return { ok: false, reason: 'too-many-requests' }
    }
    if (response.status >= 300 && response.status < 400) {
      await discard()
      return { ok: false, reason: 'redirected' }
    }
    if (response.status === 404) {
      await discard()
      return { ok: false, reason: 'missing' }
    }
    if (!response.ok || !body) {
      await discard()
      return { ok: false, reason: 'failed' }
    }
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) {
      await discard()
      return { ok: false, reason: 'too-big' }
    }
    try {
      const reader = body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          return { ok: false, reason: 'too-big' }
        }
        chunks.push(value)
      }
      const bytes = new Uint8Array(total)
      let at = 0
      for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.byteLength
      }
      return { ok: true, bytes }
    } catch {
      return { ok: false, reason: signal?.aborted ? 'cancelled' : 'no-network' }
    }
  })
}

// ---- Name lists, cached for a week ----

export type NameList = { ok: true; names: string[]; source: 'cache' | 'server' } | { ok: false; reason: Problem }

interface CacheFile {
  v: 1
  system: string
  kind: ArtKind
  fetched: number
  names: string[]
}

function cacheFileFor(dir: string, system: string, kind: ArtKind): string {
  const key = createHash('sha256').update(`${system}|${kind}`).digest('hex').slice(0, 40)
  return join(dir, `${key}.json`)
}

async function readCache(rt: Runtime, system: string, kind: ArtKind): Promise<string[] | null> {
  if (rt.cacheDir === null) return null
  try {
    const parsed = JSON.parse(await readFile(cacheFileFor(rt.cacheDir, system, kind), 'utf8')) as Partial<CacheFile>
    const fresh = typeof parsed.fetched === 'number' && rt.now() - parsed.fetched < CACHE_MS && rt.now() >= parsed.fetched
    const good =
      parsed.v === 1 &&
      parsed.system === system &&
      parsed.kind === kind &&
      Array.isArray(parsed.names) &&
      parsed.names.every((n) => typeof n === 'string')
    return fresh && good ? (parsed.names as string[]) : null
  } catch {
    return null
  }
}

async function writeCache(rt: Runtime, system: string, kind: ArtKind, names: string[]): Promise<void> {
  if (rt.cacheDir === null) return
  try {
    await mkdir(rt.cacheDir, { recursive: true })
    const file = cacheFileFor(rt.cacheDir, system, kind)
    const data: CacheFile = { v: 1, system, kind, fetched: rt.now(), names }
    const temp = `${file}.${createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 8)}.tmp`
    await writeFile(temp, JSON.stringify(data), 'utf8')
    await rename(temp, file)
  } catch {
    // The cache is only a convenience. A failed write means the next run asks the server again.
  }
}

/** The picture names for one console and kind: from the cache when fresh, else from the server. Never throws. */
export async function loadNames(rt: Runtime, system: string, kind: ArtKind, signal?: AbortSignal): Promise<NameList> {
  const cached = await readCache(rt, system, kind)
  if (cached) return { ok: true, names: cached, source: 'cache' }
  const got = await getBytes(rt, listAddress(system, kind), MAX_LIST_BYTES, LIST_MS, signal)
  if (!got.ok) return { ok: false, reason: got.reason }
  const names = parseListing(Buffer.from(got.bytes).toString('utf8'))
  if (names === null) return { ok: false, reason: 'unreadable' }
  await writeCache(rt, system, kind, names)
  return { ok: true, names, source: 'server' }
}

// ---- Matching ----

export type Match = { kind: 'exact'; name: string } | { kind: 'title'; name: string; region: string | null } | { kind: 'ambiguous' }

function stripExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/**
 * The picture for one game from a console's names. In order:
 * 1. The file name without its extension, after Libretro's rule for replaced characters: exact.
 * 2. The same clean title and tags as the game's shown title, in any region. Only offered, never chosen for the person.
 *    When two candidates are equally good, nothing is offered.
 */
export function matchPicture(index: ArtListIndex, fileName: string, title: string, folder: string): Match | null {
  const exactName = libretroName(stripExtension(fileName))
  const exact = index.exact.get(exactName)
  if (exact !== undefined) return { kind: 'exact', name: exact }

  const file = describeName(fileName, folder)
  if (file.titleKey === '') return null
  const shown = describeName(`${title}.png`, '')
  if (shown.titleKey !== file.titleKey || !sameList(shown.differences, file.differences)) return null
  const key = [file.titleKey, ...file.differences].join('\u0000')
  const candidates = index.byTitle.get(key)
  if (!candidates || candidates.length === 0) return null
  const best = candidates[0]!
  if (candidates.length > 1 && candidates[1]!.rank === best.rank) return { kind: 'ambiguous' }
  return { kind: 'title', name: best.name, region: best.region }
}

// ---- Scan: which games lack a picture, and what the server has for them ----

export interface ScanRow {
  gameId: string
  title: string
  consoleFolder: string
  consoleName: string
  /** Exact: chosen by default. Title: another region or version, off until the person ticks it. */
  match: { kind: 'exact' | 'title'; picture: string; ticked: boolean } | { kind: 'ambiguous' } | null
  problem: Problem | null
}

export interface ConsoleStatus {
  folder: string
  name: string
  games: number
  problem: Problem | null
}

interface PlanPick {
  folder: string
  consoleName: string
  rest: string
  fileName: string
  title: string
  picture: string | null
}

interface PlanList {
  system: string
  located: Located
  version: string
  names: Set<string>
}

/** Everything apply needs, kept by the main process between the look-up and the apply. Never sent to the window. */
export interface FindPlan {
  kind: ArtKind
  driveLabel: string | null
  picks: Map<string, PlanPick>
  lists: Map<string, PlanList>
}

export type ScanOutcome =
  | { ok: true; rows: ScanRow[]; consoles: ConsoleStatus[]; stopped: boolean; plan: FindPlan }
  | { ok: false; reason: Problem }

/** Looks up pictures for every game with none on the card. Reads only: nothing on the card changes. */
export async function scanMissingPictures(
  drive: Drive,
  kind: ArtKind,
  rt: Runtime,
  options: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}
): Promise<ScanOutcome> {
  if (!checkDrive(drive).ok) return { ok: false, reason: 'no-card' }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return { ok: false, reason: 'no-partition' }
  // A new look-up is a new try: the server may be asked again, even after it asked us to slow down last time.
  rt.polite.stopped = false
  const { signal, onProgress } = options

  const library = await readLibrary(drive)
  const report = await checkArtworkWith(drive, { listFor: async () => null })
  const status = new Map(report.entries.map((e) => [e.gameId, e.status]))
  const missing = library.games.filter((g) => status.get(g.id) === 'missing')
  const byFolder = new Map<string, Game[]>()
  for (const game of missing) byFolder.set(game.consoleFolder, [...(byFolder.get(game.consoleFolder) ?? []), game])

  const plan: FindPlan = { kind, driveLabel: partitions[0]!.label, picks: new Map(), lists: new Map() }
  const rows: ScanRow[] = []
  const consoles: ConsoleStatus[] = []
  let stopped = false
  let done = 0
  const folders = [...byFolder.keys()].sort()
  for (const folder of folders) {
    const games = byFolder.get(folder)!
    const name = games[0]!.consoleName
    const fail = (problem: Problem) => {
      consoles.push({ folder, name, games: games.length, problem })
      for (const g of games) rows.push({ gameId: g.id, title: g.title, consoleFolder: folder, consoleName: name, match: null, problem })
    }
    // Once the person cancels, or the server asks us to slow down, every later console is listed with that reason.
    if (signal?.aborted || rt.polite.stopped) {
      stopped = true
      fail(signal?.aborted ? 'cancelled' : 'stopped')
      continue
    }
    const system = systemFor(folder)
    if (system === null) {
      fail('no-name')
      continue
    }
    const list = await loadNames(rt, system, kind, signal)
    if (!list.ok) {
      if (list.reason === 'cancelled' || list.reason === 'stopped' || list.reason === 'too-many-requests') stopped = true
      fail(list.reason)
      continue
    }
    const located = await locate(drive, folder)
    if (!located) {
      fail('no-list')
      continue
    }
    const bytes = await readListBytes(located.listPath)
    if (bytes === null) {
      fail('unreadable-list')
      continue
    }
    const text = strictText(bytes)
    const parsed = text === null ? null : readList(text)
    if (parsed === null) {
      fail('damaged-list')
      continue
    }
    const index = indexList({ repo: system, commit: '', names: list.names, links: {} })
    plan.lists.set(folder, { system, located, version: createHashOf(bytes), names: new Set(list.names) })
    for (const g of games) {
      const rest = g.id.slice(folder.length + 1)
      const hits = parsed.entries.filter((e: Entry) => e.path === rest)
      const match = hits.length !== 1 ? null : matchPicture(index, g.fileName, g.title, folder)
      const problem: Problem | null = hits.length === 0 ? 'no-entry' : hits.length > 1 ? 'duplicate-entry' : null
      const base = { gameId: g.id, title: g.title, consoleFolder: folder, consoleName: name }
      if (problem) rows.push({ ...base, match: null, problem })
      else if (match === null) rows.push({ ...base, match: null, problem: 'no-match' })
      else if (match.kind === 'ambiguous') rows.push({ ...base, match: { kind: 'ambiguous' }, problem: 'ambiguous' })
      else {
        plan.picks.set(g.id, { folder, consoleName: name, rest, fileName: g.fileName, title: g.title, picture: match.name })
        rows.push({ ...base, match: { kind: match.kind, picture: match.name, ticked: match.kind === 'exact' }, problem: null })
      }
      done++
      if (done % 200 === 0) onProgress?.(done, missing.length)
    }
    consoles.push({ folder, name, games: games.length, problem: null })
  }
  onProgress?.(missing.length, missing.length)
  return { ok: true, rows, consoles, stopped, plan }
}

function createHashOf(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

// ---- Thumbnails and one picture, checked ----

export interface FetchedPicture {
  bytes: Uint8Array
  type: 'png' | 'jpeg'
  width: number
  height: number
}

/**
 * One picture from the server, checked to be a real PNG or JPEG. A short text file that names another picture is a
 * shortcut, followed once. Never throws.
 */
export async function fetchPicture(
  rt: Runtime,
  system: string,
  kind: ArtKind,
  name: string,
  names: Set<string> | null,
  signal?: AbortSignal,
  hop = 0
): Promise<{ ok: true; picture: FetchedPicture } | { ok: false; reason: Problem }> {
  const got = await getBytes(rt, pictureAddress(system, kind, name), MAX_PICTURE_BYTES, PICTURE_MS, signal)
  if (!got.ok) return { ok: false, reason: got.reason }
  const size: PictureSize | null = pictureSize(got.bytes)
  if (size === null) {
    if (hop === 0 && got.bytes.length < 512 && names) {
      const target = Buffer.from(got.bytes).toString('utf8').trim().replace(/\.png$/i, '')
      if (target !== '' && target !== name && names.has(target)) return fetchPicture(rt, system, kind, target, names, signal, 1)
    }
    return { ok: false, reason: 'not-a-picture' }
  }
  return { ok: true, picture: { bytes: got.bytes, type: size.type, width: size.width, height: size.height } }
}

/** Turns a JPEG, or an over-size PNG, into a PNG no larger than MAX_SIDE. Returns null when that can't be done. */
export type Converter = (bytes: Uint8Array, width: number, height: number) => Promise<Uint8Array | null>

// ---- Apply: prepare the edits (reads and downloads only), then one change writes them ----

export interface PreparedRun {
  label: string | null
  title: string
  edits: TextEdit[]
  written: { gameId: string; title: string; consoleName: string }[]
  skipped: { gameId: string; title: string; problem: Problem }[]
  stopped: boolean
}

function isSafeRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > 200 || rel.startsWith('/') || /[\\:\u0000-\u001f]/.test(rel)) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** "images" when the console has that folder, else the console folder itself. Never creates a folder. */
async function picturesFolderRel(consoleAbs: string): Promise<string> {
  const info = await stat(join(consoleAbs, 'images')).catch(() => null)
  return info?.isDirectory() ? 'images' : '.'
}

/**
 * Downloads the chosen pictures and works out the edits for one change. Refuses the whole request on a bad choice;
 * a game that can't be done is listed as skipped and the rest go on. Cancel keeps the games already finished.
 */
export async function prepareMissingPictures(
  drive: Drive,
  plan: FindPlan,
  gameIds: unknown,
  rt: Runtime,
  convert: Converter,
  signal?: AbortSignal
): Promise<{ ok: true; run: PreparedRun } | { ok: false; reason: Problem }> {
  if (!checkDrive(drive).ok) return { ok: false, reason: 'no-card' }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return { ok: false, reason: 'no-partition' }
  const root = partitions[0]!.mountPath!
  if (partitions[0]!.label !== plan.driveLabel) return { ok: false, reason: 'no-partition' }
  if (!Array.isArray(gameIds) || gameIds.length === 0 || gameIds.length > MAX_PICTURE_BATCH) return { ok: false, reason: 'choose-games' }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const id of gameIds) {
    if (typeof id !== 'string' || seen.has(id)) return { ok: false, reason: 'choose-games' }
    const pick = plan.picks.get(id)
    if (!pick || pick.picture === null) return { ok: false, reason: 'choose-games' }
    seen.add(id)
    ids.push(id)
  }

  const skipped: PreparedRun['skipped'] = []
  const written: PreparedRun['written'] = []
  const label = partitions[0]!.label
  const title = `Find missing pictures: ${ids.length} ${ids.length === 1 ? 'picture' : 'pictures'}`

  // 1. Each list must still be the one the look-up read.
  const texts = new Map<string, { text: string; version: string }>()
  for (const folder of new Set(ids.map((id) => plan.picks.get(id)!.folder))) {
    const list = plan.lists.get(folder)
    const bytes = list ? await readListBytes(list.located.listPath) : null
    const text = bytes === null ? null : strictText(bytes)
    if (!list || bytes === null || text === null || readList(text) === null) continue
    if (createHashOf(bytes) !== list.version) continue
    texts.set(folder, { text, version: list.version })
  }

  // 2. Download and check each picture, two at a time, and stop at the first Cancel.
  let total = 0
  const pictures = new Map<string, { bytes: Uint8Array }>()
  await Promise.all(
    ids.map(async (id) => {
      const pick = plan.picks.get(id)!
      const list = plan.lists.get(pick.folder)
      if (!list) return skip(id, 'changed-since-preview')
      if (!texts.has(pick.folder)) return skip(id, 'changed-since-preview')
      if (signal?.aborted) return skip(id, 'cancelled')
      const got = await fetchPicture(rt, list.system, plan.kind, pick.picture!, list.names, signal)
      if (!got.ok) return skip(id, got.reason)
      let png: Uint8Array | null = got.picture.bytes
      const needsWork = got.picture.type !== 'png' || Math.max(got.picture.width, got.picture.height) > MAX_SIDE
      if (needsWork) {
        png = await convert(got.picture.bytes, got.picture.width, got.picture.height)
        if (png === null) return skip(id, 'not-a-picture')
      }
      const after = pictureSize(png)
      if (!after || after.type !== 'png' || Math.max(after.width, after.height) > MAX_SIDE) return skip(id, 'not-a-picture')
      if (total + png.length > MAX_RUN_BYTES) return skip(id, 'too-much')
      total += png.length
      pictures.set(id, { bytes: png })
    })
  )

  function skip(id: string, problem: Problem): void {
    const pick = plan.picks.get(id)
    skipped.push({ gameId: id, title: pick?.title ?? id, problem })
  }

  // 3. New file names, the list text with each game's picture set, then the edits: pictures first, then lists.
  const edits: TextEdit[] = []
  const usedNames = new Set<string>()
  const newText = new Map<string, string>()
  const consoleAbsOf = (folder: string) => join(root, plan.lists.get(folder)!.located.dir)
  const imagesRel = new Map<string, string>()
  for (const id of ids) {
    const found = pictures.get(id)
    if (!found) continue
    const pick = plan.picks.get(id)!
    const list = plan.lists.get(pick.folder)!
    if (!imagesRel.has(pick.folder)) imagesRel.set(pick.folder, await picturesFolderRel(consoleAbsOf(pick.folder)))
    const stem = posix.basename(pick.rest).replace(/\.[^./]*$/, '') || 'picture'
    const dir = imagesRel.get(pick.folder)!
    let rel = posix.join(dir, `${stem}.png`)
    const taken = async (r: string) => usedNames.has(r) || (await statOrNull(join(consoleAbsOf(pick.folder), ...r.split('/'))))
    if (await taken(rel)) rel = posix.join(dir, `${stem}-${createHash('sha256').update(id + Date.now() + Math.random()).digest('hex').slice(0, 6)}.png`)
    if (!isSafeRel(rel) || (await taken(rel))) {
      skip(id, 'bad-name')
      pictures.delete(id)
      continue
    }
    usedNames.add(rel)
    const current = newText.get(pick.folder) ?? texts.get(pick.folder)!.text
    const parsed = readList(current)!
    const hits = parsed.entries.filter((e: Entry) => e.path === pick.rest)
    if (hits.length !== 1) {
      skip(id, hits.length === 0 ? 'no-entry' : 'duplicate-entry')
      pictures.delete(id)
      continue
    }
    const next = pointAt(current, hits[0]!, `./${rel}`)
    const check = next === null ? null : readList(next)
    const after = check?.entries.find((e: Entry) => e.path === pick.rest)
    if (next === null || !check || check.entries.length !== parsed.entries.length || !after || normalisePath(after.children.find((c) => c.name === 'image')?.value ?? '') !== rel) {
      skip(id, 'damaged-list')
      pictures.delete(id)
      continue
    }
    newText.set(pick.folder, next)
    edits.push({ path: `${list.located.dir}/${rel}`, next: Buffer.from(pictures.get(id)!.bytes), expectSha: null })
    written.push({ gameId: id, title: pick.title, consoleName: pick.consoleName })
  }
  const listEdits: TextEdit[] = []
  for (const [folder, text] of newText) {
    const list = plan.lists.get(folder)!
    listEdits.push({ path: `${list.located.dir}/${list.located.listName}`, next: Buffer.from(text, 'utf8'), expectSha: texts.get(folder)!.version })
  }
  if (written.length === 0) return { ok: true, run: { label, title, edits: [], written, skipped, stopped: signal?.aborted === true } }
  return {
    ok: true,
    run: { label, title, edits: [...edits, ...listEdits], written, skipped, stopped: signal?.aborted === true }
  }
}

async function statOrNull(abs: string): Promise<boolean> {
  return (await stat(abs).catch(() => null)) !== null
}

/** Writes the prepared edits as one change. Undo takes back the whole run. */
export async function writePreparedRun(drive: Drive, run: PreparedRun): Promise<ApplyOutcome> {
  return applyPictureBatch(drive, { label: run.label, title: run.title, edits: run.edits })
}
