/**
 * Which handheld a release file is for, from its name only, and only when the project's own sourced list says so.
 * - 'rk3326': a listed RK3326 name is in the file name. Shown first.
 * - 'other-chip': a listed name for another chip. Not offered; counted in one line.
 * - 'unknown': no listed name, or two names that disagree. Under "Others", with "We don't know which handheld this is for".
 * Nothing is guessed from a name that is not in the list.
 */
import type { HandheldChip, HandheldPattern } from './systems'

export type HandheldGroup = 'rk3326' | 'other-chip' | 'unknown'

export interface HandheldReading {
  group: HandheldGroup
  /** The listed name that decided it, or null. */
  match: string | null
  /** The chip of that name, or null when unknown. */
  chip: HandheldChip | null
  source: string | null
}

/** Whole-name match: the listed name must not be part of a longer word or number. */
function namesIn(label: string, pattern: HandheldPattern): boolean {
  const escaped = pattern.match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ _-]?')
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i').test(label)
}

export function readHandheld(label: string, patterns: readonly HandheldPattern[]): HandheldReading {
  const hits = patterns.filter((p) => namesIn(label, p))
  if (hits.length === 0) return { group: 'unknown', match: null, chip: null, source: null }
  const chips = new Set(hits.map((h) => h.chip))
  if (chips.size > 1) return { group: 'unknown', match: null, chip: null, source: null }
  const hit = hits[0]!
  return { group: hit.chip === 'rk3326' ? 'rk3326' : 'other-chip', match: hit.match, chip: hit.chip, source: hit.source }
}
