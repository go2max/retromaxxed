import rawScreens from '../../data/screens.json'

/** One known screen, read from data/screens.json. */
export interface ScreenEntry {
  /** Such as "Panel 4". Null when the screen has no common panel number. */
  panel: string | null
  /** Handhelds known to use this screen. */
  models: string[]
  /** True when clones are among them. */
  clone: boolean
}

/** Keyed by the SHA-256 (lower-case hex) of a screen's start-up sequence. */
export type ScreenTable = Map<string, ScreenEntry>

interface RawScreen {
  panel?: unknown
  models?: unknown
  clone?: unknown
}

/** Reads a screens table. Entries that don't have the right shape are skipped. "$" keys are notes. */
export function readScreens(raw: unknown): ScreenTable {
  const table: ScreenTable = new Map()
  const screens = (raw as { screens?: Record<string, unknown> } | null)?.screens ?? {}
  for (const [key, value] of Object.entries(screens)) {
    if (key.startsWith('$') || typeof value !== 'object' || value === null) continue
    const entry = value as RawScreen
    if (!Array.isArray(entry.models)) continue
    table.set(key.toLowerCase(), {
      panel: typeof entry.panel === 'string' ? entry.panel : null,
      models: entry.models.filter((m): m is string => typeof m === 'string'),
      clone: entry.clone === true
    })
  }
  return table
}

/** The known screens shipped with the app. */
export const SCREENS: ScreenTable = readScreens(rawScreens)
