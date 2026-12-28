/**
 * The Wi-Fi network file for a handheld's first start: `tools/wifikeyfile.txt` on the games card, with two lines,
 * ssid="..." and pass="...". The firmware reads it at boot and then deletes it.
 *
 * Where this comes from (checked in the public docs, not in the scripts themselves):
 *   ArkOS FAQ, "Manual option 1": at boot it checks for wifikeyfile.txt in the roms/tools folder, starts an import,
 *   and deletes the file "upon successful connection".
 *     https://github.com/christianhaitian/arkos/wiki/Frequently-Asked-Questions---CHI
 *   ArkOS FAQ for RG351MP: the same, in roms/tools, or roms2/tools for a two-card setup.
 *     https://github.com/christianhaitian/arkos/wiki/Frequently-Asked-Questions---RG351MP
 *   dArkOS FAQ: the same file, the same format, and "deleted for security purposes" on success.
 *     https://github.com/christianhaitian/dArkOS/wiki/Frequently-Asked-Questions
 * Not confirmed from a script: what happens after a wrong password (the issue says the file is renamed to
 * wifikeyfile.txt.nogood), and which characters break the importer. The limits below are our own, to stay on the
 * safe side: they are not from the firmware.
 *
 * The password is never stored by this app. It is written to the card once, and the card's history keeps only the
 * file's checksum and size (see changes.ts), so undo can take the file back without keeping a copy of it.
 */
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { applyNewFiles } from './changes'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { ApplyOutcome, Drive } from './types'

export const WIFI_FILE = 'wifikeyfile.txt'
/** The name the importer leaves when it refuses a file, as the issue describes it. Not checked on a handheld. */
export const WIFI_REFUSED_FILE = 'wifikeyfile.txt.nogood'
/** The folder the file goes in, relative to the games partition. */
export const WIFI_FILE_PATH = `tools/${WIFI_FILE}`
export const WIFI_TITLE = 'Wi-Fi network file for the handheld'
const TOOLS = 'tools'

const MAX_SSID_BYTES = 32
const MIN_PASS = 8
const MAX_PASS = 63

export interface WifiInput {
  ssid: string
  pass: string
}

/**
 * Says why the input can't be used, in plain words, or returns no problems. Never repeats the password.
 * Refuses a double quote or a backslash (they would break the two lines), any control character, spaces at the ends
 * of a password (the importer may trim them), and an empty password.
 */
export function checkWifiInput(input: WifiInput): string[] {
  const problems: string[] = []
  const ssid = typeof input.ssid === 'string' ? input.ssid : ''
  const pass = typeof input.pass === 'string' ? input.pass : ''
  if (ssid.length === 0) problems.push('Type the network name.')
  if (Buffer.byteLength(ssid, 'utf8') > MAX_SSID_BYTES) problems.push(`The network name is longer than ${MAX_SSID_BYTES} bytes.`)
  if (/["\\]/.test(ssid)) problems.push('The network name has a double quote or a backslash. The handheld cannot read those.')
  // The name can come from a network nearby, and how the handheld reads the file is not confirmed: nothing a script could run.
  if (/[$`]/.test(ssid)) problems.push('The network name has a dollar sign or a backtick. Type this network on the handheld instead.')
  if (/[\u0000-\u001f\u007f]/.test(ssid)) problems.push('The network name has a control character in it.')
  if (pass.length === 0) problems.push('Type the password. An empty password cannot be written.')
  if (pass.length > 0 && (pass.length < MIN_PASS || pass.length > MAX_PASS)) {
    problems.push(`The password must be ${MIN_PASS} to ${MAX_PASS} characters.`)
  }
  if (/["\\]/.test(pass)) problems.push('The password has a double quote or a backslash. The handheld cannot read those.')
  if (/[\u0000-\u001f\u007f-\uffff]/.test(pass)) problems.push('The password has a character that is not plain text. Use letters, digits and common marks.')
  if (pass.length > 0 && pass !== pass.trim()) problems.push('The password starts or ends with a space.')
  return problems
}

/** The two lines, exactly as the importer documents them. Only valid input gets here. */
export function wifiFileText(input: WifiInput): string {
  return `ssid="${input.ssid}"\npass="${input.pass}"\n`
}

export type WifiFileState =
  | { kind: 'no-games' }
  | { kind: 'no-tools' }
  | { kind: 'waiting' }
  | { kind: 'refused' }
  | { kind: 'none' }

/** Where the file is now: waiting for the handheld, refused, or not there. Reads the tools folder only. */
export async function wifiFileState(drive: Drive): Promise<WifiFileState> {
  const root = toolsRoot(drive)
  if (root === null) return { kind: 'no-games' }
  const tools = await toolsFolder(root)
  if (tools === null) return { kind: 'no-tools' }
  const names = (await readdir(tools).catch(() => [] as string[])).map((n) => n.toLowerCase())
  // A new file beside an old refused one is what counts now.
  if (names.includes(WIFI_FILE)) return { kind: 'waiting' }
  if (names.includes(WIFI_REFUSED_FILE)) return { kind: 'refused' }
  return { kind: 'none' }
}

function toolsRoot(drive: Drive): string | null {
  if (!checkDrive(drive).ok) return null
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return null
  return partitions[0]!.mountPath!
}

/** The tools folder, when it is a real folder (not a link). A card that has not had its first start has none. */
async function toolsFolder(root: string): Promise<string | null> {
  const folder = join(root, TOOLS)
  const info = await lstat(folder).catch(() => null)
  if (info === null || info.isSymbolicLink() || !info.isDirectory()) return null
  return folder
}

/** Refuses with plain words when the card can't take the file. Null when it can. */
export async function wifiWriteProblem(drive: Drive): Promise<string | null> {
  const root = toolsRoot(drive)
  if (root === null) return 'This card has no games folder that the app can write to. Nothing was changed.'
  if ((await toolsFolder(root)) === null) {
    return 'This card has no tools folder yet. Start the handheld once with this card, so it sets the card up, then try again.'
  }
  if ((await wifiFileState(drive)).kind === 'waiting') {
    return 'A file is already waiting on this card. Undo it in History, or start the handheld once with this card, then try again.'
  }
  return null
}

/**
 * Writes the file through the change system, so History can undo it. Caller must run this inside context.change().
 * The file must not exist yet: applyNewFiles refuses to overwrite.
 */
export async function writeWifiFile(drive: Drive, input: WifiInput): Promise<ApplyOutcome> {
  if (checkWifiInput(input).length > 0) return { status: 'failed', reason: 'other' }
  const problem = await wifiWriteProblem(drive)
  if (problem !== null) return { status: 'failed', reason: 'other' }
  return applyNewFiles(drive, [{ path: WIFI_FILE_PATH, text: wifiFileText(input) }], WIFI_TITLE)
}
