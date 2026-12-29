/**
 * The Wi-Fi name the app may fill in for a card: only the network this computer is on now, read by computer-wifi.ts.
 * The password is never filled in here: the person always types it. Pure rules, so the tests can load them.
 * Rules for both ways are in docs/maintainers/filling-in.md.
 */
import type { ComputerNetwork } from './computer-wifi'

export interface FilledValue {
  value: string
  /** One plain line saying where the value came from. Shown next to the field. */
  reason: string
}

export const COMPUTER_NAME_REASON = 'From this computer: the Wi-Fi this computer is on now. Change it if the handheld needs another.'

/** The name to fill in, or null when the computer did not give one. "Couldn't tell" is never filled in. */
export function networkNameFill(answer: ComputerNetwork | null): FilledValue | null {
  if (answer === null || answer.status !== 'found') return null
  // A name the computer reports must still be one clean line, or nothing is filled in.
  if (answer.name.trim() === '' || /[\u0000-\u001f\u007f]/.test(answer.name)) return null
  return { value: answer.name, reason: COMPUTER_NAME_REASON }
}

/**
 * True when the screen must forget what it typed or filled in: the card is new (or the first card seen). The same card
 * keeps its values. Used by the Wi-Fi screen when the card changes.
 */
export function shouldResetFill(previousCard: string | null, nextCard: string): boolean {
  return previousCard === null || previousCard !== nextCard
}
