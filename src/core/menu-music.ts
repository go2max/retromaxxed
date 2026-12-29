import { open, lstat, readdir, stat } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'
import consoleTable from '../../data/consoles.json'
import themeTable from '../../data/console-themes.json'
import { analyseThemeSounds, readThemeXml } from './themes'

/*
 * Background music for the handheld's menu: the `bgmusic` folder on the games partition. Reads the card, never
 * changes it here. Adds and removals go through src/core/changes.ts, called from src/main/tools/menu-music.ts.
 */

export const MUSIC_FOLDER = 'bgmusic'
/** The only file types the menu plays. */
export const MUSIC_TYPES = ['.mp3', '.ogg'] as const
/** Largest track the window will play. Longer tracks are still listed. */
export const MAX_PLAY_BYTES = 40 * 1024 * 1024
/** Largest single file that can be added, and the most files in one add. */
export const MAX_ADD_BYTES = 64 * 1024 * 1024
export const MAX_ADD_FILES = 50
/** Most entries listed. A folder with more is cut short and the list says so. */
export const MAX_LISTED = 5000

export type TrackStatus = 'ok' | 'wont-load' | 'not-music-type'

export interface Track {
  name: string
  bytes: number
  status: TrackStatus
  /** Plain words, shown when the track is not ok. */
  reason: string | null
}

export interface TrackList {
  /** ok: listed. no-folder: there is no bgmusic folder yet. unreadable: it could not be read. refused: the card is not allowed. */
  state: 'ok' | 'no-folder' | 'unreadable' | 'refused'
  tracks: Track[]
  totalBytes: number
  /** Folders and links inside bgmusic that are not used, counted. */
  notUsed: number
  cut: boolean
  message: string | null
}

export interface MusicAddFile {
  name: string
  bytes: number
  crc32: number
  data: Uint8Array
}

export interface AddCheck {
  accepted: MusicAddFile[]
  skipped: { name: string; reason: string }[]
  /** Why the whole batch is refused, or null. */
  refused: string | null
}

/** The one games partition's folder, or a plain reason why there isn't exactly one. */
function gamesRoot(drive: Drive): { root: string } | { refused: string } {
  const safety = checkDrive(drive)
  if (!safety.ok) return { refused: safety.reason }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) {
    return { refused: "The games partition couldn't be found, or the card has more than one. Nothing was read." }
  }
  return { root: partitions[0]!.mountPath! }
}

/** A plain file name for the music folder: no folders, no drive letters, no control characters. */
export function isMusicName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 200) return false
  if (name === '.' || name === '..') return false
  return !/[\\/:\u0000-\u001f]/.test(name)
}

function typeOf(name: string): (typeof MUSIC_TYPES)[number] | null {
  const lower = name.toLowerCase()
  return MUSIC_TYPES.find((ext) => lower.endsWith(ext)) ?? null
}

/** The first bytes of an MP3 (ID3 tag or frame sync) or Ogg file. Null when they match neither. */
export function looksLikeMusic(head: Uint8Array, type: (typeof MUSIC_TYPES)[number]): boolean {
  if (type === '.ogg') return head.length >= 4 && head[0] === 0x4f && head[1] === 0x67 && head[2] === 0x67 && head[3] === 0x53
  if (head.length >= 3 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return true
  return head.length >= 2 && head[0] === 0xff && (head[1]! & 0xe0) === 0xe0
}

async function readHead(abs: string, size: number): Promise<Uint8Array | null> {
  if (size === 0) return new Uint8Array(0)
  const handle = await open(abs, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(16, size))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** One file in a music folder, checked by its type and its first bytes. Never throws. */
async function checkTrack(dir: string, name: string): Promise<Track> {
  const type = typeOf(name)
  let bytes = 0
  try {
    bytes = (await stat(`${dir}/${name}`)).size
  } catch {
    return { name, bytes: 0, status: 'wont-load', reason: "Couldn't be read." }
  }
  if (type === null) return { name, bytes, status: 'not-music-type', reason: 'Only .mp3 and .ogg files play as menu music.' }
  if (bytes === 0) return { name, bytes, status: 'wont-load', reason: 'The file is empty.' }
  try {
    const head = await readHead(`${dir}/${name}`, bytes)
    if (head !== null && looksLikeMusic(head, type)) return { name, bytes, status: 'ok', reason: null }
    return { name, bytes, status: 'wont-load', reason: "Doesn't look like a real .mp3 or .ogg file, so it may not play." }
  } catch {
    return { name, bytes, status: 'wont-load', reason: "Couldn't be read, so it may not play." }
  }
}

/** The files and folders inside one music folder (absolute path). Links and folders are counted, not read. */
async function readFolder(dir: string, signal?: AbortSignal): Promise<{ tracks: Track[]; notUsed: number; cut: boolean } | null> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  const tracks: Track[] = []
  let notUsed = 0
  for (const entry of entries) {
    if (signal?.aborted) throw new Error('cancelled')
    if (tracks.length >= MAX_LISTED) return { tracks, notUsed, cut: true }
    if (entry.isSymbolicLink() || entry.isDirectory() || !entry.isFile()) {
      notUsed++
      continue
    }
    tracks.push(await checkTrack(dir, entry.name))
  }
  return { tracks, notUsed, cut: false }
}

/**
 * Lists the menu music folder. Only reads. A folder that can't be read says so; it is never shown as empty.
 * Each track is checked by its type and its first bytes. A file that fails is listed with the reason.
 */
export async function listMusic(drive: Drive, signal?: AbortSignal): Promise<TrackList> {
  const found = gamesRoot(drive)
  const empty = { tracks: [], totalBytes: 0, notUsed: 0, cut: false }
  if ('refused' in found) return { ...empty, state: 'refused', message: found.refused }
  const dir = `${found.root}/${MUSIC_FOLDER}`

  let info
  try {
    info = await lstat(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ...empty, state: 'no-folder', message: 'There is no bgmusic folder on the games partition yet. Adding a track creates it.' }
    }
    return { ...empty, state: 'unreadable', message: "The bgmusic folder couldn't be read. Nothing is shown as missing." }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    return { ...empty, state: 'unreadable', message: 'bgmusic is not a plain folder, so it is not read.' }
  }

  const folder = await readFolder(dir, signal)
  if (folder === null) return { ...empty, state: 'unreadable', message: "The bgmusic folder couldn't be read. Nothing is shown as missing." }
  const totalBytes = folder.tracks.reduce((sum, t) => sum + t.bytes, 0)
  return {
    state: 'ok',
    tracks: folder.tracks,
    totalBytes,
    notUsed: folder.notUsed,
    cut: folder.cut,
    message: folder.cut ? `The folder has more than ${MAX_LISTED.toLocaleString()} entries. Only the first ${MAX_LISTED.toLocaleString()} are shown.` : null
  }
}

/** The bytes of one track, for playing on the computer. Null when it can't be read or is too large. */
export async function readTrackForPlay(drive: Drive, name: string): Promise<{ bytes: Buffer; type: string } | { reason: string }> {
  const found = gamesRoot(drive)
  if ('refused' in found) return { reason: found.refused }
  if (!isMusicName(name)) return { reason: 'That track is not on the list.' }
  const type = typeOf(name)
  if (type === null) return { reason: 'Only .mp3 and .ogg files play here.' }
  const abs = `${found.root}/${MUSIC_FOLDER}/${name}`
  try {
    const info = await lstat(abs)
    if (info.isSymbolicLink() || !info.isFile()) return { reason: 'That is not a plain file, so it is not played.' }
    if (info.size > MAX_PLAY_BYTES) return { reason: 'This track is too large to play here.' }
    const handle = await open(abs, 'r')
    try {
      const buffer = Buffer.alloc(info.size)
      const { bytesRead } = await handle.read(buffer, 0, info.size, 0)
      return { bytes: buffer.subarray(0, bytesRead), type: type === '.ogg' ? 'audio/ogg' : 'audio/mpeg' }
    } finally {
      await handle.close()
    }
  } catch {
    return { reason: "The track couldn't be read." }
  }
}

/**
 * Checks files chosen to add. Refuses anything that won't play, any name that is already on the card, and anything
 * too large. Never overwrites. `existing` is the names already in the folder (lower-case compare, as exFAT does).
 */
export function checkMusicAdds(files: { name: unknown; data: unknown }[], existing: Set<string>): AddCheck {
  const check: AddCheck = { accepted: [], skipped: [], refused: null }
  if (!Array.isArray(files) || files.length === 0) return { ...check, refused: 'No files were chosen.' }
  if (files.length > MAX_ADD_FILES) return { ...check, refused: `No more than ${MAX_ADD_FILES} files can be added at once.` }
  const seen = new Set<string>()
  for (const file of files) {
    const name = typeof file.name === 'string' ? file.name : ''
    if (!isMusicName(name)) {
      check.skipped.push({ name: 'A file', reason: 'Its name has characters this app does not use, so it was left out.' })
      continue
    }
    const type = typeOf(name)
    if (type === null) {
      const dot = name.lastIndexOf('.')
      const kind = dot > 0 ? `a ${name.slice(dot).toLowerCase()} file` : 'a file with no type'
      check.skipped.push({ name, reason: `It is ${kind}. Only .mp3 and .ogg play as menu music, so it was left out.` })
      continue
    }
    if (!(file.data instanceof Uint8Array)) {
      check.skipped.push({ name, reason: "It is too large, or couldn't be read, so it was left out." })
      continue
    }
    const data = file.data
    if (data.byteLength === 0) {
      check.skipped.push({ name, reason: 'The file is empty.' })
      continue
    }
    if (data.byteLength > MAX_ADD_BYTES) {
      check.skipped.push({ name, reason: 'The file is too large for the menu, so it was left out.' })
      continue
    }
    if (!looksLikeMusic(data.subarray(0, 16), type)) {
      check.skipped.push({ name, reason: "Doesn't look like a real .mp3 or .ogg file, so it was left out." })
      continue
    }
    const key = name.toLowerCase()
    if (existing.has(key) || seen.has(key)) {
      check.skipped.push({ name, reason: 'A track with this name is already on the card. Rename the file, then add it again.' })
      continue
    }
    seen.add(key)
    const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
    check.accepted.push({ name, bytes: data.byteLength, crc32: crc32(buffer), data })
  }
  return check
}

/**
 * Names already in bgmusic (or in one console's folder inside it), lower-cased. Null when the folder exists but can't
 * be read, so an add is refused. A console folder that doesn't exist yet has no names.
 */
export async function existingMusicNames(drive: Drive, folder?: string): Promise<Set<string> | null> {
  const found = gamesRoot(drive)
  if ('refused' in found) return null
  const dir = folder === undefined ? `${found.root}/${MUSIC_FOLDER}` : `${found.root}/${MUSIC_FOLDER}/${folder}`
  try {
    const info = await lstat(dir)
    if (info.isSymbolicLink() || !info.isDirectory()) return null
    return new Set((await readdir(dir)).map((n) => n.toLowerCase()))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
    return null
  }
}

/** The card path for a track: in bgmusic, or in one console's folder inside it. Always "/" between parts. */
export function musicCardPath(name: string, folder?: string): string {
  return folder === undefined ? `${MUSIC_FOLDER}/${name}` : `${MUSIC_FOLDER}/${folder}/${name}`
}

/** The card paths for tracks to add or remove. Names must come from a list the app made. */
export function musicCardPaths(names: string[], folder?: string): string[] {
  return names.map((name) => musicCardPath(name, folder))
}

/* ---- Per console ---- */

/**
 * What plays for one console, worked out from the card only. The handheld's own settings are not on the card, so
 * "own" and "shared" are what the folders say, not what the handheld does.
 * own: its own folder has tracks. theme: its theme has music files. shared: only bgmusic's top level has tracks.
 * none: nothing. unknown: a folder couldn't be read or the theme name isn't known.
 */
export type ConsoleState = 'own' | 'theme' | 'shared' | 'none' | 'unknown'

export interface ConsoleRow {
  /** The card folder (lower case, may be "pico-8/carts"). */
  folder: string
  name: string
  /** The theme folder name the menu uses for this console, or null when it isn't known. */
  theme: string | null
  state: ConsoleState
  /** Plain words for the screen. */
  message: string
  /** Files in the console's folder inside bgmusic, checked the same way as the shared list. */
  ownTracks: Track[]
  /** Music files inside the theme folder (the theme's own music), or null when they couldn't be counted. */
  themeMusic: number | null
  /** The shared list (files directly in bgmusic) has this many tracks that play. */
  sharedPlaying: number
}

export interface ConsoleView {
  state: 'ok' | 'refused' | 'unreadable'
  rows: ConsoleRow[]
  /** Plain words about the whole view: no themes, a theme folder that couldn't be read, and so on. */
  message: string | null
}

const THEME_SCAN_LIMIT = 2000
const THEME_SCAN_DEPTH = 4
/** Keep the table's data honest: only these plain folder keys are looked up. */
const CONSOLE_KEY = /^[a-z0-9_.-]+(\/[a-z0-9_.-]+)?$/

/** The theme folder name the menu uses for a console folder, or null when the table doesn't name one. */
export function themeNameFor(folder: string): string | null {
  const table = (themeTable as { folders: Record<string, string> }).folders
  const name = Object.prototype.hasOwnProperty.call(table, folder) ? table[folder]! : null
  return name !== null && isMusicName(name) ? name : null
}

/** Music files in a theme folder, counted to a limit. Null when any part of it couldn't be read. */
async function countThemeMusic(dir: string, depth: number, budget: { left: number }): Promise<number | null> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return null
  }
  let count = 0
  for (const entry of entries) {
    budget.left--
    if (budget.left < 0) return null
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      if (depth >= THEME_SCAN_DEPTH || entry.name.startsWith('.')) continue
      const inner = await countThemeMusic(`${dir}/${entry.name}`, depth + 1, budget)
      if (inner === null) return null
      count += inner
    } else if (entry.isFile() && typeOf(entry.name) !== null) {
      count++
    }
  }
  return count
}

/**
 * The music each theme folder names in its "system" view, counted: files in a named folder, or one named file. Null
 * when a named folder couldn't be counted. A theme with no folder named counts as 0.
 */
async function themeMusicCount(root: string, theme: string): Promise<number | null> {
  const folder = `${root}/themes/${theme}`
  const sounds = analyseThemeSounds(await readThemeXml(folder))
  let total = 0
  for (const sound of sounds) {
    const abs = `${folder}/${sound.path}`
    if (sound.kind === 'directory') {
      const inside = await countThemeMusic(abs, 0, { left: THEME_SCAN_LIMIT })
      if (inside === null) return null
      total += inside
    } else {
      try {
        const info = await lstat(abs)
        if (!info.isSymbolicLink() && info.isFile() && typeOf(sound.path) !== null) total += 1
      } catch {
        // A named file that is not there plays nothing, so it counts as nothing.
      }
    }
  }
  return total
}

/** Each theme folder on the card, with the music it names (null when that couldn't be counted). */
async function themesWithMusic(root: string): Promise<{ state: 'ok' | 'no-themes' | 'unreadable'; themes: Map<string, number | null> }> {
  const themes = new Map<string, number | null>()
  const dir = `${root}/themes`
  let info
  try {
    info = await lstat(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'no-themes', themes }
    return { state: 'unreadable', themes }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return { state: 'unreadable', themes }
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { state: 'unreadable', themes }
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    themes.set(entry.name, await themeMusicCount(root, entry.name))
  }
  return { state: themes.size === 0 ? 'no-themes' : 'ok', themes }
}

/** The consoles that have a folder on the card, with what plays for each. Only reads. */
export async function consoleView(drive: Drive, signal?: AbortSignal): Promise<ConsoleView> {
  const found = gamesRoot(drive)
  if ('refused' in found) return { state: 'refused', rows: [], message: found.refused }
  const root = found.root

  const shared = await listMusic(drive, signal)
  const sharedPlaying = shared.state === 'ok' ? shared.tracks.filter((t) => t.status === 'ok').length : 0
  const sharedKnown = shared.state === 'ok' || shared.state === 'no-folder'
  const themes = await themesWithMusic(root)
  const messages: string[] = []
  messages.push("Rows assume the setting \"Only play system-specific music folder\" is on. Off: every track in bgmusic and all its subfolders is one random pool. The handheld's own value is not on the card. From ArkOS's EmulationStation source; dArkOS may differ. Not checked on a real handheld (#305).")
  if (themes.state === 'no-themes') messages.push('No theme folders were found on the card, so no theme music can be checked.')
  if (themes.state === 'unreadable') messages.push("The themes folder couldn't be read, so theme music isn't shown as missing.")

  const rows: ConsoleRow[] = []
  for (const [folder, value] of Object.entries(consoleTable as Record<string, unknown>)) {
    if (folder.startsWith('$') || !CONSOLE_KEY.test(folder) || typeof value !== 'object' || value === null) continue
    const name = (value as { name?: unknown }).name
    if (typeof name !== 'string') continue
    let info
    try {
      info = await lstat(`${root}/${folder}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      rows.push(unknownRow(folder, name, "The console's folder couldn't be checked."))
      continue
    }
    if (info.isSymbolicLink() || !info.isDirectory()) continue

    const theme = themeNameFor(folder)
    if (theme === null) {
      rows.push(unknownRow(folder, name, "The app doesn't know this console's theme folder name, so its music folder can't be worked out. Nothing is shown as missing."))
      continue
    }

    const own = await ownFolder(root, theme)
    const themeMusic = themes.themes.has(theme) ? themes.themes.get(theme)! : 0
    const ownPlaying = own.tracks.filter((t) => t.status === 'ok').length
    const row: ConsoleRow = { folder, name, theme, state: 'none', message: '', ownTracks: own.tracks, themeMusic, sharedPlaying }
    // The rules of EmulationStation's music code, with the setting on (see the note in the screen and the work log).
    // The theme's own music plays first when it names some; otherwise one random pool: the files directly in bgmusic
    // and the console's folder, which is named after its theme.
    if (own.state === 'unknown') {
      row.state = 'unknown'
      row.message = "Its folder inside bgmusic couldn't be read, so it isn't shown as empty."
    } else if (themeMusic === null) {
      row.state = 'unknown'
      row.message = "The music the theme names couldn't be counted, so it isn't shown as missing."
    } else if (themeMusic > 0) {
      row.state = 'theme'
      row.message = "The theme names its own music, which plays first. The bgmusic folders are not used while it has files, most likely."
    } else if (!sharedKnown) {
      row.state = 'unknown'
      row.message = "The shared list couldn't be read, so it isn't shown as empty."
    } else if (ownPlaying > 0) {
      row.state = 'own'
      row.message = `Random pick from ${ownPlaying} track${ownPlaying === 1 ? '' : 's'} in bgmusic/${theme}${sharedPlaying > 0 ? ` and ${sharedPlaying} directly in bgmusic` : ''}.`
    } else if (sharedPlaying > 0) {
      row.state = 'shared'
      row.message = `Random pick from the ${sharedPlaying} file${sharedPlaying === 1 ? '' : 's'} directly in bgmusic. It has no folder of its own, so it uses these.`
    } else {
      row.state = 'none'
      row.message = `Nothing to play: no files directly in bgmusic, none in bgmusic/${theme}, and the theme names no music. Most likely silent here.`
    }
    rows.push(row)
  }
  rows.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0))
  return { state: 'ok', rows: rows.slice(0, 300), message: messages.length > 0 ? messages.join(' ') : null }
}

function unknownRow(folder: string, name: string, message: string): ConsoleRow {
  return { folder, name, theme: null, state: 'unknown', message, ownTracks: [], themeMusic: null, sharedPlaying: 0 }
}

/** The tracks in bgmusic/<theme>. "absent" when there is no such folder, "unknown" when it can't be read. */
async function ownFolder(root: string, theme: string): Promise<{ state: 'ok' | 'absent' | 'unknown'; tracks: Track[] }> {
  const dir = `${root}/${MUSIC_FOLDER}/${theme}`
  const parent = `${root}/${MUSIC_FOLDER}`
  try {
    const parentInfo = await lstat(parent)
    if (parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) return { state: 'unknown', tracks: [] }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent', tracks: [] }
    return { state: 'unknown', tracks: [] }
  }
  let info
  try {
    info = await lstat(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'absent', tracks: [] }
    return { state: 'unknown', tracks: [] }
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return { state: 'unknown', tracks: [] }
  const folder = await readFolder(dir)
  if (folder === null) return { state: 'unknown', tracks: [] }
  return { state: 'ok', tracks: folder.tracks }
}
