import { readdir, readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { allConsoles, type ConsoleInfo } from './consoles'
import { isSaveFileName } from './saves'
import type { Game } from './types'

/** How many folder levels below a console folder are read. The console folder itself is level 0. */
export const MAX_WALK_DEPTH = 6
/** Folders that hold artwork, videos, manuals and emulator state, never games. Compared in lower case. */
const SKIP_FOLDERS = new Set([
  'images', 'videos', 'media', 'manuals', 'downloaded_images', 'savestates', 'savedata', 'ppsspp_state'
])
/** Cue, GDI and M3U files are read whole. Bigger ones are not trusted and hide nothing. */
const MAX_LIST_BYTES = 1024 * 1024
/** A game list bigger than this is treated as broken. */
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
/** Files are checked this many at a time, so a big folder stays quick. */
const STAT_BATCH = 32
/** Game lists and playlists are opened this many at a time. Results keep the order of the files. */
export const OPEN_AT_ONCE = 8

/** One regular file inside a console folder. Only ever read, never changed. */
interface Entry {
  name: string
  /** Path inside the console folder, with "/" separators, original case. */
  rel: string
  /** Lower-case rel, used for lookups. */
  key: string
  /** Lower-case folder part of rel, "" for the console folder itself. */
  dir: string
  /** Lower-case name without its last extension. */
  stem: string
  /** Lower-case name, for save-name matching. */
  lname: string
  /** Lower-case last extension with its dot, "" when there is none. */
  ext: string
  abs: string
  size: number
  /** Last change time in ms, from the same stat as size. */
  mtimeMs: number
}

/** One file of a game, as a path from the games partition. */
export interface ListedFile {
  /** Path from the games partition, with "/" on every computer. */
  path: string
  size: number
  mtimeMs: number
}

export interface PartitionListing {
  games: Game[]
  /** Plain sentences about anything that couldn't be read. Not de-duplicated. */
  notes: string[]
  /**
   * Only when `files` is asked for. Keyed by Game.id (without any partition label): the game's own
   * file first, then every file it hides. Used by the set-aside planner.
   */
  gameFiles?: Map<string, ListedFile[]>
  /** How many files the card would not give a size for. They are left out of `games`, and each one is a read error. */
  unreadableFiles: number
}

export interface ListOptions {
  titles: boolean
  files?: boolean
  /**
   * Names only: no file is checked for its size, no reference file is read, and no unreadable count is made.
   * Sizes come out as 0. Used for the quick first look at a card; the full listing is still the one that decides.
   */
  quick?: boolean
  /** Filled in when given: the milliseconds spent walking folders and opening files (game lists, playlists). Measuring only. */
  timings?: ListTimings
}

export interface ListTimings {
  walkMs: number
  openMs: number
}

/**
 * Lists every game in one games partition (the folder that holds console folders such as gba/ and psx/).
 * Only reads. Throws if the partition folder itself can't be listed; callers decide what to say.
 * `titles: false` skips reading game lists, for quick counts.
 * `files: true` also returns the files each game uses (see PartitionListing.gameFiles).
 */
export async function listGamesIn(root: string, options: ListOptions): Promise<PartitionListing> {
  const entries = await readdir(root, { withFileTypes: true })
  const folderNames = new Map<string, string>()
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    folderNames.set(entry.name.toLowerCase(), entry.name)
  }
  const games: Game[] = []
  const notes: string[] = []
  const gameFiles = new Map<string, ListedFile[]>()
  let unreadableFiles = 0
  for (const info of allConsoles()) {
    const folder = await cardFolderFor(root, info, folderNames)
    if (!folder) continue
    const listing = await listConsole(join(root, ...folder.split('/')), folder, info, options)
    games.push(...listing.games)
    notes.push(...listing.notes)
    unreadableFiles += listing.unreadable
    for (const [id, files] of listing.files) gameFiles.set(id, files)
  }
  games.sort((a, b) => a.consoleFolder.localeCompare(b.consoleFolder) || a.id.localeCompare(b.id))
  return options.files ? { games, notes, gameFiles, unreadableFiles } : { games, notes, unreadableFiles }
}

/**
 * The folder for a known console, as the card spells it, with "/" between parts (such as "PICO-8/carts"), or null
 * when the card has no such folder. Each part is matched without regard to letter case. Only reads directory names.
 */
export async function cardFolderFor(
  root: string,
  info: ConsoleInfo,
  topNames: Map<string, string>
): Promise<string | null> {
  const [head, nested] = info.folder.split('/')
  const first = topNames.get(head ?? '')
  if (first === undefined) return null
  if (nested === undefined) return first
  const entries = await readdir(join(root, first), { withFileTypes: true }).catch(() => null)
  if (!entries) return null
  const second = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === nested)
  return second ? `${first}/${second.name}` : null
}

/** Lists one console folder. `folder` is the folder's name on the card. */
async function listConsole(
  abs: string,
  folder: string,
  info: ConsoleInfo,
  options: ListOptions
): Promise<{ games: Game[]; notes: string[]; files: [string, ListedFile[]][]; unreadable: number }> {
  const notes: string[] = []
  const listed: [string, ListedFile[]][] = []
  const unreadable = `${info.name} couldn't be read.`
  const files: Entry[] = []
  const walkStart = performance.now()
  const walk = await walkFolder(abs, '', 0, files)
  if (options.timings) options.timings.walkMs += performance.now() - walkStart
  if (walk === 'root-unreadable') return { games: [], notes: [unreadable], files: listed, unreadable: 0 }
  if (walk === 'partly-unreadable') notes.push(unreadable)
  const { sized, failed } = options.quick ? { sized: files.map((f) => ({ ...f, size: 0, mtimeMs: 0 })), failed: 0 } : await withSizes(files)
  if (failed > 0) notes.push(`${failed === 1 ? '1 file' : `${failed} files`} in ${info.name} couldn't be read, so ${failed === 1 ? 'it is' : 'they are'} left out.`)

  const byKey = new Map(sized.map((f) => [f.key, f]))
  const openStart = performance.now()
  const edges = buildEdges(sized, byKey, options.quick ? new Map() : await readReferences(sized))
  const hidden = new Set<string>()
  for (const f of sized) {
    if (!edges.has(f.key)) continue
    for (const t of closure(f, edges)) hidden.add(t.key)
  }

  const saves = new Map<string, Entry[]>()
  for (const f of sized) {
    if (!isSaveFileName(f.name)) continue
    const list = saves.get(f.dir) ?? []
    list.push(f)
    saves.set(f.dir, list)
  }

  const titles = options.titles ? await readGameList(byKey, info, notes) : new Map<string, string>()
  if (options.timings) options.timings.openMs += performance.now() - openStart

  const games: Game[] = []
  for (const f of sized) {
    if (hidden.has(f.key) || isSaveFileName(f.name)) continue
    if (!info.extensions.some((ext) => f.lname.endsWith(ext))) continue
    const hides = closure(f, edges)
    let bytes = f.size
    for (const t of hides) bytes += t.size
    const dirSaves = saves.get(f.dir) ?? []
    const hasSave = dirSaves.some(
      (s) => s.lname.startsWith(f.stem + '.') || s.lname.startsWith(f.stem + '_')
    )
    const id = `${folder}/${f.rel}`
    games.push({
      id,
      consoleFolder: folder,
      consoleName: info.name,
      fileName: f.name,
      title: titles.get(f.key) ?? stripExtension(f.name),
      bytes,
      hasSave
    })
    if (options.files) {
      const own = [f, ...hides].map((e): ListedFile => ({
        path: `${folder}/${e.rel}`,
        size: e.size,
        mtimeMs: e.mtimeMs
      }))
      listed.push([id, own])
    }
  }
  return { games, notes, files: listed, unreadable: failed }
}

/** Reads folders below `abs`. Returns what went wrong, if anything. */
async function walkFolder(
  abs: string,
  dir: string,
  depth: number,
  out: Entry[]
): Promise<'ok' | 'root-unreadable' | 'partly-unreadable'> {
  let entries
  try {
    entries = await readdir(join(abs, dir), { withFileTypes: true })
  } catch {
    return depth === 0 ? 'root-unreadable' : 'partly-unreadable'
  }
  let status: 'ok' | 'partly-unreadable' = 'ok'
  for (const entry of entries) {
    // Dot names include Mac "._" leftovers.
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (depth >= MAX_WALK_DEPTH || SKIP_FOLDERS.has(entry.name.toLowerCase())) continue
      const child = await walkFolder(abs, rel, depth + 1, out)
      if (child !== 'ok') status = 'partly-unreadable'
    } else if (entry.isFile()) {
      out.push(makeEntry(entry.name, rel, join(abs, rel)))
    }
  }
  return status
}

function makeEntry(name: string, rel: string, abs: string): Entry {
  const lname = name.toLowerCase()
  const dot = lname.lastIndexOf('.')
  const slash = rel.lastIndexOf('/')
  return {
    name,
    rel,
    key: rel.toLowerCase(),
    dir: slash < 0 ? '' : rel.slice(0, slash).toLowerCase(),
    stem: dot > 0 ? lname.slice(0, dot) : lname,
    lname,
    ext: dot > 0 ? lname.slice(dot) : '',
    abs,
    size: 0,
    mtimeMs: 0
  }
}

/** Fills in each file's size, a batch at a time. Files that can't be stat'd are dropped. */
async function withSizes(files: Entry[]): Promise<{ sized: Entry[]; failed: number }> {
  const out: Entry[] = []
  let failed = 0
  for (let i = 0; i < files.length; i += STAT_BATCH) {
    const batch = files.slice(i, i + STAT_BATCH)
    // A file that vanished is simply gone. Any other error means the card could not say what the file is.
    const infos = await Promise.all(
      batch.map((f) =>
        stat(f.abs).then(
          (info) => info,
          (error: NodeJS.ErrnoException) => {
            if (error?.code !== 'ENOENT') failed++
            return null
          }
        )
      )
    )
    batch.forEach((f, j) => {
      const info = infos[j]
      if (info?.isFile()) out.push({ ...f, size: info.size, mtimeMs: info.mtimeMs })
    })
  }
  return { sized: out, failed }
}

/** Turns a reference written in a playlist or disc sheet into a lower-case path, or null if it leaves the console folder. */
function insideKey(fromDir: string, ref: string): string | null {
  const r = ref.trim().replace(/\\/g, '/')
  if (!r || r.startsWith('/') || /^[a-z]:/i.test(r)) return null
  const joined = posix.normalize(fromDir ? `${fromDir}/${r}` : r)
  if (joined === '.' || joined === '..' || joined.startsWith('../') || joined.startsWith('/')) return null
  return joined.toLowerCase()
}

/** Names the file references in each .m3u, .cue and .gdi. Keys are relative to the console folder. */
async function readReferences(files: Entry[]): Promise<Map<string, string[]>> {
  const refs = new Map<string, string[]>()
  const lists = files.filter((f) => (f.ext === '.m3u' || f.ext === '.cue' || f.ext === '.gdi') && f.size <= MAX_LIST_BYTES)
  const texts = await mapInOrder(lists, OPEN_AT_ONCE, (f) => readFile(f.abs, 'utf8').catch(() => null))
  for (const [i, f] of lists.entries()) {
    const text = texts[i]!
    if (text === null) continue
    const found: string[] = []
    for (const line of text.split(/\r?\n/)) {
      if (f.ext === '.m3u') {
        const t = line.trim()
        if (t && !t.startsWith('#')) found.push(t)
      } else if (f.ext === '.cue') {
        const m = /^\s*FILE\s+(?:"([^"]+)"|(\S+))/i.exec(line)
        if (m) found.push((m[1] ?? m[2])!)
      } else {
        const tokens = line.match(/"[^"]*"|\S+/g) ?? []
        if (tokens.length >= 5 && /^\d+$/.test(tokens[0]!)) found.push(tokens[4]!.replace(/^"|"$/g, ''))
      }
    }
    refs.set(f.key, found)
  }
  return refs
}

/**
 * Runs `work` on every item, at most `limit` at a time. The results come back in the order of the items, whichever
 * finishes first. Exported so the test can check the limit and the order.
 */
export async function mapInOrder<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const at = next++
      out[at] = await work(items[at]!)
    }
  })
  await Promise.all(lanes)
  return out
}

/**
 * "Hides" links: a file points at the files it hides. A playlist points at its discs, a cue or GDI at
 * its tracks, a .ccd or cue at .img/.sub/.bin with the same name, and a .mdf at its .mds.
 */
function buildEdges(
  files: Entry[],
  byKey: Map<string, Entry>,
  refs: Map<string, string[]>
): Map<string, Entry[]> {
  const byStem = new Map<string, Entry[]>()
  for (const f of files) {
    const k = `${f.dir}\u0000${f.stem}`
    byStem.set(k, [...(byStem.get(k) ?? []), f])
  }
  const edges = new Map<string, Entry[]>()
  const add = (from: Entry, to: Entry) => {
    if (to.key === from.key) return
    const list = edges.get(from.key) ?? []
    if (!list.some((e) => e.key === to.key)) list.push(to)
    edges.set(from.key, list)
  }
  for (const f of files) {
    for (const ref of refs.get(f.key) ?? []) {
      const target = insideKey(f.dir, ref)
      const hit = target === null ? undefined : byKey.get(target)
      if (hit) add(f, hit)
    }
    const siblings = byStem.get(`${f.dir}\u0000${f.stem}`) ?? []
    if (f.ext === '.cue' || f.ext === '.gdi' || f.ext === '.ccd') {
      for (const s of siblings) if (s !== f && ['.img', '.sub', '.bin'].includes(s.ext)) add(f, s)
    }
    if (f.ext === '.mdf') {
      for (const s of siblings) if (s.ext === '.mds') add(f, s)
    }
  }
  return edges
}

/** Every file a file hides, directly or through other hidden files. */
function closure(start: Entry, edges: Map<string, Entry[]>): Entry[] {
  const seen = new Set<string>([start.key])
  const out: Entry[] = []
  const queue: Entry[] = [start]
  while (queue.length > 0) {
    const current = queue.pop()!
    for (const next of edges.get(current.key) ?? []) {
      if (seen.has(next.key)) continue
      seen.add(next.key)
      out.push(next)
      queue.push(next)
    }
  }
  return out
}

/** Titles from the console's gamelist.xml, keyed by lower-case path. Missing is quiet; broken adds a note. */
async function readGameList(
  byKey: Map<string, Entry>,
  info: ConsoleInfo,
  notes: string[]
): Promise<Map<string, string>> {
  const list = byKey.get('gamelist.xml')
  if (!list) return new Map()
  const titles = await parseGameList(list)
  if (titles === null) {
    notes.push(`The game list for ${info.name} couldn't be read, so file names are shown.`)
    return new Map()
  }
  return titles
}

const xml = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  // Only the standard entities (&amp; and friends) are decoded. Entities declared in the file are refused below.
  processEntities: true,
  htmlEntities: false
})

async function parseGameList(list: Entry): Promise<Map<string, string> | null> {
  if (list.size > MAX_GAMELIST_BYTES) return null
  const text = await readFile(list.abs, 'utf8').catch(() => null)
  if (text === null || /<!ENTITY/i.test(text)) return null
  let parsed: unknown
  try {
    parsed = xml.parse(text)
  } catch {
    return null
  }
  const root = asRecord(parsed)
  const games = asRecord(root?.gameList ?? root?.gamelist)
  if (!games) return null
  const titles = new Map<string, string>()
  for (const item of toArray(games.game)) {
    const game = asRecord(item)
    if (!game || typeof game.path !== 'string' || typeof game.name !== 'string') continue
    const name = game.name.trim()
    if (!name) continue
    const key = insideKey('', game.path.trim().replace(/^\.\//, ''))
    if (key === null || titles.has(key)) continue
    titles.set(key, name)
  }
  return titles
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function toArray(value: unknown): unknown[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

/** The file name without its last extension, as shown when there's no game list title. */
export function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}
