/**
 * "Why won't it save?" Reads the card and says what it can see. Never writes, moves or deletes anything.
 * Evidence is graded: "strong" findings are facts about the card that could stop saving; "hint" findings are clues
 * that the check cannot prove. A healthy card is reported as "no problem found", never with an invented cause.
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
  | 'two-saves'
  | 'odd-size'
  | 'strange-date'
  | 'renamed'
  | 'orphan-saves'
  | 'no-save'

export interface SaveFinding {
  id: FindingId
  /** "strong": a fact about the card that could stop saving. "hint": a clue the check cannot prove. */
  tone: 'strong' | 'hint'
  title: string
  detail: string
  /** The next step, in plain words. Names a screen of this app where one helps. */
  next: string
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
  let gameId: string | null = null
  if (v.gameId !== null && v.gameId !== undefined) {
    if (typeof v.gameId !== 'string' || v.gameId.length === 0 || v.gameId.length > 300) return null
    gameId = v.gameId
  }
  if (scope === 'one' && gameId === null) return null
  return { what, scope, gameId: scope === 'one' ? gameId : null, switchOff }
}

/** The games on the card, by title, for the picker. Only reads. */
export async function listGameChoices(drive: Drive): Promise<GameChoice[] | null> {
  if (!checkDrive(drive).ok) return null
  const { games } = await readLibrary(drive)
  return games
    .map((g) => ({ id: g.id, title: g.title, consoleName: g.consoleName }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

/** Looks at the card and says what it can see. Only reads. */
export async function checkSaves(
  drive: Drive,
  choices: SaveChoices,
  probe: CardProbe = LIVE_PROBE,
  now: number = Date.now()
): Promise<CheckOutcome> {
  const safety = checkDrive(drive)
  if (!safety.ok) return { status: 'refused', reason: safety.reason }

  const library = await readLibrary(drive)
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
      await walkFolder(join(partition.mountPath, entry.name), entry.name, 1, found, unreadable)
    }
  }
  if (unreadable.length > 0) findings.push(unreadableFinding(unreadable))

  // Match each save to a game in the same console folder: the save's name starts with the game's name.
  const gamesByFolder = new Map<string, { game: Game; stem: string }[]>()
  for (const game of library.games) {
    const list = gamesByFolder.get(game.consoleFolder) ?? []
    list.push({ game, stem: stripExtension(game.fileName).toLowerCase() })
    gamesByFolder.set(game.consoleFolder, list)
  }
  const rows: SaveRow[] = found.map((save) => {
    const matched = (gamesByFolder.get(save.folder) ?? [])
      .filter((g) => save.lname.startsWith(g.stem + '.') || save.lname.startsWith(g.stem + '_'))
      .sort((a, b) => b.stem.length - a.stem.length)[0]
    return { ...save, gameId: matched?.game.id ?? null, title: matched?.game.title ?? null, stemOfGame: matched?.stem ?? null }
  })

  const wanted = (row: SaveRow) =>
    choices.what === 'in-game' ? row.kind === 'in-game' : choices.what === 'save-state' ? row.kind === 'save-state' : true
  const considered = rows.filter(wanted)
  const forChosen = chosen ? considered.filter((r) => r.gameId === chosen.id) : []
  // With one game picked, save-level checks look only at that game. Card-level checks above look at everything.
  const scoped = choices.scope === 'one' ? forChosen : considered

  // Empty saves: always strong, because a save with nothing in it holds no progress.
  const empties = scoped.filter((r) => r.bytes === 0)
  if (empties.length > 0) findings.push(emptySaveFinding(empties, chosen))

  // Game files with nothing in them. Strong only for the game the person picked.
  const zeroGames = library.games.filter((g) => g.bytes === 0)
  if (chosen && chosen.bytes === 0) findings.push(zeroGameFinding(chosen, true))
  else if (choices.scope === 'all' && zeroGames.length > 0) findings.push(zeroGameFinding(zeroGames, false))

  // Two in-game saves for one game, in different folders or under different names. Numbered save states are
  // normal and are not counted.
  const byGame = new Map<string, SaveRow[]>()
  for (const row of considered) {
    if (!row.gameId || row.kind !== 'in-game') continue
    const list = byGame.get(row.gameId) ?? []
    list.push(row)
    byGame.set(row.gameId, list)
  }
  const twoSaves: { game: string; gameId: string; files: SaveRow[] }[] = []
  for (const [gameId, list] of byGame) {
    if (list.length >= 2) twoSaves.push({ game: list[0]!.title ?? gameId, gameId, files: list })
  }
  const twoForChosen = twoSaves.filter((t) => chosen && t.gameId === chosen.id)
  for (const item of twoForChosen) findings.push(twoSavesFinding(item, true))
  if (choices.scope === 'all' && twoSaves.length > twoForChosen.length) {
    findings.push(twoSavesFinding(twoSaves.length - twoForChosen.length))
  }

  // Odd sizes and strange dates. Hints only.
  const odd = scoped.filter((r) => r.bytes > 0 && r.kind === 'in-game' && isBattery(r.lname) && !isPowerOfTwo(r.bytes))
  if (odd.length > 0) findings.push(oddSizeFinding(odd, chosen))
  const dated = scoped.filter((r) => datedOf(r.mtimeMs, now) !== null)
  if (dated.length > 0) findings.push(datedFinding(dated, chosen))

  // Saves with no game of the same name. Some are close to a game's name, so that game may have been renamed.
  const close: { save: SaveRow; game: Game }[] = []
  const farOrphans: SaveRow[] = []
  if (choices.scope === 'all' || chosen) {
    for (const orphan of considered.filter((r) => r.gameId === null)) {
      const candidates = (gamesByFolder.get(orphan.folder) ?? []).map((g) => g.game)
      const match = candidates.find((g) => namesAreClose(orphan.name, g.fileName))
      if (match) close.push({ save: orphan, game: match })
      else farOrphans.push(orphan)
    }
  }
  const closeForChosen = close.filter((c) => chosen && c.game.id === chosen.id)
  for (const c of closeForChosen) findings.push(renamedForGame(c.save, c.game))
  const closeOthers = close.filter((c) => !(chosen && c.game.id === chosen.id))
  if (choices.scope === 'all' && closeOthers.length > 0) findings.push(renamedAll(closeOthers))
  if (choices.scope === 'all' && farOrphans.length > 0) findings.push(orphanFinding(farOrphans))

  // The chosen game with no save of the kind asked about.
  if (chosen && forChosen.length === 0) findings.push(noSaveFinding(chosen, choices.what))

  const strong = findings.filter((f) => f.tone === 'strong').length
  const verdict: Verdict =
    findings.length === 0 ? 'no-problem' : strong === 1 ? 'likely-cause' : strong >= 2 ? 'several-causes' : 'cannot-tell'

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
  stemOfGame: string | null
}

/** Only save-like files are measured. Symbolic links, dot-names and pictures are skipped. Unreadable folders are noted. */
async function walkFolder(abs: string, rel: string, depth: number, out: FoundSave[], unreadable: string[]): Promise<void> {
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
      if (depth < MAX_WALK_DEPTH) await walkFolder(join(abs, entry.name), childRel, depth + 1, out, unreadable)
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

/** File names are compared with brackets and punctuation removed. Close means the same words, or most words in common. */
function namesAreClose(saveFile: string, gameFile: string): boolean {
  const save = wordsOf(stripExtension(saveFile))
  const game = wordsOf(stripExtension(gameFile))
  if (!save || !game) return false
  if (save.join(' ') === game.join(' ')) return true
  const a = new Set(save)
  const b = new Set(game)
  const shared = [...a].filter((w) => b.has(w)).length
  const union = new Set([...a, ...b]).size
  return union > 0 && shared / union >= 0.6 && shared >= 2
}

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

function megabytes(bytes: number): string {
  return `${Math.max(0, Math.round(bytes / MB)).toLocaleString()} MB`
}

function fullFinding(bytes: number): SaveFinding {
  return {
    id: 'full',
    tone: 'strong',
    title: 'The card is full',
    detail: `Only ${megabytes(bytes)} is free. A save can't be written when there is no room, so new progress can be lost.`,
    next: 'Move or set aside games you don\'t play in the Games tab. Make a backup in the Backup tab first. Every move can be undone from the History tab.'
  }
}

function lowFinding(bytes: number): SaveFinding {
  return {
    id: 'low-space',
    tone: 'hint',
    title: 'The card is nearly full',
    detail: `${megabytes(bytes)} is free. That is enough for most saves, but a large save state needs room too.`,
    next: 'Keep an eye on free space. Look at the Games tab to see what takes up room.'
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

function emptySaveFinding(empties: SaveRow[], chosen: Game | null): SaveFinding {
  const names = empties.map((r) => r.title ?? r.name)
  const forChosen = chosen && empties.some((r) => r.gameId === chosen.id)
  return {
    id: 'empty-save',
    tone: 'strong',
    title: empties.length === 1 ? `The save for ${names[0]} is empty` : `${empties.length} save files are empty`,
    detail: forChosen
      ? `The save file for ${chosen!.title} holds no data, so there is no saved progress in it to load.`
      : `These save files hold no data: ${listNames(names)}.`,
    next: 'Don\'t delete the empty file. Look for an older copy of the save in the Backup tab first.'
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
      : `These game files are 0 bytes, so they can\'t start: ${listNames(list.map((g) => g.title))}.`,
    next: 'Check the game in the Games tab. Copy it again from a good source, and keep the old file until the new one works.'
  }
}

function twoSavesFinding(item: { game: string; files: SaveRow[] }, chosen: boolean): SaveFinding
function twoSavesFinding(count: number): SaveFinding
function twoSavesFinding(item: { game: string; files: SaveRow[] } | number, chosen = false): SaveFinding {
  if (typeof item === 'number') {
    return {
      id: 'two-saves',
      tone: 'hint',
      title: `${item} ${item === 1 ? 'game has' : 'games have'} two save files`,
      detail: 'The game may read one file and write to the other, so the newest progress can look lost.',
      next: 'Pick one of these games in the check to see both of its files and their dates.'
    }
  }
  const where = item.files.map((r) => `${r.rel} (${megabytes(r.bytes)})`).join('; ')
  return {
    id: 'two-saves',
    tone: chosen ? 'strong' : 'hint',
    title: `${item.game} has two save files`,
    detail: `Both are in-game saves: ${where}. The game may read one and write to the other, so the newest progress can look lost. The card can't show which one holds the latest progress.`,
    next: 'Keep both. Compare their dates in the list below, and make a backup in the Backup tab before you move or delete either.'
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
    next: 'Compare the file names in the Games tab. Don\'t rename anything until you have a backup from the Backup tab.'
  }
}

function renamedAll(close: { save: SaveRow; game: Game }[]): SaveFinding {
  const pairs = close.map((c) => `${c.save.name} is close to ${c.game.fileName}`)
  return {
    id: 'renamed',
    tone: 'hint',
    title: `${close.length} ${close.length === 1 ? 'save may belong' : 'saves may belong'} to a renamed game`,
    detail: `These save names have no game with exactly that name, but a game with a close name exists: ${listNames(pairs)}.`,
    next: 'Compare the file names in the Games tab. Don\'t rename anything until you have a backup from the Backup tab.'
  }
}

function orphanFinding(rows: SaveRow[]): SaveFinding {
  const names = rows.map((r) => r.name)
  return {
    id: 'orphan-saves',
    tone: 'hint',
    title: `${rows.length} save files have no matching game`,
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
      ? 'How the handheld was switched off. You said you use the menu, which is the safe way, but this check can\'t see past switch-offs.'
      : 'How the handheld was switched off. Pulling the power or letting the battery run out while a game is running can lose the newest save. This check can\'t see that.'
  return [
    switchLine,
    'How the game saves. Some games save only at set points, or keep progress in their own memory rather than a file.',
    'Emulator settings, such as where saves go or whether saving is turned on.',
    'The clock. Handhelds have no clock battery, so dates on files can be wrong. Dates are only a clue.'
  ]
}
