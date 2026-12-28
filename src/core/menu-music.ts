import { open, lstat, readdir, stat } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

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

  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { ...empty, state: 'unreadable', message: "The bgmusic folder couldn't be read. Nothing is shown as missing." }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))

  const tracks: Track[] = []
  let totalBytes = 0
  let notUsed = 0
  let cut = false
  for (const entry of entries) {
    if (signal?.aborted) throw new Error('cancelled')
    if (tracks.length >= MAX_LISTED) {
      cut = true
      break
    }
    if (entry.isSymbolicLink() || entry.isDirectory() || !entry.isFile()) {
      notUsed++
      continue
    }
    const name = entry.name
    const type = typeOf(name)
    let bytes = 0
    try {
      bytes = (await stat(`${dir}/${name}`)).size
    } catch {
      tracks.push({ name, bytes: 0, status: 'wont-load', reason: "Couldn't be read." })
      continue
    }
    totalBytes += bytes
    if (type === null) {
      tracks.push({ name, bytes, status: 'not-music-type', reason: 'Only .mp3 and .ogg files play as menu music.' })
      continue
    }
    if (bytes === 0) {
      tracks.push({ name, bytes, status: 'wont-load', reason: 'The file is empty.' })
      continue
    }
    try {
      const head = await readHead(`${dir}/${name}`, bytes)
      if (head !== null && looksLikeMusic(head, type)) tracks.push({ name, bytes, status: 'ok', reason: null })
      else tracks.push({ name, bytes, status: 'wont-load', reason: "Doesn't look like a real .mp3 or .ogg file, so it may not play." })
    } catch {
      tracks.push({ name, bytes, status: 'wont-load', reason: "Couldn't be read, so it may not play." })
    }
  }
  return {
    state: 'ok',
    tracks,
    totalBytes,
    notUsed,
    cut,
    message: cut ? `The folder has more than ${MAX_LISTED.toLocaleString()} entries. Only the first ${MAX_LISTED.toLocaleString()} are shown.` : null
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

/** Names already in bgmusic, lower-cased. Null when the folder exists but can't be read, so an add is refused. */
export async function existingMusicNames(drive: Drive): Promise<Set<string> | null> {
  const found = gamesRoot(drive)
  if ('refused' in found) return null
  try {
    const info = await lstat(`${found.root}/${MUSIC_FOLDER}`)
    if (info.isSymbolicLink() || !info.isDirectory()) return null
    return new Set((await readdir(`${found.root}/${MUSIC_FOLDER}`)).map((n) => n.toLowerCase()))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
    return null
  }
}

/** The card paths for files to add, relative to the games partition. */
export function musicCardPath(name: string): string {
  return `${MUSIC_FOLDER}/${name}`
}

/** The card paths for tracks to remove, from the last list. Names must be on that list. */
export function musicCardPaths(names: string[]): string[] {
  return names.map(musicCardPath)
}
