import { app, ipcMain, shell } from 'electron'
import { crc32 } from 'node:zlib'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SavesDeps } from './saves'
import { applyStreamedFiles } from '../core/changes'
import { consoleInfo } from '../core/consoles'
import { checkIndieFile, indieTestersOpen, INDIE_MAX_BYTES, type IndieConsole } from '../core/indie-games'
import {
  canInstall,
  gameShown,
  gameStateText,
  installPath,
  installPreviewText,
  splitGames,
  testerFields,
  testerFormUrl,
  testerPreviewText,
  INDIE_FOLDERS,
  type LibraryGame,
  type TesterChoice
} from '../core/indie-library'
import { BLOCKED_ACTION_TEXT } from '../core/write-gate'
import { LIBRARY_REPO, libraryBase, parseRemoved, problemSentence, readLibFile, sha256Hex, LIBRARY_LIMITS, type LibProblem } from '../core/shared-library'
import { libraryFetch } from './library'
import type { ChangeFailure, ApplyOutcome } from '../core/types'

/*
 * Indie games (#302): the list from the library index, the install of one game, the tester switch, and the tester
 * form. The window sends ids, a card id and a choice only; it never sends a path. Every install goes through the
 * change engine (History, Undo). The only outbound requests are reads of the library's files, when the page is open.
 */

const ID = /^[0-9a-f]{16}$/
const SETTING_FILE = 'indie-tester.json'

/** Games read from the last list the person opened. An install or a tell is only ever one of these, by id. */
let lastGames = new Map<string, LibraryGame>()

export interface GameRow {
  id: string
  title: string
  consoleName: string
  maker: string
  licence: string
  players: number
  size: number
  added: string
  state: LibraryGame['state']
  stateText: string
  source: string
  installable: boolean
}

export type GamesLoad = { ok: true; rows: GameRow[]; refused: number; testerOn: boolean } | { ok: false; text: string }

const settingPath = (): string => join(app.getPath('userData'), SETTING_FILE)

/** The tester switch. Unreadable or damaged is "off", and the reply says so. */
export async function readTesterSetting(): Promise<{ on: boolean; unreadable: boolean }> {
  let text: string
  try {
    text = await readFile(settingPath(), 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { on: false, unreadable: false } : { on: false, unreadable: true }
  }
  try {
    const data = JSON.parse(text) as unknown
    if (data && typeof data === 'object' && (data as Record<string, unknown>)['format'] === 1 && typeof (data as Record<string, unknown>)['on'] === 'boolean') {
      return { on: (data as { on: boolean }).on, unreadable: false }
    }
  } catch {
    // fall through: unreadable
  }
  return { on: false, unreadable: true }
}

async function writeTesterSetting(on: boolean): Promise<void> {
  const temp = `${settingPath()}.tmp`
  await writeFile(temp, JSON.stringify({ format: 1, on }, null, 2) + '\n', 'utf8')
  await rename(temp, settingPath())
}

/** Reads the index and removed list, checks every game, and keeps the ones removed out. Any failure is a problem. */
async function loadGames(): Promise<{ ok: true; games: LibraryGame[]; refused: number } | { ok: false; problem: LibProblem | 'bad' }> {
  const base = libraryBase(LIBRARY_REPO)
  if (base === '') return { ok: false, problem: 'not-open' }
  const fetchFn = libraryFetch()
  const indexFile = await readLibFile(fetchFn, base, 'index.json', LIBRARY_LIMITS.indexBytes)
  if (!indexFile.ok) return indexFile
  let data: unknown
  try {
    data = JSON.parse(new TextDecoder().decode(indexFile.bytes))
  } catch {
    return { ok: false, problem: 'bad' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, problem: 'bad' }
  const record = data as Record<string, unknown>
  if (record['format'] !== 1 || !Array.isArray(record['items'])) return { ok: false, problem: record['format'] === 1 ? 'bad' : 'newer' }
  const removedFile = await readLibFile(fetchFn, base, 'removed.json', LIBRARY_LIMITS.indexBytes)
  if (!removedFile.ok) return removedFile
  const removed = parseRemoved(new TextDecoder().decode(removedFile.bytes))
  if (!removed.ok) return { ok: false, problem: 'bad' }
  const { games, refused } = splitGames(record['items'] as unknown[])
  return { ok: true, games: games.filter((g) => !removed.value.ids.has(g.id)), refused }
}

function rowOf(game: LibraryGame): GameRow {
  return {
    id: game.id,
    title: game.title,
    consoleName: consoleInfo(game.console)?.name ?? game.console,
    maker: game.maker,
    licence: game.licence,
    players: game.players,
    size: game.size,
    added: game.added,
    state: game.state,
    stateText: gameStateText(game),
    source: game.source,
    installable: false
  }
}

function platformName(): string {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  return 'Linux'
}

/** The sentence for a change that didn't go through. Nothing a person wrote is copied in. */
function failureSentence(reason: ChangeFailure): string {
  switch (reason) {
    case 'card-file-list':
      return BLOCKED_ACTION_TEXT
    case 'no-room':
      return 'The card has no room for this game. Nothing was written.'
    case 'read-only':
      return 'The card is locked, so nothing was written.'
    case 'changed-since-preview':
    case 'other-card':
    case 'card-removed':
      return 'The card changed or was taken out. Nothing was written.'
    default:
      return 'Nothing was written: something on the card stopped the install.'
  }
}

function outcomeSentence(outcome: ApplyOutcome): string {
  if (outcome.status === 'done') return 'Installed. History can undo it.'
  if (outcome.status === 'interrupted') return 'Part of the install was written and could not be put back yet. Open History to finish undoing it.'
  return failureSentence(outcome.reason)
}

function gameOf(id: unknown): LibraryGame | null {
  if (typeof id !== 'string' || !ID.test(id)) return null
  return lastGames.get(id) ?? null
}

export function registerIndieHandlers(deps: SavesDeps): void {
  /** The list of indie games. Waiting games are left out unless the tester switch is on. */
  ipcMain.handle('indie:games', async (): Promise<GamesLoad> => {
    const setting = await readTesterSetting()
    const loaded = await loadGames()
    if (!loaded.ok) return { ok: false, text: problemSentence(loaded.problem) }
    lastGames = new Map(loaded.games.map((g) => [g.id, g]))
    const rows = loaded.games
      .filter((g) => gameShown(g, setting.on))
      .map((g) => ({ ...rowOf(g), installable: canInstall(g, setting.on) }))
    return { ok: true, rows, refused: loaded.refused, testerOn: setting.on }
  })

  ipcMain.handle('indie:setting-get', () => readTesterSetting())

  /** Turns the tester switch on or off. Refused while the library is not open. */
  ipcMain.handle('indie:setting-set', async (_event, on: unknown): Promise<{ ok: boolean; reason?: string }> => {
    if (!indieTestersOpen(LIBRARY_REPO)) return { ok: false, reason: 'The library is not open yet.' }
    if (typeof on !== 'boolean') return { ok: false, reason: 'That is not a choice.' }
    await writeTesterSetting(on)
    return { ok: true }
  })

  /** The preview of an install: what it is and where. Reads only; nothing is downloaded or written. */
  ipcMain.handle('indie:install-check', async (_event, id: unknown, cardId: unknown): Promise<{ ok: true; text: string } | { ok: false; reason: string }> => {
    const game = gameOf(id)
    if (!game) return { ok: false, reason: 'Refresh the list first, then choose the game again.' }
    const setting = await readTesterSetting()
    if (!canInstall(game, setting.on)) return { ok: false, reason: gameStateText(game) }
    const folder = consoleInfo(game.console)
    if (!folder || typeof cardId !== 'string') return { ok: false, reason: 'Choose a card first.' }
    return { ok: true, text: installPreviewText(game, folder, installPath(game, folder)) }
  })

  /**
   * Downloads one listed game, checks its size, SHA-256 and header, and writes it into its console folder as one
   * change. Refused when a file with that name exists (the change engine never writes over a file).
   */
  ipcMain.handle('indie:install', async (_event, id: unknown, cardId: unknown): Promise<{ ok: boolean; text: string }> => {
    const game = gameOf(id)
    if (!game) return { ok: false, text: 'Refresh the list first, then choose the game again.' }
    const setting = await readTesterSetting()
    if (!canInstall(game, setting.on)) return { ok: false, text: gameStateText(game) }
    const folder = consoleInfo(game.console)
    if (!folder || typeof cardId !== 'string') return { ok: false, text: 'Choose a card first.' }
    const drive = await deps.findDrive(cardId)
    if (!drive) return { ok: false, text: 'The card is not there any more. Nothing was written.' }
    if (await deps.writeBlocked(drive)) return { ok: false, text: BLOCKED_ACTION_TEXT }

    const got = await readLibFile(libraryFetch(), libraryBase(LIBRARY_REPO), game.file, game.size)
    if (!got.ok) return { ok: false, text: problemSentence(got.problem) }
    if (got.bytes.byteLength !== game.size) return { ok: false, text: problemSentence('wrong-size') }
    if (sha256Hex(got.bytes) !== game.sha256) return { ok: false, text: problemSentence('wrong-hash') }
    const consoleKey = INDIE_FOLDERS[game.console] as IndieConsole
    if (!consoleKey || game.size > INDIE_MAX_BYTES[consoleKey]) return { ok: false, text: problemSentence('too-big') }
    const header = checkIndieFile({ console: consoleKey, bytes: game.size, head: got.bytes.subarray(0, 0x200), whole: got.bytes })
    if (header) return { ok: false, text: 'The file is not a game for this console, so nothing was written.' }

    const path = installPath(game, folder)
    const bytes = Buffer.from(got.bytes)
    const outcome = await applyStreamedFiles(
      drive,
      [{ path, bytes: bytes.byteLength, crc32: crc32(bytes), open: async () => (async function* () { yield bytes })() }],
      `Install ${game.title} from the indie library`
    )
    return { ok: outcome.status === 'done', text: outcomeSentence(outcome) }
  })

  /** The words the person reads before the tester form opens. Built from the same fields the link carries. */
  ipcMain.handle('indie:tell-text', async (_event, id: unknown, choice: unknown): Promise<{ ok: true; text: string } | { ok: false; reason: string }> => {
    const game = gameOf(id)
    if (!game || (choice !== 'works' && choice !== 'problem')) return { ok: false, reason: 'Refresh the list first.' }
    if (!(await readTesterSetting()).on) return { ok: false, reason: 'Turn on Indie tester in Settings first.' }
    return { ok: true, text: testerPreviewText(testerFields(game, choice as TesterChoice, app.getVersion(), platformName())) }
  })

  /** Opens the library's tester form in the browser. The app sends nothing; the person presses Submit there. */
  ipcMain.handle('indie:tell', async (_event, id: unknown, choice: unknown): Promise<{ ok: boolean }> => {
    const game = gameOf(id)
    if (!game || (choice !== 'works' && choice !== 'problem') || !indieTestersOpen(LIBRARY_REPO)) return { ok: false }
    if (!(await readTesterSetting()).on) return { ok: false }
    await shell.openExternal(testerFormUrl(LIBRARY_REPO, game, choice, app.getVersion(), platformName()))
    return { ok: true }
  })

  /** Opens a game's source page, as listed. Only a source the list holds, by id. */
  ipcMain.handle('indie:source', async (_event, id: unknown): Promise<{ ok: boolean }> => {
    const game = gameOf(id)
    if (!game) return { ok: false }
    await shell.openExternal(game.source)
    return { ok: true }
  })
}
