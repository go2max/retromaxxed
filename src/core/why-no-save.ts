/**
 * "Why won't it save?" Reads the card and says what it can see. Never writes, moves or deletes anything.
 * Evidence is graded. "strong": a fact that could stop saving, and only these can give "likely cause".
 * "possible": two saves that could hold the same progress. "hint": a clue the check cannot prove.
 * A healthy card is reported as "no problem found", never with an invented cause.
 */
import { access, constants, readdir, readFile, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_WALK_DEPTH, stripExtension } from './listing'
import { readLibrary } from './library'
import { checkDrive } from './safety'
import { isSaveFileName } from './saves'
import { gamesPartitions } from './scan'
import type { Drive, Game, Partition } from './types'

const MB = 1_000_000
/** Below this a save can't be written, so the card counts as full. */
export const FULL_BYTES = 16 * MB
/** Below this the card is getting full. Only a hint. */
export const LOW_BYTES = 256 * MB
const DAY_MS = 86_400_000
/** Handhelds have no clock battery, so a date before this is a clue, never proof. */
export const EARLIEST_PLAUSIBLE_MS = Date.UTC(2020, 0, 1)
/** Allows for time zones and a clock set a little ahead. */
const FUTURE_SLACK_MS = 2 * DAY_MS
/** Battery-backed save memories. Their sizes are usually powers of two. */
const BATTERY_EXTENSIONS = ['.srm', '.sav', '.eep', '.sra', '.fla', '.dsv', '.dss', '.mpk', '.mcr', '.mcd', '.nv', '.hi']
/** Words that appear in more games than this say little about a name, so they are not used to find near matches. */
const COMMON_WORD_LIMIT = 200
/** A save and a game are "close" when they share at least this many words and at least this much of their words. */
const CLOSE_MIN_SHARED = 2
const CLOSE_MIN_SHARE = 0.6
/** Names shown in a finding before "and more". */
const NAMES_SHOWN = 5
const SAVES_SHOWN = 200

export type WhatSaved = 'in-game' | 'save-state' | 'both' | 'unsure'
export type Scope = 'one' | 'all'
export type SwitchOff = 'menu' | 'other' | 'unsure'

/** The answers from the screen. Accepted only as these choices and a game id from the card. */
export interface SaveChoices {
  what: WhatSaved
  scope: Scope
  /** Required when scope is "one". Must be an id from listGameChoices. */
  gameId: string | null
  switchOff: SwitchOff
  /** Only with scope "all": the person says every game fails to save. Empty saves then count as strong evidence. */
  allFail: boolean
}

export interface GameChoice {
  id: string
  title: string
  consoleName: string
}

/** What the computer says about the card. Injected in tests. Nothing here writes. */
export interface CardProbe {
  /** Free bytes on the partition, or null when the computer doesn't say. */
  freeBytes(path: string): Promise<number | null>
  /** True when mounted read-only, false when writable, null when the computer doesn't say. */
  readOnly(path: string): Promise<boolean | null>
}

export const LIVE_PROBE: CardProbe = {
  async freeBytes(path) {
    try {
      const info = await statfs(path)
      return Number(info.bavail) * Number(info.bsize)
    } catch {
      return null
    }
  },
  readOnly: readOnlyNow
}

export type Verdict = 'no-problem' | 'likely-cause' | 'several-causes' | 'cannot-tell'

export type FindingId =
  | 'full'
  | 'low-space'
  | 'read-only'
  | 'unreadable'
  | 'empty-save'
  | 'zero-game'
  | 'same-progress'
  | 'odd-size'
  | 'strange-date'
  | 'renamed'
  | 'orphan-saves'
  | 'no-save'

export interface SaveFinding {
  id: FindingId
  /**
   * "strong": a fact on the card that could stop saving. Only these can give "likely cause".
   * "possible": two saves that could hold the same progress. Counts toward "several possible causes" only.
   * "hint": a clue the check cannot prove.
   */
  tone: 'strong' | 'possible' | 'hint'
  title: string
  detail: string
  /** The next step, in plain words. Names a screen of this app where one helps. */
  next: string
  /** For space findings: the free bytes, for the screen to show in its own units. */
  bytes?: number
}

export interface SaveListItem {
  /** The game the save belongs to, when one is matched. Shown as text only. */
  title: string | null
  /** Path from the games partition, with "/". */
  file: string
  kind: 'in-game' | 'save-state'
  bytes: number
  modifiedMs: number
  empty: boolean
  odd: boolean
  dated: 'future' | 'early' | null
}

export interface CardCheck {
  verdict: Verdict
  findings: SaveFinding[]
  /** Plain sentences about what was looked at. */
  checked: string[]
  /** What the card can't show. Always listed, after any findings. */
  cannotShow: string[]
  /** Saves for the chosen game, or the saves named in findings. Capped. */
  saves: SaveListItem[]
  /** Things the check couldn't read, in plain words. */
  notes: string[]
  chosenTitle: string | null
}

export type CheckOutcome =
  | { status: 'refused'; reason: string }
  | { status: 'unknown-game' }
  | { status: 'checked'; result: CardCheck }

/** Thrown when the person presses Stop. The caller treats it as stopped, not as a failure. */
export class CheckStopped extends Error {
  constructor() {
    super('Stopped.')
    this.name = 'AbortError'
  }
}

const WHATS: readonly WhatSaved[] = ['in-game', 'save-state', 'both', 'unsure']
const SCOPES: readonly Scope[] = ['one', 'all']
const SWITCHES: readonly SwitchOff[] = ['menu', 'other', 'unsure']

/** Checks the answers from the window. Returns null when any answer is not one of the choices. */
export function parseChoices(value: unknown): SaveChoices | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  const what = WHATS.find((w) => w === v.what)
  const scope = SCOPES.find((s) => s === v.scope)
  const switchOff = SWITCHES.find((s) => s === v.switchOff)
  if (!what || !scope || !switchOff) return null
  if (v.allFail !== undefined && typeof v.allFail !== 'boolean') return null
  let gameId: string | null = null
  if (v.gameId !== null && v.gameId !== undefined) {
    if (typeof v.gameId !== 'string' || v.gameId.length === 0 || v.gameId.length > 300) return null
    gameId = v.gameId
  }
  if (scope === 'one' && gameId === null) return null
  return {
    what,
    scope,
    gameId: scope === 'one' ? gameId : null,
    switchOff,
    allFail: scope === 'all' && v.allFail === true
  }
}

/** The games on the card by title, for the picker. Only reads. */
export async function listGameChoices(drive: Drive): Promise<GameChoice[] | null> {
  if (!checkDrive(drive).ok) return null
  const { games } = await readLibrary(drive)
  return games
    .map((g) => ({ id: g.id, title: g.title, consoleName: g.consoleName }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CheckStopped()
}

/** Looks at the card and says what it can see. Only reads. Stops with CheckStopped when the signal is aborted. */
export async function checkSaves(
  drive: Drive,
  choices: SaveChoices,
  probe: CardProbe = LIVE_PROBE,
  now: number = Date.now(),
  signal?: AbortSignal
): Promise<CheckOutcome> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { status: 'refused', reason: safety.reason }

  const library = await readLibrary(drive)
  throwIfStopped(signal)
  const chosen = choices.gameId === null ? null : (library.games.find((g) => g.id === choices.gameId) ?? null)
  if (choices.scope === 'one' && !chosen) return { status: 'unknown-game' }

  const notes = [...new Set(library.notes)]
  const findings: SaveFinding[] = []
  const roots = gamesPartitions(drive).filter((p): p is Partition & { mountPath: string } => !!p.mountPath)
  if (roots.length === 0) {
    return {
      status: 'checked',
      result: {
        verdict: 'cannot-tell',
        findings: [],
        checked: [],
        cannotShow: cannotShow(choices),
        saves: [],
        notes: [...notes, 'No readable games partition was found, so the card could not be checked.'],
        chosenTitle: chosen?.title ?? null
      }
    }
  }

  // Free space and read-only status, as the computer reports them.
  let smallest: number | null = null
  for (const partition of roots) {
    const label = partition.label ?? 'the games partition'
    const bytes = await probe.freeBytes(partition.mountPath)
    if (bytes === null) notes.push(`Couldn't read the free space on ${label}.`)
    else if (smallest === null || bytes < smallest) smallest = bytes
    const readOnly = await probe.readOnly(partition.mountPath)
    if (readOnly === true) findings.push(readOnlyFinding(label))
    else if (readOnly === null) notes.push(`Couldn't tell whether ${label} is read-only.`)
  }
  if (smallest !== null && smallest < FULL_BYTES) findings.push(fullFinding(smallest))
  else if (smallest !== null && smallest < LOW_BYTES) findings.push(lowFinding(smallest))

  // Every file that could be a save, and the folders that couldn't be read.
  const unreadable: string[] = []
  const found: FoundSave[] = []
  for (const partition of roots) {
    const top = await readdir(partition.mountPath, { withFileTypes: true }).catch(() => null)
    if (!top) {
      unreadable.push(`the games folder on ${partition.label ?? 'the games partition'}`)
      continue
    }
    for (const entry of top) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || !entry.isDirectory()) continue
      await walkFolder(join(partition.mountPath, entry.name), entry.name, 1, found, unreadable, signal)
    }
  }
  if (unreadable.length > 0) findings.push(unreadableFinding(unreadable))

  // Each save is matched to a game in the same console folder, using the game's name.
  const index = buildIndex(library.games)
  const rows: SaveRow[] = []
  for (const save of found) {
    throwIfStopped(signal)
    const game = matchSave(save.lname, index.get(save.folder))
    rows.push({ ...save, gameId: game?.id ?? null, title: game?.title ?? null })
  }

  const wanted = (row: SaveRow) =>
    choices.what === 'in-game' ? row.kind === 'in-game' : choices.what === 'save-state' ? row.kind === 'save-state' : true
  const considered = rows.filter(wanted)
  const forChosen = chosen ? considered.filter((r) => r.gameId === chosen.id) : []
  // With one game picked, save-level checks look only at that game. Card-level checks above look at everything.
  const scoped = choices.scope === 'one' ? forChosen : considered
  const allScope = choices.scope === 'all'

  // Empty saves. Strong for the game picked, or when the person says every game fails. Otherwise a hint.
  const empties = scoped.filter((r) => r.bytes === 0)
  if (empties.length > 0) findings.push(emptySaveFinding(empties, chosen, choices.scope === 'one' || choices.allFail))

  // Game files with nothing in them. Strong only for the game the person picked.
  const zeroGames = library.games.filter((g) => g.bytes === 0)
  if (chosen && chosen.bytes === 0) findings.push(zeroGameFinding(chosen, true))
  else if (allScope && zeroGames.length > 0) findings.push(zeroGameFinding(zeroGames, false))

  // Two saves that could hold the same progress: the same name in two folders, or a .srm beside a .sav.
  // Other pairs (a .srm with a .rtc clock file, N64 memory types, PlayStation memory cards) are normal and are not reported.
  const sameProgress = sameProgressPairs(considered)
  const pairsForChosen = sameProgress.filter((p) => chosen && p.gameId === chosen.id)
  for (const pair of pairsForChosen) findings.push(sameProgressFinding(pair))
  const pairsOthers = sameProgress.length - pairsForChosen.length
  if (allScope && pairsOthers > 0) findings.push(sameProgressCount(pairsOthers))

  // Odd sizes and strange dates. Hints only.
  const odd = scoped.filter((r) => r.bytes > 0 && r.kind === 'in-game' && isBattery(r.lname) && !isPowerOfTwo(r.bytes))
  if (odd.length > 0) findings.push(oddSizeFinding(odd, chosen))
  const dated = scoped.filter((r) => datedOf(r.mtimeMs, now) !== null)
  if (dated.length > 0) findings.push(datedFinding(dated, chosen))

  // Saves with no game of the same name. Some are close to a game's name, so that game may have been renamed.
  const close: { save: SaveRow; game: Game }[] = []
  const far: SaveRow[] = []
  if (allScope || chosen) {
    const chosenEntry = chosen ? entryFor(index, chosen) : null
    for (const orphan of considered.filter((r) => r.gameId === null)) {
      throwIfStopped(signal)
      const words = wordsOf(stripExtension(orphan.name))
      let game: Game | null = null
      if (words && allScope) game = findCloseIn(index.get(orphan.folder), words)
      else if (words && chosenEntry && chosenEntry.game.consoleFolder === orphan.folder && isClose(words, chosenEntry)) game = chosen
      if (game) close.push({ save: orphan, game })
      else far.push(orphan)
    }
  }
  const closeForChosen = close.filter((c) => chosen && c.game.id === chosen.id)
  for (const c of closeForChosen) findings.push(renamedForGame(c.save, c.game))
  const closeOthers = close.filter((c) => !(chosen && c.game.id === chosen.id))
  if (allScope && closeOthers.length > 0) findings.push(renamedAll(closeOthers))
  if (allScope && far.length > 0) findings.push(orphanFinding(far))

  // The chosen game with no save of the kind asked about.
  if (chosen && forChosen.length === 0) findings.push(noSaveFinding(chosen, choices.what))

  const strong = findings.filter((f) => f.tone === 'strong').length
  const possible = findings.filter((f) => f.tone === 'possible').length
  const verdict: Verdict =
    findings.length === 0
      ? 'no-problem'
      : strong === 1 && possible === 0
        ? 'likely-cause'
        : strong + possible >= 2
          ? 'several-causes'
          : 'cannot-tell'

  const shownSaves = (chosen ? forChosen : considered.filter((r) => isFlagged(r, now))).slice(0, SAVES_SHOWN)
  const saveCount = found.length
  const folderCount = new Set(found.map((f) => f.folder)).size
  return {
    status: 'checked',
    result: {
      verdict,
      findings,
      checked: [
        `Looked at ${roots.length === 1 ? 'the games partition' : `${roots.length} games partitions`} and ${library.games.length.toLocaleString()} games.`,
        `Found ${saveCount.toLocaleString()} save file${saveCount === 1 ? '' : 's'} in ${folderCount.toLocaleString()} folder${folderCount === 1 ? '' : 's'}.`,
        'Checked free space and whether the card is read-only, as the computer reports them. Nothing was written to test.'
      ],
      cannotShow: cannotShow(choices),
      saves: shownSaves.map(toListItem(now)),
      notes,
      chosenTitle: chosen?.title ?? null
    }
  }
}

// ---- Reading the card ----

interface FoundSave {
  folder: string
  rel: string
  name: string
  lname: string
  kind: 'in-game' | 'save-state'
  bytes: number
  mtimeMs: number
}

interface SaveRow extends FoundSave {
  gameId: string | null
  title: string | null
}

/** Only save-like files are measured. Symbolic links, dot-names and pictures are skipped. Unreadable folders are noted. */
async function walkFolder(
  abs: string,
  rel: string,
  depth: number,
  out: FoundSave[],
  unreadable: string[],
  signal: AbortSignal | undefined
): Promise<void> {
  throwIfStopped(signal)
  let entries
  try {
    entries = await readdir(abs, { withFileTypes: true })
  } catch {
    unreadable.push(rel)
    return
  }
  const folder = rel.split('/')[0]!
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
    const childRel = `${rel}/${entry.name}`
    if (entry.isDirectory()) {
      if (depth < MAX_WALK_DEPTH) await walkFolder(join(abs, entry.name), childRel, depth + 1, out, unreadable, signal)
      continue
    }
    if (!entry.isFile()) continue
    const lname = entry.name.toLowerCase()
    if (lname.endsWith('.png') || !isSaveFileName(entry.name)) continue
    const info = await stat(join(abs, entry.name)).catch(() => null)
    if (!info) {
      unreadable.push(childRel)
      continue
    }
    out.push({
      folder,
      rel: childRel,
      name: entry.name,
      lname,
      kind: lname.includes('.state') ? 'save-state' : 'in-game',
      bytes: info.size,
      mtimeMs: info.mtimeMs
    })
  }
}

/** Mounted read-only? On Linux the computer's mount table says so. Elsewhere a write check is asked, which writes nothing. */
async function readOnlyNow(path: string): Promise<boolean | null> {
  if (process.platform === 'linux') {
    const mounts = await readFile('/proc/mounts', 'utf8').catch(() => null)
    if (mounts !== null) {
      let answer: boolean | null = null
      for (const line of mounts.split('\n')) {
        const [, point, , options] = line.split(' ')
        if (point && options && unescapeMount(point) === path) answer = options.split(',').includes('ro')
      }
      if (answer !== null) return answer
    }
  }
  // Windows only looks at a folder's own flag here, not at the card, so its answer would mean nothing.
  if (process.platform === 'win32') return null
  try {
    await access(path, constants.W_OK)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EROFS' ? true : null
  }
}

function unescapeMount(text: string): string {
  return text.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))
}

// ---- Matching saves to games ----

interface GameEntry {
  game: Game
  wordSet: Set<string>
  words: string[]
}

interface FolderIndex {
  /** Game file name without its extension, lower case, to the games with that name. */
  byStem: Map<string, Game[]>
  /** Each game's words joined, to the games with exactly those words. */
  byKey: Map<string, GameEntry[]>
  /** Each word, to the games that have it. */
  byWord: Map<string, GameEntry[]>
  entries: GameEntry[]
}

/** Builds the lookup tables once per card. Each game's words are worked out here, not per save. */
function buildIndex(games: Game[]): Map<string, FolderIndex> {
  const out = new Map<string, FolderIndex>()
  for (const game of games) {
    let index = out.get(game.consoleFolder)
    if (!index) {
      index = { byStem: new Map(), byKey: new Map(), byWord: new Map(), entries: [] }
      out.set(game.consoleFolder, index)
    }
    const stem = stripExtension(game.fileName).toLowerCase()
    pushTo(index.byStem, stem, game)
    const words = wordsOf(stripExtension(game.fileName))
    if (!words) continue
    const entry: GameEntry = { game, words, wordSet: new Set(words) }
    index.entries.push(entry)
    pushTo(index.byKey, words.join(' '), entry)
    for (const word of entry.wordSet) pushTo(index.byWord, word, entry)
  }
  return out
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

function entryFor(index: Map<string, FolderIndex>, game: Game): GameEntry | null {
  return index.get(game.consoleFolder)?.entries.find((e) => e.game.id === game.id) ?? null
}

/**
 * The game a save belongs to: the save's name cut at each "." or "_", longest first, looked up by name.
 * "Game (USA).srm" and "Game (USA)_1.mcd" both reach "game (usa)". Each step is one lookup, so this is quick.
 */
function matchSave(lname: string, index: FolderIndex | undefined): Game | null {
  if (!index) return null
  for (let i = lname.length - 1; i > 0; i--) {
    const c = lname[i]
    if (c !== '.' && c !== '_') continue
    const hit = index.byStem.get(lname.slice(0, i))
    if (hit) return hit[0]!
  }
  return null
}

function isClose(saveWords: string[], entry: GameEntry): boolean {
  const save = new Set(saveWords)
  if (save.size === entry.wordSet.size && [...save].every((w) => entry.wordSet.has(w))) return true
  let shared = 0
  for (const w of save) if (entry.wordSet.has(w)) shared++
  const union = save.size + entry.wordSet.size - shared
  return shared >= CLOSE_MIN_SHARED && union > 0 && shared / union >= CLOSE_MIN_SHARE
}

/** The closest game in a folder. Only the words that are not too common are used to find candidates. */
function findCloseIn(index: FolderIndex | undefined, saveWords: string[]): Game | null {
  if (!index) return null
  const exact = index.byKey.get(saveWords.join(' '))
  if (exact?.length) return exact[0]!.game
  const candidates = new Map<GameEntry, number>()
  for (const word of new Set(saveWords)) {
    const posting = index.byWord.get(word)
    if (!posting || posting.length > COMMON_WORD_LIMIT) continue
    for (const entry of posting) candidates.set(entry, (candidates.get(entry) ?? 0) + 1)
  }
  for (const [entry] of candidates) if (isClose(saveWords, entry)) return entry.game
  return null
}

/** Pairs of in-game saves for one game that could hold the same progress. */
function sameProgressPairs(rows: SaveRow[]): { gameId: string; title: string | null; files: [SaveRow, SaveRow] }[] {
  const byGame = new Map<string, SaveRow[]>()
  for (const row of rows) {
    if (!row.gameId || row.kind !== 'in-game') continue
    pushTo(byGame, row.gameId, row)
  }
  const out: { gameId: string; title: string | null; files: [SaveRow, SaveRow] }[] = []
  for (const [gameId, list] of byGame) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!
        const b = list[j]!
        if (sameProgress(a, b)) out.push({ gameId, title: a.title, files: [a, b] })
      }
    }
  }
  return out
}

function sameProgress(a: SaveRow, b: SaveRow): boolean {
  if (a.rel === b.rel) return false
  if (a.lname === b.lname) return true
  const srmSav = new Set(['.srm', '.sav'])
  return stemOf(a.lname) === stemOf(b.lname) && srmSav.has(extOf(a.lname)) && srmSav.has(extOf(b.lname)) && extOf(a.lname) !== extOf(b.lname)
}

function stemOf(lname: string): string {
  const dot = lname.lastIndexOf('.')
  return dot > 0 ? lname.slice(0, dot) : lname
}

function extOf(lname: string): string {
  const dot = lname.lastIndexOf('.')
  return dot > 0 ? lname.slice(dot) : ''
}

/** Lower-case words with brackets and punctuation removed, or null when none are left. */
function wordsOf(text: string): string[] | null {
  const words = text
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
  return words.length > 0 ? words : null
}

// ---- Judging what was found ----

function isBattery(lname: string): boolean {
  return BATTERY_EXTENSIONS.some((ext) => lname.endsWith(ext))
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(Math.log2(n))
}

function datedOf(mtimeMs: number, now: number): 'future' | 'early' | null {
  if (mtimeMs > now + FUTURE_SLACK_MS) return 'future'
  if (mtimeMs < EARLIEST_PLAUSIBLE_MS) return 'early'
  return null
}

function isFlagged(row: SaveRow, now: number): boolean {
  return row.bytes === 0 || (row.bytes > 0 && row.kind === 'in-game' && isBattery(row.lname) && !isPowerOfTwo(row.bytes)) || datedOf(row.mtimeMs, now) !== null
}

function listNames(names: string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).join(', ')
  return names.length > NAMES_SHOWN ? `${shown} and ${names.length - NAMES_SHOWN} more` : shown
}

function toListItem(now: number): (row: SaveRow) => SaveListItem {
  return (row) => ({
    title: row.title,
    file: row.rel,
    kind: row.kind,
    bytes: row.bytes,
    modifiedMs: row.mtimeMs,
    empty: row.bytes === 0,
    odd: row.bytes > 0 && row.kind === 'in-game' && isBattery(row.lname) && !isPowerOfTwo(row.bytes),
    dated: datedOf(row.mtimeMs, now)
  })
}

function fullFinding(bytes: number): SaveFinding {
  return {
    id: 'full',
    tone: 'strong',
    title: 'The card is full',
    detail: "A save can't be written when there is no room, so new progress can be lost.",
    next: "Move or set aside games you don't play in the Games tab. Make a backup in the Backup tab first. Every move can be undone from the History tab.",
    bytes
  }
}

function lowFinding(bytes: number): SaveFinding {
  return {
    id: 'low-space',
    tone: 'hint',
    title: 'The card is nearly full',
    detail: 'That is enough for most saves, but a large save state needs room too.',
    next: 'Keep an eye on free space. Look at the Games tab to see what takes up room.',
    bytes
  }
}

function readOnlyFinding(label: string): SaveFinding {
  return {
    id: 'read-only',
    tone: 'strong',
    title: 'The games card is read-only',
    detail: `Your computer reports ${label} as read-only, so nothing can be saved to it. This check did not write anything to test it.`,
    next: 'Take the card out, check that it has no lock switch set, and put it back in. Run the check again. If it stays read-only, the card may be damaged, so make a backup in the Backup tab before anything else.'
  }
}

function unreadableFinding(folders: string[]): SaveFinding {
  const names = [...new Set(folders)]
  return {
    id: 'unreadable',
    tone: 'strong',
    title: "Some folders couldn't be read",
    detail: `These could not be read: ${listNames(names)}. Saves inside them can't be checked, and the card may be damaged there.`,
    next: 'Make a backup in the Backup tab first. It keeps what it can read and marks anything missing. Repairing the card is not part of this app yet.'
  }
}

function emptySaveFinding(empties: SaveRow[], chosen: Game | null, strong: boolean): SaveFinding {
  const names = empties.map((r) => r.title ?? r.name)
  const forChosen = chosen && empties.some((r) => r.gameId === chosen.id)
  return {
    id: 'empty-save',
    tone: strong ? 'strong' : 'hint',
    title: empties.length === 1 ? `The save for ${names[0]} is empty` : `${empties.length} save files are empty`,
    detail: forChosen
      ? `The save file for ${chosen!.title} holds no data, so there is no saved progress in it to load.`
      : `These save files hold no data: ${listNames(names)}.`,
    next: "Don't delete the empty file. Look for an older copy of the save in the Backup tab first."
  }
}

function zeroGameFinding(games: Game | Game[], chosen: boolean): SaveFinding {
  const list = Array.isArray(games) ? games : [games]
  return {
    id: 'zero-game',
    tone: chosen ? 'strong' : 'hint',
    title: chosen ? `The game file for ${list[0]!.title} is empty` : `${list.length} game files are empty`,
    detail: chosen
      ? 'The game file is 0 bytes, so the game probably won\'t start, and then no progress can be saved.'
      : `These game files are 0 bytes, so they can't start: ${listNames(list.map((g) => g.title))}.`,
    next: 'Check the game in the Games tab. Copy it again from your own copy, and keep the old file until the new one works.'
  }
}

function sameProgressFinding(pair: { title: string | null; files: [SaveRow, SaveRow] }): SaveFinding {
  const [a, b] = pair.files
  const same = a.lname === b.lname
  const where = same ? `The same file name is in two folders: ${a.rel} and ${b.rel}.` : `A .srm and a .sav sit side by side: ${a.rel} and ${b.rel}.`
  return {
    id: 'same-progress',
    tone: 'possible',
    title: `${pair.title ?? 'A game'} has two save files that may hold the same progress`,
    detail: `${where} The game may read one and write to the other, so the newest progress can look lost. The card can't show which one holds the latest progress.`,
    next: 'Keep both. Compare their dates in the list below, and make a backup in the Backup tab before you move or delete either.'
  }
}

function sameProgressCount(count: number): SaveFinding {
  return {
    id: 'same-progress',
    tone: 'hint',
    title: `${count} ${count === 1 ? 'game has' : 'games have'} two save files that may hold the same progress`,
    detail: 'The game may read one file and write to the other, so the newest progress can look lost.',
    next: 'Pick one of these games in the check to see both of its files and their dates.'
  }
}

function oddSizeFinding(odd: SaveRow[], chosen: Game | null): SaveFinding {
  const names = odd.map((r) => r.title ?? r.name)
  const forChosen = chosen && odd.some((r) => r.gameId === chosen.id)
  return {
    id: 'odd-size',
    tone: 'hint',
    title: forChosen ? `The save for ${chosen!.title} has an unusual size` : 'Some save files have an unusual size',
    detail: `These save memories are not a size such files usually are: ${listNames(names)}. A file cut short can't be read back, but some games use odd sizes, so this is only a clue.`,
    next: 'Compare it with a backup in the Backup tab. If the sizes match, it is probably how the game makes its save.'
  }
}

function datedFinding(rows: SaveRow[], chosen: Game | null): SaveFinding {
  const names = rows.map((r) => r.title ?? r.name)
  const forChosen = chosen && rows.some((r) => r.gameId === chosen.id)
  return {
    id: 'strange-date',
    tone: 'hint',
    title: forChosen ? `The save for ${chosen!.title} has a strange date` : 'Some save files have a strange date',
    detail: `The dates on these files are in the future or before 2020: ${listNames(names)}. Handhelds have no clock battery, so the clock may simply be wrong. This is a clue, not proof.`,
    next: 'Set the date and time in the system settings on the handheld, then play and save. Check the dates again.'
  }
}

function renamedForGame(save: SaveRow, game: Game): SaveFinding {
  return {
    id: 'renamed',
    tone: 'hint',
    title: `A save may belong to ${game.title}`,
    detail: `${save.name} has no game with exactly that name, but ${game.fileName} is close. The game may have been renamed, so the emulator may not find this save.`,
    next: "Compare the file names in the Games tab. Don't rename anything until you have a backup from the Backup tab."
  }
}

function renamedAll(close: { save: SaveRow; game: Game }[]): SaveFinding {
  const pairs = close.map((c) => `${c.save.name} is close to ${c.game.fileName}`)
  return {
    id: 'renamed',
    tone: 'hint',
    title: `${close.length} ${close.length === 1 ? 'save may belong' : 'saves may belong'} to a renamed game`,
    detail: `These save names have no game with exactly that name, but a game with a close name exists: ${listNames(pairs)}.`,
    next: "Compare the file names in the Games tab. Don't rename anything until you have a backup from the Backup tab."
  }
}

function orphanFinding(rows: SaveRow[]): SaveFinding {
  const names = rows.map((r) => r.name)
  return {
    id: 'orphan-saves',
    tone: 'hint',
    title: `${rows.length.toLocaleString()} save files have no matching game`,
    detail: `No game on this card has a name these saves start with: ${listNames(names)}. The game may be on the other card, or may have been removed.`,
    next: 'Check whether the game is on another card or was moved. The check cannot see games outside the games partition.'
  }
}

function noSaveFinding(game: Game, what: WhatSaved): SaveFinding {
  const kind = what === 'in-game' ? 'in-game save file' : what === 'save-state' ? 'save state' : 'save file or save state'
  return {
    id: 'no-save',
    tone: 'hint',
    title: `No ${kind} found for ${game.title}`,
    detail: 'Nothing on the games card matches this game. Some systems keep saves in another folder, which this check does not read, so the save may be somewhere else.',
    next: 'Check where the emulator keeps saves for this system. Make a backup in the Backup tab before changing anything.'
  }
}

function cannotShow(choices: SaveChoices): string[] {
  const switchLine =
    choices.switchOff === 'menu'
      ? "How the handheld was switched off. You said you use the menu, which is the safe way, but this check can't see past switch-offs."
      : "How the handheld was switched off. Pulling the power or letting the battery run out while a game is running can lose the newest save. This check can't see that."
  return [
    switchLine,
    'How the game saves. Some games save only at set points, or keep progress in their own memory rather than a file.',
    'Emulator settings, such as where saves go or whether saving is turned on.',
    'The clock. Handhelds have no clock battery, so dates on files can be wrong. Dates are only a clue.'
  ]
}
