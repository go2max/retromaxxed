/**
 * The messages the shared problem parts show (issue #361), with the Help entry that explains each one, if an entry
 * exists. Tools show these through problemText(); the test in test/help-problems.test.ts lists the ones without a help id.
 */
import type { ToolResult } from './tool-types'

export type ProblemReason = Exclude<ToolResult, { ok: true }>['reason']

export const PROBLEM_TEXT: Record<ProblemReason, string> = {
  busy: 'Something else is using the card. Wait for it to finish, then try again.',
  'card-gone': 'The card was taken out. Put it back in and try again.',
  cancelled: 'Stopped.',
  failed: "That didn't work. Try again, and check the card is still in."
}

/** The Help entry id for each message. Null when no entry explains it yet. */
export const PROBLEM_HELP: Record<ProblemReason, string | null> = {
  busy: 'problem-card-busy',
  'card-gone': 'sd-card',
  cancelled: 'problem-tool-stopped',
  failed: 'problem-tool-failed'
}
