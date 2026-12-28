/**
 * The name of the Wi-Fi network this computer is on, for the Wi-Fi file. Only the name: never the password.
 * Fixed commands with fixed arguments, run without a shell. Their output is text from the system: it is read as
 * untrusted data, and anything odd is "couldn't tell", never a guess.
 * On macOS, newer systems can hide the network name for privacy. Then the answer says so, and the person types it.
 */
import { execFile } from 'node:child_process'

export type ComputerNetwork =
  | { status: 'found'; name: string }
  | { status: 'none'; message: string }
  | { status: 'hidden'; message: string }
  | { status: 'unknown'; message: string }

/** Runs one fixed command and returns its text output, or null when it fails or times out. */
export type CommandRunner = (file: string, args: string[]) => Promise<string | null>

const MAX_NAME_BYTES = 32
const TIMEOUT_MS = 5000

export const defaultRunner: CommandRunner = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true, shell: false }, (error, stdout) => {
      resolve(error ? null : String(stdout))
    })
  })

/** A network name read from the system: one line, no control characters, at most 32 bytes. */
export function cleanName(raw: string): string | null {
  const name = raw.trim()
  if (name.length === 0 || /[\u0000-\u001f\u007f]/.test(name)) return null
  if (Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES) return null
  return name
}

export async function currentNetwork(platform: string, run: CommandRunner = defaultRunner): Promise<ComputerNetwork> {
  if (platform === 'darwin') return macName(run)
  if (platform === 'win32') return windowsName(run)
  if (platform === 'linux') return linuxName(run)
  return { status: 'unknown', message: "This computer's system is not one this check knows. Type the name." }
}

async function macName(run: CommandRunner): Promise<ComputerNetwork> {
  // en0 is the usual Wi-Fi port. A Mac whose Wi-Fi is on another port answers with an error, which reads as unknown.
  const out = await run('/usr/sbin/networksetup', ['-getairportnetwork', 'en0'])
  if (out === null) return { status: 'unknown', message: "Couldn't ask this Mac for the network name. Type it." }
  if (/not associated/i.test(out)) return { status: 'none', message: 'This Mac is not on a Wi-Fi network. Type the name.' }
  const match = /Current Wi-Fi Network:\s*(.*)$/m.exec(out)
  const raw = match?.[1]?.trim() ?? ''
  if (raw === '' || /redacted|unknown/i.test(raw)) {
    return { status: 'hidden', message: 'macOS hides the network name from apps for privacy. Type the name.' }
  }
  const name = cleanName(raw)
  return name ? { status: 'found', name } : { status: 'unknown', message: "Couldn't read the network name. Type it." }
}

async function windowsName(run: CommandRunner): Promise<ComputerNetwork> {
  const out = await run('netsh', ['wlan', 'show', 'interfaces'])
  if (out === null) return { status: 'unknown', message: "Couldn't ask Windows for the network name. Type it." }
  // "SSID" starts the line; "BSSID" (the access point's address) does not match this.
  const ssid = /^\s*SSID\s*:\s*(.*)$/m.exec(out)
  const state = /^\s*State\s*:\s*(.*)$/m.exec(out)
  if (state && !/^connected\b/i.test(state[1]!.trim())) {
    return { status: 'none', message: 'This computer is not on a Wi-Fi network. Type the name.' }
  }
  if (!ssid) return { status: 'unknown', message: "Couldn't read this Windows language's network report. Type the name." }
  const name = cleanName(ssid[1]!)
  return name ? { status: 'found', name } : { status: 'unknown', message: "Couldn't read the network name. Type it." }
}

async function linuxName(run: CommandRunner): Promise<ComputerNetwork> {
  const out = await run('iwgetid', ['-r'])
  if (out === null) return { status: 'unknown', message: "Couldn't read the network name here (iwgetid is not available). Type it." }
  if (out.trim() === '') return { status: 'none', message: 'This computer is not on a Wi-Fi network. Type the name.' }
  const name = cleanName(out)
  return name ? { status: 'found', name } : { status: 'unknown', message: "Couldn't read the network name. Type it." }
}
