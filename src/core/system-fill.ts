/**
 * When the app may fill in step 2 (which system) for the person. Electron-free, so the tests can load it.
 *
 * Rules (docs/maintainers/filling-in.md):
 * - Only in "Do it for me". In "Let me decide" nothing is filled in, and the list is shown as today.
 * - Only when the card's board is known AND exactly one maintained system lists that board as tested (confirmed).
 *   Anything else (no board, two tested systems, none tested) is a question, never a guess.
 * - Only into an empty choice. A choice the person made (or one the app made from another board) is never replaced.
 * - A filled-in choice is cleared when the card's board changes, so it can't follow a different card.
 */
import type { SystemSuggestion } from './systems'

/**
 * The board the practice (sample) card reports. It is a real board name, so the step can show a filled-in choice in a
 * practice run. It is used only for the practice card (src/main/move.ts). A real card never reads it.
 */
export const PRACTICE_BOARD = 'R36S-V12 2023-08-18 Panel 4'

export interface SystemFillInput {
  /** True only in "Do it for me". The main process reads the answer and passes this in; core never reads it. */
  autoFill: boolean
  /** The board the old card's files give now, or null when they don't give one. */
  board: string | null
  /** The chosen system now, or null. */
  systemId: string | null
  /** The board the chosen system was filled in from, or null when the person (or nothing) chose it. */
  filledFrom: string | null
  suggestions: SystemSuggestion[]
}

export type SystemFillDecision = {
  /** True when a filled-in choice no longer fits this card and must be removed. */
  clear: boolean
  /** The system to fill in, or null when nothing is to be filled in. */
  fill: { systemId: string; board: string } | null
}

export function decideSystemFill(input: SystemFillInput): SystemFillDecision {
  const board = input.board === null || input.board.trim() === '' ? null : input.board.trim()
  // A filled-in choice from another board (or from no board) goes. A choice the person made is never touched.
  const clear = input.filledFrom !== null && input.filledFrom !== board
  // Once cleared, the choice is empty: the same call may fill in this card's system.
  const systemId = clear ? null : input.systemId
  // Still filled in for this board, or chosen by the person: keep it.
  if (systemId !== null) return { clear, fill: null }

  if (!input.autoFill || board === null) return { clear, fill: null }

  // Only the tested matches count. A system that lists the board as untested is information, not a rival.
  const tested = input.suggestions.filter((s) => s.confirmed && s.boards.some((b) => b.status === 'tested'))
  if (tested.length !== 1) return { clear, fill: null }
  return { clear, fill: { systemId: tested[0]!.system.id, board } }
}
