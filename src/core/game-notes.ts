import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { gameReleaseOf, nameFactsOf, RELEASE_FOLDERS, type GameRelease } from './game-release'
import { listGamesIn } from './listing'
import { openGameFile } from './game-inner'
import { checkDrive } from './safety'
import { gamesPartitions, withGamesPartition } from './scan'
import { normaliseText } from './search'
import type { Drive, Game } from './types'

/*
 * The app's own note of each game's language and version (issue #382). The menu's gamelist.xml has no fields for
 * these, so the note lives on the card, in one file the app writes:
 *
 *   <games partition>/rk3326-studio/game-notes.json          written only by this app
 *   <games partition>/.rk3326-studio/game-notes-previous.json  the file before the last save
 *
 * Each note is keyed by the game's id (its path from the games partition, with "/") and is used only while the
 * game still has the same console and the same size. A game the app renamed keeps its note: when a note's game is
 * gone and exactly one game of the same console and size is new, the note moves to it. Anything else is not guessed.
 *
 * The plan (reading every game) changes nothing. The save writes one file, after the card's copy is checked against
 * the plan. Undo writes back the previous file's bytes. A damaged note file is never overwritten.
 */

export const NOTE_FORMAT = 1
const FOLDER = 'rk3326-studio'
const FILE = 'game-notes.json'
const BACKUP_FOLDER = '.rk3326-studio'
const PREVIOUS = 'game-notes-previous.json'
/** Bigger note files are not read. They are reported as too big. */
const MAX_NOTE_BYTES = 4 * 1024 * 1024
export const MAX_NOTE_GAMES = 20_000
/** Games read at a time, with a turn of the event loop between groups. */
export const NOTE_CHUNK = 200
const MAX_LEDGER_ITEMS = 200
const MAX_TEXT = 200
const MAX_PATH = 300
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/

export interface NoteEntry {
  console: string
  bytes: number
  language: string | null
  version: string | null
}

export interface NoteStore {
  notes: Map<string, NoteEntry>
}

export type ParsedNotes = { kind: 'ok'; store: NoteStore } | { kind: 'damaged'; reason: string } | { kind: 'newer' }

export interface NoteSummary {
  games: number
  withLanguage: number
  withVersion: number
  /** Neither the name nor the game says anything, and the game itself was read. */
  nothing: number
  /** Neither the name nor the game says anything, and the game itself could not be read. Never counted as "nothing". */
  notRead: number
  /** Notes that will be added, changed or taken away. */
  changed: number
  /** Notes that move to a game the app renamed. */
  renamed: number
}

export interface NotePlan {
  /** The file's version when the plan was made: a hash, or null when there is no file yet. */
  baseVersion: string | null
  summary: NoteSummary
  /** The games whose note changes, for the ledger (first MAX_LEDGER_ITEMS only). */
  changedGames: { id: string; console: string; name: string }[]
  /** The file to save, as bytes. */
  bytes: Buffer
  /** How many games the plan read. A save must still see the same card. */
  gameCount: number
}

export type NoteResult = { status: 'refused'; reason: string } | { status: 'done'; changed: number; summary: NoteSummary; version: string }

type Card = { ok: true; root: string } | { ok: false; reason: string }

class NoteRefusal extends Error {}

function refuse(reason: string): never {
  throw new NoteRefusal(reason)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validGameId(text: string): boolean {
  if (text.length === 0 || text.length > MAX_PATH || CONTROL.test(text)) return false
  if (/[\\:]/.test(text)) return false
  return !text.split('/').some((part) => part === '' || part === '.' || part === '..')
}

function validText(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT && !CONTROL.test(value))
}

/** Reads the note file. Anything that doesn't match is "damaged", never repaired. */
export function parseNotes(bytes: Buffer): ParsedNotes {
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    return { kind: 'damaged', reason: 'It is not readable as a list.' }
  }
  if (!isObject(value)) return { kind: 'damaged', reason: 'It is not in the right shape.' }
  if (value.format !== NOTE_FORMAT) return value.format === undefined ? { kind: 'damaged', reason: 'It has no format number.' } : { kind: 'newer' }
  if (!isObject(value.notes)) return { kind: 'damaged', reason: 'It has no list of notes.' }
  const entries = Object.entries(value.notes)
  if (entries.length > MAX_NOTE_GAMES) return { kind: 'damaged', reason: 'It has more notes than this app keeps.' }
  const notes = new Map<string, NoteEntry>()
  for (const [id, raw] of entries) {
    if (!validGameId(id) || !isObject(raw)) return { kind: 'damaged', reason: 'One note is not in the right shape.' }
    const { console, bytes: size, language, version } = raw
    if (typeof console !== 'string' || console.length === 0 || console.length > 40 || CONTROL.test(console)) {
      return { kind: 'damaged', reason: 'One note has no console.' }
    }
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return { kind: 'damaged', reason: 'One note has no size.' }
    if (!validText(language) || !validText(version)) return { kind: 'damaged', reason: 'One note has a value that is not text.' }
    notes.set(id, { console, bytes: size, language, version })
  }
  return { kind: 'ok', store: { notes } }
}

/** The file's bytes. Sorted, so the same notes always make the same file. */
export function serialiseNotes(store: NoteStore): Buffer {
  const ids = [...store.notes.keys()].sort()
  const notes = Object.fromEntries(ids.map((id) => [id, store.notes.get(id)!]))
  return Buffer.from(`${JSON.stringify({ format: NOTE_FORMAT, notes }, null, 1)}\n`, 'utf8')
}

function emptyStore(): NoteStore {
  return { notes: new Map() }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function cardFor(drive: Drive): Promise<Card> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { ok: false, reason: safety.reason }
  const partitions = gamesPartitions(await withGamesPartition(drive))
  if (partitions.length === 0) return { ok: false, reason: 'No games partition (EASYROMS) was found on this card.' }
  if (partitions.length > 1) return { ok: false, reason: 'This card has more than one games partition, so the notes cannot choose one.' }
  const root = partitions[0]!.mountPath
  if (!root) return { ok: false, reason: 'The games partition is not mounted.' }
  return { ok: true, root }
}

type Kind = 'missing' | 'folder' | 'file' | 'link' | 'other'

async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink()) return 'link'
    if (info.isDirectory()) return 'folder'
    if (info.isFile()) return 'file'
    return 'other'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
    throw error
  }
}

const NOT_PLAIN = 'Something other than a plain file is in the way. Nothing was changed.'

async function ensureFolder(path: string): Promise<void> {
  const kind = await kindOf(path)
  if (kind === 'folder') return
  if (kind !== 'missing') refuse(NOT_PLAIN)
  await mkdir(path)
}

type Current = { kind: 'absent'; version: null } | { kind: 'ok'; version: string; bytes: Buffer; store: NoteStore } | { kind: 'damaged'; version: string; reason: string } | { kind: 'newer'; version: string }

async function readCurrent(root: string): Promise<Current> {
  const path = `${root}/${FOLDER}/${FILE}`
  const kind = await kindOf(path)
  if (kind === 'missing') return { kind: 'absent', version: null }
  if (kind !== 'file') refuse(NOT_PLAIN)
  const info = await lstat(path)
  if (info.size > MAX_NOTE_BYTES) return { kind: 'damaged', version: `stat:${info.size}:${info.mtimeMs}`, reason: 'It is bigger than this app keeps.' }
  const bytes = await readFile(path)
  const version = sha256(bytes)
  const parsed = parseNotes(bytes)
  if (parsed.kind === 'newer') return { kind: 'newer', version }
  if (parsed.kind === 'damaged') return { kind: 'damaged', version, reason: parsed.reason }
  return { kind: 'ok', version, bytes, store: parsed.store }
}

async function versionOfFile(path: string): Promise<string | null> {
  if ((await kindOf(path)) !== 'file') return null
  return sha256(await readFile(path))
}

/** Writes bytes over a plain file. A temporary file first, read back, then renamed. Refuses if the file changed. */
async function writeSafely(dir: string, name: string, bytes: Buffer, expected: string | null | undefined): Promise<void> {
  const target = `${dir}/${name}`
  const kind = await kindOf(target)
  if (kind !== 'missing' && kind !== 'file') refuse(NOT_PLAIN)
  const temp = `${dir}/.rk3326-${randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await readFile(temp)).equals(bytes)) refuse('The copy did not read back the same. Nothing was changed.')
    if (expected !== undefined && (await versionOfFile(target)) !== expected) {
      refuse('The notes file changed while it was being saved. Nothing was changed.')
    }
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  if (!(await readFile(target)).equals(bytes)) refuse('The saved notes did not read back the same.')
}

/** The previous file: kept before each save, so Undo can put it back. */
async function readPrevious(root: string): Promise<Buffer | null> {
  const path = `${root}/${BACKUP_FOLDER}/${PREVIOUS}`
  if ((await kindOf(path)) !== 'file') return null
  const info = await lstat(path)
  if (info.size > MAX_NOTE_BYTES) return null
  const bytes = await readFile(path)
  return parseNotes(bytes).kind === 'ok' ? bytes : null
}

function noteText(entry: NoteEntry): string {
  return [entry.language, entry.version].filter((v): v is string => v !== null).join(' · ')
}

/** Each game on the card: its listing, and the game's own release. Reads a few bytes per game, in groups. */
async function gamesOf(root: string, options: { signal: AbortSignal; progress?: (done: number, total: number) => void }) {
  const listing = await listGamesIn(root, { titles: false })
  if (listing.games.length > MAX_NOTE_GAMES) refuse('This card has more games than the notes keep. Nothing was read.')
  const out: { game: Game; name: ReturnType<typeof nameFactsOf>; release: GameRelease | null; notRead: boolean }[] = []
  const games = listing.games
  for (let i = 0; i < games.length; i++) {
    if (i % NOTE_CHUNK === 0) {
      if (options.signal.aborted) return null
      options.progress?.(i, games.length)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const game = games[i]!
    const name = nameFactsOf(game.fileName)
    let release: GameRelease | null = null
    let notRead = false
    if (/\.(zip|7z)$/i.test(game.fileName) || !RELEASE_FOLDERS.has(game.consoleFolder.toLowerCase())) {
      notRead = true
    } else {
      const opened = await openGameFile(`${root}/${game.id}`).catch(() => null)
      if (!opened) notRead = true
      else {
        try {
          release = await gameReleaseOf(game.consoleFolder, opened.src)
        } catch {
          notRead = true
        } finally {
          await opened.close()
        }
      }
    }
    out.push({ game, name, release, notRead })
  }
  options.progress?.(games.length, games.length)
  return out
}

/** The note a game should have now, from its name first and then its game. Null when neither says anything. */
function noteFor(game: Game, name: ReturnType<typeof nameFactsOf>, release: GameRelease | null): NoteEntry | null {
  const language = name.languages.length > 0 ? name.languages.join(', ') : null
  const version = name.revision ?? name.version ?? name.build ?? release?.revision ?? null
  if (language === null && version === null) return null
  return { console: game.consoleFolder, bytes: game.bytes, language, version }
}

function sameEntry(a: NoteEntry | undefined, b: NoteEntry | null): boolean {
  if (!a || !b) return a === undefined && b === null
  return a.console === b.console && a.bytes === b.bytes && a.language === b.language && a.version === b.version
}

/**
 * Works out the notes for every game on the card. Changes nothing. Returns the summary, the file to save, and the
 * games whose note changes. `{ refused }` when the card can't be read as it should; null when the person stopped it.
 */
export async function planNotes(
  drive: Drive,
  options: { signal: AbortSignal; progress?: (done: number, total: number) => void }
): Promise<NotePlan | { refused: string } | null> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { refused: card.reason }
    const current = await readCurrent(card.root)
    if (current.kind === 'newer') return { refused: 'The notes file was made by a newer version of this app. Nothing was read or changed.' }
    if (current.kind === 'damaged') return { refused: `The notes file on the card is damaged (${current.reason}). Nothing was changed.` }
    const old = current.kind === 'ok' ? current.store : emptyStore()
    const read = await gamesOf(card.root, options)
    if (read === null) return null

    const onCard = new Set(read.map((r) => r.game.id))
    // A game with no note of its own, and a note whose game is gone, with the same console and size: a rename when
    // there is exactly one of each. Anything else is not matched.
    const newcomers = new Map<string, string[]>()
    for (const { game } of read) {
      if (old.notes.has(game.id)) continue
      const key = `${game.consoleFolder}\u0000${game.bytes}`
      newcomers.set(key, [...(newcomers.get(key) ?? []), game.id])
    }
    const gone = new Map<string, string[]>()
    for (const [id, note] of old.notes) {
      if (onCard.has(id)) continue
      const key = `${note.console}\u0000${note.bytes}`
      gone.set(key, [...(gone.get(key) ?? []), id])
    }
    const movedFrom = new Map<string, string>()
    for (const [key, ids] of newcomers) {
      const from = gone.get(key) ?? []
      if (ids.length === 1 && from.length === 1) movedFrom.set(ids[0]!, from[0]!)
    }
    const movedSources = new Set(movedFrom.values())

    const next = new Map<string, NoteEntry>()
    const changedGames: NotePlan['changedGames'] = []
    const summary: NoteSummary = { games: read.length, withLanguage: 0, withVersion: 0, nothing: 0, notRead: 0, changed: 0, renamed: 0 }
    for (const { game, name, release, notRead } of read) {
      const want = noteFor(game, name, release)
      const fromId = movedFrom.get(game.id)
      const before = old.notes.get(fromId ?? game.id)
      if (want) next.set(game.id, want)
      if (fromId !== undefined) summary.renamed++
      if (!sameEntry(before, want)) {
        summary.changed++
        changedGames.push({ id: game.id, console: game.consoleName, name: game.title })
      }
      if (want?.language) summary.withLanguage++
      if (want?.version) summary.withVersion++
      if (want === null) {
        if (notRead) summary.notRead++
        else summary.nothing++
      }
    }
    // Notes of games that are not on the card stay as they are, unless their note moved to a renamed game.
    for (const [id, note] of old.notes) {
      if (!onCard.has(id) && !movedSources.has(id)) next.set(id, note)
    }
    return {
      baseVersion: current.kind === 'absent' ? null : current.version,
      summary,
      changedGames: changedGames.slice(0, MAX_LEDGER_ITEMS),
      bytes: serialiseNotes({ notes: next }),
      gameCount: read.length
    }
  } catch (error) {
    if (error instanceof NoteRefusal) return { refused: error.message }
    return { refused: 'The notes could not be worked out. Nothing was changed.' }
  }
}

/** Saves a plan. The card's file must still be the one the plan was made from. Keeps the old file for Undo first. */
export async function saveNotes(drive: Drive, plan: NotePlan): Promise<NoteResult> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'refused', reason: card.reason }
    const current = await readCurrent(card.root)
    if (current.kind === 'damaged' || current.kind === 'newer') {
      return { status: 'refused', reason: 'The notes file on the card is damaged or from a newer version. Nothing was changed.' }
    }
    if ((current.kind === 'absent' ? null : current.version) !== plan.baseVersion) {
      return { status: 'refused', reason: 'The notes file changed since the plan was made. Nothing was changed. Make the plan again.' }
    }
    const studio = `${card.root}/${FOLDER}`
    const backup = `${card.root}/${BACKUP_FOLDER}`
    await ensureFolder(studio)
    await ensureFolder(backup)
    if (current.kind === 'ok') await writeSafely(backup, PREVIOUS, current.bytes, undefined)
    else if (current.kind === 'absent' && (await kindOf(`${backup}/${PREVIOUS}`)) === 'missing') {
      // So the first save can be undone: the earlier state was an empty list of notes.
      await writeSafely(backup, PREVIOUS, serialiseNotes(emptyStore()), undefined)
    }
    await writeSafely(studio, FILE, plan.bytes, plan.baseVersion)
    return { status: 'done', changed: plan.summary.changed, summary: plan.summary, version: sha256(plan.bytes) }
  } catch (error) {
    if (error instanceof NoteRefusal) return { status: 'refused', reason: error.message }
    return { status: 'refused', reason: 'The notes could not be saved. Nothing was changed past the last step.' }
  }
}

/** Puts back the file from before the last save, byte for byte. Refuses when the card's file changed while it was being put back. */
export async function undoNotes(drive: Drive): Promise<{ status: 'done' } | { status: 'refused'; reason: string }> {
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'refused', reason: card.reason }
    const previous = await readPrevious(card.root)
    if (previous === null) return { status: 'refused', reason: 'There is no earlier version of the notes to put back.' }
    const current = await readCurrent(card.root)
    if (current.kind === 'damaged' || current.kind === 'newer') return { status: 'refused', reason: 'The notes file on the card is damaged or from a newer version. Nothing was changed.' }
    await writeSafely(`${card.root}/${FOLDER}`, FILE, previous, current.kind === 'absent' ? null : current.version)
    return { status: 'done' }
  } catch (error) {
    if (error instanceof NoteRefusal) return { status: 'refused', reason: error.message }
    return { status: 'refused', reason: 'The notes could not be put back. Nothing was changed past the last step.' }
  }
}

/**
 * The text each game's note gives, for the search. Only notes whose game is on the card now, with the same console
 * and size. Empty when there is no note file or it is damaged.
 */
export async function noteTextsFor(drive: Drive): Promise<[string, string][]> {
  const card = await cardFor(drive)
  if (!card.ok) return []
  const current = await readCurrent(card.root).catch(() => null)
  if (!current || current.kind !== 'ok') return []
  const listing = await listGamesIn(card.root, { titles: false })
  const byId = new Map(listing.games.map((g) => [g.id, g]))
  const out: [string, string][] = []
  for (const [id, note] of current.store.notes) {
    const game = byId.get(id)
    if (!game || game.consoleFolder !== note.console || game.bytes !== note.bytes) continue
    const text = normaliseText(noteText(note))
    if (text) out.push([id, text])
  }
  return out
}
