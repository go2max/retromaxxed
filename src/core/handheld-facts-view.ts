/**
 * The pure part of the facts file (no file reads): its name, its size limit, the view the window shows and the
 * check of its text. Kept apart so the window can import it without the card code.
 */
export const FACTS_FILE = 'facts-for-project.txt'
/** More than this is not our file. The handheld writes a few kilobytes. */
export const MAX_FACTS_BYTES = 64 * 1024
// The first line the handheld writes. A file from 0.1.0 starts with the name before 1.0.0, and is ours too.
const FIRST_LINES = ['RetroMaxxed facts for the project', 'RK3326 Studio facts for the project'].map((line) => line + '\n')
const MAX_LINE_CHARS = 200
const LEFT_OUT = /^Lines left out to keep private things out: (\d+)$/

export type FactsView =
  | { kind: 'not-made' }
  | { kind: 'unreadable' }
  | { kind: 'ready'; text: string; lines: number; leftOut: number }

/**
 * Checks the text of a facts file. Plain text only: no control characters other than line breaks, no line longer than
 * the handheld would write, and our first line. Anything else is "unreadable", and the window says so.
 */
export function factsView(text: string | null): FactsView {
  if (text === null) return { kind: 'not-made' }
  if (text.length === 0 || !FIRST_LINES.some((first) => text.startsWith(first))) return { kind: 'unreadable' }
  // Tab and line feed are the only control characters allowed. Carriage returns and anything else mean "not ours".
  if (/[\u0000-\u0008\u000b-\u001f\u007f\r]/.test(text)) return { kind: 'unreadable' }
  const lines = text.replace(/\n$/, '').split('\n')
  if (lines.some((line) => line.length > MAX_LINE_CHARS)) return { kind: 'unreadable' }
  const counted = lines.map((line) => LEFT_OUT.exec(line)).find((m) => m !== null)
  if (!counted) return { kind: 'unreadable' }
  return { kind: 'ready', text: lines.join('\n') + '\n', lines: lines.length, leftOut: Number(counted[1]) }
}

