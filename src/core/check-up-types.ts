/**
 * Shapes and wording for the card check-up that the window can use. No Node imports here, so the window can load it.
 * The checks themselves are in check-up.ts.
 */

export type Verdict = 'fine' | 'look' | 'unknown' | 'separate' | 'later'

export const VERDICT_WORD: Record<Verdict, string> = {
  fine: 'Fine',
  look: 'Look at this',
  unknown: 'Unknown',
  separate: 'Run separately',
  later: 'Not available yet'
}

export type StepId =
  | 'backup'
  | 'chip'
  | 'board'
  | 'screen'
  | 'system'
  | 'version'
  | 'partitions'
  | 'games'
  | 'saves'
  | 'free-space'
  | 'speed-test'
  | 'erase-test'
  | 'image'

export interface CheckStep {
  id: StepId
  title: string
  verdict: Verdict
  /** One plain sentence saying what was found. */
  sentence: string
  /** One plain sentence saying what to do, naming a screen in this app. Only for "Look at this". */
  action: string | null
  /** Short lines with more detail. Never paths, serial numbers, network names or game names. */
  details: string[]
}

export interface CheckUpResult {
  /** A warning shown at the top, or null. */
  warning: string | null
  steps: CheckStep[]
}

/** The things a person tries by hand on the handheld. Ticks are kept in the window and copied into the report. */
export const HANDHELD_CHECKS = [
  'Up',
  'Down',
  'Left',
  'Right',
  'A',
  'B',
  'X',
  'Y',
  'L1',
  'R1',
  'L2',
  'R2',
  'Select',
  'Start',
  'Left stick',
  'Right stick',
  'Speaker',
  'Headphones',
  'Screen',
  'Charging'
] as const

export const GENUINE_NOTE =
  'No computer check can prove that a handheld is genuine. A computer can read what the card says, not what the board is.'
