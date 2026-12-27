import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { allConsoles } from './consoles'
import { fileRefusal } from './changes'
import { MAX_WALK_DEPTH } from './listing'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive, Partition } from './types'

/*
 * Finds pictures and videos that no game uses any more. Only reads: nothing here changes the card.
 *
 * A picture or video is listed only when BOTH are true:
 *  - no game list (gamelist.xml) in any console mentions its file name, and
 *  - its name matches no game on the card. A name matches when it is the same as a game's name, or starts with it
 *    and then a character that is not a letter or digit (so "Alpha-image.png" and "Alpha (USA)-image.png" both
 *    match a game called "Alpha (USA).zip", and "Alphabet.png" does not).
 * Game names count with and without their (region) and [tag] parts, from every console and from subfolders.
 *
 * A console whose game list is missing or damaged is skipped, because its pictures can't be checked. Its game names and
 * the file names it mentions still protect pictures elsewhere. Saves, game lists, BIOS files, themes and studio folders
 * are never listed (see fileRefusal in changes.ts).
 */

/** Folders a firmware keeps pictures and videos in. Compared in lower case, and only directly
 * inside a console folder: deeper down, such as ports/SomeGame/images, they are a game's own data. */
export const MEDIA_FOLDERS = new Set([
  'images',
  'videos',
  'media',
  'downloaded_images',
  'marquees',
  'titlescreens',
  'covers',
  'fanart',
  '3dboxes',
  'backcovers',
  'cartridges',
  'screenshots',
  'snaps',
  'wheel',
  'mixart',
  'thumbnails'
])
const PICTURE = /\.(png|jpe?g|gif|bmp)$/i
const VIDEO = /\.(mp4|avi|mkv|webm|mov|m4v)$/i
const MEDIA_EXT = /\.(png|jpe?g|gif|bmp|mp4|avi|mkv|webm|mov|m4v)(?![a-z0-9])/i
/** A game list bigger than this is treated as damaged. */
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
/** Pictures bigger than this are not shown as thumbnails. Real in-game pictures are far smaller. */
const THUMB_MAX_BYTES = 512 * 1024

export interface UnusedMediaCandidate {
  /** Path inside the games partition, with "/" separators. The label comes first when the card has several games partitions. */
  path: string
  /** The console's name, such as "Game Boy Advance". */
  console: string
  /** The file's name, as shown to people. */
  name: string
  bytes: number
  kind: 'picture' | 'video'
}

export interface UnusedMediaScan {
  candidates: UnusedMediaCandidate[]
  /** Space that would be freed: the total of the candidates' sizes. */
  bytes: number
  /** Plain sentences about anything skipped or unreadable. */
  notes: string[]
}

export interface ScanOptions {
  signal?: AbortSignal
}

interface MediaFile {
  rel: string
  size: number
  kind: 'picture' | 'video'
}

interface Walked {
  /** Names of every non-media file in the console (any depth), as stems. */
  gameStems: string[]
  media: MediaFile[]
  gamelistPath: string | null
  /** False when a folder couldn't be read, so some games may not be known. */
  complete: boolean
}

/**
 * Lists the pictures and videos no game uses. Reads the card only. Skips any console whose game list can't be read,
 * and says so in `notes`.
 */
export async function findUnusedMedia(drive: Drive, options: ScanOptions = {}): Promise<UnusedMediaScan> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { candidates: [], bytes: 0, notes: [safety.reason] }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { candidates: [], bytes: 0, notes: ["The games partition couldn't be found."] }

  const notes: string[] = []
  const names = new Names()
  const listed: { partition: Partition; folder: string; name: string; media: MediaFile[]; text: string | null }[] = []
  for (const partition of partitions) {
    const root = partition.mountPath!
    let folders: Map<string, string>
    try {
      folders = new Map()
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory()) folders.set(entry.name.toLowerCase(), entry.name)
      }
    } catch {
      notes.push("The games partition couldn't be read.")
      continue
    }
    for (const info of allConsoles()) {
      throwIfStopped(options.signal)
      const folder = folders.get(info.folder)
      if (!folder) continue
      const walked = await walkConsole(join(root, folder), options.signal)
      for (const stem of walked.gameStems) names.addGame(stem)
      const game = await readGameList(walked.gamelistPath, names)
      if (!walked.complete) {
        notes.push(`Some folders for ${info.name} couldn't be read, so its pictures and videos were skipped.`)
        continue
      }
      if (game.status !== 'ok') {
        if (walked.media.length > 0) notes.push(SKIPPED_NOTE[game.status](info.name))
        continue
      }
      listed.push({ partition, folder, name: info.name, media: walked.media, text: game.text })
    }
  }

  // Second pass: every name is known, so each picture is checked against all of them.
  const candidates: UnusedMediaCandidate[] = []
  const prefix = (partition: Partition) => (partitions.length > 1 ? `${partition.label}/` : '')
  for (const entry of listed) {
    for (const file of entry.media) {
      throwIfStopped(options.signal)
      const rel = `${entry.folder}/${file.rel}`
      if (fileRefusal(rel) !== null) continue
      const name = file.rel.slice(file.rel.lastIndexOf('/') + 1)
      if (names.protects(stemOf(name))) continue
      candidates.push({
        path: `${prefix(entry.partition)}${rel}`,
        console: entry.name,
        name,
        bytes: file.size,
        kind: file.kind
      })
    }
  }
  candidates.sort((a, b) => a.console.localeCompare(b.console) || a.name.localeCompare(b.name))
  return { candidates, bytes: candidates.reduce((sum, c) => sum + c.bytes, 0), notes: [...new Set(notes)] }
}

/**
 * The picture of a listed file, when it is a real PNG or JPEG small enough to show. Null otherwise. `path` is a
 * path from findUnusedMedia. Reads only.
 */
export async function readPictureThumbnail(drive: Drive, path: string): Promise<Uint8Array | null> {
  if (!checkDrive(drive).ok || typeof path !== 'string') return null
  const located = locate(drive, path)
  if (!located || !PICTURE.test(located.rel) || fileRefusal(located.rel) !== null) return null
  const parts = located.rel.split('/')
  let dir = located.root
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part)
    const info = await lstat(dir).catch(() => null)
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return null
  }
  const abs = join(dir, parts[parts.length - 1]!)
  const info = await lstat(abs).catch(() => null)
  if (!info || !info.isFile() || info.size === 0 || info.size > THUMB_MAX_BYTES) return null
  const bytes = await readFile(abs).catch(() => null)
  if (!bytes || !isPictureBytes(bytes)) return null
  return new Uint8Array(bytes)
}

// ---- Names ----

/**
 * Every game name and every name a game list mentions, in normalised form. Protection is by prefix: a picture is
 * protected by a name it equals or starts with, followed by a character that is not a letter or digit.
 */
class Names {
  private readonly keys = new Set<string>()

  addGame(stem: string): void {
    this.add(stem)
  }

  add(stem: string): void {
    const full = normalise(stem)
    if (full === '') return
    this.keys.add(full)
    const base = normalise(stem.replace(/\s*[([][^)\]]*[)\]]/g, ' '))
    if (base !== '') this.keys.add(base)
  }

  /** True when a picture or video with this stem may belong to a game, so it must be kept. Empty names are kept. */
  protects(stem: string): boolean {
    const s = normalise(stem)
    if (s === '' || this.keys.has(s)) return true
    for (let i = 1; i < s.length; i++) {
      if (!isWordChar(s[i]!) && this.keys.has(s.slice(0, i))) return true
    }
    return false
  }
}

function normalise(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch)
}

/** A file name without its last extension. */
function stemOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

// ---- Reading a console ----

/** Walks one console folder. Dot names and links are skipped. Media folders are read for pictures and videos only. */
async function walkConsole(abs: string, signal?: AbortSignal): Promise<Walked> {
  const out: Walked = { gameStems: [], media: [], gamelistPath: null, complete: true }
  const visit = async (dir: string, rel: string, depth: number, inMedia: boolean): Promise<void> => {
    throwIfStopped(signal)
    let entries
    try {
      entries = await readdir(join(abs, dir), { withFileTypes: true })
    } catch {
      out.complete = false
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (depth === 0 && entry.name.toLowerCase() === 'gamelist.xml') {
        // Whatever it is, the game list is the one at the console's root. A folder of that name is a damaged list.
        out.gamelistPath = join(abs, entry.name)
        continue
      }
      if (entry.isDirectory()) {
        // Some games are a folder, so its name protects pictures too.
        if (!inMedia && !(depth === 0 && MEDIA_FOLDERS.has(entry.name.toLowerCase()))) out.gameStems.push(entry.name, stemOf(entry.name))
        if (depth >= MAX_WALK_DEPTH) {
          out.complete = false
          continue
        }
        await visit(join(dir, entry.name), childRel, depth + 1, inMedia || (depth === 0 && MEDIA_FOLDERS.has(entry.name.toLowerCase())))
      } else if (entry.isFile()) {
        if (inMedia && (PICTURE.test(entry.name) || VIDEO.test(entry.name))) {
          const info = await lstat(join(abs, childRel)).catch(() => null)
          if (info && info.isFile()) {
            out.media.push({ rel: childRel, size: info.size, kind: PICTURE.test(entry.name) ? 'picture' : 'video' })
          }
        } else if (!inMedia) {
          out.gameStems.push(stemOf(entry.name))
        }
      }
    }
  }
  await visit('', '', 0, false)
  return out
}

/**
 * Why a console's pictures are not checked. A list with no entries is treated like a damaged one: a list that
 * was emptied by mistake would otherwise make all of its pictures look unused.
 */
const SKIPPED_NOTE: Record<Exclude<ReadList['status'], 'ok'>, (console: string) => string> = {
  missing: (name) => `${name} has no game list, so its pictures and videos were skipped.`,
  damaged: (name) => `The game list for ${name} is damaged, so its pictures and videos were skipped.`,
  empty: (name) => `The game list for ${name} has no games in it, so its pictures and videos were skipped.`
}

interface ReadList {
  status: 'ok' | 'missing' | 'damaged' | 'empty'
  /** The game list's text, when it was read whole. */
  text: string | null
}

/**
 * Reads a console's game list into `names`: every game's file name and its name, and every file name it mentions,
 * whether or not the entry is well formed. Damaged lists are never trusted for their pictures, but their file names
 * still protect pictures.
 */
async function readGameList(path: string | null, names: Names): Promise<ReadList> {
  if (path === null) return { status: 'missing', text: null }
  const info = await lstat(path).catch(() => null)
  if (!info) return { status: 'missing', text: null }
  if (!info.isFile() || info.size > MAX_GAMELIST_BYTES) return { status: 'damaged', text: null }
  const raw = await readFile(path, 'utf8').catch(() => null)
  if (raw === null) return { status: 'damaged', text: null }
  const text = raw.replace(/^\uFEFF/, '')
  for (const name of mentionedFiles(text)) names.add(stemOf(name))
  if (XMLValidator.validate(text) !== true) return { status: 'damaged', text: null }
  let parsed: unknown
  try {
    parsed = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: true, processEntities: true }).parse(text)
  } catch {
    return { status: 'damaged', text: null }
  }
  const top = asRecord(parsed)
  const rootValue = top?.gameList ?? top?.gamelist
  // An element with no children parses as an empty string, so a list with no games is an empty object here.
  if (rootValue === undefined || (typeof rootValue === 'string' && rootValue !== '')) return { status: 'damaged', text: null }
  const root = asRecord(rootValue) ?? {}
  const entries = toArray(root.game).map(asRecord).filter((g): g is Record<string, unknown> => g !== null)
  if (entries.length === 0) return { status: 'empty', text: null }
  for (const game of entries) {
    if (typeof game.path === 'string') names.add(stemOf(leafOf(game.path)))
    if (typeof game.name === 'string') names.add(game.name)
  }
  return { status: 'ok', text }
}

/**
 * Every file name with a picture or video ending that the text mentions, read both as written and with the XML
 * entities decoded. Errs on the side of more names: a name that is never listed is safer than one wrongly removed.
 */
function mentionedFiles(text: string): string[] {
  const decoded = text
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (whole, hex?: string, dec?: string) => {
      const code = hex ? Number.parseInt(hex, 16) : Number(dec)
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
  const found = new Set<string>()
  for (const source of [text, decoded]) {
    for (const match of source.matchAll(/[^"'<>\/\\\r\n\t]{1,1000}?\.(?:png|jpe?g|gif|bmp|mp4|avi|mkv|webm|mov|m4v)(?![a-z0-9])/gi)) {
      found.add(match[0])
    }
  }
  return [...found].filter((name) => MEDIA_EXT.test(name))
}

// ---- Helpers ----

function leafOf(ref: string): string {
  const parts = ref.replace(/\\/g, '/').split('/').filter((p) => p !== '')
  return parts[parts.length - 1] ?? ''
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function toArray(value: unknown): unknown[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Stopped.')
}

/** Finds the partition and the path inside it for a path from findUnusedMedia. Null when it doesn't name a games partition. */
function locate(drive: Drive, path: string): { root: string; rel: string } | null {
  const partitions = gamesPartitions(drive)
  let partition: Partition | undefined
  let rel = path
  if (partitions.length === 1) {
    partition = partitions[0]
  } else {
    partition = partitions.find((p) => p.label !== null && path.startsWith(`${p.label}/`))
    rel = partition ? path.slice(partition.label!.length + 1) : ''
  }
  if (!partition?.mountPath || !rel || rel.startsWith('/') || /[\\:\u0000-\u001f]/.test(rel)) return null
  if (!rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')) return null
  return { root: partition.mountPath, rel }
}

function isPictureBytes(bytes: Buffer): boolean {
  const png = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  const jpeg = bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
  return png || jpeg
}
