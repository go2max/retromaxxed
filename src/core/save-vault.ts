import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readdir, readFile, rename, stat, statfs, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { TEMP_SUFFIX } from './backup'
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
 *
 * Which card: the fingerprint is made only from the card's size and its partitions' sizes, sorted. The name, the labels
 * and the formats are left out, because a reader names a card and a person can rename one. A folder is found by its
 * fingerprint at the end of its name. Two cards of the same layout therefore share copies. That is safe, because
 * nothing here removes a copy or puts one back by itself.
 *
 * Every read and write of one card's index goes through a lock on that card's folder, so a keep, a view and a
 * put-back never see or write a half-made index.
 */

const FORMAT = 1
const VERSION_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const SHA256 = /^[0-9a-f]{64}$/
const MAX_INDEX_BYTES = 64 * 1024 * 1024
const MAX_VERSION_RECORD_BYTES = 4 * 1024 * 1024
const MAX_FILES_PER_VERSION = 500
const MAX_KEY_CHARS = 600
/** Most bytes one put-back may load into memory. A bigger preview is refused, and the person is asked for fewer saves. */
export const MAX_RESTORE_BYTES = 256 * 1024 * 1024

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
  /** Set by "Keep": this version is never removed. Absent means not kept. */
  keep?: boolean
  /** 'shared' for a copy that came from a shared file. Only chosen when the person picks it. */
  from?: 'shared'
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
  /** How many versions to keep: a number, or null/absent for All. Only ever applied by an explicit, confirmed action. */
  keepLast?: number | null
  /** Set by "I removed these on purpose". Hides the save from the top of the Saves tab. Cleared when it is seen again. */
  dismissed?: boolean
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
  status: 'kept' | 'skipped' | 'interrupted' | 'failed' | 'no-room'
  /** Set when status is 'no-room': how many more bytes the computer needs before any copy is written. */
  neededBytes?: number
  /** Versions added this time. */
  added: number
  /** Saves that were on the card last time and are not on it now. */
  missing: number
  /** Saves that couldn't be read this time. Their records are left as they were. */
  unreadable: number
  /** Saves too big to keep here. They are on the card, so they are never counted as missing. */
  tooBig: number
  /** True when the run did not finish cleanly: a save was interrupted, could not be copied, or the index could not be written. */
  incomplete: boolean
  source: IndexSource
  /** Why nothing was kept, when it wasn't: the card couldn't be told apart from others, or the index is from a newer app. */
  reason?: 'unknown-card' | 'newer-app'
}

/**
 * The card's fingerprint: a hash of its size and its partitions' sizes, sorted. Null when any size is unknown, because
 * then it can't be told which card this is, and nothing is kept for it.
 */
export function fingerprintOf(drive: Drive): string | null {
  return fingerprintOfSizes([drive.size, ...drive.partitions.map((p) => p.size)])
}

/**
 * The card's key from its mark: the sizes plus each partition's volume id, when every partition has one (a strong
 * mark). Two identical cards with different volume ids get different keys. Null when any size is unknown. A weak card
 * (a partition with no volume id) gets the sizes key, the same as before, so nothing changes for it.
 */
export function cardKeyOf(drive: Drive): string | null {
  const sizes = fingerprintOf(drive)
  if (sizes === null) return null
  const ids = drive.partitions.map((p) => p.volumeId)
  if (drive.partitions.length === 0 || !ids.every((id): id is string => typeof id === 'string' && id !== '')) return sizes
  return `${createHash('sha256').update(JSON.stringify(ids)).digest('hex').slice(0, 8)} ${sizes}`
}

/** The card identity from its sizes: the card's size then each partition's. Null when any size is missing. */
export function fingerprintOfSizes(sizes: (number | null | undefined)[]): string | null {
  if (!sizes.every((n): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)) return null
  return createHash('sha256').update(JSON.stringify([...sizes].sort((a, b) => a - b))).digest('hex').slice(0, 12)
}

/** A readable name for a card's folder. Only the readable part: the fingerprint is what finds it. */
function readableName(drive: Drive): string {
  const label = Array.from(String(drive.name ?? '').replace(/[^\p{L}\p{Nd} _-]/gu, '').replace(/\s+/g, ' ').trim())
    .slice(0, 40)
    .join('')
    .trim()
  return label || 'Card'
}

/** The folder name for one card: its readable name, then its key. Ends with the sizes, so an older app still finds it. */
export function cardFolderName(drive: Drive): string {
  return `${readableName(drive)} ${cardKeyOf(drive) ?? 'unknown'}`
}

/** The file in a card's folder that names the cards linked to it. Written only by linkCardFolder, atomically. */
export const LINK_FILE = 'card-link.json'
const MAX_LINKS = 200

/** A card folder's link record: the keys of the cards it belongs to. Missing is "no marks yet"; unreadable is "damaged". */
type LinkRead = { state: 'none' } | { state: 'ok'; marks: string[] } | { state: 'damaged' }

async function readLink(folder: string): Promise<LinkRead> {
  let data: Buffer
  try {
    data = await readFile(join(folder, LINK_FILE))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'none' } : { state: 'damaged' }
  }
  try {
    const body = JSON.parse(data.toString('utf8')) as unknown
    if (typeof body !== 'object' || body === null || (body as { format?: unknown }).format !== 1) return { state: 'damaged' }
    const marks = (body as { marks?: unknown }).marks
    if (!Array.isArray(marks) || marks.length > MAX_LINKS || !marks.every((m) => typeof m === 'string' && m.length > 0 && m.length <= 100)) {
      return { state: 'damaged' }
    }
    return { state: 'ok', marks: marks as string[] }
  } catch {
    return { state: 'damaged' }
  }
}

/** Adds a card's key to a folder's link record. Atomic: a temporary file, synced, then renamed. Refuses a damaged record. */
export async function linkCardFolder(folder: string, key: string): Promise<boolean> {
  return locked(folder, async () => {
    const link = await readLink(folder)
    if (link.state === 'damaged') return false
    const marks = link.state === 'ok' ? link.marks : []
    if (marks.includes(key)) return true
    const body = Buffer.from(JSON.stringify({ format: 1, marks: [...marks, key] }, null, 2) + '\n', 'utf8')
    const temp = await writeTemp(folder, LINK_FILE, body)
    try {
      await rename(temp, join(folder, LINK_FILE))
    } catch (error) {
      await unlinkQuiet(temp)
      throw error
    }
    await fsyncDir(folder)
    return true
  })
}

export type CardFolderChoice =
  | { kind: 'own' | 'linked' | 'new' | 'weak'; folder: string; openQuestion?: true; oldFolder?: string }
  | { kind: 'ask'; oldFolder: string; ownFolder: string; name: string }
  | { kind: 'unreadable'; reason: 'no-sizes' | 'damaged-record' }

/** The file in a card's own folder that keeps the answers to "is this the card called ...?". Written only by recordCardAnswer. */
export const ANSWERS_FILE = 'card-answers.json'
const MAX_ANSWERS = 200
export type CardAnswer = 'other' | 'not-sure'
export interface AnswerRecord {
  oldFolder: string
  answer: CardAnswer
  day: string
}
type AnswersRead = { state: 'none' } | { state: 'ok'; answers: AnswerRecord[] } | { state: 'damaged' }

/** The local day as YYYY-MM-DD. A "not sure" is asked again on a later day. */
export function localDay(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}

function validFolderName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 300 && !/[\\/\0]/.test(name) && name !== '.' && name !== '..'
}

/** A card folder's answers. Missing is "none"; unreadable or wrongly shaped is "damaged" (treated as none, never written over). */
async function readAnswers(folder: string): Promise<AnswersRead> {
  let data: Buffer
  try {
    data = await readFile(join(folder, ANSWERS_FILE))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'none' } : { state: 'damaged' }
  }
  try {
    const body = JSON.parse(data.toString('utf8')) as { version?: unknown; answers?: unknown }
    if (typeof body !== 'object' || body === null || body.version !== 1 || !Array.isArray(body.answers)) return { state: 'damaged' }
    if (body.answers.length > MAX_ANSWERS) return { state: 'damaged' }
    const answers: AnswerRecord[] = []
    for (const a of body.answers as Partial<AnswerRecord>[]) {
      if (!validFolderName(a?.oldFolder) || (a.answer !== 'other' && a.answer !== 'not-sure')) return { state: 'damaged' }
      if (typeof a.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.day)) return { state: 'damaged' }
      answers.push({ oldFolder: a.oldFolder, answer: a.answer, day: a.day })
    }
    return { state: 'ok', answers }
  } catch {
    return { state: 'damaged' }
  }
}

/**
 * Which folder a card uses. Pure reading: nothing is created or written here.
 * own: the folder named for this card's key. linked: an older folder that names this card in its link record.
 * ask: an older sizes-only folder with no link record yet; it may belong to another card, so the person is asked first
 * (ownFolder is where a write goes). new: no folder yet. weak: a card without volume ids, the way it was before.
 * unreadable: a size is missing, or a folder's link record is damaged, so nothing is written.
 *
 * The answers in the card's own folder change the question: "other" removes that old folder from the question for
 * good; "not-sure" asks again on a later day, and on the same day gives 'own' with openQuestion (and the old folder).
 * An open question with a folder of its own gives 'own' with openQuestion too, so the page can still show it.
 */
export async function resolveCardFolder(drive: Drive, vault: string, now: Date = new Date()): Promise<CardFolderChoice> {
  const sizes = fingerprintOf(drive)
  if (sizes === null) return { kind: 'unreadable', reason: 'no-sizes' }
  const key = cardKeyOf(drive) ?? sizes
  const base = join(vault, 'saves')
  const ownFolder = join(base, `${readableName(drive)} ${key}`)
  const names = (await readdir(base).catch(() => [] as string[])).filter((n) => n === sizes || n.endsWith(` ${sizes}`)).sort()
  const candidates: string[] = []
  for (const name of names) {
    const abs = join(base, name)
    const info = await lstat(abs).catch(() => null)
    if (info?.isDirectory() && !info.isSymbolicLink()) candidates.push(abs)
  }
  if (key === sizes) {
    const first = candidates[0]
    return first ? { kind: 'weak', folder: first } : { kind: 'weak', folder: ownFolder }
  }
  const links = new Map<string, LinkRead>()
  for (const abs of candidates) {
    const link = await readLink(abs)
    if (link.state === 'damaged') return { kind: 'unreadable', reason: 'damaged-record' }
    links.set(abs, link)
  }
  const own = candidates.find((abs) => abs.endsWith(` ${key}`) || basenameOf(abs) === key)
  const linked = candidates.find((abs) => {
    const link = links.get(abs)
    return link?.state === 'ok' && link.marks.includes(key)
  })
  if (own === undefined && linked) return { kind: 'linked', folder: linked }
  const answersRead = await readAnswers(own ?? ownFolder)
  const answerOf = (abs: string): AnswerRecord | undefined =>
    answersRead.state === 'ok' ? answersRead.answers.find((a) => a.oldFolder === basenameOf(abs)) : undefined
  const today = localDay(now)
  // Old folders still in the question: not this card's own, not linked to it, and not answered "other".
  const oldOnes = candidates.filter((abs) => {
    if (abs === own || abs === linked) return false
    const link = links.get(abs)
    if (link?.state === 'ok' && link.marks.length > 0) return false
    return answerOf(abs)?.answer !== 'other'
  })
  const todayOne = oldOnes.find((abs) => answerOf(abs)?.answer === 'not-sure' && answerOf(abs)?.day === today)
  const open = oldOnes.find((abs) => {
    const a = answerOf(abs)
    return !a || (a.answer === 'not-sure' && a.day !== today)
  })
  const askAgain = open !== undefined && answerOf(open) !== undefined
  if (todayOne) return { kind: 'own', folder: own ?? ownFolder, openQuestion: true, oldFolder: todayOne }
  if (open && askAgain) return { kind: 'ask', oldFolder: open, ownFolder: own ?? ownFolder, name: nameOfOld(open, sizes) }
  if (own) return open ? { kind: 'own', folder: own, openQuestion: true, oldFolder: open } : { kind: 'own', folder: own }
  if (linked) return { kind: 'linked', folder: linked }
  if (open) return { kind: 'ask', oldFolder: open, ownFolder, name: nameOfOld(open, sizes) }
  return { kind: 'new', folder: ownFolder }
}

function nameOfOld(abs: string, sizes: string): string {
  return basenameOf(abs).replace(new RegExp(` ${sizes}$`), '') || 'Card'
}

/**
 * Records one answer to the open question: 'yes' links the old folder to this card; 'other' and 'not-sure' are written
 * to the card's own folder. The old folder is never changed by 'other' or 'not-sure'. A damaged answers file is moved
 * aside into damaged/ first, never written over. Returns what happened; 'no-question' when nothing is open.
 */
export async function recordCardAnswer(
  drive: Drive,
  vault: string,
  answer: 'yes' | CardAnswer,
  now: Date = new Date()
): Promise<'linked' | 'saved' | 'no-question' | 'unreadable' | 'failed'> {
  const choice = await resolveCardFolder(drive, vault, now)
  if (choice.kind === 'unreadable') return 'unreadable'
  const oldFolder = choice.kind === 'ask' || (choice.kind === 'own' && choice.openQuestion) ? choice.oldFolder : undefined
  if (oldFolder === undefined) return 'no-question'
  const oldName = basenameOf(oldFolder)
  if (answer === 'yes') {
    return (await linkCardFolder(oldFolder, cardKeyOf(drive) ?? fingerprintOf(drive) ?? '')) ? 'linked' : 'failed'
  }
  const dir = await cardDir(vault, drive)
  if (dir === null) return 'unreadable'
  return locked(dir, async () => {
    const read = await readAnswers(dir)
    if (read.state === 'damaged') {
      const aside = join(dir, 'damaged', `${ANSWERS_FILE.replace(/\.json$/, '')}.${localDay(now)}-${randomBytes(3).toString('hex')}.json`)
      await rename(join(dir, ANSWERS_FILE), aside).catch((error) => console.error('save-vault: a damaged answers file could not be set aside', error))
    }
    const kept = read.state === 'ok' ? read.answers.filter((a) => a.oldFolder !== oldName) : []
    const entry: AnswerRecord = { oldFolder: oldName, answer, day: localDay(now) }
    const body = Buffer.from(JSON.stringify({ version: 1, answers: [...kept, entry] }, null, 2) + '\n', 'utf8')
    const temp = await writeTemp(dir, ANSWERS_FILE, body)
    try {
      await rename(temp, join(dir, ANSWERS_FILE))
    } catch (error) {
      await unlinkQuiet(temp)
      throw error
    }
    await fsyncDir(dir)
    return 'saved' as const
  })
}

function basenameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/**
 * The folder to read a card's copies from. For an 'ask' the older folder is read (read-only callers only); a writer
 * asks with forWrite and gets null, so nothing is written to a folder that may be another card's. Null when none.
 */
async function existingCardFolder(vault: string, drive: Drive, forWrite = false): Promise<string | null> {
  return (await existingCardFolderInfo(vault, drive, forWrite))?.dir ?? null
}

/**
 * As existingCardFolder, and says whether the folder may only be read. While a question is open, the old folder is
 * read-only; writers get the card's own folder (where a new copy goes), which may not exist yet, so null.
 */
async function existingCardFolderInfo(vault: string, drive: Drive, forWrite = false): Promise<{ dir: string; readOnly: boolean } | null> {
  const choice = await resolveCardFolder(drive, vault)
  if (choice.kind === 'unreadable') return null
  if (choice.kind === 'ask') {
    if (!forWrite) return { dir: choice.oldFolder, readOnly: true }
    return (await lstat(choice.ownFolder).catch(() => null))?.isDirectory() ? { dir: choice.ownFolder, readOnly: false } : null
  }
  if (choice.kind === 'new') return null
  if (choice.kind === 'weak' && (await lstat(choice.folder).catch(() => null)) === null) return null
  return { dir: choice.folder, readOnly: false }
}

/** Creates the folders for one card in the vault, refusing any link on the way. Null when the card can't be told apart. */
async function cardDir(vault: string, drive: Drive): Promise<string | null> {
  const choice = await resolveCardFolder(drive, vault)
  if (choice.kind === 'unreadable') return null
  const dir = choice.kind === 'ask' ? choice.ownFolder : choice.folder
  for (const folder of [vault, join(vault, 'saves'), dir, join(dir, 'objects'), join(dir, 'versions'), join(dir, 'damaged')]) {
    await mkdir(folder, { recursive: true }).catch(() => {})
    const info = await lstat(folder)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('unsafe vault folder')
  }
  return dir
}

/** One queue per card folder: every read and write of its index runs in turn. */
const queues = new Map<string, Promise<unknown>>()

function locked<T>(dir: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(dir) ?? Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  queues.set(dir, tail)
  void tail.then(() => {
    if (queues.get(dir) === tail) queues.delete(dir)
  })
  return run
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

/** The saves list could not be read for a reason other than "not there" (locked, busy, I/O). Nothing is moved or replaced. */
export const VAULT_UNREADABLE_TEXT = "The computer's saves list couldn't be read, so nothing was changed. Try again in a moment."

type Read<T> = { state: 'absent' } | { state: 'damaged' } | { state: 'unreadable' } | { state: 'ok'; value: T }

async function readJsonFile<T>(path: string, parse: (data: unknown) => T | null, limit: number): Promise<Read<T>> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : 'unreadable' as const))
  if (info === 'unreadable') return { state: 'unreadable' }
  if (!info) return { state: 'absent' }
  if (!info.isFile() || info.size > limit) return { state: 'damaged' }
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'absent' } : { state: 'unreadable' }
  }
  try {
    const value = parse(JSON.parse(text))
    return value === null ? { state: 'damaged' } : { state: 'ok', value }
  } catch {
    return { state: 'damaged' }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A console folder name as the card has it: one plain name, so a save in a folder the app doesn't know (a bios folder, or
 * a standalone emulator's folder) is kept in the index like any other. Dropping it would lose its versions from the index.
 */
export function validFolder(folder: string): boolean {
  return validRel(folder) && !folder.includes('/')
}

/** A path inside a console folder: "/" separated, no "." or "..", no drive letters, no control characters. */
export function validRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > 1000 || /[\\:\u0000-\u001f]/.test(rel) || rel.startsWith('/')) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** A file ref from an untrusted file. Every field is checked, and fields this app doesn't know are kept. */
function parseFile(raw: unknown): FileRef | null {
  if (!isRecord(raw)) return null
  const { rel, sha256, bytes } = raw
  if (typeof rel !== 'string' || typeof sha256 !== 'string' || !SHA256.test(sha256)) return null
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > SAVE_MAX_FILE_BYTES) return null
  if (!validRel(rel)) return null
  return { ...raw, rel, sha256, bytes }
}

function parseVersion(raw: unknown): VersionRef | null {
  if (!isRecord(raw)) return null
  const { id, seen, empty, files } = raw
  if (typeof id !== 'string' || !VERSION_ID.test(id)) return null
  if (typeof seen !== 'string' || Number.isNaN(Date.parse(seen))) return null
  if (typeof empty !== 'boolean' || !Array.isArray(files) || files.length > MAX_FILES_PER_VERSION) return null
  if (raw.keep !== undefined && typeof raw.keep !== 'boolean') return null
  const parsed = files.map(parseFile)
  if (parsed.some((f) => f === null)) return null
  return { ...raw, id, seen, empty, files: parsed as FileRef[] }
}

/** A keep count the Saves tab offers: a whole number from 1 to 100000. */
export function isKeepLast(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100000
}

function parseRecord(key: string, raw: unknown): SaveRecord | null {
  if (!isRecord(raw) || key.length > MAX_KEY_CHARS) return null
  const { partition, folder, group, kind, game, present, lastSeen, versions } = raw
  if (typeof partition !== 'string' || typeof folder !== 'string' || typeof group !== 'string') return null
  if (typeof kind !== 'string' || typeof present !== 'boolean') return null
  if (game !== null && typeof game !== 'string') return null
  if (lastSeen !== null && (typeof lastSeen !== 'string' || Number.isNaN(Date.parse(lastSeen)))) return null
  if (!Array.isArray(versions)) return null
  if (!validFolder(folder) || !validRel(group)) return null
  if (keyOf(partition, folder, group) !== key) return null
  if (raw.about !== undefined && raw.about !== null && !isRecord(raw.about)) return null
  if (raw.dismissed !== undefined && typeof raw.dismissed !== 'boolean') return null
  if (raw.keepLast !== undefined && raw.keepLast !== null && !isKeepLast(raw.keepLast)) return null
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
  if (!validFolder(raw.folder) || !validRel(raw.group)) return null
  if (keyOf(raw.partition, raw.folder, raw.group) !== raw.key) return null
  return {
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
async function versionRecords(dir: string, card: { fingerprint: string }, mayRepair = true): Promise<VersionFile[]> {
  const names = await readdir(join(dir, 'versions')).catch(() => [] as string[])
  const out: VersionFile[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = name.slice(0, -5)
    if (!VERSION_ID.test(id)) continue
    const read = await readJsonFile(join(dir, 'versions', name), (d) => parseVersionFile(d, card), MAX_VERSION_RECORD_BYTES)
    if (read.state === 'ok') out.push(read.value)
    else if (read.state === 'damaged' && mayRepair) await setAside(dir, join('versions', name), name)
    else if (read.state === 'unreadable') throw new Error(VAULT_UNREADABLE_TEXT)
  }
  return out
}

/**
 * Reads the index: the current one, else the previous one, else the rebuilt one. A damaged file is moved aside,
 * never replaced silently by an empty index. When it falls back, the version records are merged in, so nothing kept is lost.
 * Callers hold the card's lock.
 */
async function loadIndex(
  dir: string,
  card: { name: string; fingerprint: string },
  mayRepair = true
): Promise<{ index: VaultIndex; source: IndexSource }> {
  const current = await readJsonFile(join(dir, 'index.json'), (d) => parseIndex(d, card), MAX_INDEX_BYTES)
  if (current.state === 'ok') return { index: current.value, source: current.value.newer ? 'newer' : 'current' }
  // A read that fails for another reason is not a damaged index: nothing is moved aside or replaced.
  if (current.state === 'unreadable') throw new Error(VAULT_UNREADABLE_TEXT)
  if (current.state === 'damaged' && mayRepair) await setAside(dir, 'index.json', `index-${Date.now()}`)

  const previous = await readJsonFile(join(dir, 'index.previous.json'), (d) => parseIndex(d, card), MAX_INDEX_BYTES)
  if (previous.state === 'unreadable') throw new Error(VAULT_UNREADABLE_TEXT)
  if (previous.state === 'damaged' && mayRepair) await setAside(dir, 'index.previous.json', `index-previous-${Date.now()}`)
  const records = await versionRecords(dir, card, mayRepair)

  const index = previous.state === 'ok' ? previous.value : emptyIndex(card)
  const source: IndexSource =
    previous.state === 'ok' ? 'previous' : records.length > 0 || current.state === 'damaged' || previous.state === 'damaged' ? 'rebuilt' : 'new'
  // Only when a copy is used instead of the current index (it returned above otherwise) is every version record on disk merged in.
  // A current index is never merged with the records, so a version removed on purpose can't come back from a left-behind record.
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
 * A newer app's index is never written over.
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

function cardOf(drive: Drive): { name: string; fingerprint: string } {
  return { name: drive.name, fingerprint: fingerprintOf(drive) ?? 'unknown' }
}

/**
 * Reads the card's saves and adds a version for each save that has changed. Only reads the card. Never deletes.
 * It does not hold the busy flag, so other jobs can run beside it. `shouldStop` is asked before each save; when it
 * says stop, the keep stops there, keeping everything it has already done, and the missing list is not updated.
 */
/**
 * A version the person made or kept from their own card. Versions from a shared file are never the newest copy for
 * keeping, putting back or sharing. They are chosen only when the person picks them.
 */
export function isOwnVersion(version: VersionRef): boolean {
  return version.from !== 'shared'
}

/** Free bytes on the computer where the vault is. Null when it can't be read, which never stops a copy by itself. */
async function freeBytesOf(dir: string): Promise<number | null> {
  try {
    const info = await statfs(dir)
    return Number(info.bavail) * Number(info.bsize)
  } catch {
    return null
  }
}

export async function keepSaves(
  drive: Drive,
  vault: string,
  options: { signal?: AbortSignal; shouldStop?: () => boolean; freeBytes?: (dir: string) => Promise<number | null> } = {}
): Promise<KeepOutcome> {
  const none = (status: KeepOutcome['status'], reason?: KeepOutcome['reason']): KeepOutcome => ({
    status,
    added: 0,
    missing: 0,
    unreadable: 0,
    tooBig: 0,
    incomplete: status !== 'kept',
    source: 'current',
    ...(reason ? { reason } : {})
  })
  if (fingerprintOf(drive) === null) return none('skipped', 'unknown-card')
  if (!checkDrive(drive).ok || gamesPartitions(drive).length === 0) return none('skipped')
  if (options.signal?.aborted || options.shouldStop?.()) return none('interrupted')
  const listing = await readSaves(drive)
  let dir: string | null
  try {
    dir = await cardDir(vault, drive)
  } catch {
    return none('failed')
  }
  if (dir === null) return none('skipped', 'unknown-card')
  const mounts = new Map(drive.partitions.map((p) => [p.label, p.mountPath] as const))

  return locked(dir, async () => {
    const card = cardOf(drive)
    const { index, source } = await loadIndex(dir, card)
    if (source === 'newer') return { ...none('skipped', 'newer-app'), source }
    // Room first: if the computer can't hold the new copies, nothing is written at all.
    let needed = 0
    for (const save of listing.saves) {
      if (save.state === 'unreadable' || save.state === 'too-big') continue
      const latest = index.saves[save.key]?.versions.filter(isOwnVersion).at(-1)
      if (latest && sameFiles(latest.files, save)) continue
      needed += save.bytes
    }
    if (needed > 0) {
      const free = await (options.freeBytes ?? freeBytesOf)(dir)
      const reserve = 16 * 1024 * 1024
      if (free !== null && free < needed + reserve) return { ...none('no-room'), neededBytes: needed + reserve - free }
    }
    const now = new Date()
    const stamp = now.toISOString()
    // Every save the card shows, before anything is looked at: a stop part way must not mark an unread save as missing.
    const seen = new Set(listing.saves.map((s) => s.key))
    let added = 0
    let unreadable = 0
    let tooBig = 0
    let interrupted = false
    for (const save of listing.saves) {
      if (options.signal?.aborted || options.shouldStop?.()) {
        interrupted = true
        break
      }
      if (save.state === 'unreadable') {
        unreadable++
        continue
      }
      const record = index.saves[save.key] ?? recordFor(save)
      record.partition = save.partition
      record.folder = save.folder
      record.group = save.group
      record.kind = save.kind
      record.game = save.game
      record.present = true
      record.lastSeen = stamp
      delete record.dismissed
      index.saves[save.key] = record
      if (save.state === 'too-big') {
        tooBig++
        continue
      }
      const latest = record.versions.filter(isOwnVersion).at(-1)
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
    if (!interrupted) {
      for (const record of Object.values(index.saves)) {
        if (seen.has(record.key) || !record.present) continue
        if (!folderReadable(listing, record.partition, record.folder)) continue
        record.present = false
      }
    }
    const outcome = { added, missing: countMissing(index), unreadable, tooBig, source }
    // Written even when stopped: every version added so far is in the index, so nothing is added twice.
    // A full disk or a failed write is reported as a failed run, never as a finished one.
    try {
      await writeIndex(dir, index)
    } catch {
      return { ...none('failed'), ...outcome, incomplete: true }
    }
    // A run is incomplete when it stopped, when a save could not be read or copied. Nothing older is removed in that case.
    const incomplete = interrupted || unreadable > 0
    return { ...none(interrupted ? 'interrupted' : 'kept'), ...outcome, incomplete }
  })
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

/** A card's vault as read once: its folder, and its index. Planning uses one of these for every save. */
export interface VaultSnapshot {
  dir: string
  index: VaultIndex
  source: IndexSource
}

/** Reads the card's index once, under its lock. Null when the card has no copies yet or can't be told apart. */
export async function vaultSnapshot(drive: Drive, vault: string): Promise<VaultSnapshot | null> {
  const found = await existingCardFolderInfo(vault, drive)
  if (found === null) return null
  const { dir, readOnly } = found
  return locked(dir, async () => {
    const { index, source } = await loadIndex(dir, cardOf(drive), !readOnly)
    return { dir, index, source }
  })
}

/** One version from an index already read. The objects' hashes are checked. Nothing is written. */
export async function versionFrom(snapshot: VaultSnapshot, key: string, versionId: string): Promise<LoadedVersion> {
  const record = snapshot.index.saves[key]
  const version = record?.versions.find((v) => v.id === versionId)
  if (!record || !version) return { status: 'missing' }
  const files: { rel: string; data: Buffer }[] = []
  for (const file of version.files) {
    const data = await readObject(snapshot.dir, file.sha256)
    if (data === null || data.length !== file.bytes) return { status: 'damaged', record, version }
    files.push({ rel: file.rel, data })
  }
  return { status: 'ok', record, files, version }
}

/** The newest version older than `versionId` whose files are all intact and that is not empty, from an index already read. */
export async function nextGoodFrom(snapshot: VaultSnapshot, key: string, versionId: string): Promise<string | null> {
  const record = snapshot.index.saves[key]
  if (!record) return null
  const at = record.versions.findIndex((v) => v.id === versionId)
  for (let i = at - 1; i >= 0; i--) {
    const candidate = record.versions[i]!
    if (candidate.empty || !isOwnVersion(candidate)) continue
    const loaded = await versionFrom(snapshot, key, candidate.id)
    if (loaded.status === 'ok') return candidate.id
  }
  return null
}

/** Loads one version of a save from the vault. Every object's hash is checked. Nothing is written. */
export async function loadVersion(vault: string, drive: Drive, key: string, versionId: string): Promise<LoadedVersion> {
  const snapshot = await vaultSnapshot(drive, vault)
  return snapshot ? versionFrom(snapshot, key, versionId) : { status: 'missing' }
}

/** The newest intact, non-empty version older than `versionId`, or null. */
export async function nextGoodVersion(vault: string, drive: Drive, key: string, versionId: string): Promise<string | null> {
  const snapshot = await vaultSnapshot(drive, vault)
  return snapshot ? nextGoodFrom(snapshot, key, versionId) : null
}

/** Summary for the Saves tab: which card and date a comparison is with, the saves gone, and how big the vault is. */
export interface VaultSummary {
  cardName: string
  /** The last time the card was read into the vault, ISO, or null when it never was. */
  lastSeen: string | null
  sizeBytes: number
  saves: number
  /** Saves that were on the card last time and aren't now, including ones the person removed on purpose. */
  missing: SaveRecord[]
  source: IndexSource
  /** Plain sentence when the index had to be recovered, or came from a newer app. */
  recovered: string | null
  /** True when the card's size can't be read, so no copies are kept for it. */
  unidentified: boolean
}

/** Reads the vault for one card and compares it with the card as read now. Only reads. */
export async function vaultSummary(drive: Drive, vault: string, listing: SaveListing): Promise<VaultSummary> {
  const base = { cardName: drive.name, lastSeen: null, sizeBytes: 0, saves: 0, missing: [] as SaveRecord[], source: 'new' as IndexSource, recovered: null }
  if (fingerprintOf(drive) === null) {
    return { ...base, unidentified: true, recovered: "Couldn't tell which card this is, so no copies are kept for it." }
  }
  const snapshot = await vaultSnapshot(drive, vault)
  if (snapshot === null) return { ...base, unidentified: false }
  const { index, source, dir } = snapshot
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
    recovered: recoveredText(source),
    unidentified: false
  }
}

/** The sentence the Saves tab shows about how the saves list was read. Null when nothing needs saying. */
export function recoveredText(source: IndexSource): string | null {
  if (source === 'newer') {
    return 'These copies were made by a newer version of RetroMaxxed. They are shown as they are, and nothing new is saved to them by this version.'
  }
  if (source === 'current' || source === 'new') return null
  return 'The saves list was damaged, so it was rebuilt from the saved copies. Nothing was lost.'
}

/** The index of one card, as read now. Used by the Saves tab for version lists. */
export async function vaultIndexOf(drive: Drive, vault: string): Promise<{ index: VaultIndex; source: IndexSource } | null> {
  const snapshot = await vaultSnapshot(drive, vault)
  return snapshot ? { index: snapshot.index, source: snapshot.source } : null
}

export interface SavesFolder {
  dir: string
  /** The folder's card key: "<8 hex> <12 hex>" with volume ids, or "<12 hex>" from sizes only (an older folder). */
  key: string
  /** The name the folder was made with, before the key. */
  readableName: string
}

/** The card folders in a vault's saves folder, with their keys. "unreadable" when the saves folder exists and can't be read. */
export async function savesFolders(vault: string): Promise<SavesFolder[] | 'unreadable'> {
  const base = join(vault, 'saves')
  let names: string[]
  try {
    names = await readdir(base)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : 'unreadable'
  }
  const out: SavesFolder[] = []
  for (const name of names) {
    const m = /^(.*?)\s*([0-9a-f]{8} [0-9a-f]{12}|[0-9a-f]{12})$/.exec(name)
    if (!m) continue
    const dir = join(base, name)
    const info = await lstat(dir).catch(() => null)
    if (!info?.isDirectory() || info.isSymbolicLink()) continue
    out.push({ dir, key: m[2] ?? '', readableName: m[1] ?? '' })
  }
  return out
}

export interface SavesFolderFacts {
  /** The card's own sizes fingerprint, from its index. */
  fingerprint: string
  /** The card's name from its index. */
  cardName: string
  saves: number
  bytes: number
}

/**
 * What one saves folder holds, read from its index. Reads only: an index that can't be read is never repaired here.
 * Null when the folder has no index yet; 'unreadable' when it is there but can't be read.
 */
export async function savesFolderFacts(dir: string): Promise<SavesFolderFacts | null | 'unreadable'> {
  const read = await readJsonFile(join(dir, 'index.json'), (d) => (isRecord(d) && isRecord(d.card) && typeof d.card.fingerprint === 'string' ? d : null), MAX_INDEX_BYTES)
  if (read.state === 'absent') return null
  if (read.state !== 'ok') return 'unreadable'
  const card = read.value.card as { fingerprint: string; name?: unknown }
  const name = typeof card.name === 'string' ? card.name : ''
  try {
    return await locked(dir, async () => {
      const { index } = await loadIndex(dir, { name, fingerprint: card.fingerprint }, false)
      return { fingerprint: card.fingerprint, cardName: name, saves: Object.keys(index.saves).length, bytes: await sizeOf(dir) }
    })
  } catch {
    return 'unreadable'
  }
}

/**
 * "I removed these on purpose": sets the flag on missing saves only, given by key, or on all of them with 'all'.
 * The copies stay. Returns how many were marked, or null when there is nothing to mark on.
 */
export async function setDismissed(drive: Drive, vault: string, keys: string[] | 'all'): Promise<number | null> {
  const dir = await existingCardFolder(vault, drive, true)
  if (dir === null) return null
  return locked(dir, async () => {
    const { index, source } = await loadIndex(dir, cardOf(drive))
    if (source === 'newer') return null
    const wanted = keys === 'all' ? null : new Set(keys)
    let count = 0
    for (const record of Object.values(index.saves)) {
      if (record.present || record.lastSeen === null) continue
      if (wanted !== null && !wanted.has(record.key)) continue
      if (record.dismissed !== true) count++
      record.dismissed = true
    }
    await writeIndex(dir, index)
    return count
  })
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

/** True when a save's version and the card's files match in name and content. */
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

/** Bytes a version holds, from its own record. Used to refuse a put-back that would be too big to hold in memory. */
export function versionBytes(version: VersionRef): number {
  return version.files.reduce((sum, f) => sum + f.bytes, 0)
}

/**
 * Runs one change to a card's index under the card's lock. Only a current index is changed: a copy used in place of a
 * damaged one, or an index from a newer app, is refused (null). `task` returns the result and whether the index changed;
 * a changed index is written first, and `afterWrite` runs next, still under the lock, so a file removal can follow it.
 */
export async function changeIndex<T>(
  drive: Drive,
  vault: string,
  task: (index: VaultIndex, dir: string) => Promise<{ result: T; changed: boolean }>,
  afterWrite?: (dir: string, index: VaultIndex) => Promise<void>
): Promise<T | null> {
  const dir = await existingCardFolder(vault, drive, true)
  if (dir === null) return null
  return locked(dir, async () => {
    const { index, source } = await loadIndex(dir, cardOf(drive))
    if (source !== 'current') return null
    const { result, changed } = await task(index, dir)
    if (changed) await writeIndex(dir, index)
    if (afterWrite) await afterWrite(dir, index)
    return result
  })
}

/** Every object hash that a version of any save in the index names. */
export function objectsNamedBy(index: VaultIndex): Set<string> {
  const names = new Set<string>()
  for (const record of Object.values(index.saves)) {
    for (const version of record.versions) for (const file of version.files) names.add(file.sha256)
  }
  return names
}

/**
 * Removes one object file, named by its hash. Only a plain file with a hash name is touched; a link or anything else is left.
 * Returns true when the file is gone afterwards.
 */
export async function removeObjectFile(dir: string, sha: string): Promise<boolean> {
  if (!SHA256.test(sha)) return false
  const path = join(dir, 'objects', sha)
  const info = await lstat(path).catch(() => null)
  if (info === null) return true
  if (!info.isFile()) return false
  await unlink(path).catch(() => {})
  return (await lstat(path).catch(() => null)) === null
}

/** Removes one version's record file, named by its version id. Same checks as removeObjectFile. */
export async function removeVersionRecord(dir: string, id: string): Promise<boolean> {
  if (!VERSION_ID.test(id)) return false
  const path = join(dir, 'versions', `${id}.json`)
  const info = await lstat(path).catch(() => null)
  if (info === null) return true
  if (!info.isFile()) return false
  await unlink(path).catch(() => {})
  return (await lstat(path).catch(() => null)) === null
}

/** Where a version that came from a shared file belongs. The card is not touched: this only adds the copy to the vault. */
export interface ImportTarget {
  key: string
  partition: string
  folder: string
  group: string
  kind: SaveKind
  game: string | null
}

/**
 * Keeps a save from a shared file as a new version in the vault, so the Saves tab can preview and put it back like any
 * other copy. Nothing on the card changes here. The record is never marked as seen on the card, so it isn't listed as
 * missing. Returns the new version's id, or null when it couldn't be kept.
 */
export async function addImportedVersion(drive: Drive, vault: string, target: ImportTarget, files: { rel: string; data: Buffer }[]): Promise<string | null> {
  if (files.length === 0 || files.length > MAX_FILES_PER_VERSION) return null
  const dir = await cardDir(vault, drive)
  if (dir === null) return null
  return locked(dir, async () => {
    const { index, source } = await loadIndex(dir, cardOf(drive))
    if (source === 'newer') return null
    const now = new Date()
    const id = newVersionId(now)
    const refs: FileRef[] = []
    for (const file of files) {
      const sha = sha256Of(file.data)
      await writeObject(dir, file.data, sha)
      refs.push({ rel: file.rel, sha256: sha, bytes: file.data.length })
    }
    const empty = files.every((f) => f.data.length === 0 || f.data.every((b) => b === 0))
    const version: VersionRef = { id, seen: now.toISOString(), empty, files: refs, from: 'shared' }
    const record: SaveRecord = index.saves[target.key] ?? {
      key: target.key,
      partition: target.partition,
      folder: target.folder,
      group: target.group,
      kind: target.kind,
      game: target.game,
      present: false,
      lastSeen: null,
      versions: []
    }
    await writeVersionRecord(dir, fingerprintOf(drive) ?? 'unknown', record, version)
    record.versions.push(version)
    index.saves[target.key] = record
    await writeIndex(dir, index)
    return id
  })
}

/** Sets the details and notes the person wrote about one of their own saves. Only that save's record changes. */
export async function setSaveAbout(drive: Drive, vault: string, key: string, about: Record<string, unknown>): Promise<boolean> {
  const dir = await existingCardFolder(vault, drive, true)
  if (dir === null) return false
  return locked(dir, async () => {
    const { index, source } = await loadIndex(dir, cardOf(drive))
    if (source === 'newer') return false
    const record = index.saves[key]
    if (!record) return false
    record.about = about
    await writeIndex(dir, index)
    return true
  })
}

/** What the question says about an older folder, read only: its name, how many saves it keeps, its newest day, and its copies. */
export interface CardQuestion {
  /** 'ask' before any answer, or after "Not sure" on an earlier day. 'folded' after "Not sure" on the same day. */
  state: 'ask' | 'folded'
  name: string
  keptSaves: number
  /** The newest kept copy as YYYY-MM-DD, or null when none has a readable day. */
  newestDay: string | null
  /** The old copies, for a read-only list. Names come from the card; the page shows them as plain text. */
  copies: { name: string; seen: string | null }[]
}

const MAX_QUESTION_COPIES = 200

/**
 * The open question for a card, read only: nothing is created, moved or written. Null when no question is open, or the
 * old folder keeps no copies, or the card can't be told apart. The old folder is read, never repaired.
 */
export async function cardQuestion(drive: Drive, vault: string, now: Date = new Date()): Promise<CardQuestion | null> {
  const choice = await resolveCardFolder(drive, vault, now)
  let oldFolder: string
  let state: 'ask' | 'folded'
  if (choice.kind === 'ask') {
    oldFolder = choice.oldFolder
    state = 'ask'
  } else if (choice.kind === 'own' && choice.openQuestion && choice.oldFolder !== undefined) {
    oldFolder = choice.oldFolder
    state = 'folded'
  } else {
    return null
  }
  const { index } = await locked(oldFolder, () => loadIndex(oldFolder, cardOf(drive), false))
  const kept = Object.values(index.saves).filter((r) => r.versions.length > 0)
  if (kept.length === 0) return null
  let newest: string | null = null
  for (const record of kept) {
    for (const version of record.versions) {
      const day = /^(\d{4})(\d{2})(\d{2})-/.exec(version.id)
      if (!day) continue
      const text = `${day[1]}-${day[2]}-${day[3]}`
      if (newest === null || text > newest) newest = text
    }
  }
  const copies = kept
    .map((r) => ({ name: r.game ?? r.group, seen: r.lastSeen }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_QUESTION_COPIES)
  return { state, name: nameOfOld(oldFolder, fingerprintOf(drive) ?? ''), keptSaves: kept.length, newestDay: newest, copies }
}

/**
 * After a finished write of one of our own jobs (new cards, format, move): the card's new mark is linked to the folder
 * its old mark used, so its copies stay with it. Only a strong mark is linked; a card without volume ids has nothing to
 * tell it apart by. Nothing is linked while a question is open (the old copies may belong to another card).
 */
export async function linkAfterWrite(vault: string, before: Drive, after: Drive): Promise<'linked' | 'same' | 'nothing'> {
  const newKey = cardKeyOf(after)
  const sizes = fingerprintOf(after)
  if (newKey === null || sizes === null || newKey === sizes) return 'nothing'
  if (newKey === (cardKeyOf(before) ?? '')) return 'same'
  const choice = await resolveCardFolder(before, vault)
  const folder = choice.kind === 'own' && !choice.openQuestion ? choice.folder : choice.kind === 'linked' ? choice.folder : null
  if (folder === null) return 'nothing'
  return (await linkCardFolder(folder, newKey)) ? 'linked' : 'nothing'
}
