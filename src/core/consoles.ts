import rawConsoles from '../../data/consoles.json'

/** One console folder the app knows about, read from data/consoles.json. */
export interface ConsoleInfo {
  /**
   * The folder's path on the card, in lower case, with "/" between parts, such as "gba" or "pico-8/carts".
   * Parts are looked up without regard to letter case on the card.
   */
  folder: string
  /** The name people know it by, such as "Game Boy Advance". */
  name: string
  /** Game file endings, lower case, with the dot, such as ".zip". */
  extensions: string[]
  /** Arcade consoles depend on files that sit beside each other, so they are never matched as duplicates, renamed or unpacked. */
  arcade: boolean
  /** Folders of programs or files that are not games, such as ports and DOS. Their archives are never unpacked. */
  noUnpack: boolean
}

interface RawEntry {
  name?: unknown
  extensions?: unknown
  arcade?: unknown
  noUnpack?: unknown
}

/** A folder key may be one name or two names joined by "/". Each name: letters, digits, "-", "_", "." (not ".."). */
const FOLDER_KEY = /^[a-z0-9_.-]+(\/[a-z0-9_.-]+)?$/

/**
 * Reads a table in the shape of data/consoles.json. Entries that don't have the right shape are skipped, not fixed.
 * Exported so a copy of the data can be tested without changing the file.
 */
export function readConsoleTable(raw: Record<string, unknown>): Map<string, ConsoleInfo> {
  const table = new Map<string, ConsoleInfo>()
  for (const [key, value] of Object.entries(raw)) {
    // "$comment" and any other "$" key are notes, not consoles.
    if (key.startsWith('$') || typeof value !== 'object' || value === null) continue
    const folder = key.toLowerCase()
    if (!FOLDER_KEY.test(folder) || folder.split('/').some((part) => part === '..' || part === '.')) continue
    const entry = value as RawEntry
    if (typeof entry.name !== 'string' || !Array.isArray(entry.extensions)) continue
    table.set(folder, {
      folder,
      name: entry.name,
      extensions: entry.extensions
        .filter((e): e is string => typeof e === 'string')
        .map((e) => e.toLowerCase()),
      arcade: entry.arcade === true,
      noUnpack: entry.noUnpack === true
    })
  }
  return table
}

const TABLE = readConsoleTable(rawConsoles as Record<string, unknown>)

/** Card folders that hold files for the system, not games: bios, themes and so on. Listed in the data file. */
export function nonGameFolders(raw: Record<string, unknown>): Set<string> {
  const list = raw['$notGames']
  return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()) : [])
}

const NON_GAME = nonGameFolders(rawConsoles as Record<string, unknown>)

/** True for a top-level card folder that holds system files, not games. Never listed as a console or as Unknown. */
export function isNonGameFolder(name: string): boolean {
  return NON_GAME.has(name.toLowerCase())
}

/** Every known console, sorted by folder name. */
export function allConsoles(): ConsoleInfo[] {
  return [...TABLE.values()].sort((a, b) => a.folder.localeCompare(b.folder))
}

/** The entry for a card folder path, matched without regard to case. Undefined for folders we don't know. */
export function consoleInfo(folder: string): ConsoleInfo | undefined {
  return TABLE.get(folder.toLowerCase())
}

/** The name people know a folder by. Unknown folders use their own name. */
export function consoleName(folder: string): string {
  return consoleInfo(folder)?.name ?? folder
}
