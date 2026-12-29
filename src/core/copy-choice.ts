/**
 * The copy's choice (everything, only the saves, or the consoles picked) and the room rule. Pure: no Electron, no
 * file reads, so the tests can run it. The window sends a choice; it is checked here against the consoles the card has.
 */
import type { CopyChoice } from '../main/move-state'
import type { SaveOptions } from './bring-over'
import { SPACE_MARGIN } from './space-words'

/** The engine's narrowing for a choice. Undefined for everything. */
export function onlyOf(choice: CopyChoice): SaveOptions['only'] {
  if (choice.mode === 'all') return undefined
  if (choice.mode === 'saves') return { savesOnly: true, consoles: null }
  return { savesOnly: false, consoles: choice.consoles }
}

/** A choice from the window, checked against the console folders the card really has. Anything else is refused (null). */
export function validChoice(raw: unknown, known: string[]): CopyChoice | null {
  if (typeof raw !== 'object' || raw === null) return null
  const mode = (raw as { mode?: unknown }).mode
  if (mode === 'all' || mode === 'saves') return { mode }
  const consoles = (raw as { consoles?: unknown }).consoles
  if (mode !== 'consoles' || !Array.isArray(consoles) || consoles.length === 0) return null
  if (!consoles.every((c) => typeof c === 'string' && known.includes(c))) return null
  return { mode: 'consoles', consoles: [...new Set(consoles as string[])] }
}

/** True when a folder's free space can't hold the copy, with the margin the copy keeps back. */
export function roomShortOf(need: number, free: number): boolean {
  return need + SPACE_MARGIN > free
}
