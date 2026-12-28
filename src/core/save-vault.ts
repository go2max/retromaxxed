import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { TEMP_SUFFIX } from './backup'
import { consoleInfo } from './consoles'
import { SAVE_MAX_FILE_BYTES, saveRefusal } from './changes'
import { checkDrive } from './safety'
import { folderReadable, keyOf, readSaves, type SaveEntry, type SaveKind, type SaveListing } from './save-list'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/*
 * The save vault: earlier versions of every save, kept on THIS computer, one folder per card.
 *
 *   <vault>/saves/<card name> <fingerprint>/
 *     objects/<sha256>            the bytes of one file, named by its hash
 *     versions/<version id>.json  one record per version, so the index can be rebuilt
 *     index.json                  the list of saves and their versions
 *     index.previous.json         the index before the last one
 *     damaged/                    anything unreadable, moved aside (never deleted)
 *
 * Nothing here deletes anything. Every write goes to a temporary file, is read back and checked, then renamed.
 * A card is identified by its name and layout (its fingerprint). Two different cards with the same name and layout
 * would share a folder, so the Saves tab always shows which card and date a comparison is with, and nothing is restored
 * without the person choosing it.
 */

const FORMAT = 1
const VERSION_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const SHA256 = /^[0-9a-f]{64}$/
const MAX_INDEX_BYTES = 64 * 1024 * 1024
const MAX_VERSION_RECORD_BYTES = 4 * 1024 * 1024
const MAX_FILES_PER_VERSION = 500
const MAX_KEY_CHARS = 600

/** One file inside a version. `rel` is its path inside the console folder. */
export interface FileRef {
  rel: string
  sha256: string
  bytes: number
  /** Fields this version of the app doesn't know are kept as they are when the index is rewritten. */
  [extra: string]: unknown
}

/** One version of a save: its files as they were when the card was read, and when that was. */
export interface VersionRef {
  id: string
  /** ISO 8601. */
  seen: string
  /** True when every file was empty or all zero bytes. Such a version is a sighting, never the newest good copy. */
  empty: boolean
  files: FileRef[]
  [extra: string]: unknown
}

/** One save the vault knows about. */
export interface SaveRecord {
  key: string
  partition: string
  folder: string
  group: string
  kind: SaveKind
  game: string | null
  /** Seen on the card at the last keep. */
  present: boolean
  /** ISO 8601 of the last keep that saw it on the card, or null. */
  lastSeen: string | null
  versions: VersionRef[]
  /** Notes and details about the save, for a later version of the app. Kept as written, never interpreted here. */
  about?: Record<string, unknown>
  [extra: string]: unknown
}

export interface VaultIndex {
  format: number
  card: { name: string; fingerprint: string }
  saves: Record<string, SaveRecord>
  /** Set when the index was written by a newer version of the app. Read, never written over. Not saved. */
  newer?: boolean
  [extra: string]: unknown
}

/** Where the index came from when it was read. Anything but "current" is said out loud in the Saves tab. */
export type IndexSource = 'current' | 'previous' | 'rebuilt' | 'new' | 'newer'

export interface KeepOutcome {
  status: 'kept' | 'skipped' | 'interrupted' | 'failed'
  /** Versions added this time. */
  added: number
  /** Saves that were on the card last time and are not on it now. */
  missing: number
  /** Saves that couldn't be read this time. Their records are left as they were. */
  unreadable: number
  source: IndexSource
}

/** Identifies a card by its name and layout. Two cards that match here share a vault folder; see the note above. */
export function fingerprintOf(drive: Drive): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        name: String(drive.name ?? ''),
        size: drive.size ?? null,
        partitions: drive.partitions.map((p) => [p.label, p.filesystem, p.size])
      })
    )
    .digest('hex')
    .slice(0, 12)
}

/** The vault folder name for one card: its name, then its fingerprint. */
export function cardFolderName(drive: Drive): string {
  const label = Array.from(String(drive.name ?? '').replace(/[^\p{L}\p{Nd} _-]/gu, '').replace(/\s+/g, ' ').trim())
    .slice(0, 40)
    .join('')
    .trim()
  return `${label || 'Card'} ${fingerprintOf(drive)}`
}

/** Creates the folders for one card in the vault, refusing any link on the way. */
async function cardDir(vault: string, drive: Drive): Promise<string> {
  const saves = join(vault, 'saves')
  const dir = join(saves, cardFolderName(drive))
  await mkdir(dir, { recursive: true })
  for (const folder of [vault, saves, dir, join(dir, 'objects'), join(dir, 'versions'), join(dir, 'damaged')]) {
    await mkdir(folder, { recursive: true }).catch(() => {})
    const info = await lstat(folder)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('unsafe vault folder')
  }
  return dir
}

function newVersionId(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}

function sha256Of(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

async function fsyncDir(dir: string): Promise<void> {
  try {
    const handle = await open(dir, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    /* Not every system lets a folder be synced. That is not an error. */
  }
}

/** Writes bytes to a temporary file, syncs and reads them back. Returns the temporary name. */
async function writeTemp(dir: string, name: string, data: Buffer): Promise<string> {
  const temp = join(dir, `.${name}.${randomBytes(4).toString('hex')}${TEMP_SUFFIX}`)
  const handle = await open(temp, 'wx')
  try {
    await handle.writeFile(data)
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => {})
    await unlinkQuiet(temp)
    throw error
  }
  await handle.close()
  const back = await readFile(temp)
  if (!back.equals(data)) {
    await unlinkQuiet(temp)
    throw new Error('read-back mismatch')
  }
  return temp
}

async function unlinkQuiet(path: string): Promise<void> {
  await unlink(path).catch(() => {})
}

/** Reads an object and checks its hash. Null when it is missing, too big or doesn't match its name. */
export async function readObject(dir: string, sha: string): Promise<Buffer | null> {
  if (!SHA256.test(sha)) return null
  const path = join(dir, 'objects', sha)
  const info = await lstat(path).catch(() => null)
  if (!info?.isFile() || info.size > SAVE_MAX_FILE_BYTES) return null
  const data = await readFile(path).catch(() => null)
  if (data === null || sha256Of(data) !== sha) return null
  return data
}

/** Stores one object under its hash. An existing object is checked, not overwritten; a damaged one is moved aside. */
async function writeObject(dir: string, data: Buffer, sha: string): Promise<void> {
  const existing = await readObject(dir, sha)
  if (existing !== null) return
  const final = join(dir, 'objects', sha)
  const present = await lstat(final).catch(() => null)
  if (present !== null) await setAside(dir, join('objects', sha), `${sha}-${randomBytes(3).toString('hex')}`)
  const temp = await writeTemp(join(dir, 'objects'), sha, data)
  try {
    if ((await lstat(final).catch(() => null)) !== null) throw new Error('object appeared')
    await rename(temp, final)
  } catch (error) {
    await unlinkQuiet(temp)
    throw error
  }
  await fsyncDir(join(dir, 'objects'))
  if (sha256Of(await readFile(final)) !== sha) throw new Error('object read-back mismatch')
}

/** Moves a damaged file into the damaged folder. It is kept, never deleted. */
async function setAside(dir: string, rel: string, name: string): Promise<void> {
  const from = join(dir, rel)
  const info = await lstat(from).catch(() => null)
  if (!info) return
  const to = join(dir, 'damaged', `${name}${rel.endsWith('.json') ? '.json' : ''}`)
  if ((await lstat(to).catch(() => null)) !== null) return
  await rename(from, to)
}

type Read<T> = { state: 'absent' } | { state: 'damaged' } | { state: 'ok'; value: T }

async function readJsonFile<T>(path: string, parse: (data: unknown) => T | null, limit: number): Promise<Read<T>> {
  const info = await lstat(path).catch(() => null)
  if (!info) return { state: 'absent' }
  if (!info.isFile() || info.size > limit) return { state: 'damaged' }
  try {
    const value = parse(JSON.parse(await readFile(path, 'utf8')))
    return value === null ? { state: 'damaged' } : { state: 'ok', value }
  } catch {
    return { state: 'damaged' }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A file ref or version ref from an untrusted file. Every field is checked. Null when anything is wrong. */
function parseFile(raw: unknown): FileRef | null {
  if (!isRecord(raw)) return null
  const { rel, sha256, bytes } = raw
  if (typeof rel !== 'string' || typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > SAVE_MAX_FILE_BYTES) return null
  if (!validRel(rel)) return null
  return { ...raw, rel, sha256, bytes }
}

/** A path inside a console folder: "/" separated, no "." or "..", no drive letters, no control characters. */
export function validRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > 1000 || /[\\:\u0000-\u001f]/.test(rel) || rel.startsWith('/')) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function parseVersion(raw: unknown): VersionRef | null {
  if (!isRecord(raw)) return null
  const { id, seen, empty, files } = raw
  if (typeof id !== 'string' || !VERSION_ID.test(id)) return null
  if (typeof seen !== 'string' || Number.isNaN(Date.parse(seen))) return null
  if (typeof empty !== 'boolean' || !Array.isArray(files) || files.length > MAX_FILES_PER_VERSION) return null
  const parsed = files.map(parseFile)
  if (parsed.some((f) => f === null)) return null
  return { ...raw, id, seen, empty, files: parsed as FileRef[] }
}

function parseRecord(key: string, raw: unknown): SaveRecord | null {
  if (!isRecord(raw) || key.length > MAX_KEY_CHARS) return null
  const { partition, folder, group, kind, game, present, lastSeen, versions } = raw
  if (typeof partition !== 'string' || typeof folder !== 'string' || typeof group !== 'string') return null
  if (typeof kind !== 'string' || typeof present !== 'boolean') return null
  if (game !== null && typeof game !== 'string') return null
  if (lastSeen !== null && (typeof lastSeen !== 'string' || Number.isNaN(Date.parse(lastSeen)))) return null
  if (!Array.isArray(versions)) return null
  if (!consoleInfo(folder) || !validRel(group)) return null
  if (keyOf(partition, folder, group) !== key) return null
  if (raw.about !== undefined && raw.about !== null && !isRecord(raw.about)) return null
  const parsed = versions.map(parseVersion)
  if (parsed.some((v) => v === null)) return null
  return {
    ...raw,
    key,
    partition,
    folder,
    group,
    kind: kind as SaveKind,
    game: (game as string | null) ?? null,
    present,
    lastSeen: (lastSeen as string | null) ?? null,
    versions: parsed as VersionRef[]
  }
}

/**
 * Reads an index. Null when it isn't one. Each record is checked, and a damaged record makes the whole index damaged.
 * A format number above this app's is read as far as it can be, marked `newer`, and never written over.
 * Fields this app doesn't know are kept, so a rewrite never drops them.
 */
export function parseIndex(data: unknown, card: { name: string; fingerprint: string }): VaultIndex | null {
  if (!isRecord(data) || typeof data.format !== 'number' || !Number.isInteger(data.format) || data.format < FORMAT) return null
  if (!isRecord(data.saves) || !isRecord(data.card)) return null
  if (data.card.fingerprint !== card.fingerprint) return null
  const saves: Record<string, SaveRecord> = {}
  for (const [key, raw] of Object.entries(data.saves)) {
    const record = parseRecord(key, raw)
    if (record === null) return null
    saves[key] = record
  }
  const index: VaultIndex = {
    ...data,
    format: data.format,
    card: { ...data.card, name: card.name, fingerprint: card.fingerprint },
    saves
  }
  if (data.format > FORMAT) index.newer = true
  return index
}

function emptyIndex(card: { name: string; fingerprint: string }): VaultIndex {
  return { format: FORMAT, card: { name: card.name, fingerprint: card.fingerprint }, saves: {} }
}

interface VersionFile {
  card: { fingerprint: string }
  key: string
  partition: string
  folder: string
  group: string
  kind: string
  game: string | null
  version: VersionRef
}

function parseVersionFile(raw: unknown, card: { fingerprint: string }): VersionFile | null {
  if (!isRecord(raw) || !isRecord(raw.card) || raw.card.fingerprint !== card.fingerprint) return null
  const version = parseVersion(raw.version)
  if (version === null || typeof raw.key !== 'string' || typeof raw.partition !== 'string') return null
  if (typeof raw.folder !== 'string' || typeof raw.group !== 'string' || typeof raw.kind !== 'string') return null
  if (!consoleInfo(raw.folder) || !validRel(raw.group)) return null
  if (keyOf(raw.partition, raw.folder, raw.group) !== raw.key) return null
  return {
    card: { fingerprint: card.fingerprint },
    key: raw.key,
    partition: raw.partition,
    folder: raw.folder,
    group: raw.group,
    kind: raw.kind,
    game: typeof raw.game === 'string' ? raw.game : null,
    version
  }
}

/** Reads every version record, to rebuild the index when it can't be read. Unreadable records are set aside. */
async function versionRecords(dir: string, card: { fingerprint: string }): Promise<VersionFile[]> {
  const names = await readdir(join(dir, 'versions')).catch(() => [] as string[])
  const out: VersionFile[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    if (!VERSION_ID.test(id)) continue
    const read = await readJsonFile(join(dir, 'versions', name), (d) => parseVersionFile(d, card), MAX_VERSION_RECORD_BYTES)
    if (read.state === 'ok') out.push(read.value)
    else if (read.state === 'damaged') await setAside(dir, join('versions', name), name)
  }
  return out
}

/**
 * Reads the index: the current one, else the previous one, else the rebuilt one. A damaged file is moved aside,
 * never replaced silently by an empty index. When it falls back, the version records are merged in, so nothing kept is lost.
 */
async function loadIndex(dir: string, card: { name: string; fingerprint: string }): Promise<{ index: VaultIndex; source: IndexSource }> {
  const current = await readJsonFile(join(dir, 'index.json'), (d) => parseIndex(d, card), MAX_INDEX_BYTES)
  if (current.state === 'ok') return { index: current.value, source: current.value.newer ? 'newer' : 'current' }
  if (current.state === 'damaged') await setAside(dir, 'index.json', `index-${Date.now()}`)

  const previous = await readJsonFile(join(dir, 'index.previous.json'), (d) => parseIndex(d, card), MAX_INDEX_BYTES)
  if (previous.state === 'damaged') await setAside(dir, 'index.previous.json', `index-previous-${Date.now()}`)
  const records = await versionRecords(dir, card)

  const index = previous.state === 'ok' ? previous.value : emptyIndex(card)
  const source: IndexSource =
    previous.state === 'ok' ? 'previous' : records.length > 0 || current.state === 'damaged' || previous.state === 'damaged' ? 'rebuilt' : 'new'
  // Every version kept on disk is in the index, whichever copy was used. Versions are never lost.
  for (const file of records) {
    const record = index.saves[file.key] ?? {
      key: file.key,
      partition: file.partition,
      folder: file.folder,
      group: file.group,
      kind: file.kind as SaveKind,
      game: file.game,
      present: false,
      lastSeen: null,
      versions: []
    }
    if (!record.versions.some((v) => v.id === file.version.id)) {
      record.versions.push(file.version)
      record.versions.sort((a, b) => a.id.localeCompare(b.id))
    }
    index.saves[file.key] = record
  }
  return { index, source: index.newer ? 'newer' : source }
}

/**
 * Writes the index: a temporary file, read back and checked, then the old index moves to index.previous.json and the
 * new one takes its name. A crash between the two renames leaves index.previous.json, which loads cleanly.
 */
async function writeIndex(dir: string, index: VaultIndex): Promise<void> {
  if (index.newer) throw new Error('a newer index is never written over')
  const text = JSON.stringify(index, null, 2) + '\n'
  const temp = await writeTemp(dir, 'index.json', Buffer.from(text, 'utf8'))
  try {
    const current = join(dir, 'index.json')
    const before = await lstat(current).catch(() => null)
    if (before !== null) await rename(current, join(dir, 'index.previous.json'))
    await rename(temp, current)
  } catch (error) {
    await unlinkQuiet(temp)
    throw error
  }
  await fsyncDir(dir)
}

/** Stores again any object of a version that is missing or doesn't match its hash, from the card's copy, which is checked first. */
async function healObjects(dir: string, version: VersionRef, save: SaveEntry, mount: string | null): Promise<void> {
  if (mount === null) return
  for (const file of version.files) {
    if ((await readObject(dir, file.sha256)) !== null) continue
    const live = save.files.find((f) => f.rel.toLowerCase() === file.rel.toLowerCase())
    if (!live || live.sha256 !== file.sha256) continue
    try {
      const data = await readFile(join(mount, save.folder, ...file.rel.split('/')))
      if (sha256Of(data) === file.sha256) await writeObject(dir, data, file.sha256)
    } catch {
      /* Not healed this time. The version is still refused when it is put back. */
    }
  }
}

/** Reads the card's saves and adds a version for each save that has changed. Only reads the card. Never deletes. */
export async function keepSaves(
  drive: Drive,
  vault: string,
  options: { signal?: AbortSignal } = {}
): Promise<KeepOutcome> {
  if (!checkDrive(drive).ok || gamesPartitions(drive).length === 0) {
    return { status: 'skipped', added: 0, missing: 0, unreadable: 0, source: 'current' }
  }
  const listing = await readSaves(drive)
  if (options.signal?.aborted) return { status: 'interrupted', added: 0, missing: 0, unreadable: 0, source: 'current' }
  let dir: string
  try {
    dir = await cardDir(vault, drive)
  } catch {
    // The vault can't be used (a link, or a file where a folder should be). Nothing is written, and nothing is called missing.
    return { status: 'failed', added: 0, missing: 0, unreadable: 0, source: 'current' }
  }
  const card = cardOf(drive)
  const { index, source } = await loadIndex(dir, card)
  // A newer app's copies are read, never written over: nothing is added or changed here.
  if (source === 'newer') return { status: 'skipped', added: 0, missing: 0, unreadable: 0, source }
  const now = new Date()
  const stamp = now.toISOString()
  const mounts = new Map(drive.partitions.map((p) => [p.label, p.mountPath] as const))

  let added = 0
  let unreadable = 0
  let interrupted = false
  const seen = new Set<string>()
  for (const save of listing.saves) {
    seen.add(save.key)
    if (save.state === 'unreadable') {
      unreadable++
      continue
    }
    if (options.signal?.aborted) {
      interrupted = true
      break
    }
    const record = index.saves[save.key] ?? recordFor(save)
    record.partition = save.partition
    record.folder = save.folder
    record.group = save.group
    record.kind = save.kind
    record.game = save.game
    record.present = true
    record.lastSeen = stamp
    index.saves[save.key] = record
    const latest = record.versions[record.versions.length - 1]
    if (latest && sameFiles(latest.files, save)) {
      // The card matches the newest version. If that version's bytes were damaged in the vault, the card's copy repairs them.
      await healObjects(dir, latest, save, mounts.get(save.partition) ?? null)
      continue
    }
    const version = await addVersion(dir, card.fingerprint, record, save, mounts.get(save.partition) ?? null, now)
    if (version) {
      record.versions.push(version)
      added++
    } else {
      unreadable++
    }
  }
  for (const record of Object.values(index.saves)) {
    if (seen.has(record.key) || !record.present) continue
    if (!folderReadable(listing, record.partition, record.folder)) continue
    record.present = false
  }
  // Written even when interrupted: every version added so far is in the index, so nothing is added twice.
  await writeIndex(dir, index)
  return {
    status: interrupted ? 'interrupted' : 'kept',
    added,
    missing: countMissing(index),
    unreadable,
    source
  }
}

function cardOf(drive: Drive): { name: string; fingerprint: string } {
  return { name: drive.name, fingerprint: fingerprintOf(drive) }
}

function recordFor(save: SaveEntry): SaveRecord {
  return {
    key: save.key,
    partition: save.partition,
    folder: save.folder,
    group: save.group,
    kind: save.kind,
    game: save.game,
    present: true,
    lastSeen: null,
    versions: []
  }
}

function countMissing(index: VaultIndex): number {
  return Object.values(index.saves).filter((r) => !r.present).length
}

function sameFiles(files: FileRef[], save: SaveEntry): boolean {
  if (files.length !== save.files.length) return false
  const now = new Map(save.files.map((f) => [f.rel.toLowerCase(), f.sha256]))
  return files.every((f) => now.get(f.rel.toLowerCase()) === f.sha256) && files.length === now.size
}

/**
 * Copies the bytes of every file of a save into the vault and records a new version. Re-reads each file and refuses
 * if it changed since it was listed. Returns null when any copy fails: then nothing is recorded for that save.
 */
async function addVersion(
  dir: string,
  fingerprint: string,
  record: SaveRecord,
  save: SaveEntry,
  mount: string | null,
  now: Date
): Promise<VersionRef | null> {
  if (mount === null || save.files.length === 0 || save.files.length > MAX_FILES_PER_VERSION) return null
  const files: FileRef[] = []
  const id = newVersionId(now)
  try {
    for (const file of save.files) {
      if (file.sha256 === null) return null
      const abs = join(mount, save.folder, ...file.rel.split('/'))
      const data = await readFile(abs)
      if (sha256Of(data) !== file.sha256) return null
      await writeObject(dir, data, file.sha256)
      files.push({ rel: file.rel, sha256: file.sha256, bytes: data.length })
    }
    const version: VersionRef = { id, seen: now.toISOString(), empty: save.state === 'empty', files }
    await writeVersionRecord(dir, fingerprint, record, version)
    return version
  } catch {
    return null
  }
}

async function writeVersionRecord(dir: string, fingerprint: string, record: SaveRecord, version: VersionRef): Promise<void> {
  const body = {
    format: FORMAT,
    card: { fingerprint },
    key: record.key,
    partition: record.partition,
    folder: record.folder,
    group: record.group,
    kind: record.kind,
    game: record.game,
    version
  }
  const temp = await writeTemp(join(dir, 'versions'), version.id, Buffer.from(JSON.stringify(body, null, 2) + '\n', 'utf8'))
  try {
    await rename(temp, join(dir, 'versions', `${version.id}.json`))
  } catch (error) {
    await unlinkQuiet(temp)
    throw error
  }
  await fsyncDir(join(dir, 'versions'))
}

/** A version of one save, with its files' bytes checked against their hashes. */
export type LoadedVersion =
  | { status: 'ok'; record: SaveRecord; files: { rel: string; data: Buffer }[]; version: VersionRef }
  | { status: 'damaged'; record: SaveRecord; version: VersionRef }
  | { status: 'missing' }

/** Loads one version of a save from the vault. Every object's hash is checked. Nothing is written. */
export async function loadVersion(vault: string, drive: Drive, key: string, versionId: string): Promise<LoadedVersion> {
  const dir = join(vault, 'saves', cardFolderName(drive))
  const card = cardOf(drive)
  const info = await stat(dir).catch(() => null)
  if (!info?.isDirectory()) return { status: 'missing' }
  const { index } = await loadIndex(dir, card)
  const record = index.saves[key]
  const version = record?.versions.find((v) => v.id === versionId)
  if (!record || !version) return { status: 'missing' }
  const files: { rel: string; data: Buffer }[] = []
  for (const file of version.files) {
    const data = await readObject(dir, file.sha256)
    if (data === null || data.length !== file.bytes) return { status: 'damaged', record, version }
    files.push({ rel: file.rel, data })
  }
  return { status: 'ok', record, files, version }
}

/** The newest version older than `versionId` whose files are all intact and that is not empty. Null when there is none. */
export async function nextGoodVersion(vault: string, drive: Drive, key: string, versionId: string): Promise<string | null> {
  const dir = join(vault, 'saves', cardFolderName(drive))
  const { index } = await loadIndex(dir, cardOf(drive))
  const record = index.saves[key]
  if (!record) return null
  const at = record.versions.findIndex((v) => v.id === versionId)
  for (let i = at - 1; i >= 0; i--) {
    const candidate = record.versions[i]!
    if (candidate.empty) continue
    const loaded = await loadVersion(vault, drive, key, candidate.id)
    if (loaded.status === 'ok') return candidate.id
  }
  return null
}

/** Summary for the Saves tab: which card and date a comparison is with, the saves gone, and how big the vault is. */
export interface VaultSummary {
  cardName: string
  /** The last time the card was read into the vault, ISO, or null when it never was. */
  lastSeen: string | null
  sizeBytes: number
  saves: number
  /** Saves that were on the card last time and aren't now. Only saves on a card that was read this time. */
  missing: SaveRecord[]
  source: IndexSource
  /** Plain sentence when the index had to be recovered. */
  recovered: string | null
}

/** Reads the vault for one card and compares it with the card as read now. Only reads. */
export async function vaultSummary(drive: Drive, vault: string, listing: SaveListing): Promise<VaultSummary> {
  const dir = join(vault, 'saves', cardFolderName(drive))
  const info = await stat(dir).catch(() => null)
  if (!info?.isDirectory()) {
    return { cardName: drive.name, lastSeen: null, sizeBytes: 0, saves: 0, missing: [], source: 'new', recovered: null }
  }
  const { index, source } = await loadIndex(dir, cardOf(drive))
  const seen = new Set(listing.saves.map((s) => s.key))
  // Missing: seen on the card at some time, not on it now, and its folder was read this time.
  const missing = Object.values(index.saves).filter(
    (r) => (r.present || r.lastSeen !== null) && !seen.has(r.key) && folderReadable(listing, r.partition, r.folder)
  )
  const lastSeen = Object.values(index.saves).reduce<string | null>(
    (latest, r) => (r.lastSeen !== null && (latest === null || r.lastSeen > latest) ? r.lastSeen : latest),
    null
  )
  return {
    cardName: drive.name,
    lastSeen,
    sizeBytes: await sizeOf(dir),
    saves: Object.keys(index.saves).length,
    missing: missing.sort((a, b) => (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '')),
    source,
    recovered: recoveredText(source)
  }
}

/** The sentence the Saves tab shows about how the saves list was read. Null when nothing needs saying. */
export function recoveredText(source: IndexSource): string | null {
  if (source === 'newer') {
    return 'These copies were made by a newer version of RK3326 Studio. They are shown as they are, and nothing new is saved to them by this version.'
  }
  if (source === 'current' || source === 'new') return null
  return 'The saves list was damaged, so it was rebuilt from the saved copies. Nothing was lost.'
}

/** The index of one card, as read now. Used by the Saves tab for version lists. */
export async function vaultIndexOf(drive: Drive, vault: string): Promise<{ index: VaultIndex; source: IndexSource } | null> {
  const dir = join(vault, 'saves', cardFolderName(drive))
  const info = await stat(dir).catch(() => null)
  if (!info?.isDirectory()) return null
  return loadIndex(dir, cardOf(drive))
}

/** Total size of everything in one card's vault folder. Only reads sizes. */
async function sizeOf(dir: string): Promise<number> {
  let total = 0
  for (const sub of ['objects', 'versions', 'damaged', '']) {
    const names = await readdir(join(dir, sub), { withFileTypes: true }).catch(() => [])
    for (const entry of names) {
      if (!entry.isFile()) continue
      total += (await stat(join(dir, sub, entry.name)).catch(() => null))?.size ?? 0
    }
  }
  return total
}

/** True when a save's version and the card's files match in name and content. Exposed for the restore step. */
export function versionMatches(version: VersionRef, files: { rel: string; sha256: string | null }[]): boolean {
  if (version.files.length !== files.length) return false
  const now = new Map(files.map((f) => [f.rel.toLowerCase(), f.sha256]))
  return version.files.every((f) => now.get(f.rel.toLowerCase()) === f.sha256)
}

/** Checks that a version's file paths are safe to write back under a console folder. */
export function versionPathsRefusal(folder: string, version: VersionRef): string | null {
  for (const file of version.files) {
    const refusal = saveRefusal(`${folder}/${file.rel}`)
    if (refusal !== null) return refusal
  }
  return null
}
