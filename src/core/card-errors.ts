/**
 * Checks a card's FAT32 and exFAT partitions for file system errors. Read-only: it never repairs, never passes a
 * repair option, and never mounts or unmounts anything.
 *
 * Checkers and what the official documentation says about them:
 * - Windows: `chkdsk E:` with no /f, /r, /x or /b. Microsoft, chkdsk: "If used without parameters, chkdsk displays only
 *   the status of the volume and doesn't fix any errors." Exit codes (same page, "Understanding exit codes"):
 *   0 no errors were found; 1 errors were found and fixed; 2 performed disk cleanup, or didn't perform cleanup
 *   because /f was not specified; 3 could not check the disk, errors could not be fixed, or errors were not fixed
 *   because /f was not specified. Codes 2 and 3 have more than one
 *   meaning, so both are "could not check", and the message says that errors are one of the possible reasons. The page also says a check
 *   of an active partition without /f "might report spurious errors".
 * - Linux FAT32: `fsck.fat -n <device>`. fsck.fat(8): "-n No-operation mode: non-interactively check for errors,
 *   but don't write anything to the filesystem." Exit status: 0 no recoverable errors; 1 recoverable errors detected
 *   or an internal inconsistency; 2 usage error.
 * - Linux exFAT: `fsck.exfat -n <device>`. fsck.exfat(8): "-n Check the filesystem but do not attempt to repair the
 *   filesystem." The man page gives no exit codes. They come from fsck/fsck.c in the exfatprogs source (FSCK_EXIT_*):
 *   0 no errors; 1 corrected; 4 errors left. With -n nothing is corrected, so 1 and 4 both mean errors were found.
 * - macOS: left out. diskutil(8) says verifyVolume needs ownership of the disk, and it does not say which exit
 *   status means errors were found. The brief says to leave a system out when its meaning can't be confirmed.
 */
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { checkDrive } from './safety'
import { shownPartitionName } from './card-kind'
import type { Drive, Partition } from './types'

/** Ten minutes. A read-only check of a large card finishes well inside this. */
export const TIME_LIMIT_MS = 10 * 60 * 1000
/** Most checker output kept, in bytes. */
export const OUTPUT_CAP = 1_000_000
/** The runner's own buffer. Output past this stops the checker, and the answer is "could not check". */
const RUNNER_BUFFER = 16 * 1024 * 1024

export type CheckAnswer = 'no-errors' | 'errors-found' | 'could-not-check'
export type CardFilesystem = 'FAT32' | 'exFAT'

export interface CheckablePartition {
  /** Position in the drive's partition list. The window sends this back. It never gets a path. */
  index: number
  label: string | null
  /** The name to show (ROMS2 where the app uses EASYROMS inside). Text only. */
  shown: string
  filesystem: CardFilesystem
  size: number | null
}

export interface CheckResult {
  answer: CheckAnswer
  /** Plain sentences for the person. */
  message: string
  /** A command the person can run themselves, when this version couldn't run the check. */
  command: string | null
  /** True when errors were found while the partition was open on this computer, so some may not be real. */
  mayBeAffected: boolean
  /** The checker's full output, capped at OUTPUT_CAP bytes, with the card's own paths removed. */
  output: string
  outputTruncated: boolean
}

/** What a run of a checker produced. A runner never throws. */
export type RunOutcome =
  | { kind: 'exited'; code: number; output: string }
  | { kind: 'missing' }
  | { kind: 'timed-out' }
  | { kind: 'cancelled' }
  | { kind: 'failed' }

export type Runner = (file: string, args: string[], signal: AbortSignal) => Promise<RunOutcome>

export interface CheckDeps {
  platform: NodeJS.Platform
  run: Runner
  /** Whether this process can read the device. A "no" is a lack of rights. Only Linux asks. */
  canRead(device: string): Promise<boolean>
  /** Windows folder, used to give chkdsk by its full path. */
  systemRoot: string
}

type CheckerTool = 'chkdsk' | 'fsck.fat' | 'fsck.exfat'

/** The only checkers this app runs, with the exit codes that mean each answer. Any other code is "could not check". */
const EXIT_MEANINGS: Record<CheckerTool, Map<number, CheckAnswer>> = {
  chkdsk: new Map([
    [0, 'no-errors'],
    [1, 'errors-found'],
    [2, 'could-not-check'],
    [3, 'could-not-check']
  ]),
  'fsck.fat': new Map([
    [0, 'no-errors'],
    [1, 'errors-found']
  ]),
  'fsck.exfat': new Map([
    [0, 'no-errors'],
    [1, 'errors-found'],
    [4, 'errors-found']
  ])
}

const WINDOWS_LETTER_PATH = /^([A-Za-z]):\\$/
const WINDOWS_LETTER_ARG = /^[A-Z]:$/
const LINUX_DISK = /^\/dev\/(?:(?:sd|vd)[a-z]{1,2}|mmcblk\d{1,2}|nvme\d{1,2}n\d{1,2})$/
const LINUX_PARTITION_SUFFIX = /^(?:p)?\d{1,3}$/

export const MAC_NOTE = "This app can't check a card's errors on a Mac."
const RIGHTS_NOTE =
  "This computer won't let the app read this partition, and this version doesn't ask for administrator rights."
const WINDOWS_RIGHTS_NOTE =
  "Windows didn't give a clear answer. It may need administrator rights, which this version doesn't ask for, or it may have found errors and left them. Look at the details below."
const STOPPED_NOTE = 'Stopped before the check finished.'
const TIMED_OUT_NOTE = 'The check took longer than ten minutes and was stopped.'
const UNKNOWN_NOTE = "The check tool stopped in a way this version doesn't recognise."
const NO_ERRORS_NOTE = 'No errors found. The check only reads, so the card was not changed.'
const ERRORS_NOTE =
  'Errors found. The check only reads, so nothing was fixed. Make a backup below before you repair anything. ' +
  'A repair can move or lose damaged files.'
const AFFECTED_NOTE =
  "The card was open on this computer during the check, which can show errors that aren't really there. Close other programs that use the card and check again before you repair anything."

/** Lists the FAT32 and exFAT partitions of a card, with no paths. A computer's own drives give none. */
export function listCheckable(drive: Drive, platform: NodeJS.Platform = process.platform): CheckablePartition[] {
  if (!checkDrive(drive).ok) return []
  return drive.partitions.flatMap((partition, index) => {
    const filesystem = cardFilesystem(platform, partition.filesystem)
    if (!filesystem) return []
    return [
      {
        index,
        label: partition.label ? partition.label.slice(0, 64) : null,
        shown: shownPartitionName(partition).slice(0, 64),
        filesystem,
        size: partition.size
      }
    ]
  })
}

/**
 * Runs the checker for one partition of this card, read-only, and says what it found.
 * `index` is the partition's position in drive.partitions. Every other input comes from the app's own listing.
 */
export async function checkPartition(drive: Drive, index: number, deps: CheckDeps, signal: AbortSignal): Promise<CheckResult> {
  const safe = checkDrive(drive)
  if (!safe.ok) return unable(safe.reason)
  const partition = Number.isSafeInteger(index) ? drive.partitions[index] : undefined
  if (!partition) return unable("That partition isn't on this card.")
  if (deps.platform === 'darwin') return unable(MAC_NOTE)

  const planned = plan(deps.platform, drive, partition, deps.systemRoot)
  if (!planned.ok) return unable(planned.message)
  if (signal.aborted) return unable(STOPPED_NOTE)

  if (deps.platform === 'linux' && !(await deps.canRead(planned.device))) {
    return unable(`${RIGHTS_NOTE} You can run the check yourself in a terminal.`, `sudo ${planned.command}`)
  }

  const outcome = await deps.run(planned.file, planned.args, signal)
  const result = judge(planned, outcome, deps.platform)
  // An open card can only add false errors, so a clean answer needs no doubt cast on it.
  const mounted = partition.mountPath !== null && result.answer === 'errors-found'
  const output = scrub(outcome.kind === 'exited' ? outcome.output : '', partition)
  const capped = capOutput(output)
  return {
    ...result,
    message: mounted ? `${result.message} ${AFFECTED_NOTE}` : result.message,
    mayBeAffected: mounted,
    ...capped
  }
}

interface Planned {
  ok: true
  tool: CheckerTool
  file: string
  args: string[]
  /** The command as a person would type it, without sudo. */
  command: string
  /** Linux device, or '' elsewhere. */
  device: string
}

type Plan = Planned | { ok: false; message: string }

function plan(platform: NodeJS.Platform, drive: Drive, partition: Partition, systemRoot: string): Plan {
  const filesystem = cardFilesystem(platform, partition.filesystem)
  if (!filesystem) return { ok: false, message: 'Only FAT32 and exFAT partitions can be checked.' }

  if (platform === 'win32') {
    const letter = partition.mountPath?.match(WINDOWS_LETTER_PATH)?.[1]?.toUpperCase()
    const arg = letter ? `${letter}:` : ''
    if (!WINDOWS_LETTER_ARG.test(arg)) {
      return { ok: false, message: 'Windows gives this partition no drive letter, so it can\'t be checked from this app.' }
    }
    // Full path, so a checker planted elsewhere on the computer can't run in its place.
    return {
      ok: true,
      tool: 'chkdsk',
      file: `${systemRoot}\\System32\\chkdsk.exe`,
      args: [arg],
      command: `chkdsk ${arg}`,
      device: ''
    }
  }

  if (platform === 'linux') {
    const device = partition.device ?? ''
    if (!isOwnPartition(device, drive.id)) {
      return { ok: false, message: "This partition's name on the computer isn't one this app will use." }
    }
    const tool: CheckerTool = filesystem === 'FAT32' ? 'fsck.fat' : 'fsck.exfat'
    return { ok: true, tool, file: tool, args: ['-n', device], command: `${tool} -n ${device}`, device }
  }

  return { ok: false, message: MAC_NOTE }
}

/** True only for a partition on the same disk: /dev/sdb1 on /dev/sdb, or /dev/mmcblk0p1 on /dev/mmcblk0. */
function isOwnPartition(device: string, diskId: string): boolean {
  if (!LINUX_DISK.test(diskId) || !device.startsWith(diskId)) return false
  return LINUX_PARTITION_SUFFIX.test(device.slice(diskId.length))
}

type Verdict = Pick<CheckResult, 'answer' | 'message' | 'command'>

/** Turns a checker's outcome into an answer, using exit codes only. The printed words are never read. */
function judge(planned: Planned, outcome: RunOutcome, platform: NodeJS.Platform): Verdict {
  switch (outcome.kind) {
    case 'missing': {
      const tool = platform === 'win32' ? "Windows' check tool (chkdsk)" : `the check tool (${planned.tool})`
      return couldNot(`This computer doesn't have ${tool}, so the card couldn't be checked.`)
    }
    case 'timed-out':
      return couldNot(TIMED_OUT_NOTE)
    case 'cancelled':
      return couldNot(STOPPED_NOTE)
    case 'failed':
      return couldNot("The check tool couldn't be run.")
    case 'exited': {
      const answer = EXIT_MEANINGS[planned.tool].get(outcome.code) ?? 'could-not-check'
      if (answer === 'no-errors') return { answer, message: NO_ERRORS_NOTE, command: null }
      if (answer === 'errors-found') return { answer, message: ERRORS_NOTE, command: null }
      if (platform === 'win32' && (outcome.code === 2 || outcome.code === 3)) {
        return couldNot(`${WINDOWS_RIGHTS_NOTE} You can run the check yourself: open Command Prompt as administrator, then type the command below.`, planned.command)
      }
      return couldNot(UNKNOWN_NOTE)
    }
  }
}

/** The one place a "could not check" sentence gets its opening words. */
function couldNot(reason: string, command: string | null = null): Verdict {
  return { answer: 'could-not-check', message: `Could not check. ${reason}`, command }
}

function unable(reason: string, command: string | null = null): CheckResult {
  return { ...couldNot(reason, command), mayBeAffected: false, output: '', outputTruncated: false }
}

/** Maps each system's own filesystem name to FAT32 or exFAT. Anything else is not checked. */
function cardFilesystem(platform: NodeJS.Platform, name: string | null): CardFilesystem | null {
  const value = name?.toLowerCase() ?? ''
  if (platform === 'linux') {
    // lsblk calls FAT12 and FAT16 partitions "vfat" as well, so a small FAT16 partition is listed too.
    if (value === 'vfat') return 'FAT32'
    if (value === 'exfat') return 'exFAT'
  }
  if (platform === 'win32') {
    if (value === 'fat32') return 'FAT32'
    if (value === 'exfat') return 'exFAT'
  }
  // diskutil names them "MS-DOS FAT32" and "ExFAT". Not yet confirmed on a Mac: see the work log.
  if (platform === 'darwin') {
    if (value.includes('fat32')) return 'FAT32'
    if (value.includes('exfat')) return 'exFAT'
  }
  return null
}

/** Removes the card's own device name and folder from the output, so the window never sees a computer path. */
function scrub(text: string, partition: Partition): string {
  let out = text
  for (const secret of [partition.device, partition.mountPath]) {
    if (secret) out = out.split(secret).join('[the card]')
  }
  return out
}

function capOutput(text: string): { output: string; outputTruncated: boolean } {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= OUTPUT_CAP) return { output: text, outputTruncated: false }
  return { output: bytes.subarray(0, OUTPUT_CAP).toString('utf8'), outputTruncated: true }
}

/** Runs a checker with an argument list, never a shell. Never throws. */
export const runChecker: Runner = (file, args, signal) =>
  new Promise((resolve) => {
    // Some systems keep the checkers in folders that aren't searched for ordinary people.
    const env = process.platform === 'win32' ? process.env : { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/sbin:/sbin` }
    const child = execFile(
      file,
      args,
      { signal, env, timeout: TIME_LIMIT_MS, maxBuffer: RUNNER_BUFFER, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`
        if (!error) return resolve({ kind: 'exited', code: 0, output })
        if (signal.aborted) return resolve({ kind: 'cancelled' })
        const code = error.code
        if (code === 'ENOENT') return resolve({ kind: 'missing' })
        if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve({ kind: 'failed' })
        if (typeof code === 'number') return resolve({ kind: 'exited', code, output })
        if (error.killed) return resolve({ kind: 'timed-out' })
        resolve({ kind: 'failed' })
      }
    )
    // Nobody is there to answer a question, so a checker that asks one gets "end of input" and stops.
    child.stdin?.on('error', () => undefined)
    child.stdin?.end()
  })

/** The real dependencies for this computer. */
export function realDeps(): CheckDeps {
  return {
    platform: process.platform,
    run: runChecker,
    canRead: (device) => access(device, constants.R_OK).then(() => true, () => false),
    systemRoot: process.env.SystemRoot ?? 'C:\\Windows'
  }
}
