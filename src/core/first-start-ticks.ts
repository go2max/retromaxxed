/**
 * The First start checklist's ticks and chosen system, kept per card on this computer. One file, keyed by the card key
 * that the kept saves use (cardKeyOf). Each card holds only its system and its tick names. Nothing goes on the card.
 * Electron-free, so it can be tested on its own.
 */
import { isFirstStartChoice } from './first-start'

export const TICKS_FORMAT = 1
const TICK_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,59}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,59}$/ // never a dot segment
const MAX_TICKS = 500

export interface TickState {
  system: string
  ticks: string[]
}

export interface ParsedTicks {
  /** False when the file is there but cannot be read as this app's file. Then `cards` is empty. */
  ok: boolean
  cards: Record<string, TickState>
}

/** A state this app may save: a known checklist and tick names of the right shape. */
export function validTickState(value: unknown): value is TickState {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  if (!isFirstStartChoice(v.system)) return false
  if (!Array.isArray(v.ticks) || v.ticks.length > MAX_TICKS) return false
  return v.ticks.every((t) => typeof t === 'string' && TICK_NAME.test(t))
}

/** Reads the file text. Null (no file) is fine and empty. Anything that is not this app's file is damaged. */
export function parseTicks(text: string | null): ParsedTicks {
  if (text === null) return { ok: true, cards: {} }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, cards: {} }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, cards: {} }
  const record = raw as { format?: unknown; cards?: unknown }
  if (record.format !== TICKS_FORMAT || typeof record.cards !== 'object' || record.cards === null || Array.isArray(record.cards)) {
    return { ok: false, cards: {} }
  }
  const cards: Record<string, TickState> = {}
  for (const [key, state] of Object.entries(record.cards as Record<string, unknown>)) {
    if (validTickState(state)) cards[key] = { system: state.system, ticks: [...state.ticks] }
  }
  return { ok: true, cards }
}

export function serialiseTicks(cards: Record<string, TickState>): string {
  return JSON.stringify({ format: TICKS_FORMAT, cards }, null, 2) + '\n'
}
