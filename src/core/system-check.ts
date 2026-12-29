/**
 * The computer's own read-only check of a card's partition: macOS `diskutil verifyVolume` and Windows `chkdsk` with no
 * repair switch. Both are run with an argument list (never a shell string), in the C locale, with a time limit. The
 * device name comes from the drive listing only, and is checked against a strict pattern before use.
 *
 * What the outputs mean (recorded on a real card on a Mac; see the work log for issue 359):
 * - "don't write" only when the last verdict line for this volume name says "was found corrupt and needs to be repaired"
 *   AND the file-check exit code is not 0.
 * - "fine" only when the file-check exit code is 0, the last verdict line says "appears to be OK", and the tool's own
 *   exit code is 0.
 * - Everything else is "couldn't check": a tool that is missing, fails, times out, is cancelled, prints other words,
 *   or whose volume name doesn't match. A tool's failure is never "damaged".
 * Only whole lines are matched, so text inside a folder or file name can't be read as a verdict.
 */
import type { PartitionCheck } from './write-gate'

export const DISKUTIL_TIME_LIMIT_MS = 120_000
const OUTPUT_CAP = 1_000_000

export type ToolOutcome =
  | { kind: 'exited'; code: number; output: string }
  | { kind: 'missing' }
  | { kind: 'timed-out' }
  | { kind: 'cancelled' }
  | { kind: 'failed' }

/** Runs one program with an argument list. Never throws; returns what happened. */
export type ToolRunner = (file: string, args: string[], options: { timeoutMs: number; env: Record<string, string> }) => Promise<ToolOutcome>

/** A partition identifier on macOS, such as disk6s3. Anything else is refused before the tool runs. */
const MAC_IDENTIFIER = /^disk\d{1,3}s\d{1,3}$/

/** The `diskutil` identifier of a partition device, from the drive listing (/dev/disk6s3 or disk6s3). */
export function macIdentifierOf(device: string | null | undefined): string | null {
  const id = (device ?? '').replace(/^\/dev\//, '')
  return MAC_IDENTIFIER.test(id) ? id : null
}

export function diskutilArgs(identifier: string): string[] {
  // verifyVolume only: it checks and changes nothing (repairVolume is never used).
  return ['verifyVolume', identifier]
}

export interface SystemVerdict {
  verdict: 'fine' | 'dont-write' | 'could-not-check'
  headline: string
  lines: string[]
}

const CORRUPT = (name: string) => `The volume ${name} was found corrupt and needs to be repaired`
const OK = (name: string) => `The volume ${name} appears to be OK`
const EXIT_LINE = /^File system check exit code is (\d+)$/
const DIRECTORY_LINE = /^Found directory entry beyond end of directory in (.+)$/

const COULD_NOT = "Couldn't check this card with the computer's own tool."

/** Reads the output of `diskutil verifyVolume` for a volume with a known name. Pure. */
export function parseDiskutil(outcome: ToolOutcome, volumeName: string | null): SystemVerdict {
  if (outcome.kind !== 'exited') return couldNot(outcome.kind === 'timed-out' ? 'The check took too long and was stopped.' : COULD_NOT)
  if (!volumeName) return couldNot("The card's name is not known, so the check can't tell its lines apart.")
  const lines = outcome.output.split(/\r?\n/).map((l) => l.trim())
  const corrupt = CORRUPT(volumeName)
  const ok = OK(volumeName)
  let last: 'corrupt' | 'ok' | null = null
  let exit: number | null = null
  const folders: string[] = []
  for (const line of lines) {
    if (line === corrupt) last = 'corrupt'
    else if (line === ok) last = 'ok'
    const e = EXIT_LINE.exec(line)
    if (e) exit = Number(e[1])
    const d = DIRECTORY_LINE.exec(line)
    if (d && folders.length < 200) folders.push(d[1] as string)
  }
  if (last === 'corrupt' && exit !== null && exit !== 0) {
    return {
      verdict: 'dont-write',
      headline: "Don't write to this card: back up first.",
      lines: [
        "The computer's own check found damage in this card's file list.",
        ...(folders.length ? [`Folders named by the check: ${folders.join(', ')}.`] : []),
        'Your handheld may refuse to save on this card. Do not repair it yet.'
      ]
    }
  }
  if (last === 'ok' && exit === 0 && outcome.code === 0) {
    return { verdict: 'fine', headline: 'No problems found in how this card keeps its files.', lines: ["The computer's own check found no problems."] }
  }
  return couldNot(COULD_NOT)
}

/** Reads the outcome of `chkdsk <drive>:` run without a repair switch. Only exit 0 is "fine". Pure. */
export function parseChkdsk(outcome: ToolOutcome): SystemVerdict {
  if (outcome.kind !== 'exited') return couldNot(outcome.kind === 'timed-out' ? 'The check took too long and was stopped.' : COULD_NOT)
  if (outcome.code === 0) {
    return { verdict: 'fine', headline: 'No problems found in how this card keeps its files.', lines: ["Windows' own check found no problems. The check did not change the card."] }
  }
  // Other exit codes need the words of the tool or administrator rights; neither is read here.
  return couldNot("Windows' check did not finish cleanly, so the card couldn't be checked. Nothing was changed.")
}

function couldNot(text: string): SystemVerdict {
  return { verdict: 'could-not-check', headline: "Couldn't check this card.", lines: [text] }
}

/** Runs the Mac check for one partition and returns the card check it gives. Never throws. */
export async function macCheck(
  device: string | null | undefined,
  volumeName: string | null,
  run: ToolRunner,
  when: string,
  index: number,
  size: number | null
): Promise<PartitionCheck> {
  const id = macIdentifierOf(device)
  const outcome: ToolOutcome = id
    ? await run('/usr/sbin/diskutil', diskutilArgs(id), { timeoutMs: DISKUTIL_TIME_LIMIT_MS, env: { LANG: 'C', LC_ALL: 'C' } })
    : { kind: 'failed' }
  const verdict = parseDiskutil(capped(outcome), volumeName)
  return { index, label: volumeName, size, verdict: verdict.verdict, headline: verdict.headline, lines: verdict.lines, when, direct: true }
}

/** Runs chkdsk for one partition (drive letter from the listing). Read-only: no repair switch is ever passed. */
export async function windowsCheck(letter: string | null, run: ToolRunner, when: string, index: number, label: string | null, size: number | null, systemRoot: string): Promise<PartitionCheck> {
  const ok = letter !== null && /^[A-Z]$/.test(letter)
  const outcome: ToolOutcome = ok
    ? await run(`${systemRoot}\\System32\\chkdsk.exe`, [`${letter}:`], { timeoutMs: DISKUTIL_TIME_LIMIT_MS, env: { LANG: 'C', LC_ALL: 'C' } })
    : { kind: 'failed' }
  const verdict = parseChkdsk(capped(outcome))
  return { index, label, size, verdict: verdict.verdict, headline: verdict.headline, lines: verdict.lines, when, direct: true }
}

function capped(outcome: ToolOutcome): ToolOutcome {
  if (outcome.kind !== 'exited' || outcome.output.length <= OUTPUT_CAP) return outcome
  return { ...outcome, output: outcome.output.slice(0, OUTPUT_CAP) }
}
