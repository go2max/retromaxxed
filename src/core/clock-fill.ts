/**
 * The clock and time zone the app may fill in for a card: this computer's zone, only when the app's own zone list
 * knows it and it is not an alias. The clock is filled only when this computer's clock is plausible. Pure rules.
 * Rules for both ways are in docs/maintainers/filling-in.md.
 */
import { CLOCK_FLOOR_MS, zoneCanBeMatched } from './clock-match'

export interface ClockFill {
  value: string
  reason: string
}

export const ZONE_REASON = "From this computer: this computer's time zone. Change it if the handheld is in another zone."

/** The zone to fill in, or null when this computer's zone is unknown, an alias, UTC or not in the app's list. */
export function zoneFill(computer: string | null, known: readonly string[]): ClockFill | null {
  if (!zoneCanBeMatched(computer, known) || computer === null) return null
  return { value: computer, reason: ZONE_REASON }
}

/** True when this computer's clock is plausible enough to fill in "set the clock to this computer's time". */
export function clockFillAllowed(now: number): boolean {
  return Number.isFinite(now) && now >= CLOCK_FLOOR_MS
}

export const CLOCK_REASON = 'The handheld has no clock of its own that keeps running, so games and saves get wrong dates.'
