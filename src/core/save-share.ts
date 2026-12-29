import { createHash, randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { addImportedVersion, loadVersion, setSaveAbout, vaultIndexOf, type ImportTarget } from './save-vault'
import { matchSaveToGame } from './save-fill'
import { buildSavesView, newestGood, type SaveRow } from './saves-view'
import { consoleInfo, consoleName } from './consoles'
import { saveRefusal } from './changes'
import { listGamesIn } from './listing'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import { keyOf, readSaves, readSfoTitle, splitSaveName, type SaveKind } from './save-list'
import { buildZip, readZip, type ZipEntry } from './share-zip'
import {
  csvLine,
  KNOWN_DETAIL_KEYS,
  KNOWN_NOTE_KEYS,
  KNOWN_TOP_KEYS,
  keepPlainExtras,
  programProblem,
  NOTE_DATE,
  noteProblem,
  plainTextProblem,
  normalizeTitle,
  parseShareDoc,
  SAVE_PREFIX,
  SHARE_FORMAT,
  SHARE_JSON,
  SHARE_LIMITS,
  type ShareDoc,
  type ShareNote
} from './share-format'
import { SAVE_MAX_FILE_BYTES } from './changes'
import type { Drive } from './types'

/*
 * Sharing a save as one file, and adding one that someone else made. Every shared file is untrusted: it is checked
 * before anything is unpacked, and every save file is checked against its checksum before any of it is used. Nothing
 * here writes to the card. Putting a save on the card is done by the Saves tab's own preview and put-back, after the
 * save is kept in the computer's copies. Nothing here sends a path to the window: ids only.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const PLAN_LIMIT = 10
const OPEN_LIMIT = 5
const TTL_MS = 60 * 60 * 1000

export interface SharePreview {
  planId: string
  /** Every entry of the file, with its size. Exactly what will be written. */
  entries: { name: string; bytes: number }[]
  /** The details and notes file as it will be written. */
  json: string
  /** The game's title, for the suggested file name. */
  title: string
  warnings: string[]
}

export type ShareResult<T = object> = ({ ok: true } & T) | { ok: false; reason: string }

interface StoredPlan {
  bytes: Buffer
  title: string
  createdMs: number
}

interface OpenedShare {
  doc: ShareDoc
  files: { rel: string; data: Buffer }[]
  createdMs: number
  /** Every game on the card for this console when the file was opened. The numbers the window sends index this list. */
  candidates: CardGame[]
}

const plans = new Map<string, StoredPlan>()
const opened = new Map<string, OpenedShare>()

function sweep<V extends { createdMs: number }>(map: Map<string, V>, limit: number): void {
  const now = Date.now()
  for (const [key, value] of map) if (now - value.createdMs > TTL_MS) map.delete(key)
  while (map.size > limit) map.delete(map.keys().next().value!)
}

function newId(): string {
  return randomBytes(12).toString('hex')
}

const SHARE_ZIP_LIMITS = {
  maxFileBytes: SAVE_MAX_FILE_BYTES,
  maxTotalBytes: SHARE_LIMITS.unpackedBytes,
  maxEntries: SHARE_LIMITS.entries,
  maxZipBytes: SHARE_LIMITS.zipBytes
}

const KIND_WORDS: Record<SaveKind, string> = {
  'in-game': 'In-game save',
  'save-state': 'Save state',
  'memory-card': 'Memory card',
  'psp-save': 'PSP save',
  other: 'Other'
}

export function kindWords(kind: string): string {
  return KIND_WORDS[kind as SaveKind] ?? 'Other'
}

async function sha256File(abs: string, max: number): Promise<string | null> {
  const info = await stat(abs).catch(() => null)
  if (!info || !info.isFile() || info.size > max) return null
  return createHash('sha256').update(await readFile(abs)).digest('hex')
}

interface CardGame {
  partition: string
  mount: string
  /** Path from the games partition, "/" separated. */
  id: string
  folder: string
  fileName: string
  title: string
  bytes: number
  sha256: string | null
}

type GameFind =
  | { status: 'one'; game: CardGame; checksum: 'same' | 'different' | 'unknown' | 'not-recorded' }
  | { status: 'none' }
  | { status: 'many' }
  | { status: 'unavailable' }

/** Every game on the card for this console, in every games partition. Null when a partition can't be read. */
async function listConsoleGames(drive: Drive, console: string): Promise<CardGame[] | null> {
  const found: CardGame[] = []
  for (const partition of gamesPartitions(drive)) {
    if (!partition.mountPath || partition.label === null) return null
    const listing = await listGamesIn(partition.mountPath, { titles: true }).catch(() => null)
    if (listing === null) return null
    for (const game of listing.games) {
      if (consoleName(game.consoleFolder) !== console) continue
      found.push({
        partition: partition.label,
        mount: partition.mountPath,
        id: game.id,
        folder: game.consoleFolder,
        fileName: game.fileName,
        title: game.title,
        bytes: game.bytes,
        sha256: null
      })
    }
  }
  return found
}

/** Checks one game file against the save's record: its size first, then its checksum when one is recorded. */
async function checkCardGame(game: CardGame, sha: string | null, bytes: number | null): Promise<GameFind> {
  // A different size is a different game file, so the checksum is not needed for that.
  if (bytes !== null && game.bytes !== bytes) return { status: 'one', game, checksum: 'different' }
  if (game.sha256 === null) game.sha256 = await sha256File(join(game.mount, ...game.id.split('/')), SAVE_MAX_FILE_BYTES)
  if (sha === null) return { status: 'one', game, checksum: 'not-recorded' }
  if (game.sha256 === null) return { status: 'one', game, checksum: 'unknown' }
  return { status: 'one', game, checksum: game.sha256 === sha ? 'same' : 'different' }
}

/**
 * The one game with this title among the candidates. The name rule is in save-fill.ts (one game with the same name, tags
 * ignored). When several share the name, the file's size, then its checksum, can still tell them apart.
 */
async function pickCardGame(games: CardGame[], title: string, sha: string | null, bytes: number | null): Promise<GameFind> {
  const fill = matchSaveToGame(title, games.map((game, index) => ({ id: String(index), fileName: game.title })))
  if (fill.kind === 'filled') return checkCardGame(games[Number(fill.value.id)]!, sha, bytes)
  const want = normalizeTitle(title)
  const hits = games.filter((game) => normalizeTitle(game.title) === want)
  if (hits.length === 0) return { status: 'none' }
  let chosen = hits
  if (hits.length > 1 && bytes !== null) chosen = hits.filter((g) => g.bytes === bytes)
  if (chosen.length > 1 && sha !== null) {
    for (const game of chosen) game.sha256 = await sha256File(join(game.mount, ...game.id.split('/')), SAVE_MAX_FILE_BYTES)
    chosen = chosen.filter((g) => g.sha256 === sha)
  }
  if (chosen.length !== 1) return { status: 'many' }
  return checkCardGame(chosen[0]!, sha, bytes)
}

/** The one game on the card with this console and title. */
async function findCardGame(drive: Drive, console: string, title: string, sha: string | null, bytes: number | null = null): Promise<GameFind> {
  const games = await listConsoleGames(drive, console)
  if (games === null) return { status: 'unavailable' }
  return pickCardGame(games, title, sha, bytes)
}

/* ---------- Sharing one of the person's saves ---------- */

/** Builds the file for one save from the computer's newest good copy. Only reads. Nothing is written until it is confirmed. */
export async function planShare(drive: Drive, vault: string, key: string): Promise<ShareResult<{ preview: SharePreview }>> {
  const found = await vaultIndexOf(drive, vault)
  const record = found?.index.saves[key]
  if (!record) return { ok: false, reason: "This save isn't in the computer's copies yet. Keep copies first, then share it." }
  const good = newestGood(record)
  if (!good) return { ok: false, reason: 'No good copy of this save is kept on this computer, so there is nothing to share.' }
  const loaded = await loadVersion(vault, drive, key, good.id)
  if (loaded.status !== 'ok') return { ok: false, reason: "This copy is damaged, so it won't be shared. Choose another copy in the Saves tab." }
  const info = consoleInfo(record.folder)
  if (!info) return { ok: false, reason: "This console isn't one this app knows, so its saves can't be shared safely." }

  const group = record.group
  let save: { kind: string; stem?: string; folder?: string; files: { rel: string; data: Buffer }[] }
  if (record.kind === 'psp-save') {
    const folder = posix.basename(group)
    const prefix = group + '/'
    if (!loaded.files.every((f) => f.rel.startsWith(prefix))) return { ok: false, reason: "This save's files are not where its folder says, so it can't be shared safely." }
    save = { kind: 'psp-save', folder, files: loaded.files.map((f) => ({ rel: `${folder}/${f.rel.slice(prefix.length)}`, data: f.data })) }
  } else {
    const stem = splitSaveName(posix.basename(group)).stem
    const files = loaded.files.map((f) => ({ rel: posix.basename(f.rel), data: f.data }))
    if (!files.every((f) => f.rel.startsWith(stem))) return { ok: false, reason: "This save's file names don't match its game, so it can't be shared safely." }
    save = { kind: record.kind, stem, files }
  }

  // The game is looked up on the card now. If it isn't there, the file says so, and no checksum is written.
  const title = record.game ?? posix.basename(group)
  let gameBytes: number | null = null
  let gameSha: string | null = null
  const warnings: string[] = [
    'Notes and details you typed are in this file too.',
    'Some saves hold a name the player typed in. Check the save before you share it.'
  ]
  const game = record.game ? await findCardGame(drive, info.name, record.game, null) : null
  if (game?.status === 'one') {
    gameBytes = (await stat(join(game.game.mount, ...game.game.id.split('/'))).catch(() => null))?.size ?? null
    gameSha = game.game.sha256
    if (gameSha === null) warnings.push('The game file is too big to check, so no checksum of it is in this file.')
  } else if (game?.status === 'many') {
    warnings.push('More than one game on the card has this name, so the file has no checksum of the game.')
  } else {
    warnings.push("This game isn't on the card now, so the file has no checksum of the game. The person adding it must check they have the same game.")
  }
  if (record.kind === 'save-state') warnings.push('A save state often needs the same emulator and the same version of the game.')

  const aboutRaw = record.about ?? {}
  const json = JSON.stringify(
    {
      format: SHARE_FORMAT,
      kind: 'save-share',
      made: new Date().toISOString(),
      console: info.name,
      game: { title, bytes: gameBytes, sha256: gameSha },
      save: {
        kind: save.kind,
        ...(save.stem !== undefined ? { stem: save.stem } : {}),
        ...(save.folder !== undefined ? { folder: save.folder } : {}),
        files: save.files.map((f) => ({ rel: f.rel, bytes: f.data.length, sha256: createHash('sha256').update(f.data).digest('hex') }))
      },
      details: aboutRaw.details ?? {},
      notes: Array.isArray(aboutRaw.notes) ? aboutRaw.notes : []
    },
    null,
    2
  )
  return finishPreview(json, save.files, title, warnings)
}

/** Checks the text the file will hold, then keeps the exact bytes for the save step. Null when it can't be written. */
function finishPreview(json: string, files: { rel: string; data: Buffer }[], title: string, warnings: string[]): ShareResult<{ preview: SharePreview }> {
  const entries: ZipEntry[] = [{ name: SHARE_JSON, data: Buffer.from(json, 'utf8') }, ...files.map((f) => ({ name: SAVE_PREFIX + f.rel, data: f.data }))]
  const bytes = buildZip(entries)
  // The file is only written if the same reader and rules that open a shared file accept it.
  const check = checkSharedBytes(bytes)
  if (!check.ok) return { ok: false, reason: `This can't be shared: ${check.reason}` }
  const planId = newId()
  plans.set(planId, { bytes, title, createdMs: Date.now() })
  sweep(plans, PLAN_LIMIT)
  return {
    ok: true,
    preview: {
      planId,
      entries: entries.map((e) => ({ name: e.name, bytes: e.data.length })),
      json,
      title,
      warnings
    }
  }
}

/* ---------- Opening a shared file ---------- */

export type CardCheck =
  | { state: 'unavailable'; message: string }
  | { state: 'missing'; message: string }
  | { state: 'ambiguous'; message: string }
  | { state: 'present'; checksum: 'same' | 'different' | 'unknown' | 'not-recorded'; message: string }

export interface OpenView {
  openId: string
  title: string
  console: string
  kind: string
  made: string
  details: Record<string, unknown>
  /** How many details this version doesn't know. They are not shown as known. */
  unknownDetails: number
  notes: ShareNote[]
  files: number
  bytes: number
  /** True when the file is from a newer version of this app. Its unknown details are kept. */
  newerFormat: boolean
  card: CardCheck
  warnings: string[]
  /**
   * The game the app filled in: the one game on the card with this title. Null when it couldn't tell (none, or more than
   * one). `n` is the number of that game in `candidates`.
   */
  filled: { n: number; reason: string } | null
  /** Every game on the card for this console. The person may pick any of them: the checks run for the one picked. */
  candidates: { n: number; title: string; fileName: string; partition: string }[]
}

function cardCheckFrom(find: GameFind): CardCheck {
  if (find.status === 'unavailable') return { state: 'unavailable', message: "The card couldn't be read, so it isn't known whether this game is on it." }
  if (find.status === 'none') return { state: 'missing', message: "This game isn't on the card, so this save can't be added. Put the game on the card first." }
  if (find.status === 'many') return { state: 'ambiguous', message: 'More than one game on this card has this name, so this save can’t be added safely.' }
  const messages = {
    same: 'The game file on this card is the one this save was made with.',
    different: 'The game file on this card is not the one this save was made with. The save may not work. You can still add it.',
    unknown: "The game file is too big to check, so it isn't known whether it is the same one.",
    'not-recorded': "The person who made this save didn't record the game's checksum, so the game file can't be checked."
  } as const
  return { state: 'present', checksum: find.checksum, message: messages[find.checksum] }
}

/**
 * Checks a whole shared file: its size, its zip, its details, its save files against the list and their checksums,
 * the names, and the program rules. Only reads. Used when a file is opened and before a file is written.
 */
export function checkSharedBytes(zip: Buffer): ShareResult<{ doc: ShareDoc; files: { rel: string; data: Buffer }[] }> {
  if (zip.length > SHARE_LIMITS.zipBytes) return { ok: false, reason: 'This file is too big to be a shared save, so it was refused.' }
  const read = readZip(zip, SHARE_ZIP_LIMITS)
  if (!read.ok) return { ok: false, reason: `${read.reason} Nothing was added.` }
  const jsonEntry = read.entries.find((e) => e.name === SHARE_JSON)
  if (!jsonEntry) return { ok: false, reason: 'This is not a shared save. Nothing was added.' }
  const parsed = parseShareDoc(jsonEntry.data.toString('utf8'))
  if (!parsed.ok) return { ok: false, reason: `${parsed.reason} Nothing was added.` }
  const doc = parsed.doc

  // Every save file must be listed, match its size and checksum, and be the only thing in the file besides the details.
  const listed = new Map(doc.save.files.map((f) => [SAVE_PREFIX + f.rel, f]))
  const saveEntries = read.entries.filter((e) => e.name !== SHARE_JSON)
  if (saveEntries.length !== listed.size) return { ok: false, reason: 'The save files do not match the list in this file, so the whole file was refused.' }
  const files: { rel: string; data: Buffer }[] = []
  for (const entry of saveEntries) {
    const want = listed.get(entry.name)
    if (!want) return { ok: false, reason: 'The save files do not match the list in this file, so the whole file was refused.' }
    const sha = createHash('sha256').update(entry.data).digest('hex')
    if (entry.data.length !== want.bytes || sha !== want.sha256) {
      return { ok: false, reason: 'A file in this save does not match its checksum. The whole file was refused, and nothing was added.' }
    }
    const program = programProblem(want.rel, entry.data)
    if (program !== null) return { ok: false, reason: `${program} Nothing was added.` }
    files.push({ rel: want.rel, data: entry.data })
  }
  if (doc.save.kind === 'psp-save') {
    const sfo = files.find((f) => f.rel.toLowerCase().endsWith('/param.sfo') && f.rel.split('/').length === 2)
    if (!sfo || readSfoTitle(sfo.data) === null) return { ok: false, reason: "This PSP save has no PARAM.SFO that this app can read, so it was refused. Nothing was added." }
  }
  return { ok: true, doc, files }
}

/** Opens a shared file: checks it all, then holds it for the preview. Only reads. The file on disk is never changed. */
export async function openSharedFile(drive: Drive | null, path: string): Promise<ShareResult<{ view: OpenView }>> {
  const info = await stat(path).catch(() => null)
  if (!info || !info.isFile()) return { ok: false, reason: "This file couldn't be read." }
  if (info.size > SHARE_LIMITS.zipBytes) return { ok: false, reason: 'This file is too big to be a shared save, so it was refused.' }
  const zip = await readFile(path).catch(() => null)
  if (zip === null) return { ok: false, reason: "This file couldn't be read." }
  const checked = checkSharedBytes(zip)
  if (!checked.ok) return checked
  const { doc, files } = checked

  const warnings: string[] = [
    'The app cannot prove who wrote a note. Notes are typed by people and are shown as they were typed.'
  ]
  if (doc.save.kind === 'save-state') warnings.push('A save state often needs the same emulator and the same version of the game.')
  if (doc.format > SHARE_FORMAT) warnings.push('This file was made by a newer version of this app. Details this version does not know are kept.')
  let card: CardCheck = { state: 'unavailable', message: 'No card is chosen, so it is not known whether this game is on it.' }
  let candidates: CardGame[] = []
  let filled: OpenView['filled'] = null
  if (drive) {
    const games = await listConsoleGames(drive, doc.console)
    if (games === null) {
      card = { state: 'unavailable', message: "The card couldn't be read, so it isn't known whether this game is on it." }
    } else {
      candidates = games
      const find = await pickCardGame(games, doc.game.title, doc.game.sha256, doc.game.bytes)
      card = cardCheckFrom(find)
      if (find.status === 'one') {
        const n = games.indexOf(find.game)
        filled = { n, reason: `Only one game on this card has the name ${find.game.title}. It is ${find.game.fileName} on ${find.game.partition}.` }
      }
    }
  }

  const openId = newId()
  opened.set(openId, { doc, files, createdMs: Date.now(), candidates })
  sweep(opened, OPEN_LIMIT)
  const unknownDetails = Object.keys(doc.details).filter((k) => !(KNOWN_DETAIL_KEYS as readonly string[]).includes(k)).length
  return {
    ok: true,
    view: {
      openId,
      title: doc.game.title,
      console: doc.console,
      kind: doc.save.kind,
      made: doc.made,
      details: doc.details,
      unknownDetails,
      notes: doc.notes,
      files: files.length,
      bytes: files.reduce((sum, f) => sum + f.data.length, 0),
      newerFormat: doc.format > SHARE_FORMAT,
      card,
      warnings,
      filled,
      candidates: candidates.map((game, n) => ({ n, title: game.title, fileName: game.fileName, partition: game.partition }))
    }
  }
}

/**
 * The check for one game the person picked from `candidates`. Looks the game up again on the card, so a game that has
 * gone since the file was opened is not checked as if it were still there. Only reads.
 */
export async function checkPickedGame(drive: Drive | null, openId: string, n: number): Promise<CardCheck> {
  const held = opened.get(openId)
  if (!held) return { state: 'unavailable', message: 'This file was closed. Open it again.' }
  const pick = pickedOf(held, n)
  if (pick === null) return { state: 'unavailable', message: 'That game is not in the list. Choose again.' }
  if (!drive) return { state: 'unavailable', message: 'No card is chosen, so it is not known whether this game is on it.' }
  const games = await listConsoleGames(drive, held.doc.console)
  if (games === null) return { state: 'unavailable', message: "The card couldn't be read, so it isn't known whether this game is on it." }
  const game = games.find((g) => g.partition === pick.partition && g.id === pick.id)
  if (!game) return { state: 'missing', message: 'This game is no longer on the card. Choose another, or put it back first.' }
  return cardCheckFrom(await checkCardGame(game, held.doc.game.sha256, held.doc.game.bytes))
}

/** The candidate the person picked, if the number is one the file was opened with. */
function pickedOf(held: OpenedShare, n: number): CardGame | null {
  if (!Number.isSafeInteger(n) || n < 0 || n >= held.candidates.length) return null
  return held.candidates[n] ?? null
}

/* ---------- Adding a note ---------- */

/** A new copy of a shared file with one note added at the end. Earlier notes and every save file stay as they were. */
export function planNote(openId: string, nick: string, text: string, date: string): ShareResult<{ preview: SharePreview }> {
  const held = opened.get(openId)
  if (!held) return { ok: false, reason: 'This file was closed. Open it again to add a note.' }
  if (held.doc.notes.length >= SHARE_LIMITS.notes) return { ok: false, reason: 'This file already has as many notes as it can hold.' }
  const note = { nick: nick.trim(), date, text }
  const problem = noteProblem(note)
  if (problem) return { ok: false, reason: `Your note ${problem}.` }
  const raw = held.doc.raw
  const oldNotes = Array.isArray(raw.notes) ? raw.notes : []
  // Unknown keys are kept only when they are plain short text, numbers or true/false. Anything else is dropped.
  const next = {
    ...keepPlainExtras(raw, KNOWN_TOP_KEYS),
    details: isRecord(raw.details) ? keepPlainExtras(raw.details, KNOWN_DETAIL_KEYS) : {},
    notes: [...oldNotes.map((n) => (isRecord(n) ? keepPlainExtras(n, KNOWN_NOTE_KEYS) : n)), note]
  }
  const json = JSON.stringify(next, null, 2)
  return finishPreview(json, held.files, held.doc.game.title, [
    'The app cannot prove who wrote a note. Your name is shown as you typed it.'
  ])
}

/* ---------- Adding a shared save to the card ---------- */

export type AddResult = ShareResult<{ key: string; versionId: string; title: string }>

/**
 * Keeps the shared save in the computer's copies, so the Saves tab can preview and put it back. Nothing on the card
 * changes here. Refuses when the game isn't on the card, is ambiguous, or its file is different and the person hasn't
 * chosen to add it anyway.
 */
export async function addSharedToCard(
  drive: Drive,
  vault: string,
  openId: string,
  acceptDifferent: boolean,
  n: number | null = null
): Promise<AddResult> {
  const held = opened.get(openId)
  if (!held) return { ok: false, reason: 'This file was closed. Open it again to add it.' }
  const { doc } = held
  if (!checkDrive(drive).ok) return { ok: false, reason: "The card isn't ready, so nothing was added." }
  if (n !== null && pickedOf(held, n) === null) return { ok: false, reason: 'That game is not in the list, so the save wasn’t added. Choose again.' }
  const games = await listConsoleGames(drive, doc.console)
  if (games === null) return { ok: false, reason: "The card couldn't be read, so nothing was added." }
  let find: GameFind
  if (n === null) {
    find = await pickCardGame(games, doc.game.title, doc.game.sha256, doc.game.bytes)
  } else {
    const pick = pickedOf(held, n)!
    const again = games.find((g) => g.partition === pick.partition && g.id === pick.id)
    find = again ? await checkCardGame(again, doc.game.sha256, doc.game.bytes) : { status: 'none' }
  }
  if (find.status === 'unavailable') return { ok: false, reason: "The card couldn't be read, so nothing was added." }
  if (find.status === 'none') return { ok: false, reason: "This game isn't on the card, so the save wasn't added." }
  if (find.status === 'many') return { ok: false, reason: 'More than one game on this card has this name, so the save wasn’t added.' }
  if (find.checksum === 'different' && !acceptDifferent) {
    return { ok: false, reason: 'The game file on this card is not the one this save was made with. Choose "Add anyway" to add it.' }
  }
  const game = find.game

  let group: string
  let rels: string[]
  if (doc.save.kind === 'psp-save') {
    const prefixes = new Set<string>()
    for (const save of (await readSaves(drive)).saves) {
      if (save.kind !== 'psp-save' || save.partition !== game.partition || save.folder.toLowerCase() !== game.folder.toLowerCase()) continue
      const parts = save.group.split('/')
      const at = parts.findIndex((p) => p.toLowerCase() === 'savedata')
      if (at > 0) prefixes.add(parts.slice(0, at + 1).join('/'))
    }
    if (prefixes.size === 0) return { ok: false, reason: "This card has no PSP save yet, so this app can't tell where to put this one. Put one save on the card first." }
    if (prefixes.size > 1) return { ok: false, reason: "This card's PSP saves are in more than one place, so this app can't tell where to put this one." }
    const prefix = [...prefixes][0]!
    group = `${prefix}/${doc.save.folder}`
    rels = doc.save.files.map((f) => `${prefix}/${f.rel}`)
  } else {
    const relInFolder = game.id.slice(game.folder.length + 1)
    const dir = posix.dirname(relInFolder)
    const cardStem = posix.basename(game.fileName, posix.extname(game.fileName))
    const stem = doc.save.stem ?? ''
    const newNames = doc.save.files.map((f) => cardStem + f.rel.slice(stem.length))
    const first = splitSaveName(newNames[0]!)
    group = (dir === '.' ? '' : dir + '/') + cardStem + first.suffix
    rels = newNames.map((n) => (dir === '.' ? '' : dir + '/') + n)
  }

  const abs = `${game.folder}/`
  for (const rel of rels) {
    const refusal = saveRefusal(abs + rel)
    if (refusal !== null) return { ok: false, reason: `A file in this save ${refusal}, so the save wasn't added.` }
  }
  const key = keyOf(game.partition, game.folder, group)
  const target: ImportTarget = { key, partition: game.partition, folder: game.folder, group, kind: doc.save.kind as SaveKind, game: game.title }
  const files = held.files.map((f, i) => ({ rel: rels[i]!, data: f.data }))
  const versionId = await addImportedVersion(drive, vault, target, files)
  if (versionId === null) return { ok: false, reason: "The save couldn't be kept on this computer, so nothing was added." }
  return { ok: true, key, versionId, title: game.title }
}

/* ---------- The person's own details and notes ---------- */

export interface AboutInput {
  details: Record<string, unknown>
  notes: ShareNote[]
}

/** Checks what the person typed about their own save. Null when it is fine. */
export function checkAbout(input: unknown): { ok: true; about: AboutInput } | { ok: false; reason: string } {
  if (typeof input !== 'object' || input === null) return { ok: false, reason: 'Nothing to save.' }
  const { details, notes } = input as { details?: unknown; notes?: unknown }
  if (typeof details !== 'object' || details === null || Array.isArray(details)) return { ok: false, reason: 'The details are not in the right shape.' }
  const d = details as Record<string, unknown>
  const clean: Record<string, unknown> = {}
  const maxFor: Record<string, number> = { emulator: SHARE_LIMITS.emulator, timePlayed: SHARE_LIMITS.detailText, progress: SHARE_LIMITS.detailText }
  for (const [key, max] of Object.entries(maxFor)) {
    const value = d[key]
    if (value === undefined || value === '') continue
    if (typeof value !== 'string' || Array.from(value).length > max) return { ok: false, reason: 'A detail is too long.' }
    if (plainTextProblem(value, false)) return { ok: false, reason: 'A detail has a character that is not allowed.' }
    clean[key] = value
  }
  if (d.tags !== undefined) {
    if (!Array.isArray(d.tags) || d.tags.length > SHARE_LIMITS.tags) return { ok: false, reason: 'There are too many tags.' }
    const tags: string[] = []
    for (const t of d.tags) {
      if (typeof t !== 'string' || Array.from(t).length > SHARE_LIMITS.tagText || plainTextProblem(t, false)) return { ok: false, reason: 'A tag is too long or not plain text.' }
      if (t.trim()) tags.push(t.trim())
    }
    clean.tags = tags
  }
  if (typeof d.date === 'string' && d.date !== '') {
    if (!NOTE_DATE.test(d.date)) return { ok: false, reason: 'The date is not valid.' }
    clean.date = d.date
  }
  if (!Array.isArray(notes) || notes.length > SHARE_LIMITS.notes) return { ok: false, reason: 'There are too many notes.' }
  const outNotes: ShareNote[] = []
  for (const n of notes) {
    if (typeof n !== 'object' || n === null) return { ok: false, reason: 'A note is not in the right shape.' }
    const note = n as { nick?: unknown; date?: unknown; text?: unknown }
    const problem = noteProblem({ nick: note.nick, date: note.date, text: note.text })
    if (problem) return { ok: false, reason: `A note ${problem}.` }
    outNotes.push({ nick: note.nick as string, date: note.date as string, text: note.text as string })
  }
  return { ok: true, about: { details: clean, notes: outNotes } }
}

export async function saveAbout(drive: Drive, vault: string, key: string, input: unknown): Promise<ShareResult> {
  const checked = checkAbout(input)
  if (!checked.ok) return checked
  const done = await setSaveAbout(drive, vault, key, { ...checked.about })
  return done ? { ok: true } : { ok: false, reason: "The details couldn't be saved. Nothing else was changed." }
}

/* ---------- The save list as a spreadsheet ---------- */

/** The save list as CSV, with a byte-order mark so accents open correctly. No paths, card name or folder names. */
export async function savesCsv(drive: Drive, vault: string): Promise<{ text: string; rows: number } | null> {
  const view = await buildSavesView(drive, vault)
  if (!view) return null
  const header = csvLine(['Console', 'Game', 'Kind', 'Files', 'Bytes', 'Last changed', 'Copies on this computer', 'Newest good copy'])
  const body = view.saves.map((row: SaveRow) =>
    csvLine([
      row.consoleName,
      row.title,
      kindWords(row.kind),
      row.files,
      row.bytes,
      row.modified,
      row.versions,
      row.newestGoodSeen
    ])
  )
  return { text: '\uFEFF' + [header, ...body].join('\r\n') + '\r\n', rows: body.length }
}

/* ---------- Writing a prepared file ---------- */

/** The bytes of a prepared file. Null when the preview is gone. Kept until forgetPlanned, so a cancelled save can be tried again. */
export function readPlanned(planId: string): { bytes: Buffer; title: string } | null {
  const plan = plans.get(planId)
  return plan ? { bytes: plan.bytes, title: plan.title } : null
}

export function forgetPlanned(planId: string): void {
  plans.delete(planId)
}

/** Keeps a prepared CSV for the save step. The same plan store as the share files, with the same limits. */
export function holdText(text: string, title: string): string {
  const planId = newId()
  plans.set(planId, { bytes: Buffer.from(text, 'utf8'), title, createdMs: Date.now() })
  sweep(plans, PLAN_LIMIT)
  return planId
}
