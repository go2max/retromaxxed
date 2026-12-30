/**
 * Which games the quick test can run, and the words for its result. Pure: no file access, so the window can import it.
 * Only consoles the harness knows get a "Test this game" button. Anything else gets none.
 */
import type { Verdict } from './verdict.js'
import type { SystemId } from './rules.js'

/** Console folder → the harness's system, and the file extension that console's games have as plain files. */
const SYSTEM_BY_FOLDER: Record<string, { system: SystemId; extension: string }> = {
  gb: { system: 'gb', extension: 'gb' },
  gba: { system: 'gba', extension: 'gba' }
}

/** The harness system for a game, or null when the quick test can't run it (no button is shown). */
export function testSystemFor(consoleFolder: string, fileName: string): SystemId | null {
  const known = SYSTEM_BY_FOLDER[consoleFolder]
  if (!known) return null
  const ext = fileName.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase()
  return ext === known.extension ? known.system : null
}

/** One line about why a game in a console the harness knows can't be tested. Zipped games are the usual case. */
export function whyNotTestable(consoleFolder: string, fileName: string): string {
  if (!SYSTEM_BY_FOLDER[consoleFolder]) return "This console can't be tested here"
  if (/\.zip$/i.test(fileName)) return 'This game is zipped. Test runs need the plain game file.'
  return "This file can't be tested here"
}

export interface PlainResult {
  /** The first line: "It stopped after 12 seconds", "It started and kept running…" or "Can't tell". */
  headline: string
  /** Further lines, in plain words. Never says the game works. */
  lines: string[]
}

const FPS = 60

function seconds(frames: number): number {
  return Math.round(frames / FPS)
}

/** The words for one run. `runSeconds` is the real length of the run, so the text matches what was played. */
export function plainWords(verdict: Verdict, runSeconds: number): PlainResult {
  const lines: string[] = []
  const lastPicture =
    verdict.lastChangeFrame === null
      ? 'The picture never changed.'
      : `The picture last changed at ${seconds(verdict.lastChangeFrame)} seconds.`

  if (verdict.headline === "can't-tell") {
    return { headline: "Can't tell", lines: [verdict.text, lastPicture] }
  }
  if (verdict.stopsAtFrame !== null) {
    if (verdict.reactsToStartOrA) lines.push('It got past the title screen before that.')
    lines.push(lastPicture)
    return { headline: `It stopped after ${seconds(verdict.stopsAtFrame)} seconds`, lines }
  }
  if (verdict.reactsToStartOrA) lines.push('It got past the title screen after Start or A.')
  lines.push(lastPicture)
  return { headline: `It started and kept running for the first ${runSeconds} seconds`, lines }
}
