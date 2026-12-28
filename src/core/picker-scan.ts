/**
 * Reads the card for the Pocket Library Builder: every game with the files it needs, its game-list entry, and
 * the favourite, rating and genre the game list gives. Only reads. Nothing here writes or follows a link.
 */
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { scanGameList } from './gamelist-edit'
import { findDuplicates } from './duplicates'
import { listGamesIn, type ListedFile } from './listing'
import { isSaveFileName } from './saves'
import { withGamesPartition, gamesPartitions } from './scan'
import { consoleInfo } from './consoles'
import type { Candidate, CandidateFile } from './picker-select'
import type { Drive, Game } from './types'

/** A file the copy needs, with its path from the games partition root. */
export interface ScanFile extends CandidateFile {
  path: string
}

/** A candidate as the copy needs it: where it lives on the computer, and its game-list entry text. Never sent to the window. */
export interface PickerCandidate extends Candidate {
  root: string
  files: ScanFile[]
  /** The game's <game> element copied exactly from its console's game list, or null. */
  entry: string | null
}

export interface PickerScan {
  candidates: PickerCandidate[]
  consoles: { folder: string; name: string; games: number }[]
  /** Plain sentences about anything that couldn't be read. */
  notes: string[]
  total: number
  withoutRating: number
  withoutGenre: number
  withoutEntry: number
  /** Games partitions that were read, as their computer paths. Used only to refuse a destination on the card. */
  roots: string[]
}

const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
const ART_FOLDERS = ['images', 'downloaded_images']
const ART_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg'])
const ART_SUFFIXES = ['-image', '-thumb', '-thumbnail', '-marquee']
const ART_TAGS = ['image', 'thumbnail', 'marquee'] as const

interface EntryMeta {
  raw: string
  favourite: boolean
  rating: number | null
  genre: string | null
  art: string[]
}

function tagValue(inner: string, name: string): string | null {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(inner)
  if (!m) return null
  const value = m[1]!.trim()
  return value === '' ? null : value.replace(/&amp;/g, '&')
}

/** A path from the game list, if it stays inside the console folder. */
function insideConsole(value: string): string | null {
  const r = value.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!r || r.startsWith('/') || /^[a-z]:/i.test(r)) return null
  const n = posix.normalize(r)
  if (n === '.' || n === '..' || n.startsWith('../') || n.startsWith('/')) return null
  return n
}

/** Each game's entry, keyed by its lower-case path inside the console folder. The first entry for a path wins, as in the listing. */
function readEntries(text: string): Map<string, EntryMeta> {
  const out = new Map<string, EntryMeta>()
  for (const entry of scanGameList(text)) {
    const key = entry.path.toLowerCase()
    if (!key || out.has(key)) continue
    const inner = text.slice(entry.openEnd, entry.end)
    const rating = tagValue(inner, 'rating')
    const ratingNumber = rating === null ? NaN : Number(rating)
    const art: string[] = []
    for (const tag of ART_TAGS) {
      const v = tagValue(inner, tag)
      const rel = v === null ? null : insideConsole(v)
      if (rel) art.push(rel)
    }
    out.set(key, {
      raw: text.slice(entry.start, entry.end),
      favourite: (tagValue(inner, 'favorite') ?? '').toLowerCase() === 'true',
      rating: Number.isFinite(ratingNumber) && ratingNumber >= 0 && ratingNumber <= 1 ? ratingNumber : null,
      genre: tagValue(inner, 'genre'),
      art
    })
  }
  return out
}

/** Keeps the parts a game list needs to be copied: its own text, and nothing else. */
async function readGameList(abs: string): Promise<string | null> {
  try {
    const info = await lstat(abs)
    if (!info.isFile() || info.size > MAX_GAMELIST_BYTES) return null
    return await readFile(abs, 'utf8')
  } catch {
    return null
  }
}

/** Regular files directly inside a folder, skipping dot names and links. */
async function plainFiles(abs: string): Promise<{ name: string; abs: string; size: number }[]> {
  const names = await readdir(abs, { withFileTypes: true }).catch(() => [])
  const out: { name: string; abs: string; size: number }[] = []
  for (const e of names) {
    if (e.name.startsWith('.') || !e.isFile()) continue
    const full = join(abs, e.name)
    const info = await lstat(full).catch(() => null)
    if (info?.isFile()) out.push({ name: e.name, abs: full, size: info.size })
  }
  return out
}

/** Every regular file below a folder, for a game that is a whole folder. Links and dot names are skipped. */
async function walkFiles(abs: string, rel: string, out: { path: string; size: number }[], depth = 0): Promise<void> {
  if (depth > 12) return
  const entries = await readdir(abs, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (e.name.startsWith('.') || e.isSymbolicLink()) continue
    const full = join(abs, e.name)
    const childRel = `${rel}/${e.name}`
    if (e.isDirectory()) await walkFiles(full, childRel, out, depth + 1)
    else if (e.isFile()) {
      const info = await lstat(full).catch(() => null)
      if (info?.isFile()) out.push({ path: childRel, size: info.size })
    }
  }
}

/** Reads the card's games with the files each needs. Throws only if the card has no games partition to read. */
export async function scanForPicker(input: Drive): Promise<PickerScan> {
  const drive = await withGamesPartition(input)
  const partitions = gamesPartitions(drive).filter((p) => p.mountPath)
  const notes: string[] = []
  const found: PickerCandidate[] = []
  const consoleCounts = new Map<string, { name: string; games: number }>()
  const games: Game[] = []
  const roots: string[] = []

  for (const partition of partitions) {
    const root = partition.mountPath!
    roots.push(root)
    const prefix = partitions.length > 1 ? `${partition.label}/` : ''
    let listing
    try {
      listing = await listGamesIn(root, { titles: true, files: true })
    } catch {
      notes.push("The games partition couldn't be read.")
      continue
    }
    notes.push(...listing.notes)
    const gameFiles = listing.gameFiles ?? new Map<string, ListedFile[]>()

    // Folder games: a game in a folder of its own owns the whole folder. Folders with more than one game share theirs.
    const perFolder = new Map<string, number>()
    // A game is in a folder of its own when its path has a folder between the console folder and the file.
    const folderOf = (g: Game): string | null => {
      const parts = g.id.split('/')
      return parts.length > 2 ? `${g.consoleFolder}/${parts[1]}` : null
    }
    for (const g of listing.games) {
      const f = folderOf(g)
      if (f) perFolder.set(f, (perFolder.get(f) ?? 0) + 1)
    }

    const entriesByFolder = new Map<string, Map<string, EntryMeta>>()
    const artByFolder = new Map<string, Map<string, string[]>>()
    const dirCache = new Map<string, { name: string; abs: string; size: number }[]>()

    for (const game of listing.games) {
      const id = prefix + game.id
      games.push({ ...game, id })
    }

    for (const info of listing.games) {
      const folder = info.consoleFolder
      if (!entriesByFolder.has(folder)) {
        const text = await readGameList(join(root, folder, 'gamelist.xml'))
        entriesByFolder.set(folder, text === null ? new Map() : readEntries(text))
        artByFolder.set(folder, await artIndex(join(root, folder)))
      }
    }

    for (const game of listing.games) {
      const folder = game.consoleFolder
      const rel = game.id.slice(folder.length + 1)
      const entries = entriesByFolder.get(folder)!
      const meta = entries.get(rel.toLowerCase()) ?? null
      const id = prefix + game.id

      const files = new Map<string, ScanFile>()
      const add = (path: string, size: number) => {
        const key = prefix + path
        if (!files.has(key)) files.set(key, { key, path, size })
      }

      const top = folderOf(game)
      if (top && perFolder.get(top) === 1) {
        const everything: { path: string; size: number }[] = []
        await walkFiles(join(root, top), top, everything)
        for (const f of everything) add(f.path, f.size)
      } else {
        for (const f of gameFiles.get(game.id) ?? []) add(f.path, f.size)
      }

      // Saves: in the game's own folder, named after the game.
      const dirRel = rel.includes('/') ? `${folder}/${rel.slice(0, rel.lastIndexOf('/'))}` : folder
      const dirAbs = join(root, ...dirRel.split('/'))
      if (!dirCache.has(dirAbs)) dirCache.set(dirAbs, await plainFiles(dirAbs))
      const stem = posix.basename(rel).replace(/\.[^.]*$/, '').toLowerCase()
      let hasSave = false
      for (const s of dirCache.get(dirAbs)!) {
        const lname = s.name.toLowerCase()
        if (!isSaveFileName(s.name)) continue
        if (!(lname.startsWith(stem + '.') || lname.startsWith(stem + '_'))) continue
        hasSave = true
        add(`${dirRel}/${s.name}`, s.size)
      }

      // Art: what the game list names, and pictures in the menu's folders named after the game.
      const artPaths = new Set<string>(meta?.art ?? [])
      for (const rel2 of artByFolder.get(folder)?.get(stem) ?? []) artPaths.add(rel2)
      for (const artRel of artPaths) {
        const full = join(root, ...`${folder}/${artRel}`.split('/'))
        const info = await lstat(full).catch(() => null)
        if (info?.isFile()) add(`${folder}/${artRel}`, info.size)
      }

      const list = [...files.values()]
      const count = consoleCounts.get(folder) ?? { name: game.consoleName, games: 0 }
      count.games++
      consoleCounts.set(folder, count)
      found.push({
        id,
        title: game.title,
        consoleFolder: folder,
        consoleName: game.consoleName,
        arcade: false,
        favourite: meta?.favourite ?? false,
        rating: meta?.rating ?? null,
        genre: meta?.genre ?? null,
        hasSave,
        files: list,
        entryBytes: meta ? Buffer.byteLength(meta.raw, 'utf8') + 2 : 0,
        group: null,
        rank: 0,
        root,
        entry: meta?.raw ?? null
      })
    }
  }

  // One version per title: the same grouping the duplicate finder uses.
  const groupOf = new Map<string, { group: string; rank: number }>()
  findDuplicates(games).forEach((g, i) => g.copies.forEach((c, rank) => groupOf.set(c.game.id, { group: `g${i}`, rank })))
  for (const c of found) {
    const g = groupOf.get(c.id)
    if (g) {
      c.group = g.group
      c.rank = g.rank
    }
    c.arcade = consoleInfo(c.consoleFolder)?.arcade === true
  }

  if (partitions.length === 0) notes.push('No readable games partition was found. On a two-card handheld, games may be on the other card.')

  const consoles = [...consoleCounts.entries()]
    .map(([folder, v]) => ({ folder, name: v.name, games: v.games }))
    .sort((a, b) => a.folder.localeCompare(b.folder))
  return {
    candidates: found,
    consoles,
    notes: [...new Set(notes)],
    total: found.length,
    withoutRating: found.filter((c) => c.rating === null).length,
    withoutGenre: found.filter((c) => c.genre === null).length,
    withoutEntry: found.filter((c) => c.entry === null).length,
    roots
  }
}

/** Pictures in a console's image folders, by game name without its picture suffix. Only names are read. */
async function artIndex(consoleAbs: string): Promise<Map<string, string[]>> {
  const index = new Map<string, string[]>()
  for (const folder of ART_FOLDERS) {
    const files = await plainFiles(join(consoleAbs, folder))
    for (const f of files) {
      const dot = f.name.lastIndexOf('.')
      if (dot < 0 || !ART_EXTENSIONS.has(f.name.slice(dot).toLowerCase())) continue
      let base = f.name.slice(0, dot).toLowerCase()
      for (const suffix of ART_SUFFIXES) {
        if (base.endsWith(suffix)) {
          base = base.slice(0, -suffix.length)
          break
        }
      }
      const list = index.get(base) ?? []
      list.push(`${folder}/${f.name}`)
      index.set(base, list)
    }
  }
  return index
}
