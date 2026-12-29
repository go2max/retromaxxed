/**
 * Shapes and wording for the card check-up that the window can use. No Node imports here, so the window can load it.
 * The checks themselves are in check-up.ts.
 */

export type Verdict = 'fine' | 'look' | 'unknown' | 'separate' | 'not-run' | 'later'

export const VERDICT_WORD: Record<Verdict, string> = {
  fine: 'Fine',
  look: 'Look at this',
  unknown: 'Unknown',
  separate: 'Run separately',
  'not-run': 'Not run yet',
  later: 'Not available yet'
}

/** What the #19 backup check said: good, damaged, no-record, missing or stopped. */
export type BackupCheckWord = 'good' | 'damaged' | 'no-record' | 'missing' | 'stopped'

/** The backup made during this check, as the main process reports it. Words and numbers only, never a path. */
export type BackupMade =
  | { kind: 'checked'; files: number; check: BackupCheckWord }
  | { kind: 'incomplete'; files: number; check: BackupCheckWord }
  | { kind: 'failed'; reason: 'disk-full' | 'unsafe-folder' | 'card-removed' | 'only-damaged-settings' | 'place-missing' | 'place-unusable' | 'other' }
  | { kind: 'nothing' }

/** The quick card test run during this check. Numbers and words only. */
export type SpeedMade =
  | { kind: 'done'; testMegabytes: number; writeMBps: number; readMBps: number | null; leftover: number }
  | { kind: 'mismatch'; leftover: number }
  | { kind: 'stopped'; reason: string; leftover: number }

/** What this check already did to the card or the computer, given in by the main process. */
export interface MadeThisCheck {
  backup?: BackupMade
  speed?: SpeedMade
}

export type StepId =
  | 'card-files'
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
  /** Problems shown at the top, before the steps: a non-RK3326 chip, a failed or damaged backup. Empty when none. */
  warnings: string[]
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
