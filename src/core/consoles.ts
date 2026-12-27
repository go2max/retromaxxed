import rawConsoles from '../../data/consoles.json'

/** One console folder the app knows about, read from data/consoles.json. */
export interface ConsoleInfo {
  /** The folder name on the card, in lower case, such as "gba". */
  folder: string
  /** The name people know it by, such as "Game Boy Advance". */
  name: string
  /** Game file endings, lower case, with the dot, such as ".zip". */
  extensions: string[]
  /** Arcade consoles depend on files that sit beside each other, so they are never matched as duplicates. */
  arcade: boolean
}

interface RawEntry {
  name?: unknown
  extensions?: unknown
  arcade?: unknown
}

function readTable(raw: Record<string, unknown>): Map<string, ConsoleInfo> {
  const table = new Map<string, ConsoleInfo>()
  for (const [key, value] of Object.entries(raw)) {
    // "$comment" and any other "$" key are notes, not consoles.
    if (key.startsWith('$') || typeof value !== 'object' || value === null) continue
    const entry = value as RawEntry
    if (typeof entry.name !== 'string' || !Array.isArray(entry.extensions)) continue
    const folder = key.toLowerCase()
    table.set(folder, {
      folder,
      name: entry.name,
      extensions: entry.extensions
        .filter((e): e is string => typeof e === 'string')
        .map((e) => e.toLowerCase()),
      arcade: entry.arcade === true
    })
  }
  return table
}

const TABLE = readTable(rawConsoles as Record<string, unknown>)

/** Every known console, sorted by folder name. */
export function allConsoles(): ConsoleInfo[] {
  return [...TABLE.values()].sort((a, b) => a.folder.localeCompare(b.folder))
}

/** The entry for a card folder, matched without regard to case. Undefined for folders we don't know. */
export function consoleInfo(folder: string): ConsoleInfo | undefined {
  return TABLE.get(folder.toLowerCase())
}

/** The name people know a folder by. Unknown folders use their own name. */
export function consoleName(folder: string): string {
  return consoleInfo(folder)?.name ?? folder
}
