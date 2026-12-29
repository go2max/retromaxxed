/**
 * The emulator filled in for one game. Pure: the caller passes the console's choices from data/emulators.json, the game's
 * own choice (if its gamelist names one) and the disc check (ps1-disc.ts), so the tests can use made-up data.
 *
 * Order of checks:
 *   1. A disc that fails the disc check is reported first. A different emulator can't fix a broken file, so none is suggested.
 *   2. A choice the game already names is kept, never replaced.
 *   3. The console's first choice in data/emulators.json is filled in, with the reason. That is the usual choice the
 *      list gives, and "Change" picks another.
 *   4. A console with no choices in the list is left as it is.
 */

import type { DiscVerdict } from './ps1-disc'

export interface EmulatorChoice {
  emulator: string
  /** The core, or null for the emulator's own default. */
  core: string | null
}

export interface EmulatorFillInput {
  consoleFolder: string
  /** The console's choices in data/emulators.json, first is the usual one. */
  choices: EmulatorChoice[]
  /** The emulator and core the game's own list already names, or null. */
  gameChoice: EmulatorChoice | null
  /** The disc check, for a disc file (.cue, .bin, .img, .iso, .chd, .pbp, .m3u). Null for anything else. */
  discVerdict: DiscVerdict | null
  /** The check's plain reasons, shown when the disc fails. */
  discReasons: string[]
}

export type EmulatorFill =
  | { kind: 'problem'; text: string }
  | { kind: 'kept'; value: EmulatorChoice; reason: string }
  | { kind: 'filled'; value: EmulatorChoice; reason: string }
  | { kind: 'leave'; reason: string }

function label(choice: EmulatorChoice): string {
  return choice.core ? `${choice.emulator} with the ${choice.core} core` : choice.emulator
}

export function emulatorFill(input: EmulatorFillInput): EmulatorFill {
  if (input.discVerdict === 'wont-start' || input.discVerdict === 'likely-menu') {
    const first = input.discReasons[0] ?? 'The disc file is not complete.'
    return {
      kind: 'problem',
      text: `The disc file fails the disc check: ${first} Fix the file first. Another emulator won't help with a broken disc, so none is suggested.`
    }
  }
  if (input.gameChoice) {
    return {
      kind: 'kept',
      value: input.gameChoice,
      reason: `This game already names ${label(input.gameChoice)}. Kept as it is.`
    }
  }
  const usual = input.choices[0]
  if (!usual) {
    return { kind: 'leave', reason: `${input.consoleFolder} has no emulator list in data/emulators.json. Leave it as it is.` }
  }
  const couldNotCheck = input.discVerdict === 'cannot-tell' ? ' The disc could not be checked, so this is only the usual choice.' : ''
  return {
    kind: 'filled',
    value: usual,
    reason: `The usual choice for ${input.consoleFolder} in data/emulators.json is ${label(usual)}.${couldNotCheck} Change to pick another.`
  }
}
