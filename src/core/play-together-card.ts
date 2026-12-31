/**
 * Reads two cards for the "Play together" check. Read only: nothing is written, moved or deleted, and no busy flag is held.
 * Paths are built with "/" (never path.join: card paths are compared on Windows too). Names from a card are untrusted:
 * they are checked here before they are used, and never sent to the window as paths.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { cardFor, FOLDER, readFileSafely, readWifiCheck } from './handheld'
import { EMULATORS_FILE, MAX_EMULATORS_BYTES, parseEmulators } from './emulator-file'
import type { CoreReading, GameReading, SideReading, WifiReading } from './play-together'
import type { Drive } from './types'

export const LIST_CAP = 10_000
const FOLDER_GROUP = 200
const SYSTEM_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const FILE_NAME_MAX = 200
const CONTROL = /[\u0000-\u001f\u007f]/

export interface GameChoice {
  system: string
  file: string
}

/** Checks a choice that came from the window. Returns null when it is fine. Never a path, never "..". */
export function choiceRefusal(choice: GameChoice): string | null {
  if (!SYSTEM_NAME.test(choice.system)) return 'That system folder name is not one we can use.'
  const { file } = choice
  if (file === '' || file === '.' || file === '..' || file.length > FILE_NAME_MAX) return 'That game name is not one we can use.'
  if (/[\\/]/.test(file) || CONTROL.test(file) || file.startsWith('.')) return 'That game name is not one we can use.'
  return null
}

export type GameList =
  | { ok: true; games: GameChoice[]; truncated: boolean }
  | { ok: false; message: string }

/** The games on one card, as system folder and file name only. Folders are read in groups; nothing inside a game is opened. */
export async function listGamesOnCard(drive: Drive, signal: AbortSignal): Promise<GameList> {
  const card = await cardFor(drive)
  if (!card.ok) return { ok: false, message: card.reason }
  let folders: string[]
  try {
    folders = (await readdir(card.root, { withFileTypes: true })).filter((e) => e.isDirectory() && SYSTEM_NAME.test(e.name)).map((e) => e.name)
  } catch {
    return { ok: false, message: "Couldn't read the games on this card. Nothing was changed." }
  }
  folders.sort((a, b) => a.localeCompare(b))
  const games: GameChoice[] = []
  for (let i = 0; i < folders.length; i += FOLDER_GROUP) {
    if (signal.aborted) return { ok: false, message: 'Stopped. Nothing was changed.' }
    for (const system of folders.slice(i, i + FOLDER_GROUP)) {
      let entries
      try {
        entries = await readdir(`${card.root}/${system}`, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.') || choiceRefusal({ system, file: entry.name })) continue
        games.push({ system, file: entry.name })
        if (games.length >= LIST_CAP) return { ok: true, games, truncated: true }
      }
    }
  }
  return { ok: true, games, truncated: false }
}

/** The SHA-256 of one file, streamed. Null when it is not a plain file or cannot be read. */
export async function hashGame(drive: Drive, choice: GameChoice, signal: AbortSignal): Promise<GameReading> {
  const card = await cardFor(drive)
  if (!card.ok) return { kind: 'unreadable' }
  const path = `${card.root}/${choice.system}/${choice.file}`
  let info
  try {
    info = await lstat(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'unreadable' }
  }
  if (!info.isFile()) return { kind: 'unreadable' }
  if (signal.aborted) return { kind: 'unreadable' }
  return new Promise<GameReading>((resolve) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path, { highWaterMark: 1024 * 1024 })
    let done = false
    const finish = (result: GameReading) => {
      if (done) return
      done = true
      signal.removeEventListener('abort', stop)
      resolve(result)
    }
    // A Stop destroys the stream without an error, so 'close' must end the wait too.
    const stop = () => stream.destroy()
    signal.addEventListener('abort', stop, { once: true })
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', () => finish({ kind: 'unreadable' }))
    stream.on('end', () => finish(signal.aborted ? { kind: 'unreadable' } : { kind: 'hash', sha256: hash.digest('hex') }))
    stream.on('close', () => finish({ kind: 'unreadable' }))
  })
}

/** Whether the system folder exists on this card. */
async function systemFolderHere(drive: Drive, system: string): Promise<boolean> {
  const card = await cardFor(drive)
  if (!card.ok) return false
  try {
    return (await lstat(`${card.root}/${system}`)).isDirectory()
  } catch {
    return false
  }
}

async function wifiOf(drive: Drive): Promise<WifiReading> {
  const view = await readWifiCheck(drive)
  if (view.kind !== 'answer' || !view.certain) return { kind: 'unknown' }
  return { kind: 'known', state: view.state }
}

/** The emulator list the handheld wrote on this card. Missing when it has not written one; unreadable for anything odd. */
async function emulatorsOf(drive: Drive): Promise<CoreReading> {
  const card = await cardFor(drive)
  if (!card.ok) return { kind: 'unreadable' }
  try {
    const file = await readFileSafely(`${card.root}/${FOLDER}/${EMULATORS_FILE}`, MAX_EMULATORS_BYTES)
    if (file.kind === 'missing') return { kind: 'missing' }
    if (file.kind !== 'file') return { kind: 'unreadable' }
    const read = parseEmulators(file.text)
    return read.kind === 'file' ? { kind: 'file', entries: read.entries } : { kind: 'unreadable' }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** Everything the checks need from one card, for the chosen game. */
export async function readSide(drive: Drive, choice: GameChoice, signal: AbortSignal): Promise<SideReading> {
  const game = await hashGame(drive, choice, signal)
  const folder = (await systemFolderHere(drive, choice.system)) ? { kind: 'known' as const, folder: choice.system } : { kind: 'unknown' as const }
  return { game, core: await emulatorsOf(drive), system: folder, wifi: await wifiOf(drive) }
}
