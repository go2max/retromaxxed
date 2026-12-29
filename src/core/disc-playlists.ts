import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { allConsoles, type ConsoleInfo } from './consoles'
import { isSaveFileName } from './saves'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import { scanGameList, setGameTags, type GameListEntry } from './gamelist-edit'
import type { Drive } from './types'

/*
 * Finds games that are split over several discs (Game (Disc 1).cue, Game (Disc 2).cue) and plans one .m3u
 * playlist for each set. Only reads. Writing goes through applyEdits in changes.ts, from the tool.
 *
 * Nothing is guessed: a set is offered only when its discs are numbered 1 to N in one folder, are all the same
 * kind of file, and have the same name apart from the disc number. Anything else is listed as "check this one".
 */

const PLAYLIST = '.m3u'
/** Same depth and skipped folders as the game listing, so both see the same files. */
const MAX_DEPTH = 6
const SKIP_FOLDERS = new Set(['images', 'videos', 'media', 'manuals', 'downloaded_images', 'savestates', 'savedata', 'ppsspp_state'])
/** Cue, GDI and playlist files are read whole. Bigger ones are not trusted. */
const MAX_SHEET_BYTES = 1024 * 1024
const MAX_TITLE = 200
/** Disc number tags such as "(Disc 1)", "[Disk 2]" or "(CD 3)". Only the first one counts. */
const DISC_TAG = /[([]\s*(?:disc|disk|cd)\s*(\d{1,2})\s*[)\]]/i
const SHEET_EXT = new Set(['.cue', '.gdi'])
/** A game list over this size is not trusted, so its discs are reported as "couldn't be read". */
const MAX_GAMELIST_BYTES = 16 * 1024 * 1024
export const GAMELIST = 'gamelist.xml'
const ZIPPED = new Set(['.zip', '.7z'])

export type SetState = 'ready' | 'already' | 'missing' | 'other-exists' | 'check'

/** One proposed playlist, or one set that needs a person to look at it. Names only: no computer paths. */
export interface DiscSet {
  /** Which games partition it is on. Null when the card has one partition with no label. */
  partition: string | null
  /** Card folder of the console, such as "psx". */
  folder: string
  consoleName: string
  /** Folder inside the console folder the discs and the playlist sit in. "" for the console folder itself. */
  dir: string
  /** The game's name without the disc tag, as written on disc 1 (or the first disc found). */
  title: string
  /** The playlist's file name, such as "Game (USA).m3u". */
  playlist: string
  /** Disc file names in play order. For "check" sets, every file that was looked at. */
  discs: string[]
  state: SetState
  /** Plain sentence for the person. */
  note: string
  /** Save files that follow a disc's name, which may stop showing under the playlist. */
  saves: string[]
  /** Exact bytes the playlist will hold, for "ready" sets. Null otherwise. */
  content: string | null
  /** Disc names whose single-disc entry in gamelist.xml will be hidden, for "ready" sets. */
  hides: string[]
  /** Plain sentence about the menu entries: what is hidden, and what is left showing and why. "" otherwise. */
  hideNote: string
}

/** What is known about the console's gamelist.xml. Read once per console folder during a scan. */
export type GameListRead =
  | { status: 'missing' }
  | { status: 'unreadable' }
  | { status: 'ok'; text: string; raw: Buffer; byPath: Map<string, GameListEntry[]> }

export interface DiscScan {
  sets: DiscSet[]
  /** Plain sentences about anything that couldn't be read. */
  notes: string[]
}

export interface FileRec {
  name: string
  /** Folder inside the console folder, "" for the top. */
  dir: string
  /** Path inside the console folder, lower case. */
  key: string
  /** Lower-case name without its last extension. */
  stem: string
  /** Lower-case name. */
  lname: string
  ext: string
  abs: string
}

interface Candidate {
  file: FileRec
  number: number | null
  base: string
}

/** Finds every disc set on the card. Empty for a drive that fails the safety check. */
export async function scanDiscSets(drive: Drive): Promise<DiscScan> {
  if (!checkDrive(drive).ok) return { sets: [], notes: [] }
  const notes: string[] = []
  const sets: DiscSet[] = []
  for (const partition of gamesPartitions(drive)) {
    if (!partition.mountPath) continue
    sets.push(...(await scanPartition(partition.mountPath, partition.label, notes)))
  }
  return { sets, notes: [...new Set(notes)] }
}

/** The card path of a set's playlist. Used to match a fresh scan with an earlier preview. */
export function playlistPath(set: DiscSet): string {
  return posix.join(set.folder, set.dir, set.playlist)
}

/** Splits a file name into its disc number (null when there is none) and the name without the disc tag. */
export function discInfo(name: string): { number: number | null; base: string } {
  const ext = extOf(name)
  const stem = name.slice(0, name.length - ext.length)
  const match = DISC_TAG.exec(stem)
  if (!match) return { number: null, base: collapse(stem) }
  const number = Number(match[1])
  const rest = stem.slice(0, match.index) + ' ' + stem.slice(match.index + match[0].length)
  return { number: number >= 1 ? number : null, base: collapse(rest) }
}

async function scanPartition(root: string, label: string | null, notes: string[]): Promise<DiscSet[]> {
  let top
  try {
    top = await readdir(root, { withFileTypes: true })
  } catch {
    notes.push("The games partition couldn't be read.")
    return []
  }
  const folders = new Map<string, string>()
  for (const entry of top) {
    if (entry.isDirectory()) folders.set(entry.name.toLowerCase(), entry.name)
  }
  const out: DiscSet[] = []
  for (const info of allConsoles()) {
    // Only consoles whose folder accepts playlists.
    if (!info.extensions.includes(PLAYLIST)) continue
    const folder = folders.get(info.folder)
    if (!folder) continue
    out.push(...(await scanConsole(join(root, folder), folder, info, label, notes)))
  }
  return out
}

async function scanConsole(abs: string, folder: string, info: ConsoleInfo, label: string | null, notes: string[]): Promise<DiscSet[]> {
  const files: FileRec[] = []
  if (!(await walk(abs, '', 0, files))) {
    notes.push(`${info.name} couldn't be read.`)
    return []
  }
  const byDir = new Map<string, FileRec[]>()
  for (const file of files) byDir.set(file.dir, [...(byDir.get(file.dir) ?? []), file])
  const gamelist = await readGameList(join(abs, GAMELIST))

  // Read every playlist once, so a set can be compared with the one already on the card.
  const playlistText = new Map<string, string | null>()
  for (const file of files) {
    if (file.ext === PLAYLIST) playlistText.set(file.key, await readText(file.abs))
  }

  const groups: { dir: string; key: string; members: Candidate[]; folderFiles: FileRec[] }[] = []
  for (const [dir, list] of byDir) {
    const named = await referencedBy(list, dir)
    const byKey = new Map<string, (typeof groups)[number]>()
    for (const file of list) {
      if (file.ext === PLAYLIST || !info.extensions.includes(file.ext)) continue
      if (isSaveFileName(file.name) || named.has(file.key)) continue
      const { number, base } = discInfo(file.name)
      const key = base.toLowerCase()
      const group = byKey.get(key) ?? { dir, key, members: [], folderFiles: list }
      group.members.push({ file, number, base })
      byKey.set(key, group)
    }
    groups.push(...byKey.values())
  }

  // The same game in more than one folder is never chosen.
  const foldersPerKey = new Map<string, Set<string>>()
  for (const g of groups) {
    if (!g.members.some((m) => m.number !== null)) continue
    foldersPerKey.set(g.key, (foldersPerKey.get(g.key) ?? new Set<string>()).add(g.dir))
  }

  const sets: DiscSet[] = []
  for (const group of groups) {
    if (!group.members.some((m) => m.number !== null)) continue
    const built = decide(group, foldersPerKey.get(group.key)!.size > 1, playlistText, folder, info, label, gamelist)
    if (built) sets.push(built)
  }
  return sets
}

/** Works out one group's state and, when it is a clean set, the playlist it would get. */
function decide(
  group: { dir: string; members: Candidate[]; folderFiles: FileRec[] },
  sameGameInOtherFolders: boolean,
  playlistText: Map<string, string | null>,
  folder: string,
  info: ConsoleInfo,
  label: string | null,
  gamelist: GameListRead
): DiscSet | null {
  const members = [...group.members].sort(
    (a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.file.name.localeCompare(b.file.name)
  )
  const numbered = members.filter((m) => m.number !== null)
  const names = members.map((m) => m.file.name)
  const title = numbered[0]!.base
  const playlist = `${title}${PLAYLIST}`
  const saves = savesFor(members, group.folderFiles)
  const base = { partition: label, folder, consoleName: info.name, dir: group.dir, title, playlist, discs: names, saves }
  const check = (note: string): DiscSet => ({ ...base, state: 'check', note, content: null, hides: [], hideNote: '' })

  const unnumbered = members.find((m) => m.number === null)
  if (unnumbered) return check(`${unnumbered.file.name} has no disc number, so it can't be placed. Not chosen.`)
  const numbers = numbered.map((m) => m.number!)
  const dupe = numbers.find((n, i) => numbers.indexOf(n) !== i)
  if (dupe !== undefined) return check(`Two files are disc ${dupe}. Not chosen.`)
  const kinds = [...new Set(members.map((m) => m.file.ext))]
  if (kinds.length > 1) return check(`The discs are different kinds of file (${kinds.join(', ')}). Not chosen.`)
  if (numbers.length === 1 && numbers[0] === 1) return null
  if (ZIPPED.has(kinds[0]!)) return check('The discs are zipped. Emulators usually can\'t open those from a playlist, so extract them first. Not chosen.')
  const gap = numbers.findIndex((n, i) => n !== i + 1)
  if (gap !== -1 || numbers.length < 2) return check(`Disc ${gap === -1 ? 1 : gap + 1} is missing. No playlist is made.`)
  if (sameGameInOtherFolders) return check('The same game has discs in more than one folder. Not chosen.')
  if (!title.trim() || title.length > MAX_TITLE) return check('The game name is empty or too long. Not chosen.')
  if (names.some((n) => /[\r\n]/.test(n))) return check('A file name has a line break in it. Not chosen.')

  const existing = group.folderFiles.find((f) => f.lname === playlist.toLowerCase())
  if (existing) return { ...base, ...compareExisting(existing, names, group.folderFiles, playlistText), hides: [], hideNote: '' }
  const plan = hidePlan(names, group.dir, gamelist)
  return {
    ...base,
    state: 'ready',
    note: `Joins ${names.length} discs into one entry.`,
    content: names.join('\n') + '\n',
    hides: plan.hides,
    hideNote: plan.note
  }
}

/** Which disc entries in gamelist.xml would be hidden. Never adds an entry: a disc without one is said so. */
export function hidePlan(names: string[], dir: string, gamelist: GameListRead): { hides: string[]; note: string } {
  if (gamelist.status === 'missing') {
    return { hides: [], note: 'There is no gamelist.xml here, so the discs will still show in the menu.' }
  }
  if (gamelist.status === 'unreadable') {
    return { hides: [], note: "gamelist.xml couldn't be read, so the discs will still show in the menu. Not changed." }
  }
  const hides: string[] = []
  const noEntry: string[] = []
  let alreadyHidden = 0
  for (const name of names) {
    const path = dir ? `${dir}/${name}` : name
    const mine = gamelist.byPath.get(path) ?? []
    if (mine.length === 0) noEntry.push(name)
    else if (mine.every((e) => e.hidden !== null && e.hidden.value.toLowerCase() === 'true')) alreadyHidden++
    else hides.push(name)
  }
  const parts: string[] = []
  if (hides.length > 0) parts.push(`Hides ${hides.length} single-disc ${hides.length === 1 ? 'entry' : 'entries'} in the menu, so only the playlist shows.`)
  if (alreadyHidden > 0 && hides.length === 0) parts.push('The discs are already hidden in the menu.')
  if (noEntry.length > 0) {
    parts.push(`${noEntry.join(', ')} ${noEntry.length === 1 ? 'has' : 'have'} no entry in gamelist.xml, so ${noEntry.length === 1 ? 'it' : 'they'} will still show. Not added.`)
  }
  return { hides, note: parts.join(' ') }
}

/**
 * Hides the named discs' entries in a gamelist.xml text, one edit at a time, and reports which worked. Only the
 * "hidden" tag of entries that exist and are not hidden yet is changed. Pure: the caller writes the result.
 */
export function hideInList(text: string, paths: string[]): { text: string; hidden: string[]; failed: string[] } {
  let current = text
  const hidden: string[] = []
  const failed: string[] = []
  for (const path of paths) {
    const mine = scanGameList(current).filter((e) => e.path === path)
    if (mine.length === 0 || mine.every((e) => e.hidden !== null && e.hidden.value.toLowerCase() === 'true')) continue
    const next = setGameTags(current, path, [{ tag: 'hidden', value: 'true' }])
    if (next === null) failed.push(path)
    else {
      current = next
      hidden.push(path)
    }
  }
  return { text: current, hidden, failed }
}

function groupByPath(entries: GameListEntry[]): Map<string, GameListEntry[]> {
  const out = new Map<string, GameListEntry[]>()
  for (const e of entries) out.set(e.path, [...(out.get(e.path) ?? []), e])
  return out
}

/**
 * Reads gamelist.xml for a console folder. Missing, a link, too big, or not valid UTF-8 are told apart, so a file
 * that can't be read is never taken for a missing one. Only reads.
 */
export async function readGameList(abs: string): Promise<GameListRead> {
  let info
  try {
    info = await lstat(abs)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'missing' } : { status: 'unreadable' }
  }
  if (!info.isFile() || info.size > MAX_GAMELIST_BYTES) return { status: 'unreadable' }
  try {
    const raw = await readFile(abs)
    const text = raw.toString('utf8')
    if (!Buffer.from(text, 'utf8').equals(raw)) return { status: 'unreadable' }
    return { status: 'ok', text, raw, byPath: groupByPath(scanGameList(text)) }
  } catch {
    return { status: 'unreadable' }
  }
}

/** Compares a playlist already on the card with the discs. Never changes it. */
function compareExisting(
  existing: FileRec,
  names: string[],
  folderFiles: FileRec[],
  playlistText: Map<string, string | null>
): Pick<DiscSet, 'state' | 'note' | 'content'> {
  const text = playlistText.get(existing.key)
  if (text === null || text === undefined) {
    return { state: 'other-exists', note: `${existing.name} already exists and couldn't be read. Not changed.`, content: null }
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'))
  const same = lines.length === names.length && lines.every((l, i) => l.toLowerCase() === names[i]!.toLowerCase())
  if (same) return { state: 'already', note: `${existing.name} is already here and lists these discs in order. Not changed.`, content: null }
  const here = new Set(folderFiles.map((f) => f.lname))
  const missing = lines.find((l) => !here.has(l.toLowerCase()))
  if (missing !== undefined) {
    return { state: 'missing', note: `${existing.name} already exists and names a file that isn't here: ${missing}. Not changed.`, content: null }
  }
  return { state: 'other-exists', note: `${existing.name} already exists and lists something different. Not changed.`, content: null }
}

/** Saves that follow one of the set's disc names. */
function savesFor(members: Candidate[], folderFiles: FileRec[]): string[] {
  const stems = members.map((m) => m.file.stem)
  return folderFiles
    .filter((f) => isSaveFileName(f.name) && stems.some((s) => f.lname.startsWith(s + '.') || f.lname.startsWith(s + '_')))
    .map((f) => f.name)
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\s+\)/g, ')').trim()
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** Lower-case keys of files named by a cue or GDI in this folder. Those are track files, not games. */
async function referencedBy(list: FileRec[], dir: string): Promise<Set<string>> {
  const out = new Set<string>()
  for (const file of list) {
    if (!SHEET_EXT.has(file.ext)) continue
    const text = await readText(file.abs)
    if (text === null) continue
    for (const ref of sheetRefs(text, file.ext)) {
      const target = posix.normalize(dir ? `${dir}/${ref}` : ref)
      if (target.startsWith('..') || target.startsWith('/')) continue
      out.add(target.toLowerCase())
    }
  }
  return out
}

function sheetRefs(text: string, ext: string): string[] {
  const refs: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (ext === '.cue') {
      const m = /^\s*FILE\s+(?:"([^"]+)"|(\S+))/i.exec(line)
      if (m) refs.push((m[1] ?? m[2])!)
    } else {
      const tokens = line.match(/"[^"]*"|\S+/g) ?? []
      if (tokens.length >= 5 && /^\d+$/.test(tokens[0]!)) refs.push(tokens[4]!.replace(/^"|"$/g, ''))
    }
  }
  return refs.map((r) => r.trim().replace(/\\/g, '/')).filter((r) => r !== '')
}

async function readText(abs: string): Promise<string | null> {
  try {
    if ((await stat(abs)).size > MAX_SHEET_BYTES) return null
    return (await readFile(abs, 'utf8')).replace(/^\uFEFF/, '')
  } catch {
    return null
  }
}

/** Reads every regular file under a console folder, depth-limited. Links and dot names are skipped. */
export async function walk(abs: string, dir: string, depth: number, out: FileRec[]): Promise<boolean> {
  let entries
  try {
    entries = await readdir(join(abs, dir), { withFileTypes: true })
  } catch {
    return depth > 0
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
    const rel = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      if (depth >= MAX_DEPTH || SKIP_FOLDERS.has(entry.name.toLowerCase())) continue
      await walk(abs, rel, depth + 1, out)
    } else if (entry.isFile()) {
      const lname = entry.name.toLowerCase()
      const ext = extOf(entry.name)
      out.push({
        name: entry.name,
        dir,
        key: rel.toLowerCase(),
        stem: ext ? lname.slice(0, lname.length - ext.length) : lname,
        lname,
        ext,
        abs: join(abs, rel)
      })
    }
  }
  return true
}
