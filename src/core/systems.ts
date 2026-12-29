/**
 * The maintained systems this app can move a card to, and which of them suit a card.
 * The data is in data/systems.json. Each project's own status is kept as it is printed: nothing is upgraded.
 */
import rawSystems from '../../data/systems.json'
import type { CardReport } from './types'
import type { BoardGroup, BoardSupport, SupportStatus, SystemInfo } from './move-types'

export interface SystemSource {
  title: string
  url: string
}

/** A system as stored in data/systems.json: the shared shape plus where the facts came from. */
export interface SystemEntry extends SystemInfo {
  /** Stable short name, such as "darkosre". */
  id: string
  sources: SystemSource[]
  /** ISO date (YYYY-MM-DD) the project pages were last checked. */
  checked: string
  /** Shown only when the card's board matches a warning's condition (a V20 clone). Empty for most systems. */
  cloneWarnings: string[]
  /**
   * The image files the app may download, in order. Each address is https and listed here, and nothing else is fetched.
   * Two or more entries are numbered parts (.001, .002 ...). Empty when no direct address is listed: the browser button stays.
   */
  downloads: SystemDownload[]
  /** Handheld names found in file names, with the chip each one is for and where that is stated. Empty when unknown. */
  handhelds: HandheldPattern[]
}

export type HandheldChip = 'rk3326' | 'rk3566'

export interface HandheldPattern {
  /** A handheld's name as it appears in file names, such as RG351MP. Matched whole, without case. */
  match: string
  chip: HandheldChip
  /** https address of the project's own file that states the chip. */
  source: string
}

export interface SystemDownload {
  /** The file name the part is saved under. Plain letters, digits, dots, hyphens, underscores. */
  name: string
  /** https address. */
  url: string
  /** SHA-256 of this file as GitHub gives it for the release. Proves the copy is complete and the same as on GitHub. Optional. */
  sha256?: string | null
}

const GROUPS: readonly BoardGroup[] = ['original', 'clone', 'soy-sauce']
const STATUSES: readonly SupportStatus[] = ['tested', 'beta', 'untested']

/**
 * Reads the systems table. Entries with the wrong shape are skipped, so one bad entry can't break the rest.
 * The "$" keys are notes. Returns a new array every time.
 */
export function readSystems(raw: unknown): SystemEntry[] {
  const list = (raw as { systems?: unknown } | null)?.systems
  if (!Array.isArray(list)) return []
  const systems: SystemEntry[] = []
  for (const item of list) {
    const entry = toEntry(item)
    if (entry) systems.push(entry)
  }
  return systems
}

function toEntry(item: unknown): SystemEntry | null {
  if (typeof item !== 'object' || item === null) return null
  const s = item as Record<string, unknown>
  if (!isText(s.id) || !isText(s.name) || !isText(s.summary) || !isText(s.releases) || !isText(s.guide)) return null
  if (typeof s.minCardBytes !== 'number' || !Number.isFinite(s.minCardBytes) || s.minCardBytes < 0) return null
  if (!isText(s.checked) || !/^\d{4}-\d{2}-\d{2}$/.test(s.checked)) return null
  if (!isStringArray(s.warnings) || !Array.isArray(s.boards) || !Array.isArray(s.sources)) return null

  let publishedHash: SystemInfo['publishedHash'] = null
  if (s.publishedHash !== null) {
    const h = s.publishedHash as Record<string, unknown> | undefined
    if (!h || (h.kind !== 'sha1' && h.kind !== 'sha256' && h.kind !== 'md5') || (h.of !== 'image' && h.of !== 'download')) return null
    publishedHash = { kind: h.kind, of: h.of }
  }

  const boards: BoardSupport[] = []
  for (const b of s.boards) {
    const board = b as Record<string, unknown>
    if (!isText(board.board)) return null
    if (!GROUPS.includes(board.group as BoardGroup) || !STATUSES.includes(board.status as SupportStatus)) return null
    boards.push({ board: board.board, group: board.group as BoardGroup, status: board.status as SupportStatus })
  }

  const sources: SystemSource[] = []
  for (const src of s.sources) {
    const x = src as Record<string, unknown>
    if (!isText(x.title) || !isText(x.url)) return null
    sources.push({ title: x.title, url: x.url })
  }

  return {
    id: s.id,
    name: s.name,
    summary: s.summary,
    releases: s.releases,
    guide: s.guide,
    publishedHash,
    minCardBytes: s.minCardBytes,
    warnings: [...s.warnings],
    cloneWarnings: isStringArray(s.cloneWarnings) ? [...s.cloneWarnings] : [],
    boards,
    sources,
    checked: s.checked,
    downloads: readDownloads(s.downloads),
    handhelds: readHandhelds(s.handhelds)
  }
}

/** Handheld patterns with a sourced chip. Bad entries are dropped one by one. */
function readHandhelds(raw: unknown): HandheldPattern[] {
  if (!Array.isArray(raw)) return []
  const out: HandheldPattern[] = []
  for (const item of raw) {
    const h = item as Record<string, unknown>
    if (!isText(h?.match) || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(h.match)) continue
    if (h.chip !== 'rk3326' && h.chip !== 'rk3566') continue
    if (!isText(h.source) || !isHttpsAddress(h.source)) continue
    out.push({ match: h.match, chip: h.chip, source: h.source })
  }
  return out
}

function isHttpsAddress(text: string): boolean {
  try {
    return new URL(text).protocol === 'https:'
  } catch {
    return false
  }
}

/** Direct file addresses. A malformed list is dropped (the system is kept, with no direct address). */
function readDownloads(raw: unknown): SystemDownload[] {
  if (!Array.isArray(raw)) return []
  const out: SystemDownload[] = []
  for (const item of raw) {
    const d = item as Record<string, unknown>
    if (!isText(d?.name) || !isText(d?.url)) return []
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(d.name)) return []
    let url: URL
    try {
      url = new URL(d.url)
    } catch {
      return []
    }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return []
    out.push({ name: d.name, url: d.url })
  }
  return out
}

function isText(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string')
}

/** The systems shipped with the app. */
export const SYSTEMS: readonly SystemEntry[] = readSystems(rawSystems)

/**
 * Board names are compared without case, hyphens, underscores or repeated spaces.
 * The projects print "R36S Plus-V20" and "R36S-Plus-V20" for the same board, and "Y3506_V04_20250529 2537" with underscores.
 */
export function normaliseBoard(name: string): string {
  return name.toLowerCase().replace(/[-_\s]+/g, ' ').trim()
}

export interface SystemSuggestion {
  system: SystemEntry
  /** One plain sentence on why this system is listed. */
  reason: string
  /** The system's boards that match: the card's board when it is known, otherwise the likely group's boards. */
  boards: BoardSupport[]
  /** False when the card's board isn't known and the group is only a likely one. */
  confirmed: boolean
}

const RANK: Record<SupportStatus, number> = { tested: 0, beta: 1, untested: 2 }

const STATUS_WORDS: Record<SupportStatus, string> = {
  tested: 'tested',
  beta: 'in beta testing',
  untested: 'untested'
}

/**
 * The group a card most likely belongs to, read from its screen and clone hints. Null when the card doesn't say.
 * Soy Sauce screens are checked first because they are also clones.
 */
export function likelyGroup(report: CardReport): BoardGroup | null {
  const { screen } = report
  if (screen.status === 'known' && screen.models.some((m) => /soy\s*sauce/i.test(m))) return 'soy-sauce'
  if (report.cloneHint !== null || screen.mayBeClone) return 'clone'
  if (screen.status === 'known') return 'original'
  return null
}

/**
 * Lists the maintained systems that suit a card, best first. Returns nothing for a card whose chip is another chip.
 * - board known: every system that lists it, tested before beta before untested.
 * - board unknown: systems that list boards in the likely group, marked not confirmed. Never "recommended".
 */
export function suggestSystems(
  report: CardReport,
  board: string | null,
  systems: readonly SystemEntry[] = SYSTEMS
): SystemSuggestion[] {
  if (report.chip.chip === 'other') return []

  const wanted = board === null || board.trim() === '' ? null : normaliseBoard(board)
  const group = wanted === null ? likelyGroup(report) : null
  const found: { suggestion: SystemSuggestion; best: number; order: number }[] = []

  systems.forEach((system, order) => {
    let matches: BoardSupport[]
    if (wanted !== null) {
      matches = system.boards.filter((b) => normaliseBoard(b.board) === wanted)
      if (matches.length === 0) return
    } else {
      matches = system.boards.filter((b) => group === null || b.group === group)
      if (matches.length === 0) return
    }
    matches = [...matches].sort((a, b) => RANK[a.status] - RANK[b.status])
    const best = RANK[matches[0]!.status]

    let reason: string
    if (wanted !== null) {
      const status = matches[0]!.status
      reason =
        status === 'untested'
          ? `${system.name} lists this board, but says it is untested.`
          : `${system.name} lists this board as ${STATUS_WORDS[status]}.`
    } else if (group !== null) {
      reason = `${system.name} lists ${matches.length} ${group} board${matches.length === 1 ? '' : 's'}. This is not confirmed: the card does not show which handheld it is for.`
    } else {
      reason = `${system.name} lists boards. The card does not show which handheld it is for, so this is not confirmed.`
    }

    found.push({
      suggestion: { system, reason, boards: matches, confirmed: wanted !== null },
      best,
      order
    })
  })

  found.sort((a, b) => a.best - b.best || a.order - b.order)
  return found.map((f) => f.suggestion)
}
