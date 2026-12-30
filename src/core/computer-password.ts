/**
 * Reads the Wi-Fi password this computer already knows, for the Wi-Fi file. Only on a button press, every time.
 *
 * Rules:
 * - Fixed programs with fixed arguments, passed as an array and run without a shell. The name is one argument, never
 *   put into a command line string. A name that starts with a dash is refused, so no program can read it as an option.
 * - Time limit and output limit on every run. Stderr is never read, so an error text can't carry a password out.
 * - The password is returned only to the caller (the main process). It is never logged, never in a message, never in an argument.
 * - Anything odd in the answer is "couldn't tell", never a guess. Windows output is read by its layout, not its words.
 * - Reading the password does not keep it. The caller holds it in memory for a short time (PendingPasswords) and drops it.
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { checkWifiInput } from './wifi-file'

export interface RunResult {
  /** The exit code, or null when the program could not be started, timed out, or was stopped for its output size. */
  code: number | null
  stdout: string
  timedOut: boolean
  tooBig: boolean
}

/** Runs one program with an argument array. Returns what came out, never what went to stderr. */
export type PasswordRunner = (file: string, args: string[]) => Promise<RunResult>

export const READ_TIMEOUT_MS = 10_000
export const READ_OUTPUT_LIMIT = 16 * 1024

/** The real runner. Tests pass a shorter time limit or a fake program instead. */
export function makeRunner(timeoutMs = READ_TIMEOUT_MS, maxBytes = READ_OUTPUT_LIMIT): PasswordRunner {
  return (file, args) =>
    new Promise((resolve) => {
      execFile(file, args, { timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, shell: false, encoding: 'utf8' }, (error, stdout) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout), timedOut: false, tooBig: false })
          return
        }
        const e = error as NodeJS.ErrnoException & { killed?: boolean }
        resolve({
          code: typeof e.code === 'number' ? e.code : null,
          stdout: '',
          tooBig: e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
          timedOut: e.killed === true && e.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        })
      })
    })
}

/** On a Mac the person types a password into the system's own window meanwhile, so that run gets two minutes. */
export const MAC_READ_TIMEOUT_MS = 120_000

export const defaultPasswordRunner: PasswordRunner = (file, args) =>
  makeRunner(file === '/usr/bin/security' ? MAC_READ_TIMEOUT_MS : READ_TIMEOUT_MS)(file, args)

export type ReadOutcome =
  | { status: 'found'; pass: string }
  | { status: 'refused' }
  | { status: 'not-found' }
  | { status: 'no-shared-password' }
  | { status: 'company' }
  | { status: 'unreadable' }
  | { status: 'unsure' }

/** The name can be read as one argument by all three programs: no dash at the start, and the importer's own rules. */
export function nameProblem(name: string): string | null {
  if (name.startsWith('-')) return 'A network name that starts with a dash cannot be read from this computer. Type the password yourself.'
  // A made-up password keeps this check to the name only.
  return checkWifiInput({ ssid: name, pass: 'made-up-example' })[0] ?? null
}

/** Words for each outcome. None of them contains the name or the password. */
export function outcomeWords(outcome: ReadOutcome): string {
  switch (outcome.status) {
    case 'refused':
      return 'The password was not read, because the request was refused. Nothing was changed.'
    case 'not-found':
      return 'This computer has no saved password for that network. Type the password yourself.'
    case 'no-shared-password':
      return 'That network has no shared password to take. It is open, or it needs a login. Type the password yourself.'
    case 'company':
      return 'That is a company network with its own login. The handheld file cannot use it. Nothing was read.'
    case 'unreadable':
      return "Couldn't read the password from this computer in time. Nothing was changed. Try again, or type the password yourself."
    case 'unsure':
      return "Couldn't tell the password from this computer's answer, so none was filled in. Type the password yourself."
    case 'found':
      return 'Filled in from this computer.'
  }
}

const AUTH_WORDS = /\b(WPA3|WPA2|WPA|WEP|Open|Shared|Enterprise)\b/i
const COMPANY_WORDS = /enterprise|802\.1x/i

interface Entry {
  label: string
  value: string
}

/**
 * Windows: `netsh wlan show profile name=… key=clear`. The words are translated on other languages, so the reading is by layout:
 * sections are a line followed by a dashed line. The one section whose first line is an authentication method is the security
 * section (method names such as WPA2 stay the same in every language). It starts with one or more pairs of method and cipher,
 * all with the same two labels (many PCs list CCMP and GCMP), then one line (no shared key) or two (the key is the last).
 * Anything else is "unsure".
 */
export function parseWindowsProfile(text: string): ReadOutcome {
  const lines = text.split(/\r?\n/)
  const sections: { body: string[] }[] = []
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i] ?? ''
    const underline = lines[i + 1] ?? ''
    if (/^\S/.test(header) && /^\s*-{3,}\s*$/.test(underline)) {
      sections.push({ body: [] })
      i++
      continue
    }
    sections[sections.length - 1]?.body.push(header)
  }
  const candidates = sections.flatMap((s) => {
    const entries: Entry[] = []
    for (const line of s.body) {
      if (line.trim() === '') continue
      const m = /^\s+([^:]+?)\s+:(.*)$/.exec(line)
      if (!m) return [] // a line that isn't "label : value" makes this section unsure
      entries.push({ label: m[1]!, value: m[2]!.replace(/^ /, '') })
    }
    return entries.length > 0 && AUTH_WORDS.test(entries[0]!.value) ? [entries] : []
  })
  if (candidates.length !== 1) return { status: 'unsure' }
  const entries = candidates[0]!
  if (entries.some((e) => COMPANY_WORDS.test(e.value))) return { status: 'company' }
  let pairs = 0
  while (
    entries[pairs + 1] !== undefined &&
    entries[pairs]!.label === entries[0]!.label &&
    AUTH_WORDS.test(entries[pairs]!.value) &&
    entries[pairs + 1]!.label === entries[1]!.label
  ) pairs += 2
  const rest = entries.slice(pairs)
  if (pairs === 0) return { status: 'unsure' }
  if (rest.length === 1) return { status: 'no-shared-password' }
  if (rest.length !== 2) return { status: 'unsure' }
  const key = rest[1]!.value
  // netsh writes in the console's own character set, so anything but plain characters may have been read wrongly.
  return /^[\x20-\x7e]+$/.test(key) ? { status: 'found', pass: key } : { status: 'unsure' }
}

/** nmcli's -g escapes ':' and '\' with a backslash. One value only, so unescaping is exact. */
export function parseNmcliValue(stdout: string): ReadOutcome {
  if (stdout.endsWith('\n')) stdout = stdout.slice(0, -1)
  if (stdout.includes('\n')) return { status: 'unsure' }
  if (stdout === '') return { status: 'no-shared-password' }
  return { status: 'found', pass: stdout.replace(/\\(.)/g, '$1') }
}

/** Reads the saved password for one network name. */
export async function readComputerPassword(
  platform: string,
  name: string,
  run: PasswordRunner = defaultPasswordRunner,
  env: NodeJS.ProcessEnv = process.env
): Promise<ReadOutcome> {
  if (nameProblem(name) !== null) return { status: 'unsure' }
  if (platform === 'darwin') return readMac(name, run)
  if (platform === 'win32') return readWindows(name, run, env)
  if (platform === 'linux') return readLinux(name, run)
  return { status: 'unsure' }
}

/**
 * `security` prints a password with other than plain characters as hex digits, and doesn't say so. Hex digits that spell
 * text with such characters are therefore "unsure". A real password of plain hex digits doesn't spell that by chance.
 */
export function looksLikeHexText(value: string): boolean {
  if (value.length < 2 || value.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(value)) return false
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'hex'))
    return /[^\x20-\x7e]/.test(text) && !/[\x00-\x1f\x7f]/.test(text)
  } catch {
    return false
  }
}

async function readMac(name: string, run: PasswordRunner): Promise<ReadOutcome> {
  // The system asks the person first. Exit 128 is "cancelled" in the system's prompt; 44 is "no such item".
  const r = await run('/usr/bin/security', ['find-generic-password', '-D', 'AirPort network password', '-a', name, '-w'])
  if (r.timedOut || r.tooBig) return { status: 'unreadable' }
  if (r.code === 0) {
    const out = r.stdout
    if (!out.endsWith('\n') || out.indexOf('\n') !== out.length - 1) return { status: 'unsure' }
    const pass = out.slice(0, -1)
    return looksLikeHexText(pass) ? { status: 'unsure' } : { status: 'found', pass }
  }
  if (r.code === 128) return { status: 'refused' }
  if (r.code === 44) return { status: 'not-found' }
  return { status: 'unreadable' }
}

async function readWindows(name: string, run: PasswordRunner, env: NodeJS.ProcessEnv): Promise<ReadOutcome> {
  const root = env.SystemRoot || env.windir || 'C:\\Windows'
  const netsh = `${root}\\System32\\netsh.exe`
  const r = await run(netsh, ['wlan', 'show', 'profile', `name=${name}`, 'key=clear'])
  if (r.timedOut || r.tooBig || r.code === null) return { status: 'unreadable' }
  if (r.code !== 0) return { status: 'not-found' }
  return parseWindowsProfile(r.stdout)
}

async function readLinux(name: string, run: PasswordRunner): Promise<ReadOutcome> {
  const r = await run('nmcli', ['-s', '-g', '802-11-wireless-security.psk', 'connection', 'show', name])
  if (r.timedOut || r.tooBig || r.code === null) return { status: 'unreadable' }
  if (r.code !== 0) return { status: 'not-found' }
  return parseNmcliValue(r.stdout)
}

export const PENDING_TTL_MS = 10 * 60_000
const TOKEN = /^[0-9a-f]{16}$/

export function isPendingToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN.test(value)
}

/**
 * Holds one password read from this computer, in memory only, for the write that follows. The window gets only a random
 * token. A new read replaces the old one. The password is dropped after the write, or when it times out.
 */
export class PendingPasswords {
  private slot: { token: string; ssid: string; pass: string; until: number } | null = null

  constructor(private readonly now: () => number = () => Date.now()) {}

  put(ssid: string, pass: string): string {
    const token = randomBytes(8).toString('hex')
    this.slot = { token, ssid, pass, until: this.now() + PENDING_TTL_MS }
    return token
  }

  peek(token: string): { ssid: string; pass: string } | null {
    if (this.slot === null) return null
    if (this.slot.until <= this.now()) {
      this.slot = null
      return null
    }
    return this.slot.token === token ? { ssid: this.slot.ssid, pass: this.slot.pass } : null
  }

  drop(token: string): void {
    if (this.slot?.token === token) this.slot = null
  }
}
