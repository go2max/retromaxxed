/**
 * "Let this computer connect" (SSH), the desktop side (issue #32). Pure rules plus fixed commands with fixed
 * arguments, run without a shell through an injected runner, so tests never start ssh or touch a network.
 *
 * Nothing here sends the private key anywhere: not to the card, the window, the ledger, a log or an error text.
 * The request and answer rules are in ssh-access.ts and are reused, not copied.
 */
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { buildRequest, checkKeyLine, parseAnswer, type SshAnswer, type SshWish } from './ssh-access'

export const KEY_NAME = 'id_ed25519'
export const KNOWN_HOSTS_NAME = 'known_hosts'
const COMMAND_TIMEOUT_MS = 10_000

/** The line the handheld writes when it could not set SSH up on a system without the parts. */
export const CHANGE_LINE_TEXT = 'SSH could not be set up: this system does not have the parts it needs. Nothing was changed.'

/* ---- Running fixed commands ---- */

export type RunResult =
  | { code: 'ok'; stdout: string }
  | { code: 'missing' }
  | { code: 'timeout' }
  | { code: 'failed' }

/** Runs one fixed program with fixed arguments. No shell. The default has a time limit. */
export type Run = (file: string, args: string[], timeoutMs?: number) => Promise<RunResult>

export const defaultRun: Run = (file, args, timeoutMs = COMMAND_TIMEOUT_MS) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 64 * 1024, windowsHide: true, shell: false }, (error, stdout) => {
      if (!error) return resolve({ code: 'ok', stdout: String(stdout) })
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return resolve({ code: 'missing' })
      if (error.killed || (error as { signal?: string }).signal) return resolve({ code: 'timeout' })
      resolve({ code: 'failed' })
    })
  })

/* ---- Addresses ---- */

export type AddressResult = { ok: true; address: string } | { ok: false; reason: string }

const DOTTED = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

/**
 * Only an IPv4 address in a private range: 10/8, 172.16/12, 192.168/16, 169.254/16. Anything else is refused, so a
 * typed address can never reach a public host, a name that needs a lookup, or an option that ssh would read.
 */
export function privateAddress(text: string): AddressResult {
  const address = text.trim()
  const m = DOTTED.exec(address)
  if (!m) return { ok: false, reason: 'Type the handheld address as four numbers with dots, such as 192.168.1.20.' }
  const parts = m.slice(1).map(Number)
  if (m.slice(1).some((p, i) => (p.length > 1 && p.startsWith('0')) || (parts[i] ?? 0) > 255)) {
    return { ok: false, reason: 'The address has a number that is too big or starts with a zero.' }
  }
  const [a, b] = parts as [number, number, number, number]
  const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  if (!isPrivate) return { ok: false, reason: 'Only addresses on this home or local network can be used (10.x, 172.16 to 31.x, 192.168.x, 169.254.x).' }
  return { ok: true, address: parts.join('.') }
}

/* ---- Fingerprints and the short code ---- */

/** The SHA256 fingerprint of an ed25519 key, the way ssh-keygen prints it: "SHA256:" and 43 base64 characters. */
export function fingerprintOf(keyBase64: string): string {
  const digest = createHash('sha256').update(Buffer.from(keyBase64, 'base64')).digest('base64').replace(/=+$/, '')
  return `SHA256:${digest}`
}

/** The short code shown for comparison: the first eight bytes of the same digest, as 16 hex digits in four groups. */
export function shortCodeOf(fingerprint: string): string {
  const digest = Buffer.from(fingerprint.replace(/^SHA256:/, '') + '=', 'base64')
  const hex = digest.subarray(0, 8).toString('hex').toUpperCase()
  return [hex.slice(0, 4), hex.slice(4, 8), hex.slice(8, 12), hex.slice(12, 16)].join('-')
}

/** Reads ssh-keyscan's output: comment lines and exactly one ed25519 key line. Anything else is refused. */
export type KeyscanResult = { ok: true; keyBase64: string } | { ok: false; reason: string }

export function parseKeyscan(stdout: string): KeyscanResult {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== '' && !line.startsWith('#'))
  if (lines.length !== 1) return { ok: false, reason: 'The handheld gave an answer this app does not understand.' }
  const fields = lines[0]!.trim().split(/\s+/)
  if (fields.length !== 3 || fields[1] !== 'ssh-ed25519') return { ok: false, reason: 'The handheld did not offer an ed25519 host key.' }
  const key = checkKeyLine(`ssh-ed25519 ${fields[2]}`)
  if (!key.ok) return { ok: false, reason: 'The handheld host key is not valid.' }
  return { ok: true, keyBase64: fields[2]! }
}

/* ---- Quoting for the command shown to the person ---- */

/** A path in a POSIX shell: single quotes, with each single quote written as '\''. */
export function quotePosix(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`
}

/** A path in PowerShell: single quotes, with each single quote doubled. */
export function quotePowerShell(path: string): string {
  return `'${path.replace(/'/g, "''")}'`
}

/* ---- The ssh config file: our own, in the app's data folder ---- */

export const CONFIG_NAME = 'ssh-config'
export const HOST_ALIAS = 'handheld'

/**
 * A path as one double-quoted value in an ssh config file. Refused when it could break the file: a double quote, a line
 * break, or "${". A percent sign is written %% (ssh reads % as a token). Windows paths use forward slashes.
 */
export function configValue(path: string, platform: string): { ok: true; value: string } | { ok: false; reason: string } {
  if (/["\r\n]/.test(path)) return { ok: false, reason: 'This folder name has a double quote or a line break in it. Move the app folder, then try again.' }
  if (path.includes('${')) return { ok: false, reason: 'This folder name has "${" in it. Move the app folder, then try again.' }
  const slashed = platform === 'win32' ? path.replace(/\\/g, '/') : path
  return { ok: true, value: `"${slashed.replace(/%/g, '%%')}"` }
}

/** The whole config. Only one host, our key, our known hosts, no global known hosts, and every forwarding off. */
export function configText(input: {
  keyPath: string
  knownHostsPath: string
  address: string
  platform: string
  /** Only the copy tests set these (a local sshd on another port, and the test's own user). The handheld always gets ark on port 22. */
  port?: number
  user?: string
}): { ok: true; text: string } | { ok: false; reason: string } {
  const key = configValue(input.keyPath, input.platform)
  if (!key.ok) return key
  const known = configValue(input.knownHostsPath, input.platform)
  if (!known.ok) return known
  const text = [
    `Host ${HOST_ALIAS}`,
    `  HostName ${input.address}`,
    ...(input.port !== undefined ? [`  Port ${input.port}`] : []),
    `  User ${input.user ?? 'ark'}`,
    `  IdentityFile ${key.value}`,
    `  UserKnownHostsFile ${known.value}`,
    '  GlobalKnownHostsFile none',
    '  IdentitiesOnly yes',
    '  StrictHostKeyChecking yes',
    '  PasswordAuthentication no',
    '  KbdInteractiveAuthentication no',
    '  ForwardAgent no',
    '  ClearAllForwardings yes',
    '  ConnectTimeout 5',
    ''
  ].join('\n')
  return { ok: true, text }
}

/** The command the person can paste into a terminal: the config file and the host name. */
export function terminalCommand(platform: string, configPath: string): string {
  const quote = platform === 'win32' ? quotePowerShell : quotePosix
  return `ssh -F ${quote(configPath)} ${HOST_ALIAS}`
}

/** The exact check call: our config, no password, the host alias, and the command "true". */
export function checkArgs(configPath: string): string[] {
  return ['-F', configPath, '-o', 'BatchMode=yes', HOST_ALIAS, 'true']
}

/* ---- The key ---- */

export type KeyResult =
  | { ok: true; publicKey: string; created: boolean }
  | { ok: false; reason: 'missing-tool' | 'failed' | 'timeout' | 'bad-public-key' | 'permissions' }

/**
 * Makes the key once, with the system's own ssh-keygen: ed25519, no passphrase, an empty comment (no name of the
 * person or the computer). Keeps it in `keyDir`. The private file is readable by the owner only.
 */
export async function ensureKey(keyDir: string, platform: string, run: Run = defaultRun): Promise<KeyResult> {
  await mkdir(keyDir, { recursive: true })
  const priv = join(keyDir, KEY_NAME)
  const pub = `${priv}.pub`
  let created = false
  if (!(await exists(priv))) {
    const made = await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', priv])
    if (made.code === 'missing') return { ok: false, reason: 'missing-tool' }
    if (made.code === 'timeout') return { ok: false, reason: 'timeout' }
    if (made.code !== 'ok') return { ok: false, reason: 'failed' }
    created = true
  }
  const perms = await restrictPrivate(priv, platform, run)
  if (!perms) return { ok: false, reason: 'permissions' }
  const text = await readFile(pub, 'utf8').catch(() => null)
  if (text === null) return { ok: false, reason: 'bad-public-key' }
  const fields = text.trim().split(/\s+/)
  const line = `${fields[0] ?? ''} ${fields[1] ?? ''}`
  const checked = checkKeyLine(line)
  if (!checked.ok) return { ok: false, reason: 'bad-public-key' }
  return { ok: true, publicKey: line, created }
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/** Owner only. POSIX: chmod 0600. Windows: icacls, so only the current user can read it (ssh refuses open files). */
export async function restrictPrivate(path: string, platform: string, run: Run = defaultRun): Promise<boolean> {
  if (platform !== 'win32') {
    await chmod(path, 0o600).catch(() => {})
    const info = await stat(path).catch(() => null)
    return info !== null && (info.mode & 0o077) === 0
  }
  const user = userInfo().username
  const done = await run('icacls', [path, '/inheritance:r', '/grant:r', `${user}:F`])
  return done.code === 'ok'
}

/* ---- Requests ---- */

/** The request text for the card. The key is the public line only. */
export function requestFor(wish: SshWish, publicKey: string) {
  return buildRequest(wish, publicKey)
}

/** Where the app keeps its SSH files: a folder of its own in the app's data folder. Never the person's ~/.ssh. */
export function sshDataDir(appData: string): string {
  return join(appData, 'ssh-access')
}

/* ---- States ---- */

export type ComputerView =
  | { kind: 'off' }
  | { kind: 'asked'; wish: 'on' | 'off' }
  | { kind: 'started-no-answer' }
  | { kind: 'on'; address: string | null; port: number | null; fingerprint: string | null; day: string; shortCode: string | null }
  | { kind: 'off-confirmed'; day: string }
  | { kind: 'could-not'; line: string }
  | { kind: 'unreadable' }
  | { kind: 'connected'; address: string }

export interface ViewInput {
  requestText: string | null | 'bad'
  /** Every request removes the old answer, so an answer that is present is newer than the request. */
  answerText: string | null | 'bad'
  /** The "does not have the parts" line, already judged newer than the request by the caller. */
  changeLine: boolean
  /** The handheld started since the request (its start time differs from the one saved at the request). */
  startedSince: boolean
  /** True only after a successful check in this session, for this card. */
  connectedAddress: string | null
}

export function viewFor(input: ViewInput): ComputerView {
  if (input.connectedAddress !== null) return { kind: 'connected', address: input.connectedAddress }
  if (input.answerText === 'bad') return { kind: 'unreadable' }
  const answer = typeof input.answerText === 'string' ? parseAnswer(input.answerText) : null
  if (answer && answer.ok) {
    const a: SshAnswer = answer.value
    if (a.state === 'off') return { kind: 'off-confirmed', day: a.day }
    return {
      kind: 'on',
      address: a.address,
      port: a.port,
      fingerprint: a.fingerprint,
      day: a.day,
      shortCode: a.fingerprint ? shortCodeOf(a.fingerprint) : null
    }
  }
  if (input.changeLine) return { kind: 'could-not', line: CHANGE_LINE_TEXT }
  const wish = requestWish(input.requestText)
  if (input.startedSince && wish === 'on') return { kind: 'started-no-answer' }
  if (wish === 'on' || wish === 'off') return { kind: 'asked', wish }
  return { kind: 'off' }
}

function requestWish(text: string | null | 'bad'): 'on' | 'off' | null {
  if (typeof text !== 'string') return null
  const m = /^wish=(on|off)$/m.exec(text)
  return m ? (m[1] as 'on' | 'off') : null
}

/* ---- The known hosts file: our own, one accepted line ---- */

export function knownHostsLine(address: string, keyBase64: string): string {
  return `${address} ssh-ed25519 ${keyBase64}\n`
}

export async function saveKnownHost(keyDir: string, address: string, keyBase64: string): Promise<void> {
  await writeFile(join(keyDir, KNOWN_HOSTS_NAME), knownHostsLine(address, keyBase64), { mode: 0o600 })
}

/** Removes only our own key files and known hosts. Never touches another folder. */
export async function forgetKey(keyDir: string): Promise<void> {
  for (const name of [KEY_NAME, `${KEY_NAME}.pub`, KNOWN_HOSTS_NAME, CONFIG_NAME]) {
    await rm(join(keyDir, name), { force: true })
  }
}
