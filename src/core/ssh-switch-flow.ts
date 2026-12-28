/**
 * The steps of "Let this computer connect" (SSH): what the window can ask for, in plain order. Injected dependencies
 * (the card, the computer's commands, the app's data folder, the clock) keep it testable. The private key never
 * leaves this computer: answers carry only the address, the short code, and plain words.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseAnswer, type SshWish } from './ssh-access'
import {
  checkArgs,
  ensureKey,
  fingerprintOf,
  forgetKey,
  KEY_NAME,
  KNOWN_HOSTS_NAME,
  nullConfigPath,
  parseKeyscan,
  privateAddress,
  requestFor,
  saveKnownHost,
  shortCodeOf,
  terminalCommand,
  type Run,
  type ComputerView,
  viewFor
} from './ssh-switch'

export const WIFI_NONE_TEXT = 'This handheld has no Wi-Fi built in. A USB Wi-Fi adapter is needed for this.'

export const CHANGE_LINE = 'SSH could not be set up: this system does not have the parts it needs. Nothing was changed.'
export const STATE_FILE = 'ssh-state.json'
const SCAN_TIMEOUT_MS = 10_000

/** What the desktop needs from the card and the handheld. Each returns plain values; nothing secret. */
export interface CardPort {
  read(name: string): Promise<string | null | 'bad'>
  write(text: string): Promise<{ ok: true } | { ok: false; reason: string }>
}

/** What survives between calls in this session: the code waiting for a compare, and a connection that was checked. */
export interface SshSession {
  pending: Pending | null
  connected: string | null
}

export interface SshDeps {
  session: SshSession
  dataDir: string
  platform: string
  run: Run
  card: CardPort
  /** The app's Wi-Fi check result for this card, as text: 'built-in' | 'adapter' | 'none' | 'unknown' | 'not-checked'. */
  wifi(): Promise<string>
  /** The handheld app on the card: 'not-installed' | 'waiting' | 'ready' | 'outdated'. */
  helper(): Promise<string>
  now(): Date
}

export type Need = { id: 'app' | 'opened' | 'wifi' | 'parts'; ok: boolean | null; text: string }

export interface StatusResult {
  view: ComputerView
  needs: Need[]
  command: string | null
  connected: string | null
}

/* ---- Small reads ---- */

/** The time of the handheld's last start, from helper.json. Null when there is none or it is unreadable. */
export async function lastStart(card: CardPort): Promise<string | null> {
  const text = await card.read('helper.json')
  if (typeof text !== 'string') return null
  const m = /"time":\s*"([^"]+)"/.exec(text)
  return m?.[1] ?? null
}

/* ---- The state, a file in our own data folder ---- */

interface SavedState {
  requestAt: string | null
}

async function readState(dataDir: string): Promise<SavedState> {
  const text = await readFile(join(dataDir, STATE_FILE), 'utf8').catch(() => null)
  if (text === null) return { requestAt: null }
  try {
    const value = JSON.parse(text) as { requestAt?: unknown }
    return { requestAt: typeof value.requestAt === 'string' ? value.requestAt : null }
  } catch {
    return { requestAt: null }
  }
}

export async function saveState(dataDir: string, state: SavedState): Promise<void> {
  await mkdir(dataDir, { recursive: true })
  await writeFile(join(dataDir, STATE_FILE), JSON.stringify(state), 'utf8')
}

/* ---- Needs ---- */

/** Whether the part is there. "couldn't tell" is null, which never blocks. */
async function needsFor(deps: SshDeps, changeLineNewer: boolean): Promise<Need[]> {
  const helper = await deps.helper()
  const started = (await lastStart(deps.card)) !== null
  const wifi = await deps.wifi()
  const needs: Need[] = []
  if (helper === 'ready') needs.push({ id: 'app', ok: true, text: 'The handheld app is on the card.' })
  else if (helper === 'outdated') needs.push({ id: 'app', ok: false, text: 'The handheld app on the card is older. Update it first.' })
  else needs.push({ id: 'app', ok: false, text: 'The handheld app is not on the card yet.' })
  needs.push(started ? { id: 'opened', ok: true, text: 'The handheld has been started with this card.' } : { id: 'opened', ok: false, text: 'Start the handheld once with this card.' })
  if (wifi === 'none') needs.push({ id: 'wifi', ok: false, text: WIFI_NONE_TEXT })
  else if (wifi === 'not-checked' || wifi === 'unknown') needs.push({ id: 'wifi', ok: null, text: "Wi-Fi has not been checked yet. That does not block this." })
  else needs.push({ id: 'wifi', ok: true, text: 'The handheld has Wi-Fi.' })
  if (changeLineNewer) needs.push({ id: 'parts', ok: false, text: 'This system probably does not have the parts SSH needs. Original ArkOS probably cannot do this; dArkOS probably can. Neither is confirmed.' })
  else needs.push({ id: 'parts', ok: true, text: 'Nothing on the card says this system lacks the parts.' })
  return needs
}

/** True only when the card's change list has the parts line and the handheld started after our request. */
async function partsLineIsNewer(deps: SshDeps): Promise<boolean> {
  const changes = await deps.card.read('handheld-changes.txt')
  if (typeof changes !== 'string' || !changes.includes(CHANGE_LINE)) return false
  const state = await readState(deps.dataDir)
  // Without a saved request time, the line cannot be shown as newer than our request.
  if (state.requestAt === null) return false
  const start = await lastStart(deps.card)
  return start !== null && start > state.requestAt
}

/* ---- The actions ---- */

export interface Pending {
  address: string
  keyBase64: string
  fingerprint: string
  shortCode: string
  /** True when the answer on the card gave a fingerprint, so the code was matched, not just shown. */
  matched: boolean
}

export function makeFlow(deps: SshDeps) {
  const session = deps.session
  const keyPath = join(deps.dataDir, KEY_NAME)
  const knownPath = join(deps.dataDir, KNOWN_HOSTS_NAME)

  async function answerFromCard(): Promise<ReturnType<typeof parseAnswer> | null> {
    const text = await deps.card.read('ssh-answer.txt')
    if (text === null) return null
    if (text === 'bad') return { ok: false, reason: 'unreadable' }
    return parseAnswer(text)
  }

  async function status(): Promise<StatusResult> {
    const requestText = await deps.card.read('ssh-request.txt')
    const answerText = await deps.card.read('ssh-answer.txt')
    const state = await readState(deps.dataDir)
    const partsNewer = await partsLineIsNewer(deps)
    const answer = await answerFromCard()
    const answerForRequest = answer !== null && answer.ok && (state.requestAt === null || answer.value.day >= state.requestAt.slice(0, 10))
    const view = viewFor({
      requestText,
      answerText,
      changeLine: partsNewer,
      connectedAddress: session.connected,
      answerIsForRequest: answerForRequest
    })
    const command =
      session.connected !== null && (await exists(keyPath)) ? terminalCommand(deps.platform, keyPath, knownPath, session.connected) : null
    return { view, needs: await needsFor(deps, partsNewer), command, connected: session.connected }
  }

  /** Turns on or off: builds the request with our public key, and writes it to the card. Caller holds the busy flag. */
  async function setWish(wish: SshWish, confirmed: boolean): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (wish.kind === 'on' && confirmed !== true) return { ok: false, reason: 'Tick the box first.' }
    const made = await ensureKey(deps.dataDir, deps.platform, deps.run)
    if (!made.ok) return { ok: false, reason: keyProblem(made.reason) }
    const request = requestFor(wish, made.publicKey)
    if (!request.ok) return { ok: false, reason: 'The key could not be used.' }
    const written = await deps.card.write(request.value)
    if (!written.ok) return written
    await saveState(deps.dataDir, { requestAt: deps.now().toISOString() })
    return { ok: true }
  }

  /** Looks up the address and the host key, then compares. Stops on a mismatch or a changed key. */
  async function check(typed: string | null): Promise<{ stage: 'compare' | 'connected'; address?: string; shortCode?: string; matched?: boolean } | { stage: 'stop'; message: string }> {
    const ans = await answerFromCard()
    let address: string | null = typed
    if (address === null && ans !== null && ans.ok && ans.value.state === 'on') address = ans.value.address
    if (address === null) return { stage: 'stop', message: 'Type the handheld address first.' }
    const checked = privateAddress(address)
    if (!checked.ok) return { stage: 'stop', message: checked.reason }
    const scan = await deps.run('ssh-keyscan', ['-t', 'ed25519', '-T', '5', checked.address], SCAN_TIMEOUT_MS)
    if (scan.code === 'missing') return { stage: 'stop', message: 'ssh-keyscan is not on this computer, so the host key cannot be checked. Install OpenSSH, then try again.' }
    if (scan.code !== 'ok') return { stage: 'stop', message: "The handheld did not answer on the network. Check it is on and on the same Wi-Fi, then try again." }
    const parsed = parseKeyscan(scan.stdout)
    if (!parsed.ok) return { stage: 'stop', message: parsed.reason }
    const fingerprint = fingerprintOf(parsed.keyBase64)
    const known = await readFile(knownPath, 'utf8').catch(() => null)
    if (known !== null && known.startsWith(`${checked.address} `) && !known.includes(parsed.keyBase64)) {
      return { stage: 'stop', message: 'The handheld host key has changed. Either the handheld is a new system on the card, or another device is at this address. Compare again before you go on.' }
    }
    if (ans !== null && ans.ok && ans.value.state === 'on' && ans.value.address === checked.address) {
      if (!fingerprintMatch(fingerprint, ans.value.fingerprint)) {
        return { stage: 'stop', message: 'The host key does not match what the handheld reported. Nothing was connected. Check the handheld, then start again.' }
      }
      session.pending = { address: checked.address, keyBase64: parsed.keyBase64, fingerprint, shortCode: shortCodeOf(fingerprint), matched: true }
      return { stage: 'compare', address: checked.address, shortCode: session.pending.shortCode, matched: true }
    }
    session.pending = { address: checked.address, keyBase64: parsed.keyBase64, fingerprint, shortCode: shortCodeOf(fingerprint), matched: false }
    return { stage: 'compare', address: checked.address, shortCode: session.pending.shortCode, matched: false }
  }

  /** The person has compared the code (or the card matched). Saves the key and runs the fixed check. */
  async function accept(): Promise<{ stage: 'connected'; address: string } | { stage: 'stop'; message: string }> {
    if (session.pending === null) return { stage: 'stop', message: 'Check the connection first.' }
    const pending = session.pending
    const made = await ensureKey(deps.dataDir, deps.platform, deps.run)
    if (!made.ok) return { stage: 'stop', message: keyProblem(made.reason) }
    await saveKnownHost(deps.dataDir, pending.address, pending.keyBase64)
    const run = await deps.run('ssh', checkArgs(keyPath, knownPath, nullConfigPath(deps.platform), pending.address), 10_000)
    const address = pending.address
    session.pending = null
    if (run.code === 'ok') {
      session.connected = address
      return { stage: 'connected', address }
    }
    if (run.code === 'missing') return { stage: 'stop', message: 'ssh is not on this computer. Install OpenSSH, then try again.' }
    if (run.code === 'timeout') return { stage: 'stop', message: 'The handheld did not answer in time. Check the handheld is on.' }
    return { stage: 'stop', message: 'The connection did not work. The handheld may still be starting, or SSH is off there.' }
  }

  /** Deletes only our key files and known hosts. The handheld keeps the old key until SSH is turned off and it has started. */
  async function forget(): Promise<void> {
    await forgetKey(deps.dataDir)
    session.pending = null
    session.connected = null
  }

  return { status, setWish, check, accept, forget }
}

function keyProblem(reason: string): string {
  if (reason === 'missing-tool') return 'ssh-keygen is not on this computer, so the key cannot be made. Install OpenSSH, then try again.'
  if (reason === 'timeout') return 'Making the key took too long. Try again.'
  if (reason === 'permissions') return "The key's private file could not be kept private. Nothing was changed."
  return "The key couldn't be made. Nothing was changed."
}

/** The only fingerprint comparison: an exact match of the SHA256 text. */
export function fingerprintMatch(computed: string, reported: string | null): boolean {
  return reported !== null && computed === reported
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}
