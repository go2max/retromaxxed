import { createHash } from 'node:crypto'
/**
 * PlayStation 1 games and their memory cards on one games partition: what is there, what is wrong, and the fixes
 * that are certain. The scan only reads. A caller applies a fix through src/core/changes.ts, which keeps the old copy
 * and can undo it.
 *
 * Folder: psx/ in the games partition. A game's card is a file in the same folder with the same name, ending in
 * .mcr, .mcd or .srm. Names are compared exactly first, then with other capitals. The handheld's Linux file system
 * is case-sensitive, so a name with other capitals is not found there: it is a fault, and a fix is offered.
 */
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { discInfo } from './disc-playlists'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import { readLibrary } from './library'
import { inspectCard, repairCard, type CardReport } from './ps1-card'
import { assessContainer, assessImage, matchNames, readContainer, readCue, readImage, readM3u, type DiscFinding, type Reader } from './ps1-disc'
import type { Drive } from './types'

export const PSX_FOLDER = 'psx'
const CARD_EXT = ['.mcr', '.mcd', '.srm']
const DISC_EXT = ['.cue', '.bin', '.img', '.iso', '.chd', '.pbp', '.zip', '.7z', '.m3u']
const MAX_SHEET_BYTES = 64 * 1024
const MAX_GAMES = 5000
const MAX_CARD_BYTES = 1024 * 1024

export interface Ps1Card {
  name: string
  bytes: number
  report: CardReport
}

export type CardMatch = 'matched' | 'name-case' | 'none'

/** The plain words for a game: the outcome, one reason, and what can be done. */
export interface PlainWords {
  outcome: string
  why: string
  can: string
}

export interface Ps1Game {
  id: string
  title: string
  fileName: string
  /** The game's name without its last extension. */
  stem: string
  /** The card this game uses. Null when there is none. */
  card: string | null
  cardMatch: CardMatch
  /** The verdict from the game's own files. Null when the type is not checked. */
  disc: DiscFinding | null
  /** Plain sentences about this game's files. */
  notes: string[]
  /** True when this is one disc of a set and no .m3u lists the set. */
  needsPlaylist: boolean
  /** Plain words for the person who has never heard of a .cue. */
  words: PlainWords
}

export type Ps1Fix =
  | { kind: 'card-repair'; card: string; changes: number; label: string }
  | { kind: 'rename-card'; from: string; to: string; label: string }
  | { kind: 'cue-names'; cue: string; names: { from: string; to: string }[]; label: string }
  | { kind: 'empty-card'; game: string; card: string; label: string }
  | { kind: 'move-psp'; file: string; label: string }
  | { kind: 'put-back'; from: string; to: string; label: string }

/** A card the app's own rename left half done: "<name>.rk3326-tmp". `taken`: the real name is already in use. */
export interface HalfRenamed {
  from: string
  to: string
  taken: boolean
  label: string
}

/** The exact name a half-done rename leaves: a card's own name plus this suffix. Anything else is not ours. */
export const HALF_RENAMED_NAME = /^(.+\.(?:mcr|mcd|srm))\.rk3326-tmp$/

export function halfRenamedText(from: string, to: string): string {
  return `A memory card was left half renamed: ${from}. Its real name is ${to}.`
}

export interface Ps1Scan {
  ok: boolean
  refusal: string | null
  partition: string | null
  games: Ps1Game[]
  cards: Ps1Card[]
  fixes: Ps1Fix[]
  notes: string[]
  halfRenamed?: HalfRenamed[]
}

/** Plain words for one game, from its verdict and the reasons found. Each reason gives the first matching sentence. */
export function plainWordsFor(disc: DiscFinding | null, notes: string[], needsPlaylist: boolean): PlainWords {
  const reasons = disc ? disc.reasons.join(' ') : ''
  const all = `${reasons} ${notes.join(' ')}`
  let outcome = 'The app can’t tell from the files whether this game will start.'
  if (disc?.verdict === 'fine') outcome = 'This game should start.'
  if (disc?.verdict === 'likely-menu') outcome = 'This game will most likely open the memory card screen instead of starting.'
  if (disc?.verdict === 'wont-start') outcome = 'This game will most likely not start at all.'
  if (disc?.psp) outcome = 'This game will most likely not start from this folder.'
  let why = 'Nothing in its files looks wrong.'
  let can = 'Nothing to do.'
  if (disc?.psp) {
    why = 'This is a PSP game. It belongs in the psp folder.'
    can = disc.cutOff ? 'The file is cut off, so it can’t be moved. Get a new copy from your own disc.' : 'Move it to the psp folder. The app shows what will move first, and Undo puts it back.'
  } else if (/cut off/.test(reasons)) {
    why = 'Part of the disc is missing from its file.'
    can = 'Get a new copy from your own disc. The app can’t repair a cut-off file.'
  } else if (/other capitals/.test(all)) {
    why = 'The game’s list of files asks for a name with different capitals, and the handheld can’t find that name.'
    can = 'The app can change the capitals in the list. It shows what will change first.'
  } else if (/is not in the folder/.test(all)) {
    why = 'A file the game needs is not in the folder.'
    can = 'Put the missing file back from your own copy of the game, or get a new copy from your disc.'
  } else if (/no SYSTEM.CNF|names no program|program that is not on the disc|starts .* and the disc has no file/.test(reasons)) {
    why = 'The disc has no program the console can start.'
    can = 'Get a new copy from your own disc.'
  } else if (/Mac leftover/.test(all)) {
    why = 'A hidden Mac file sits next to the game.'
    can = 'Remove the Mac leftover files with the Mac leftovers tool.'
  } else if (disc?.verdict === 'cannot-tell') {
    why = 'This kind of file or disc could not be checked all the way.'
    can = 'Nothing to do yet. Try the game; if it fails, tell us which game.'
  }
  if (needsPlaylist) {
    can = 'Make a playlist that lists the discs, so the game can change discs.'
    if (!disc || disc.verdict === 'fine') why = 'This is one disc of a set. Without a playlist the game can’t switch discs.'
  }
  return { outcome, why, can }
}

export function stemOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** Reads a whole small file as text or bytes, or null when it is missing, too big or unreadable. */
async function readSmall(path: string, max: number): Promise<Buffer | null> {
  try {
    // lstat: a link is never followed, so it reads as missing.
    const info = await lstat(path)
    if (!info.isFile() || info.size > max) return null
    return await readFile(path)
  } catch {
    return null
  }
}

/** True only for a plain file: a link, folder or device is never read. */
export function isPlainFileSync(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/** An image read through a descriptor, a few sectors at a time. Never loads the whole disc. */
function fileReader(fd: number, size: number): Reader {
  return (offset, length) => {
    const want = Math.max(0, Math.min(length, size - offset))
    const out = Buffer.alloc(want)
    if (want === 0) return out
    const got = readSync(fd, out, 0, want, offset)
    return out.subarray(0, got)
  }
}

function imageFinding(path: string): DiscFinding {
  let fd: number
  try {
    if (!isPlainFileSync(path)) return { verdict: 'cannot-tell', reasons: ['The disc file is a link or not a plain file, so it was not opened.'] }
    fd = openSync(path, 'r')
  } catch {
    return { verdict: 'cannot-tell', reasons: ['The disc file could not be opened.'] }
  }
  try {
    const size = fstatSync(fd).size
    return assessImage(readImage(fileReader(fd, size), size))
  } finally {
    closeSync(fd)
  }
}

/**
 * The disc check for one disc file in a folder, by its name. Null for a file that is not a disc. Reads the folder's names
 * (never links) and the disc's header only. Used before any emulator is filled in or changed.
 */
export async function discFindingFor(folder: string, fileName: string): Promise<DiscFinding | null> {
  if (!DISC_EXT.includes(extOf(fileName))) return null
  const names = await readdir(folder).catch(() => null)
  if (!names) return { verdict: 'cannot-tell', reasons: ['The folder could not be read, so the disc could not be checked.'] }
  return checkGame(folder, fileName, names, [])
}

/**
 * The verdict for one game from the files it names. Each type is checked for what can be seen in the file. The
 * handheld's file system is case-sensitive, so a name with other capitals is a miss there and is reported as one.
 */
async function checkGame(folder: string, fileName: string, names: string[], notes: string[]): Promise<DiscFinding | null> {
  const ext = extOf(fileName)
  const path = `${folder}/${fileName}`
  if (ext === '.m3u') {
    const text = await readSmall(path, MAX_SHEET_BYTES)
    if (!text) return { verdict: 'cannot-tell', reasons: ['The playlist could not be read.'] }
    const listed = readM3u(text.toString('utf8'))
    if (listed.length === 0) return { verdict: 'wont-start', reasons: ['The playlist lists no disc.'] }
    const matched = matchNames(listed, names)
    const bad = matched.filter((m) => m.status !== 'exact')
    if (bad.length === 0) return { verdict: 'fine', reasons: [] }
    return {
      verdict: 'wont-start',
      reasons: bad.map((m) =>
        m.status === 'missing' ? `The playlist lists ${m.name}, which is not in the folder.` : `The playlist names ${m.name} with other capitals. The handheld can't find that name.`
      )
    }
  }
  if (ext === '.cue') {
    const text = await readSmall(path, MAX_SHEET_BYTES)
    if (!text) return { verdict: 'cannot-tell', reasons: ['The sheet could not be read.'] }
    const sheet = readCue(text.toString('utf8'))
    const matched = matchNames(
      sheet.files.map((f) => f.name),
      names
    )
    const reasons = [...sheet.problems]
    for (const m of matched) {
      if (m.status === 'missing') reasons.push(`The sheet names ${m.name}, which is not in the folder.`)
      if (m.status === 'case') reasons.push(`The sheet names ${m.name} with other capitals. The handheld can't find that name.`)
    }
    if (reasons.length > 0) return { verdict: 'likely-menu', reasons }
    const firstBin = matched[0]?.actual
    if (!firstBin) return { verdict: 'cannot-tell', reasons: ['The sheet names no file.'] }
    return imageFinding(`${folder}/${firstBin}`)
  }
  if (ext === '.bin' || ext === '.img' || ext === '.iso') return imageFinding(path)
  if (ext === '.chd' || ext === '.pbp' || ext === '.zip' || ext === '.7z') {
    if (!isPlainFileSync(path)) return { verdict: 'cannot-tell', reasons: ['The file is a link or not a plain file, so it was not opened.'] }
    const handle = await open(path, 'r').catch(() => null)
    if (!handle) return { verdict: 'cannot-tell', reasons: ['The file could not be opened.'] }
    try {
      const { size } = await handle.stat()
      const head = Buffer.alloc(Math.min(64, size))
      await handle.read(head, 0, head.length, 0)
      return assessContainer(readContainer(head, size))
    } finally {
      await handle.close()
    }
  }
  notes.push('This file type is not checked.')
  return null
}

/** For each FILE a sheet names with other capitals: the exact name on the card. Reads the sheet only. */
export async function sheetCaseFixes(folder: string, cueName: string, files: string[]): Promise<{ from: string; to: string }[]> {
  const text = await readSmall(`${folder}/${cueName}`, MAX_SHEET_BYTES)
  if (!text) return []
  const matched = matchNames(readCue(text.toString('utf8')).files.map((f) => f.name), files)
  return matched.filter((m) => m.status === 'case').map((m) => ({ from: m.name, to: m.actual! }))
}

/**
 * Every card, every PS1 game and what joins them, for the games partition. Never changes a file. A card that can't be
 * read is listed as unreadable, never as fine.
 */
export async function scanPs1(drive: Drive): Promise<Ps1Scan> {
  const refused = (refusal: string): Ps1Scan => ({ ok: false, refusal, partition: null, games: [], cards: [], fixes: [], notes: [] })
  const safety = checkDrive(drive)
  if (!safety.ok) return refused(safety.reason)
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return refused('PlayStation games can be checked only when the card has one games partition.')
  const root = partitions[0]!.mountPath!
  const library = await readLibrary(drive)
  const listed = library.games.filter((g) => g.consoleFolder === PSX_FOLDER).slice(0, MAX_GAMES)
  return scanPsxFolder(`${root}/${PSX_FOLDER}`, partitions[0]!.label, listed)
}

/**
 * The same scan for one psx folder, with its games given by the caller. Used by the app (games from the library) and by
 * the command-line helper (games from the folder). Never writes. Links are never followed.
 */
export async function scanPsxFolder(
  folder: string,
  partitionLabel: string | null,
  psx: { id: string; title: string; fileName: string }[]
): Promise<Ps1Scan> {
  const notes: string[] = []

  let listing: { name: string; isFile: boolean }[]
  try {
    listing = (await readdir(folder, { withFileTypes: true })).map((d) => ({ name: d.name, isFile: d.isFile() }))
  } catch (error) {
    // Only a folder that is not there counts as "no psx folder". Anything else (a file in its place, a read error)
    // must not look like an empty card: it is refused, and the window offers Try again.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, refusal: null, partition: partitionLabel, games: [], cards: [], fixes: [], notes: ['There is no psx folder on this card.'] }
    }
    return { ok: false, refusal: 'The psx folder could not be read, so nothing is shown for it. Nothing was changed.', partition: partitionLabel, games: [], cards: [], fixes: [], notes: [] }
  }
  const files = listing.filter((e) => e.isFile).map((e) => e.name)
  const cardNames = files.filter((n) => CARD_EXT.includes(extOf(n)))

  // Cards: one at a time. A link is never followed, and a card too big to read is reported, not read.
  const cards: Ps1Card[] = []
  for (const name of cardNames) {
    const path = `${folder}/${name}`
    const info = await lstat(path).catch(() => null)
    if (!info || !info.isFile()) continue
    if (info.size > MAX_CARD_BYTES) {
      cards.push({ name, bytes: info.size, report: { readable: false, state: 'not-a-card', saves: [], fixes: [], problems: [{ code: 'wrong-size', text: `The file is ${info.size} bytes. A PlayStation card is 131072 bytes.`, frame: null, block: null }] } })
      continue
    }
    const bytes = await readSmall(path, MAX_CARD_BYTES)
    if (!bytes) {
      notes.push(`${name} could not be read. It is not judged.`)
      continue
    }
    cards.push({ name, bytes: bytes.length, report: inspectCard(bytes) })
  }

  const playlists = new Set(files.filter((n) => extOf(n) === '.m3u').map((n) => stemOf(n)))
  const cardByStem = new Map<string, string>()
  for (const name of cardNames) cardByStem.set(stemOf(name), name)

  // Track files named by a sheet are part of that game, not games of their own. Mac leftovers (._ files) are not games.
  const sheetTracks = new Set<string>()
  for (const name of files.filter((n) => extOf(n) === '.cue')) {
    const text = await readSmall(`${folder}/${name}`, MAX_SHEET_BYTES)
    if (text) for (const f of readCue(text.toString('utf8')).files) sheetTracks.add(f.name.toLowerCase())
  }
  const games: Ps1Game[] = []
  for (const game of psx.filter((g) => !g.fileName.startsWith('._') && !(sheetTracks.has(g.fileName.toLowerCase()) && extOf(g.fileName) !== '.cue'))) {
    const stem = stemOf(game.fileName)
    const gameNotes: string[] = []
    let cardMatch: CardMatch = 'none'
    let card: string | null = cardByStem.get(stem) ?? null
    if (card) cardMatch = 'matched'
    else {
      const other = cardNames.find((n) => stemOf(n).toLowerCase() === stem.toLowerCase())
      if (other) {
        cardMatch = 'name-case'
        card = other
        gameNotes.push(`The card is named ${other}, and the game is ${game.fileName}. Only the capitals differ, and the handheld can't find that name.`)
      }
    }
    if (card === null) gameNotes.push('No memory card is named for this game yet. It is made when the game first saves.')
    const number = discInfo(game.fileName).number
    const needsPlaylist = number !== null && !playlists.has(discInfo(game.fileName).base) && !playlists.has(stem)
    if (needsPlaylist) gameNotes.push('This is one disc of a set, and no .m3u lists the discs yet.')
    if (files.includes(`._${game.fileName}`)) gameNotes.push(`A Mac leftover file (._${game.fileName}) sits next to it.`)
    const disc = DISC_EXT.includes(extOf(game.fileName)) ? await checkGame(folder, game.fileName, files, gameNotes) : null
    if (disc && disc.verdict !== 'fine' && disc.verdict !== 'cannot-tell') gameNotes.push(...disc.reasons)
    games.push({ id: game.id, title: game.title, fileName: game.fileName, stem, card, cardMatch, disc, notes: gameNotes, needsPlaylist, words: plainWordsFor(disc, gameNotes, needsPlaylist) })
  }

  const fixes: Ps1Fix[] = []
  for (const c of cards) {
    if (c.report.readable && c.report.fixes.length > 0) {
      fixes.push({
        kind: 'card-repair',
        card: c.name,
        changes: c.report.fixes.length,
        label: `Repair the check ${c.report.fixes.length === 1 ? 'byte' : 'bytes'} in ${c.name}. Saves are not changed, and the old copy is kept.`
      })
    }
  }
  for (const g of games) {
    if (g.cardMatch === 'name-case' && g.card) {
      fixes.push({ kind: 'rename-card', from: g.card, to: `${g.stem}${extOf(g.card)}`, label: `Rename ${g.card} to ${g.stem}${extOf(g.card)} so the handheld can find it.` })
    }
    if (g.card === null && g.disc && g.disc.verdict === 'fine' && !g.needsPlaylist) {
      fixes.push({ kind: 'empty-card', game: g.id, card: `${g.stem}.srm`, label: `Make an empty card for ${g.fileName}. Nothing is lost, because the game has no card yet. Only after your yes.` })
    }
    if (g.disc?.psp && !g.disc.cutOff && /\.(iso|bin|img)$/i.test(g.fileName)) {
      fixes.push({ kind: 'move-psp', file: g.fileName, label: `Move ${g.fileName} to the psp folder. Nothing is lost: the file is moved, and Undo puts it back.` })
    }
    if (g.fileName.toLowerCase().endsWith('.cue')) {
      const names = await sheetCaseFixes(folder, g.fileName, files)
      if (names.length > 0) {
        fixes.push({ kind: 'cue-names', cue: g.fileName, names, label: `Change the capitals of the file names in ${g.fileName} to match the files on the card.` })
      }
    }
  }

  // Half-done renames by this app: named first, with the real name, never counted as a card or a save.
  const halfRenamed: HalfRenamed[] = []
  for (const name of files) {
    const m = HALF_RENAMED_NAME.exec(name)
    if (!m) continue
    const to = m[1]!
    const bytes = await readSmall(`${folder}/${name}`, MAX_CARD_BYTES)
    if (!bytes || !inspectCard(bytes).readable) continue
    const taken = files.some((n) => n.toLowerCase() === to.toLowerCase())
    const label = taken
      ? `${halfRenamedText(name, to)} The name ${to} is taken, so nothing was changed. Look at both files.`
      : `${halfRenamedText(name, to)} Put it back to its real name.`
    halfRenamed.push({ from: name, to, taken, label })
    if (!taken) fixes.push({ kind: 'put-back', from: name, to, label })
  }

  return { ok: true, refusal: null, partition: partitionLabel, games, cards, fixes, notes, halfRenamed }
}

/** Sizes of the bytes a card repair would write, for the preview. Reads only. */
export function previewRepair(bytes: Buffer): { changes: number; bytes: Buffer } {
  const { bytes: out, fixed } = repairCard(bytes)
  return { changes: fixed.length, bytes: out }
}

/**
 * The sheet's bytes with only the names on its FILE lines changed, as named by `pairs` (exact match, one per line).
 * Everything else, including line endings and the rest of each line, is kept byte for byte.
 */
export function rewriteSheetNames(bytes: Buffer, pairs: { from: string; to: string }[]): Buffer {
  const text = bytes.toString('latin1')
  const lines = text.split('\n')
  const out = lines.map((line) => {
    const file = /^(\s*FILE\s+)("?)([^"\r\n]+?)("?)(\s+\S+\r?)$/i.exec(line)
    if (!file) return line
    const pair = pairs.find((p) => p.from === file[3])
    if (!pair) return line
    return `${file[1]}${file[2]}${pair.to}${file[4]}${file[5]}`
  })
  return Buffer.from(out.join('\n'), 'latin1')
}

/** The SHA-256 of bytes, as lower-case hex. */
export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
