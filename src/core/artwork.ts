import { createHash } from 'node:crypto'
import { lstat, open, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import { artListFor, matchInIndex, type ArtListIndex } from './art-index'
import { describeName } from './duplicates'
import { readLibrary } from './library'
import { gamesPartitions } from './scan'
import type { ArtEntry, ArtImage, ArtReport, ArtStatus, Drive, Game } from './types'

/** Bigger pictures are not read. Real in-game pictures are far smaller. */
const MAX_PICTURE_BYTES = 10 * 1024 * 1024
/** A game list bigger than this is treated as broken. */
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
/** Progress is reported this often, in games. */
const PROGRESS_EVERY = 50
/** A size shared by this many games or more is hashed, to look for identical pictures. */
const PLACEHOLDER_MIN_GAMES = 3

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff])

export interface ArtCheckOptions {
  onProgress?: (progress: { done: number; total: number }) => void
  /** Replaces the built-in lists. Returns null for a console with no list. Used by tests. */
  listFor?: (consoleFolder: string) => Promise<ArtListIndex | null>
  /** Replaces the SHA-256 of a picture file. Used by tests to count hashes. */
  hash?: (path: string) => Promise<string>
}

/** A game with the place its file lives, for reading its pictures. */
interface Site {
  game: Game
  /** The games partition folder on the computer. */
  root: string
  /** The game's id without any partition label, such as "gba/Game.zip". */
  local: string
}

interface PictureFields {
  image: string
  thumbnail: string
}

type ImageType = ArtImage['type']

/** What a picture path resolves to. "absent" means nothing is there, so the next choice may be tried. */
type Probe = { kind: 'absent' } | { kind: 'file'; abs: string; size: number } | { kind: 'other' } | { kind: 'unknown' }

/** A file or folder that isn't there. Any other failure (permissions, a locked file) means "couldn't check", never "missing". */
function isGone(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Counts reads of the card listing and of game lists. Used by tests. */
export interface ArtReaderOptions {
  onRead?: (kind: 'list' | 'gamelist', path: string) => void
}

/**
 * Per-run caches. Many games can point at one picture, so each path is looked at once.
 * The game lists may be shared with other calls (see openArtReader). Pictures are never shared: each call checks them afresh.
 */
class Cache {
  readonly gamelists: Map<string, Promise<Map<string, PictureFields> | null>>
  readonly probes = new Map<string, Promise<Probe>>()
  /** Whether each folder is a real folder, a missing one, or something else such as a link. */
  readonly folders = new Map<string, Promise<'folder' | 'absent' | 'other' | 'unknown'>>()
  readonly sniffs = new Map<string, Promise<ImageType | null | 'unknown'>>()
  readonly notes = new Set<string>()
  readonly onRead: ArtReaderOptions['onRead']

  constructor(gamelists = new Map<string, Promise<Map<string, PictureFields> | null>>(), onRead?: ArtReaderOptions['onRead']) {
    this.gamelists = gamelists
    this.onRead = onRead
  }
}

const xml = new XMLParser({
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  processEntities: true,
  htmlEntities: false
})

/**
 * Checks every game's picture and finds a gameplay picture for it in the built-in list. Only reads, and never goes online.
 * Reports progress about every 50 games.
 */
export async function checkArtwork(
  drive: Drive,
  onProgress: (progress: { done: number; total: number }) => void = () => {}
): Promise<ArtReport> {
  return checkArtworkWith(drive, { onProgress })
}

/** Finds one game's picture on a card, or null. See openArtReader. */
export type ArtReader = (gameId: string) => Promise<ArtImage | null>

/**
 * Lists the card once and reads each game list once. The reader it returns finds one game's picture per call.
 * Every call still checks the picture file afresh (no symlinks, inside the games partition, size limit, real PNG or JPEG),
 * so a card that changed gives null, never an error or a stale path. Unknown ids give null.
 */
export async function openArtReader(drive: Drive, options: ArtReaderOptions = {}): Promise<ArtReader> {
  options.onRead?.('list', drive.id)
  const { entries } = await listSites(drive)
  const sites = new Map<string, Site>()
  for (const site of entries) if (!sites.has(site.game.id)) sites.set(site.game.id, site)
  const gamelists = new Map<string, Promise<Map<string, PictureFields> | null>>()
  return async (gameId: string) => {
    try {
      const site = sites.get(gameId)
      if (!site) return null
      return await pictureFor(new Cache(gamelists, options.onRead), site)
    } catch {
      return null
    }
  }
}

/** The picture the handheld shows for a game, or null when there is none it can use. */
export async function readArtImage(drive: Drive, gameId: string): Promise<ArtImage | null> {
  const read = await openArtReader(drive)
  return read(gameId)
}

async function pictureFor(cache: Cache, site: Site): Promise<ArtImage | null> {
  const picked = await resolvePicture(cache, site)
  if (picked.status !== 'found') return null
  const type = await sniff(cache, picked.abs)
  if (!type || type === 'unknown') return null
  const bytes = await readFile(picked.abs).catch(() => null)
  if (!bytes || bytes.length === 0 || bytes.length > MAX_PICTURE_BYTES) return null
  if (!matchesSignature(bytes, type)) return null
  return { type, data: new Uint8Array(bytes) }
}

/** checkArtwork with the lists and hashing replaceable. Only reads. */
export async function checkArtworkWith(drive: Drive, options: ArtCheckOptions = {}): Promise<ArtReport> {
  const onProgress = options.onProgress ?? (() => {})
  const listFor = options.listFor ?? artListFor
  const hashOf = options.hash ?? sha256File
  const cache = new Cache()
  const { entries: sites, notes: libraryNotes } = await listSites(drive)
  const total = sites.length

  // Pass 1: find each game's picture file and check its first bytes. Nothing is hashed yet.
  const located: Located[] = []
  for (let start = 0; start < sites.length; start += PROGRESS_EVERY) {
    const batch = sites.slice(start, start + PROGRESS_EVERY)
    located.push(...(await Promise.all(batch.map((site) => locate(cache, site)))))
    if (batch.length === PROGRESS_EVERY) onProgress({ done: start + PROGRESS_EVERY, total })
  }
  onProgress({ done: total, total })

  // Pass 2: only pictures whose size is shared by enough games are hashed.
  const sizeCount = new Map<number, number>()
  for (const l of located) {
    if (l.status === 'picture') sizeCount.set(l.size!, (sizeCount.get(l.size!) ?? 0) + 1)
  }
  let unreadable = false
  // Each path is hashed once, however many games point at it.
  const hashes = new Map<string, Promise<string>>()
  const hashPath = (abs: string) => {
    let found = hashes.get(abs)
    if (!found) {
      found = hashOf(abs)
      hashes.set(abs, found)
    }
    return found
  }
  const hashed: Located[] = []
  for (const l of located) {
    if (l.status !== 'picture' || (sizeCount.get(l.size!) ?? 0) < PLACEHOLDER_MIN_GAMES) continue
    try {
      l.hash = await hashPath(l.abs!)
      hashed.push(l)
    } catch {
      unreadable = true
    }
  }

  // Pass 3: a picture shared by games with different titles is a placeholder, such as a drawing of a cartridge.
  const byHash = new Map<string, Located[]>()
  for (const l of hashed) byHash.set(l.hash!, [...(byHash.get(l.hash!) ?? []), l])
  for (const group of byHash.values()) {
    const titles = new Set(group.map((l) => identityOf(l.site.game)))
    if (titles.size < PLACEHOLDER_MIN_GAMES) continue
    for (const l of group) {
      l.status = 'placeholder'
      l.sharedBy = group.length
    }
  }

  // Pass 4: the gameplay picture for each game, from its console's list.
  const indexes = new Map<string, Promise<ArtListIndex | null>>()
  const indexOf = (folder: string) => {
    let found = indexes.get(folder)
    if (!found) {
      found = folder === 'ports' ? Promise.resolve(null) : listFor(folder)
      indexes.set(folder, found)
    }
    return found
  }
  const entries: ArtEntry[] = []
  const consoleNames = new Map<string, string>()
  for (const l of located) {
    const game = l.site.game
    consoleNames.set(game.consoleFolder, game.consoleName)
    const index = await indexOf(game.consoleFolder)
    const reference = index ? matchInIndex(index, game.fileName, game.title, game.consoleFolder) : null
    entries.push({
      gameId: game.id,
      status: statusOf(l),
      sharedBy: l.status === 'placeholder' ? (l.sharedBy ?? null) : null,
      reference,
      notLinked: l.notLinked === true
    })
  }

  const withoutList: string[] = []
  for (const [folder, name] of consoleNames) {
    if (folder === 'ports') continue
    if ((await indexOf(folder)) === null) withoutList.push(name)
  }
  withoutList.sort((a, b) => a.localeCompare(b))

  const notes = [...libraryNotes, ...cache.notes]
  if (unreadable) notes.push("Some pictures couldn't be read, so they were not compared with each other.")
  return { entries, withoutList, notes: [...new Set(notes)] }
}

/** One game after the first pass. "picture" is a usable picture that isn't known to be a placeholder yet. */
interface Located {
  site: Site
  status: 'missing' | 'file-missing' | 'unchecked' | 'picture' | 'placeholder'
  /** For a picture: found by convention or thumbnail, not named by an image tag. */
  notLinked?: boolean
  abs?: string
  size?: number
  hash?: string
  sharedBy?: number
}

function statusOf(l: Located): ArtStatus {
  return l.status === 'picture' ? 'ok' : l.status
}

/** Games that are different for the placeholder test: a title on one console. Regional copies and discs share one. */
function identityOf(game: Game): string {
  const { titleKey } = describeName(game.fileName, game.consoleFolder)
  return titleKey === '' ? `id:${game.id}` : `${game.consoleFolder.toLowerCase()}\u0000${titleKey}`
}

async function locate(cache: Cache, site: Site): Promise<Located> {
  const picked = await resolvePicture(cache, site)
  if (picked.status === 'missing') return { site, status: 'missing' }
  if (picked.status === 'file-missing') return { site, status: 'file-missing' }
  if (picked.status === 'unchecked') return { site, status: 'unchecked' }
  const type = await sniff(cache, picked.abs)
  if (type === 'unknown') return { site, status: 'unchecked' }
  if (!type) return { site, status: 'file-missing' }
  return { site, status: 'picture', abs: picked.abs, size: picked.size, notLinked: picked.notLinked }
}

type Picked =
  | { status: 'missing' }
  | { status: 'file-missing' }
  | { status: 'unchecked' }
  | { status: 'found'; abs: string; size: number; notLinked: boolean }

/**
 * Finds a game's picture the way the handheld's menu does. A picture named by an image tag is linked. A picture found only by
 * the convention (images/<name>-image.png or .jpg) or by the thumbnail tag is "not linked": it is shown, but gamelist.xml doesn't
 * name it. Nothing found is "missing". A listed file that is gone, empty, too big or not a plain file is "file-missing".
 * Anything that can't be checked is "unchecked".
 */
async function resolvePicture(cache: Cache, site: Site): Promise<Picked> {
  const { game, root } = site
  const folder = game.consoleFolder
  const fieldsMap = await fieldsFor(cache, site)
  if (fieldsMap === null) return { status: 'unchecked' }
  const fields = fieldsMap.get(site.local.slice(folder.length + 1).toLowerCase())
  const listed = fields?.image ?? ''
  if (listed) return fromProbe(await probeRef(cache, root, folder, listed), false)

  const stem = stripExtension(game.fileName)
  const candidates = [`images/${stem}-image.png`, `images/${stem}-image.jpg`]
  for (const rel of candidates) {
    const probed = await probeRel(cache, root, folder, rel)
    if (probed.kind !== 'absent') return fromProbe(probed, true)
  }
  if (fields?.thumbnail) return fromProbe(await probeRef(cache, root, folder, fields.thumbnail), true)
  return { status: 'missing' }
}

function fromProbe(probed: Probe, notLinked: boolean): Picked {
  if (probed.kind === 'unknown') return { status: 'unchecked' }
  if (probed.kind !== 'file') return { status: 'file-missing' }
  if (probed.size === 0 || probed.size > MAX_PICTURE_BYTES) return { status: 'file-missing' }
  return { status: 'found', abs: probed.abs, size: probed.size, notLinked }
}

/**
 * Turns a path from a game list into a path inside the console folder, or null when it is unusable.
 * "./x" and absolute paths such as /roms/snes/x are both mapped onto the console folder. ".." is refused.
 */
export function folderRelative(folder: string, ref: string): string | null {
  let r = ref.trim().replace(/\\/g, '/')
  if (!r) return null
  if (r.startsWith('/') || /^[a-z]:/i.test(r)) {
    const parts = r.split('/').filter((p) => p !== '')
    const at = parts.findIndex((p) => p.toLowerCase() === folder.toLowerCase())
    if (at < 0) return null
    r = parts.slice(at + 1).join('/')
  }
  const segments = r.split('/').filter((s) => s !== '' && s !== '.')
  if (segments.length === 0 || segments.some((s) => s === '..' || s.includes('\0'))) return null
  return segments.join('/')
}

function probeRef(cache: Cache, root: string, folder: string, ref: string): Promise<Probe> {
  const rel = folderRelative(folder, ref)
  return rel === null ? Promise.resolve({ kind: 'other' }) : probeRel(cache, root, folder, rel)
}

function probeRel(cache: Cache, root: string, folder: string, rel: string): Promise<Probe> {
  const parts = [folder, ...rel.split('/')]
  const abs = join(root, ...parts)
  let found = cache.probes.get(abs)
  if (!found) {
    found = probePath(cache, root, parts, abs)
    cache.probes.set(abs, found)
  }
  return found
}

/** Looks at each part of the path. Symlinks are never followed, and a path must stay inside the games partition. */
async function probePath(cache: Cache, root: string, parts: string[], abs: string): Promise<Probe> {
  let current = root
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    const kind = await folderKind(cache, current)
    if (kind !== 'folder') return { kind }
  }
  const info = await lstat(abs).then(
    (found) => found,
    (error: unknown) => (isGone(error) ? null : 'unknown' as const)
  )
  if (info === 'unknown') return { kind: 'unknown' }
  if (!info) return { kind: 'absent' }
  return info.isFile() ? { kind: 'file', abs, size: info.size } : { kind: 'other' }
}

/** Games share their folders, so each folder is looked at once per run. */
function folderKind(cache: Cache, abs: string): Promise<'folder' | 'absent' | 'other' | 'unknown'> {
  let found = cache.folders.get(abs)
  if (!found) {
    found = lstat(abs).then(
      (info) => (info.isDirectory() ? 'folder' : 'other'),
      (error: unknown) => (isGone(error) ? 'absent' : 'unknown')
    )
    cache.folders.set(abs, found)
  }
  return found
}

/** Reads the first bytes and says whether the file really is a PNG or JPEG. Cached per path. */
function sniff(cache: Cache, abs: string): Promise<ImageType | null | 'unknown'> {
  let found = cache.sniffs.get(abs)
  if (!found) {
    found = readHeader(abs)
    cache.sniffs.set(abs, found)
  }
  return found
}

async function readHeader(abs: string): Promise<ImageType | null | 'unknown'> {
  const handle = await open(abs, 'r').then(
    (found) => found,
    (error: unknown) => (isGone(error) ? null : 'unknown' as const)
  )
  if (handle === 'unknown') return 'unknown'
  if (!handle) return null
  try {
    const head = Buffer.alloc(PNG_SIGNATURE.length)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const bytes = head.subarray(0, bytesRead)
    if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) && bytesRead === PNG_SIGNATURE.length) return 'image/png'
    if (bytes.length >= JPEG_SIGNATURE.length && bytes.subarray(0, JPEG_SIGNATURE.length).equals(JPEG_SIGNATURE)) return 'image/jpeg'
    return null
  } finally {
    await handle.close()
  }
}

function matchesSignature(bytes: Buffer, type: ImageType): boolean {
  const signature = type === 'image/png' ? PNG_SIGNATURE : JPEG_SIGNATURE
  return bytes.length >= signature.length && bytes.subarray(0, signature.length).equals(signature)
}

async function sha256File(abs: string): Promise<string> {
  return createHash('sha256').update(await readFile(abs)).digest('hex')
}

/** The picture fields from a console's gamelist.xml, keyed by lower-case path inside the folder. Null when it can't be read. */
function fieldsFor(cache: Cache, site: Site): Promise<Map<string, PictureFields> | null> {
  const folder = site.game.consoleFolder
  const key = join(site.root, folder)
  let found = cache.gamelists.get(key)
  if (!found) {
    found = readGamelistFields(cache, site.root, folder, site.game.consoleName)
    cache.gamelists.set(key, found)
  }
  return found
}

async function readGamelistFields(
  cache: Cache,
  root: string,
  folder: string,
  consoleName: string
): Promise<Map<string, PictureFields> | null> {
  const abs = join(root, folder, 'gamelist.xml')
  cache.onRead?.('gamelist', abs)
  const info = await lstat(abs).then(
    (found) => found,
    (error: unknown) => (isGone(error) ? null : 'unknown' as const)
  )
  if (!info) return new Map()
  const unreadable = () => {
    cache.notes.add(`The game list for ${consoleName} couldn't be read, so its games are shown as couldn't check.`)
    return null
  }
  if (info === 'unknown') return unreadable()
  if (!info.isFile() || info.size > MAX_GAMELIST_BYTES) return unreadable()
  const text = await readFile(abs, 'utf8').catch(() => null)
  if (text === null || /<!ENTITY/i.test(text)) return unreadable()
  let parsed: unknown
  try {
    parsed = xml.parse(text)
  } catch {
    return unreadable()
  }
  const games = asRecord(asRecord(parsed)?.gameList ?? asRecord(parsed)?.gamelist)
  if (!games) return unreadable()
  const fields = new Map<string, PictureFields>()
  for (const item of toArray(games.game)) {
    const game = asRecord(item)
    if (!game || typeof game.path !== 'string') continue
    const rel = folderRelative(folder, game.path)
    if (rel === null) continue
    const key = rel.toLowerCase()
    if (fields.has(key)) continue
    fields.set(key, { image: textOf(game.image), thumbnail: textOf(game.thumbnail) })
  }
  return fields
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function toArray(value: unknown): unknown[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function stripExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

/** Every game on the card with the place its file lives. Same ids as the library list. */
async function listSites(drive: Drive): Promise<{ entries: Site[]; notes: string[] }> {
  const { games, notes } = await readLibrary(drive)
  const partitions = gamesPartitions(drive)
  const entries: Site[] = []
  for (const game of games) {
    if (partitions.length === 0) break
    const partition =
      partitions.length > 1 ? partitions.find((p) => game.id.startsWith(`${p.label}/`)) : partitions[0]
    if (!partition?.mountPath) continue
    const prefix = partitions.length > 1 ? `${partition.label}/` : ''
    entries.push({ game, root: partition.mountPath, local: game.id.slice(prefix.length) })
  }
  return { entries, notes }
}
