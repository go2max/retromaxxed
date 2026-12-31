/*
 * Indie games in the library index (#302). Pure rules: no Electron, no files, no network. The main process reads the
 * index and writes the card; the page only shows what these functions return.
 *
 * An entry with "kind": "game" is an indie game. Entries without a kind are saves (see shared-library.ts). Any other
 * kind is left out and counted. Each game is checked field by field; a damaged one is never shown half-way.
 */
import { plainText, HEX16_RE, HEX64_RE, DAY_RE } from './shared-library'
import { INDIE_MAX_BYTES, OPEN_LICENCES, type IndieConsole } from './indie-games'
import { consoleInfo, type ConsoleInfo } from './consoles'

/** The library's console folders that take indie games, and the name the rules use for each. */
export const INDIE_FOLDERS: Readonly<Record<string, IndieConsole>> = {
  gb: 'Game Boy',
  gbc: 'Game Boy Color',
  gba: 'Game Boy Advance',
  nes: 'NES',
  megadrive: 'Mega Drive'
}

export const GAME_STATES = ['waiting', 'tested', 'source-gone'] as const
export type GameState = (typeof GAME_STATES)[number]

export interface LibraryGame {
  id: string
  title: string
  /** The console folder on the card, such as "gba". */
  console: string
  /** The file in the library, such as "files/<sha256>.gba". */
  file: string
  /** The file ending with the dot, such as ".gba". */
  ext: string
  size: number
  sha256: string
  maker: string
  licence: string
  source: string
  players: number
  state: GameState
  works: number
  problem: number
  added: string
}

const MAX_TITLE = 200
const MAX_MAKER = 120
const SOURCE_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/
const EXT_RE = /^\.[a-z0-9]{1,8}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000 ? v : null)

/**
 * One game entry, checked. Anything odd (a wrong licence, an unknown console, a file that is not named by its hash,
 * an extension the console does not use) refuses the whole entry. Nothing is fixed up.
 */
export function checkGame(raw: unknown, consoles: (folder: string) => ConsoleInfo | undefined = consoleInfo): LibraryGame | null {
  if (!isRecord(raw) || raw['kind'] !== 'game') return null
  const { id, title, console: folder, file, size, sha256, maker, licence, source, players, state, marks, added } = raw
  if (typeof sha256 !== 'string' || !HEX64_RE.test(sha256)) return null
  if (typeof id !== 'string' || !HEX16_RE.test(id) || id !== sha256.slice(0, 16)) return null
  if (typeof folder !== 'string' || !Object.prototype.hasOwnProperty.call(INDIE_FOLDERS, folder)) return null
  const info = consoles(folder)
  if (!info) return null
  if (typeof file !== 'string' || !file.startsWith(`files/${sha256}`)) return null
  const ext = file.slice(`files/${sha256}`.length)
  if (!EXT_RE.test(ext) || !info.extensions.includes(ext)) return null
  const bytes = count(size)
  if (bytes === null || bytes < 1 || bytes > INDIE_MAX_BYTES[INDIE_FOLDERS[folder]!]) return null
  if (typeof title !== 'string' || Array.from(title).length > MAX_TITLE) return null
  const titleText = plainText(title, MAX_TITLE)
  if (titleText === '') return null
  const makerText = plainText(maker, MAX_MAKER)
  if (makerText === '' || typeof maker !== 'string') return null
  if (typeof licence !== 'string' || !OPEN_LICENCES.includes(licence)) return null
  if (typeof source !== 'string' || !SOURCE_RE.test(source)) return null
  if (typeof players !== 'number' || !Number.isInteger(players) || players < 1 || players > 16) return null
  if (typeof state !== 'string' || !(GAME_STATES as readonly string[]).includes(state)) return null
  if (!isRecord(marks)) return null
  const works = count(marks['works'])
  const problem = count(marks['problem'])
  if (works === null || problem === null) return null
  if (typeof added !== 'string' || !DAY_RE.test(added)) return null
  return {
    id,
    title: titleText,
    console: folder,
    file,
    ext,
    size: bytes,
    sha256,
    maker: makerText,
    licence,
    source,
    players,
    state: state as GameState,
    works,
    problem,
    added
  }
}

/** Whether a game is shown. "Waiting for testers" games are only shown with the tester setting on. */
export function gameShown(game: LibraryGame, testerOn: boolean): boolean {
  return game.state !== 'waiting' || testerOn
}

/** Whether the person may install this game now. A game whose source is gone is never installed again. */
export function canInstall(game: LibraryGame, testerOn: boolean): boolean {
  return game.state === 'tested' || (game.state === 'waiting' && testerOn)
}

/** One plain sentence for a game's state. */
export function gameStateText(game: LibraryGame): string {
  switch (game.state) {
    case 'waiting':
      return 'Waiting for testers. Not released yet.'
    case 'tested':
      return `Tested: ${game.works} ${game.works === 1 ? 'tester says' : 'testers say'} it works.`
    case 'source-gone':
      return 'Its source is gone, so it cannot be installed again. A copy already on your card stays.'
  }
}

/**
 * The file name a game gets on the card: the title with only plain characters, then the file ending. Never a path.
 * Letters, digits, spaces and . _ ( ) - are kept, the rest becomes a space, and runs of dots are removed.
 */
export function installFileName(title: string, ext: string): string {
  const cleaned = title
    .replace(/[^A-Za-z0-9 ._()-]/g, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim()
  return `${cleaned === '' ? 'Game' : cleaned}${ext}`
}

/** The card folder and file path for a game, inside the games partition. Always "/" between parts. */
export function installPath(game: LibraryGame, folder: ConsoleInfo): string {
  return `${folder.folder}/${installFileName(game.title, game.ext)}`
}

/** The text on the preview, before anything is written. */
export function installPreviewText(game: LibraryGame, folder: ConsoleInfo, path: string): string {
  return `Install "${game.title}" into the ${folder.name} folder as ${path.slice(folder.folder.length + 1)}. ` +
    `${kibi(game.size)}. History can undo it, and Undo removes the file only while it is unchanged.`
}

function kibi(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/* ---------- Tell how it went ---------- */

export type TesterChoice = 'works' | 'problem'

export const TESTER_TEMPLATE = 'tester-report.yml'
export const TESTER_NOT_KNOWN = 'not known to the app'

/** Fields of the tester form. Each is plain text, short, and filled in before the person sees it. */
export interface TesterFields {
  game_id: string
  result: string
  handheld: string
  system: string
}

/** The fields shown to the person before they open the form. Only these leave the app, and only by their press. */
export function testerFields(game: LibraryGame, choice: TesterChoice, appVersion: string, platform: string): TesterFields {
  return {
    game_id: game.id,
    result: choice === 'works' ? 'It works' : 'There is a problem',
    handheld: TESTER_NOT_KNOWN,
    system: plainText(`RetroMaxxed ${appVersion} on ${platform}`, 120)
  }
}

/** The text the person reads before pressing the button. */
export function testerPreviewText(fields: TesterFields): string {
  return [`Game: ${fields.game_id}`, `Result: ${fields.result}`, `Handheld: ${fields.handheld}`, `System: ${fields.system}`].join('\n')
}

/**
 * The address of the tester form in the library repository. Built from the repository name and fixed field names
 * only. Nothing is sent by the app: the browser opens the form and the person presses Submit there.
 */
export function testerFormUrl(repo: string, game: LibraryGame, choice: TesterChoice, appVersion: string, platform: string): string {
  const fields = testerFields(game, choice, appVersion, platform)
  const params = [`template=${TESTER_TEMPLATE}`, `title=${encodeURIComponent(`Tester report: ${game.id}`)}`]
  for (const [key, value] of Object.entries(fields)) params.push(`${key}=${encodeURIComponent(value)}`)
  return `https://github.com/${repo}/issues/new?${params.join('&')}`
}

/* ---------- Reading the games out of an index ---------- */

/** Counts for the page: games shown, and entries left out. */
export function splitGames(entries: readonly unknown[]): { games: LibraryGame[]; refused: number } {
  const games: LibraryGame[] = []
  let refused = 0
  for (const entry of entries) {
    if (!isRecord(entry) || entry['kind'] === undefined || entry['kind'] === 'save') continue
    if (entry['kind'] !== 'game') {
      refused++
      continue
    }
    const game = checkGame(entry)
    if (game) games.push(game)
    else refused++
  }
  return { games, refused }
}
