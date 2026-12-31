/**
 * The list of games people reported as working in two-player play (data/play-together.json). Each entry needs a source
 * link (https only) and says which devices, system and adapters were used. Anything that does not match is left out
 * and counted, never shown as tested. An empty list is the honest start.
 */

export interface ReportedGame {
  title: string
  /** The system folder, such as "gba". */
  system: string
  players: number
  /** One plain sentence: how it played, and any lag. */
  notes: string
  /** Devices and adapters used, in plain words. Required: a report without them is left out. */
  devices: string
  sources: { title: string; url: string }[]
}

export interface GamesParse {
  games: ReportedGame[]
  /** Entries left out because a required part was missing or not https. */
  leftOut: number
}

const MAX_TEXT = 300
const SYSTEM = /^[a-z0-9][a-z0-9_-]{0,39}$/

function text(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > max) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  return trimmed
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/** Reads the parsed JSON. Anything that is not the right shape is "no list", never a guess. */
export function parseReportedGames(data: unknown): GamesParse {
  const out: GamesParse = { games: [], leftOut: 0 }
  if (typeof data !== 'object' || data === null || !Array.isArray((data as { games?: unknown }).games)) return out
  for (const raw of (data as { games: unknown[] }).games) {
    const game = reportedGame(raw)
    if (game) out.games.push(game)
    else out.leftOut += 1
  }
  return out
}

function reportedGame(raw: unknown): ReportedGame | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const title = text(r.title, 120)
  const system = typeof r.system === 'string' && SYSTEM.test(r.system) ? r.system : null
  const players = typeof r.players === 'number' && Number.isInteger(r.players) && r.players === 2 ? r.players : null
  const notes = text(r.notes)
  const devices = text(r.devices)
  if (!title || !system || players === null || !notes || !devices) return null
  if (!Array.isArray(r.sources) || r.sources.length === 0) return null
  const sources: { title: string; url: string }[] = []
  for (const s of r.sources) {
    if (typeof s !== 'object' || s === null) return null
    const src = s as Record<string, unknown>
    const url = httpsUrl(src.url)
    const sourceTitle = text(src.title, 120)
    if (!url || !sourceTitle) return null
    sources.push({ title: sourceTitle, url })
  }
  return { title, system, players, notes, devices, sources }
}
