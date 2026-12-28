/**
 * The question "match your handheld's clock to this computer?" Pure rules, so they can be tested without a window.
 * The window asks; the save that follows is the existing one in handheld.ts (zone and clock together).
 */

/** A computer clock earlier than this is clearly wrong: nothing is asked then. The date this question was added. */
export const CLOCK_FLOOR_MS = Date.UTC(2025, 0, 1)

/** The zones this computer's system knows. Empty when the system can't list them. */
export function knownZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

/** This computer's own zone name, or null when the system doesn't give one. */
export function computerZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

/**
 * True only for a name the app's own zone list knows. UTC, Etc/... and aliases such as "US/Eastern" are not offered:
 * the zone has to be chosen by the person, so only the clock is asked for.
 */
export function zoneCanBeMatched(zone: string | null, known: readonly string[]): boolean {
  if (zone === null || zone === 'UTC' || zone.startsWith('Etc/')) return false
  if (!known.includes(zone)) return false
  // An alias (such as "US/Eastern") resolves to another name: that one is not offered either.
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone === zone
  } catch {
    return false
  }
}

/** "America/New_York" to "New York". For words on the screen only; the zone name itself is never shown raw. */
export function zoneCity(zone: string): string {
  const last = zone.split('/').pop() ?? zone
  return last.replace(/_/g, ' ').slice(0, 40)
}

/** The time in a zone, in the person's own format (12 or 24 hours, as the computer is set). */
export function timeText(now: number, zone?: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: zone }).format(new Date(now))
}

export type ClockAsk =
  | { ask: false }
  | {
      ask: true
      /** False when this computer's zone can't be offered: only the clock is asked for. */
      zoneMatch: boolean
      /** The card's zone as it is now, or null when none is set. */
      cardZone: string | null
      /** True when the handheld app is not on the card yet, so nothing can be set. */
      needsApp: boolean
    }

/**
 * When to ask. Asks when the clock choice is off, or when the card's zone is unset or differs from this computer's.
 * Never asks for a clock that is clearly wrong, or when the card's zone is the one it should be.
 */
export function clockAsk(input: {
  now: number
  computer: string | null
  known: readonly string[]
  setClock: boolean
  cardZone: string | null
  helperOnCard: boolean
}): ClockAsk {
  if (input.now < CLOCK_FLOOR_MS) return { ask: false }
  const matchable = zoneCanBeMatched(input.computer, input.known)
  const zoneWrong = matchable && input.cardZone !== input.computer
  if (!(!input.setClock || zoneWrong)) return { ask: false }
  return { ask: true, zoneMatch: matchable, cardZone: input.cardZone, needsApp: !input.helperOnCard }
}

/** The one calm line. Plain words, no file names. */
export function askSentence(state: Extract<ClockAsk, { ask: true }>, computer: string | null, now: number): string {
  const time = timeText(now)
  if (!state.zoneMatch || computer === null) {
    return `Set your handheld's clock from this computer? It is ${time} here. The time zone has to be chosen on the Handheld page.`
  }
  const city = zoneCity(computer)
  const base = `Match your handheld's clock to this computer? It is ${time} here, ${city} time.`
  // No zone chosen on the card says nothing about the handheld's own zone, so nothing is claimed then.
  if (state.cardZone !== null && state.cardZone !== computer) return `${base} The handheld is set to ${zoneCity(state.cardZone).slice(0, 40)} time now.`
  return base
}

/** Shown after the save, when the clock and zone were set through the question. */
export const MATCH_SAVED_TEXT = 'Saved. The clock and time zone are set when the handheld next starts. The time is close, not exact.'

/** The same, when the handheld app has never been opened on the handheld: until then nothing of it runs at a start. */
export const MATCH_SAVED_OPEN_ONCE_TEXT =
  'Saved. Open the handheld app once from Tools on the handheld. After that, the clock and time zone are set when it starts. The time is close, not exact.'
