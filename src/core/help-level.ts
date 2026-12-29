/**
 * How much the app does for you: "auto" (fill in what it can, say why, and show short steps) or "technical"
 * (show every choice). Electron-free, so the tests can load it.
 *
 * Until the person has answered, the answer is null. Nothing on a card is read or changed while it is null.
 * The main process saves the answer; the window only sends one of the two words.
 * Rules for both ways are in docs/maintainers/filling-in.md.
 */

export const HELP_LEVELS = ['auto', 'technical'] as const
export type HelpLevel = (typeof HELP_LEVELS)[number]

/** The words shown for each way. Plain, short, the same in the question page and the side panel. */
export const HELP_LEVEL_WORDS: Record<HelpLevel, { name: string; line: string; detail: string }> = {
  auto: {
    name: 'Do it for me',
    line: 'The app fills in what it can and tells you what it chose.',
    detail: 'You see short steps and one button. You still say yes before anything is erased, changed, added or sent.'
  },
  technical: {
    name: 'Let me decide',
    line: 'The app shows every choice and you make them.',
    detail: 'You see all settings, file names and technical details. You still say yes before anything is erased, changed, added or sent.'
  }
}

/** The suggested way. It is marked as suggested on the question page, but never picked for the person. */
export const SUGGESTED_HELP_LEVEL: HelpLevel = 'auto'

/** The name of the saved-answer file, kept in the app's own data folder. */
export const HELP_LEVEL_FILE = 'help-level.json'

/** The line that says the choice can be changed later. */
export const HELP_LEVEL_CHANGE_NOTE = 'You can change this at any time, at the bottom left. Both are equally safe.'

/** Reads one of the two words. Anything else (including a damaged or unknown value) is null: not answered yet. */
export function parseHelpLevel(value: unknown): HelpLevel | null {
  return typeof value === 'string' && (HELP_LEVELS as readonly string[]).includes(value) ? (value as HelpLevel) : null
}

/** Reads the saved answer file's text. A missing, damaged or unknown answer is null: the question is asked again. */
export function readHelpLevelFile(text: string | null): HelpLevel | null {
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parseHelpLevel((parsed as { level?: unknown }).level)
  } catch {
    return null
  }
}

/** The text saved for an answer. */
export function formatHelpLevelFile(level: HelpLevel): string {
  return JSON.stringify({ level }, null, 2)
}

/**
 * The value to show in a field the app can fill in. The filled-in value is used only while the person has not typed in
 * the field. Once they have, what they typed is kept, whatever the app could fill in.
 */
export function fillIfUntyped(current: string, filled: string, typedByPerson: boolean): string {
  if (typedByPerson || current.trim() !== '') return current
  return filled
}
