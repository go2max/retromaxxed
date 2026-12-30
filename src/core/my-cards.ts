import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, open } from 'node:fs/promises'
import { listGamesIn } from './listing'
import { readSaves } from './save-list'
import { findBootPartition, findGamesPartition, gamesPartitions } from './scan'
import { cardKeyOf, fingerprintOf } from './save-vault'
import type { Drive } from './types'

/*
 * My cards: a record, on THIS computer only, of each card the owner chose to remember.
 *
 *   <data folder>/my-cards/<id>.json      one record per card, written only after the person names it
 *   <data folder>/my-cards/damaged/       a record that can't be read is moved here, never deleted
 *   <data folder>/my-cards/merged/        a record merged into another is moved here, never deleted
 *
 * A record holds titles and file names, console folders, sizes, save dates and a fingerprint of each save's
 * bytes. It never holds the bytes themselves. Nothing here writes to a card: reading only.
 *
 * Which card: the card key (sizes plus volume ids, see cardKeyOf in save-vault) tells two identical cards apart. A
 * record made by this version holds it, and only a card with the same key is that record. A record made by an earlier
 * version has no key: it is matched by the sizes and the content, and the person is asked first ("older-record").
 * Nothing is merged on its own. A card without volume ids has only its sizes, so it is matched as before.
 *
 * A read that did not finish (card pulled out, file unreadable) is never written as a full record. The old record stays,
 * marked "unfinished".
 */

export const MY_CARDS_FORMAT = 1
const ID = /^[0-9a-f]{16}$/
const MAX_NAME = 60
const MAX_NOTE = 200
const MAX_RECORD_BYTES = 64 * 1024 * 1024

export type CardKind = 'system' | 'games' | 'both' | 'unknown'

export interface ConsoleCount {
  folder: string
  name: string
  games: number
  bytes: number
}

export interface GameRef {
  /** Console folder, such as "gba". */
  console: string
  /** Path from the games partition, "/" separated. Only the name is kept. */
  file: string
  bytes: number
}

export interface SaveRef {
  console: string
  /** Save path inside the console folder (for PSP, the save folder). */
  save: string
  /** SHA-256 over the save's files, in order. Not the bytes. */
  sha256: string
  bytes: number
  modifiedMs: number
}

/** What one read of a card found. `complete` is false when anything could not be read. */
export interface Snapshot {
  fingerprint: string | null
  /** The card key from its mark (see cardKeyOf in save-vault). Missing in records from earlier versions. */
  cardKey?: string | null
  sizeBytes: number | null
  kind: CardKind
  consoles: ConsoleCount[]
  games: GameRef[]
  saves: SaveRef[]
  complete: boolean
  /** Plain sentences, one per problem. */
  problems: string[]
}

export interface RememberedCard {
  format: typeof MY_CARDS_FORMAT
  id: string
  name: string
  note: string | null
  rememberedAt: string
  /** ISO time of the last read that finished. Null when none has. */
  lastSeen: string | null
  lastUpdate: 'complete' | 'unfinished'
  snapshot: Snapshot
}

export interface LoadResult {
  cards: RememberedCard[]
  /** File names moved to damaged/ on this load. */
  setAside: string[]
  /** File names that could not be read or moved. */
  unreadable: string[]
}

const PROBLEM_UNFINISHED = "The card stopped answering while it was read, so this copy is not complete."

// ---------- reading a card (never writes) ----------

/**
 * Reads what the card holds. Never throws: anything that can't be read is listed in `problems` and makes the
 * snapshot incomplete. Reads in small groups, so a large card doesn't open thousands of files at once.
 */
export async function takeSnapshot(drive: Drive): Promise<Snapshot> {
  const problems: string[] = []
  const snap: Snapshot = {
    fingerprint: fingerprintOf(drive),
    cardKey: cardKeyOf(drive),
    sizeBytes: typeof drive.size === 'number' ? drive.size : null,
    kind: 'unknown',
    consoles: [],
    games: [],
    saves: [],
    complete: true,
    problems
  }
  const fail = (text: string) => {
    snap.complete = false
    if (!problems.includes(text)) problems.push(text)
  }

  const boot = await findBootPartition(drive).catch(() => undefined)
  const games = await findGamesPartition(drive).catch(() => undefined)
  if (boot && games) snap.kind = 'both'
  else if (boot) snap.kind = 'system'
  else if (games) snap.kind = 'games'
  if (boot && !boot.mountPath) fail("The start-up partition couldn't be read.")
  if (games && !games.mountPath) fail("The games partition couldn't be read.")

  const partitions = gamesPartitions(drive)
  const parts = partitions.length > 0 ? partitions : games ? [games] : []
  const consoleMap = new Map<string, ConsoleCount>()
  for (const part of parts) {
    if (!part.mountPath) continue
    const prefix = parts.length > 1 ? `${part.label}/` : ''
    try {
      const listing = await listGamesIn(part.mountPath, { titles: false })
      for (const note of listing.notes) fail(note)
      if (listing.unreadableFiles > 0) fail(`${listing.unreadableFiles} file(s) on the card couldn't be read, so they are not in this copy.`)
      for (const game of listing.games) {
        snap.games.push({ console: game.consoleFolder, file: prefix + game.id, bytes: game.bytes })
        const c = consoleMap.get(game.consoleFolder) ?? { folder: game.consoleFolder, name: game.consoleName, games: 0, bytes: 0 }
        c.games++
        c.bytes += game.bytes
        consoleMap.set(game.consoleFolder, c)
      }
    } catch {
      fail("The games couldn't be listed. The card may have been taken out.")
    }
  }
  snap.consoles = [...consoleMap.values()].sort((a, b) => a.folder.localeCompare(b.folder))

  try {
    const listing = await readSaves(drive)
    for (const note of listing.notes) fail(note)
    if (listing.missed.length > 0) fail("Some save files couldn't be read, so they are not in this copy.")
    if (listing.partitions.some((p) => !p.readable)) fail("A games partition couldn't be opened for its saves.")
    for (const save of listing.saves) {
      const hashes = save.files.map((f) => `${f.rel}:${f.sha256 ?? 'unreadable'}`)
      if (save.files.some((f) => f.sha256 === null)) fail('Some save files could not be read.')
      snap.saves.push({
        console: save.folder,
        save: save.group,
        sha256: hashText(hashes.join('\n')),
        bytes: save.bytes,
        modifiedMs: save.modifiedMs
      })
    }
  } catch {
    fail(PROBLEM_UNFINISHED)
  }
  return snap
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

// ---------- which card ----------

/** Share of the larger set that the two sets have in common. Two empty sets agree completely. */
function share(a: Set<string>, b: Set<string>): number {
  const larger = Math.max(a.size, b.size)
  if (larger === 0) return 1
  let common = 0
  for (const x of a) if (b.has(x)) common++
  return common / larger
}

/** How much of the content two snapshots share, as two shares of 0 to 1: console folders and game file names. */
export function overlap(a: Snapshot, b: Snapshot): { consoles: number; games: number } {
  return {
    consoles: share(new Set(a.consoles.map((c) => c.folder)), new Set(b.consoles.map((c) => c.folder))),
    games: share(new Set(a.games.map((g) => g.file)), new Set(b.games.map((g) => g.file)))
  }
}

export type Identity =
  | { kind: 'new' }
  | { kind: 'same'; card: RememberedCard }
  | { kind: 'ask'; reason: 'content-differs' | 'several-fit' | 'older-record'; candidates: RememberedCard[] }

/** A key that tells this card from another card of the same size: a strong mark, not the sizes alone. */
function strongKeyOf(key: string | null | undefined, fingerprint: string | null): string | null {
  return typeof key === 'string' && key !== '' && key !== fingerprint ? key : null
}

/**
 * Decides which remembered card (if any) this read is. Never merges: anything unclear is "ask".
 * - The card has a strong key and a record holds the same key: that record.
 * - The card has a strong key and only records of another key fit: new, so another card's name never shows here.
 * - The card has a strong key and an older record (no key) fits by sizes: ask "older-record", the same question as Saves.
 * - No mark (no volume ids): by sizes. None fit: new. Two or more: ask. One: same when the content overlaps by half.
 */
export function identify(cards: RememberedCard[], snap: Snapshot): Identity {
  if (snap.fingerprint === null) return { kind: 'new' }
  const fits = cards.filter((c) => c.snapshot.fingerprint === snap.fingerprint)
  const key = strongKeyOf(snap.cardKey, snap.fingerprint)
  if (key !== null) {
    const mine = fits.filter((c) => strongKeyOf(c.snapshot.cardKey, c.snapshot.fingerprint) === key)
    if (mine.length === 1) return { kind: 'same', card: mine[0]! }
    if (mine.length > 1) return { kind: 'ask', reason: 'several-fit', candidates: mine }
    const older = fits.filter((c) => strongKeyOf(c.snapshot.cardKey, c.snapshot.fingerprint) === null)
    if (older.length === 0) return { kind: 'new' }
    if (older.length > 1) return { kind: 'ask', reason: 'several-fit', candidates: older }
    const card = older[0]!
    const r = overlap(card.snapshot, snap)
    if (r.consoles >= 0.5 && r.games >= 0.5) return { kind: 'ask', reason: 'older-record', candidates: [card] }
    return { kind: 'ask', reason: 'content-differs', candidates: [card] }
  }
  if (fits.length === 0) return { kind: 'new' }
  if (fits.length > 1) return { kind: 'ask', reason: 'several-fit', candidates: fits }
  const card = fits[0]!
  const r = overlap(card.snapshot, snap)
  if (r.consoles >= 0.5 && r.games >= 0.5) return { kind: 'same', card }
  return { kind: 'ask', reason: 'content-differs', candidates: [card] }
}

/** Whether any remembered card could be this one. Reads nothing from the card, so other cards are left in peace. */
export function mayBeRemembered(cards: RememberedCard[], drive: Drive): boolean {
  const fingerprint = fingerprintOf(drive)
  return fingerprint !== null && cards.some((c) => c.snapshot.fingerprint === fingerprint)
}

// ---------- records on disk ----------

export function newCardId(): string {
  return randomBytes(8).toString('hex')
}

/** Reads every record in the folder. A record with damaged contents is moved to damaged/ and listed, never deleted. */
export async function loadCards(dir: string, options: { moveDamaged?: boolean } = {}): Promise<LoadResult> {
  // moveDamaged false reads only: a record that can't be read is listed in `unreadable`, and stays where it is.
  const moveDamaged = options.moveDamaged !== false
  const out: LoadResult = { cards: [], setAside: [], unreadable: [] }
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return out
  }
  for (const name of names.filter((n) => /^[0-9a-f]{16}\.json$/.test(n)).sort()) {
    const path = `${dir}/${name}`
    let card: RememberedCard | null = null
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch {
      // Not being able to read the file now says nothing about what is in it, so it stays where it is.
      out.unreadable.push(name)
      continue
    }
    try {
      if (text.length <= MAX_RECORD_BYTES) card = parseRecord(JSON.parse(text))
    } catch {
      card = null
    }
    if (card) {
      out.cards.push(card)
      continue
    }
    if (!moveDamaged) {
      out.unreadable.push(name)
      continue
    }
    try {
      await mkdir(`${dir}/damaged`, { recursive: true })
      await rename(path, `${dir}/damaged/${name}`)
      out.setAside.push(name)
    } catch {
      out.unreadable.push(name)
    }
  }
  return out
}

/** Writes one record: temporary file, flushed to disk, read back and checked, then renamed over the old one. */
export async function saveCard(dir: string, card: RememberedCard): Promise<void> {
  if (!ID.test(card.id)) throw new Error('bad id')
  await mkdir(dir, { recursive: true })
  const text = JSON.stringify(card, null, 2)
  const finalPath = `${dir}/${card.id}.json`
  const tmp = `${dir}/${card.id}.json.tmp-${randomBytes(4).toString('hex')}`
  try {
    const handle = await open(tmp, 'wx')
    try {
      await handle.writeFile(text, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    const back = await readFile(tmp, 'utf8')
    if (back !== text) throw new Error('record did not read back the same')
    await rename(tmp, finalPath)
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

/** Removes one record file. Only ever this one file, and only after the person has asked. */
export async function forgetCard(dir: string, id: string): Promise<void> {
  if (!ID.test(id)) throw new Error('bad id')
  await unlink(`${dir}/${id}.json`)
}

/** Moves a merged-away record to merged/, so it can be read again by hand. Nothing is deleted. */
export async function setMergedAside(dir: string, id: string): Promise<void> {
  if (!ID.test(id)) throw new Error('bad id')
  await mkdir(`${dir}/merged`, { recursive: true })
  await rename(`${dir}/${id}.json`, `${dir}/merged/${id}.json`)
}

function parseRecord(value: unknown): RememberedCard | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Record<string, unknown>
  if (r.format !== MY_CARDS_FORMAT || typeof r.id !== 'string' || !ID.test(r.id)) return null
  if (typeof r.name !== 'string' || typeof r.rememberedAt !== 'string') return null
  if (r.lastUpdate !== 'complete' && r.lastUpdate !== 'unfinished') return null
  const s = r.snapshot as Record<string, unknown> | undefined
  if (!s || typeof s !== 'object' || !Array.isArray(s.consoles) || !Array.isArray(s.games) || !Array.isArray(s.saves)) return null
  if (!Array.isArray(s.problems)) return null
  if (s.cardKey !== undefined && s.cardKey !== null && typeof s.cardKey !== 'string') return null
  return r as unknown as RememberedCard
}

/** Trims and checks a name a person typed. Returns null when it can't be used. */
export function cleanName(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const name = text.replace(/\s+/g, ' ').trim()
  if (name.length === 0 || name.length > MAX_NAME) return null
  if (/[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

export function cleanNote(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const note = text.trim()
  if (note.length > MAX_NOTE || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) return null
  return note.length > 0 ? note : null
}

export function newRecord(snap: Snapshot, name: string, note: string | null, now: Date, id = newCardId()): RememberedCard {
  return {
    format: MY_CARDS_FORMAT,
    id,
    name,
    note,
    rememberedAt: now.toISOString(),
    lastSeen: snap.complete ? now.toISOString() : null,
    lastUpdate: snap.complete ? 'complete' : 'unfinished',
    snapshot: snap
  }
}

/** Puts a fresh read into a remembered card. An unfinished read keeps the old contents and is marked as such. */
export function applySnapshot(card: RememberedCard, snap: Snapshot, now: Date): RememberedCard {
  if (!snap.complete) return { ...card, lastUpdate: 'unfinished', snapshot: { ...card.snapshot, problems: snap.problems.length ? snap.problems : [PROBLEM_UNFINISHED] } }
  return { ...card, lastSeen: now.toISOString(), lastUpdate: 'complete', snapshot: snap }
}

// ---------- lists, search, clashes ----------

/** Same save (same console and save path) on two cards with different bytes. Shown, never changed. */
export interface SaveClash {
  console: string
  save: string
  a: { cardId: string; cardName: string; modifiedMs: number }
  b: { cardId: string; cardName: string; modifiedMs: number }
}

export function saveClashes(cards: RememberedCard[]): SaveClash[] {
  const out: SaveClash[] = []
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i]!
      const b = cards[j]!
      const bySave = new Map(b.snapshot.saves.map((s) => [`${s.console}\n${s.save}`, s]))
      for (const sa of a.snapshot.saves) {
        const sb = bySave.get(`${sa.console}\n${sa.save}`)
        if (!sb || sb.sha256 === sa.sha256) continue
        out.push({
          console: sa.console,
          save: sa.save,
          a: { cardId: a.id, cardName: a.name, modifiedMs: sa.modifiedMs },
          b: { cardId: b.id, cardName: b.name, modifiedMs: sb.modifiedMs }
        })
      }
    }
  }
  return out
}

export interface GameHit {
  cardId: string
  cardName: string
  console: string
  file: string
  bytes: number
}

/** Case-insensitive search of game file names on every remembered card. Returns at most `limit` hits and the total. */
export function searchGames(cards: RememberedCard[], query: string, limit = 200): { hits: GameHit[]; total: number } {
  const q = query.trim().toLowerCase()
  const hits: GameHit[] = []
  let total = 0
  if (q.length === 0) return { hits, total }
  for (const card of cards) {
    for (const game of card.snapshot.games) {
      if (!game.file.toLowerCase().includes(q)) continue
      total++
      if (hits.length < limit) hits.push({ cardId: card.id, cardName: card.name, console: game.console, file: game.file, bytes: game.bytes })
    }
  }
  return { hits, total }
}

export function kindLabel(kind: CardKind): string {
  return kind === 'system' ? 'system' : kind === 'games' ? 'games' : kind === 'both' ? 'system and games' : 'unknown'
}
