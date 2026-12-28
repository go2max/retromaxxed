import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { allConsoles } from './consoles'
import { fileRefusal } from './changes'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { Drive, Partition } from './types'

/*
 * Screenshots the handheld took (RetroArch's default name: the game's name, then the date and time, then .png).
 * Only reads: nothing here changes the card.
 *
 * Where they are: next to the game in each console folder (screenshots_in_content_dir), or in a folder called
 * _screenshots at the top of the games partition (screenshot_directory). Only those two places are looked at.
 * Anything inside a media folder (images, videos, covers and so on) is never a screenshot.
 *
 * A file counts as a screenshot only when its name ends in the RetroArch date and time and it is a .png.
 * PICO-8 cartridges (.p8.png) are never counted. The game is "matched" when a game in the same console has the same
 * name. Otherwise the screenshot is "unmatched", which means it is still shown, never hidden.
 *
 * The date and time come from the file name, so "most likely" when the file was taken: they are not checked.
 */

/** Bigger screenshots are not read. A real 640x480 or 1280x960 screenshot is far smaller. */
export const MAX_SHOT_BYTES = 20 * 1024 * 1024
/** Thumbnails are only read when they are this small. */
export const THUMB_MAX_BYTES = 2 * 1024 * 1024

const SHOT = /^(.+)-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})(?:-\d{1,9})?\.png$/i
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** The folder RetroArch uses when screenshot_directory is set. Compared in lower case. */
const SHARED_FOLDER = '_screenshots'
/** Name of the group for screenshots that no game in a console matches. */
export const UNMATCHED = 'Unmatched'

export interface Shot {
  /** Path inside the games partition, with "/" separators. The label comes first when the card has several games partitions. */
  path: string
  /** The console's name, such as "Game Boy Advance". UNMATCHED when a shared-folder screenshot has no console. */
  console: string
  /** The path inside its games partition, without the partition label, such as "gba/Alpha-2024-01-02-18-33-51.png". */
  local: string
  /** The console's folder on the card, such as "gba", or "_screenshots". */
  folder: string
  /** The game's name as the file gives it, such as "Alpha (USA)". Null when the name is not known. */
  game: string | null
  /** The file's name, as shown to people. */
  name: string
  bytes: number
  /** The date and time from the file name, as "2024-01-02 18:33:51". */
  taken: string
  /** Sort key: the same date and time as a number, in UTC. */
  takenKey: number
  /** True when a game in the same console has this name. */
  matched: boolean
}

export interface ShotScan {
  shots: Shot[]
  /** Plain sentences about anything skipped or unreadable. */
  notes: string[]
}

export interface ScanShotsOptions {
  signal?: AbortSignal
}

/** Finds the screenshots on the games partition. Reads the card only. */
export async function findScreenshots(drive: Drive, options: ScanShotsOptions = {}): Promise<ShotScan> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { shots: [], notes: [safety.reason] }
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { shots: [], notes: ["The games partition couldn't be found."] }

  const notes: string[] = []
  const shots: Shot[] = []
  for (const partition of partitions) {
    const root = partition.mountPath
    if (!root) {
      notes.push("The games partition isn't open on this computer, so its screenshots couldn't be read.")
      continue
    }
    const prefix = partitions.length > 1 ? `${partition.label}/` : ''
    let top: Dirent[]
    try {
      top = await readdir(root, { withFileTypes: true })
    } catch {
      notes.push("The games partition couldn't be read.")
      continue
    }
    const topFolders = new Map<string, string>()
    for (const entry of top) if (entry.isDirectory()) topFolders.set(entry.name.toLowerCase(), entry.name)

    // Game names per console, so each screenshot can be matched to its game.
    const consoleStems = new Map<string, Set<string>>()
    const consoles = allConsoles()
    for (const info of consoles) {
      throwIfStopped(options.signal)
      const folder = topFolders.get(info.folder)
      if (!folder) continue
      let entries: Dirent[]
      try {
        entries = await readdir(join(root, folder), { withFileTypes: true })
      } catch {
        notes.push(`The folder for ${info.name} couldn't be read, so its screenshots were skipped.`)
        continue
      }
      const stems = new Set<string>()
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          if (!MEDIA_NAMES.has(entry.name.toLowerCase())) stems.add(normalise(entry.name))
          continue
        }
        if (!entry.isFile()) continue
        // Any other file is a possible game. A screenshot is never a game.
        if (!SHOT.test(entry.name) || isPicoCart(entry.name)) stems.add(normalise(stemOf(entry.name)))
      }
      consoleStems.set(folder, stems)
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isFile()) continue
        const parsed = parseShot(entry.name)
        if (!parsed) continue
        const rel = `${folder}/${entry.name}`
        if (fileRefusal(rel) !== null) continue
        const info2 = await lstat(join(root, folder, entry.name)).catch(() => null)
        if (!info2 || !info2.isFile()) continue
        const matched = stems.has(normalise(parsed.game))
        shots.push({
          path: `${prefix}${rel}`,
          console: info.name,
          local: rel,
          folder,
          game: parsed.game,
          name: entry.name,
          bytes: info2.size,
          taken: parsed.taken,
          takenKey: parsed.takenKey,
          matched
        })
      }
    }

    // The shared folder: a screenshot here is matched to the one console that has a game of that name.
    const sharedFolder = topFolders.get(SHARED_FOLDER)
    if (sharedFolder) {
      let entries: Dirent[] = []
      try {
        entries = await readdir(join(root, sharedFolder), { withFileTypes: true })
      } catch {
        notes.push('The _screenshots folder couldn\'t be read, so its screenshots were skipped.')
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isFile()) continue
        const parsed = parseShot(entry.name)
        if (!parsed) continue
        const rel = `${sharedFolder}/${entry.name}`
        if (fileRefusal(rel) !== null) continue
        const info2 = await lstat(join(root, sharedFolder, entry.name)).catch(() => null)
        if (!info2 || !info2.isFile()) continue
        const owners = [...consoleStems.entries()].filter(([, stems]) => stems.has(normalise(parsed.game)))
        const owner = owners.length === 1 ? owners[0]![0] : null
        const info3 = owner ? consoles.find((c) => c.folder === owner.toLowerCase()) : undefined
        shots.push({
          path: `${prefix}${rel}`,
          console: info3 ? info3.name : UNMATCHED,
          local: rel,
          folder: SHARED_FOLDER,
          game: parsed.game,
          name: entry.name,
          bytes: info2.size,
          taken: parsed.taken,
          takenKey: parsed.takenKey,
          matched: info3 !== undefined
        })
      }
    }
  }
  shots.sort((a, b) => b.takenKey - a.takenKey || a.name.localeCompare(b.name))
  return { shots, notes: [...new Set(notes)] }
}

/**
 * The bytes of one screenshot from a findScreenshots path, when it is a real PNG no bigger than `maxBytes`.
 * Null otherwise. Reads only. Nothing outside the games partition is read, and no link is followed.
 */
export async function readShotBytes(drive: Drive, path: string, maxBytes = MAX_SHOT_BYTES): Promise<Uint8Array | null> {
  if (!checkDrive(drive).ok || typeof path !== 'string') return null
  const located = locate(drive, path)
  if (!located) return null
  const parts = located.rel.split('/')
  // Only a screenshot directly in a console folder, or in the shared folder. Nothing deeper.
  if (parts.length !== 2 || !SHOT.test(parts[1]!)) return null
  if (fileRefusal(located.rel) !== null) return null
  const dir = join(located.root, parts[0]!)
  const dirInfo = await lstat(dir).catch(() => null)
  if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return null
  const abs = join(dir, parts[1]!)
  const info = await lstat(abs).catch(() => null)
  if (!info || !info.isFile() || info.isSymbolicLink() || info.size === 0 || info.size > maxBytes) return null
  const bytes = await readFile(abs).catch(() => null)
  if (!bytes || bytes.length > maxBytes || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  return new Uint8Array(bytes)
}

/** The file's name as a computer may keep it: characters Windows forbids become "_". The card is never changed. */
export function safeExportName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim()
  return cleaned.length > 0 ? cleaned : 'screenshot.png'
}

// ---- Helpers ----

/** Media folders, compared in lower case. Their names are never game names. */
const MEDIA_NAMES = new Set([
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

interface ParsedShot {
  game: string
  taken: string
  takenKey: number
}

/** The game name and time of a screenshot name, or null when the name is not a RetroArch screenshot. */
export function parseShot(name: string): ParsedShot | null {
  if (isPicoCart(name)) return null
  const match = SHOT.exec(name)
  if (!match) return null
  const game = match[1]!.trim()
  if (game === '') return null
  const [y, mo, d, h, mi, s] = match.slice(2, 8).map(Number) as [number, number, number, number, number, number]
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    game,
    taken: `${y}-${pad(mo)}-${pad(d)} ${pad(h)}:${pad(mi)}:${pad(s)}`,
    takenKey: Date.UTC(y, mo - 1, d, h, mi, s)
  }
}

function isPicoCart(name: string): boolean {
  return /\.p8\.png$/i.test(name)
}

function normalise(text: string): string {
  return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function stemOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

function throwIfStopped(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Stopped.')
}

/** Finds the partition and the path inside it for a path from findScreenshots. Null when it doesn't name a games partition. */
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
