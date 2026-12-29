/**
 * The steps of "Let this computer connect" (SSH): status and needs, turn on and off, check, accept, forget.
 * Dependencies (the card, the computer's commands, the app's data folder, the clock) are injected, so tests need no
 * network and no real ssh. Answers carry only addresses, short codes and plain words: never key text.
 *
 * Every state is per card. The session (the code waiting for a compare, and a connection checked in this session)
 * is handed in for one card, and the saved state (the handheld's start time at the last request) is keyed by the card.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseAnswer, parseRequest, type SshWish } from './ssh-access'
import {
  CHANGE_LINE_TEXT,
  checkArgs,
  configText,
  CONFIG_NAME,
  ensureKey,
  fingerprintOf,
  forgetKey,
  KEY_NAME,
  KNOWN_HOSTS_NAME,
  parseKeyscan,
  privateAddress,
  requestFor,
  saveKnownHost,
  shortCodeOf,
  terminalCommand,
  viewFor,
  type ComputerView,
  type Run
} from './ssh-switch'

export const CHANGE_LINE = CHANGE_LINE_TEXT
export const STATE_FILE = 'ssh-state.json'
const SCAN_TIMEOUT_MS = 10_000
const SSH_TIMEOUT_MS = 10_000
export const WIFI_NONE_TEXT = 'This handheld has no Wi-Fi built in. A USB Wi-Fi adapter is needed for this.'

/** What the card can give and take. The write must also remove the old answer, in the same safe write. */
export interface CardPort {
  read(name: string): Promise<string | null | 'bad'>
  writeRequest(text: string): Promise<{ ok: true } | { ok: false; reason: string }>
}

/** What survives between calls for one card: the code waiting for a compare, and a connection checked in this session. */
export interface SshSession {
  pending: Pending | null
  connected: string | null
}

export interface Pending {
  address: string
  keyBase64: string
  fingerprint: string
  shortCode: string
  /** True when the card's answer gave the same key, so the code is matched, not just shown. */
  matched: boolean
  /** True when a key saved before for this address differs. The saved key is replaced only by accept(). */
  changed: boolean
}

export type HelperState = 'not-installed' | 'waiting' | 'ready' | 'outdated'

export interface SshDeps {
  session: SshSession
  /** Stable name of this card, for the saved state. */
  cardKey: string
  dataDir: string
  platform: string
  run: Run
  card: CardPort
  wifi(): Promise<string>
  helper(): Promise<HelperState>
  now(): Date
}

export type Need = { id: 'app' | 'opened' | 'wifi' | 'parts'; ok: boolean | null; text: string; action?: 'add' | 'update' }

export interface StatusResult {
  view: ComputerView
  needs: Need[]
  command: string | null
  connected: string | null
  /** True when the handheld app is not on the card: the switch on is disabled. */
  switchBlocked: boolean
}

export type CheckResult =
  | { stage: 'compare'; address: string; shortCode: string; matched: boolean; changed: boolean; message: string | null }
  | { stage: 'stop'; message: string }

/* ---- Small reads ---- */

/** The handheld's start time, from helper.json. Null when there is none or it is unreadable. */
export async function lastStart(card: CardPort): Promise<string | null> {
  const text = await card.read('helper.json')
  if (typeof text !== 'string') return null
  const m = /"time":\s*"([^"]+)"/.exec(text)
  return m?.[1] ?? null
}

/* ---- The saved state, per card, in our own data folder ---- */

interface CardState {
  requestAt: string
  /** The handheld's start time as it was when the request was written. null when there was none. */
  helperTime: string | null
}

async function readStates(dataDir: string): Promise<Record<string, CardState>> {
  const text = await readFile(join(dataDir, STATE_FILE), 'utf8').catch(() => null)
  if (text === null) return {}
  try {
    const value = JSON.parse(text) as { cards?: Record<string, CardState> }
    return value.cards && typeof value.cards === 'object' ? value.cards : {}
  } catch {
    return {}
  }
}

async function stateFor(dataDir: string, cardKey: string): Promise<CardState | null> {
  return (await readStates(dataDir))[cardKey] ?? null
}

export async function saveState(dataDir: string, cardKey: string, state: CardState): Promise<void> {
  const cards = await readStates(dataDir)
  cards[cardKey] = state
  await mkdir(dataDir, { recursive: true })
  await writeFile(join(dataDir, STATE_FILE), JSON.stringify({ cards }), 'utf8')
}

/* ---- Needs ---- */

async function needsFor(deps: SshDeps, changeLineNewer: boolean, helper: HelperState): Promise<Need[]> {
  const started = (await lastStart(deps.card)) !== null
  const wifi = await deps.wifi()
  const needs: Need[] = []
  if (helper === 'ready') needs.push({ id: 'app', ok: true, text: 'The handheld app is on the card.' })
  else if (helper === 'waiting') needs.push({ id: 'app', ok: false, text: 'Open RK3326 Studio once from Tools on the handheld.' })
  else if (helper === 'outdated') needs.push({ id: 'app', ok: false, text: 'The handheld app on the card is older.', action: 'update' })
  else needs.push({ id: 'app', ok: false, text: 'The handheld app is not on the card yet.', action: 'add' })
  needs.push(
    started
      ? { id: 'opened', ok: true, text: 'The handheld has been started with this card.' }
      : { id: 'opened', ok: false, text: 'Start the handheld once with this card.' }
  )
  if (wifi === 'none') needs.push({ id: 'wifi', ok: false, text: WIFI_NONE_TEXT })
  else if (wifi === 'not-checked' || wifi === 'unknown') needs.push({ id: 'wifi', ok: null, text: 'Wi-Fi has not been checked yet. That does not block this.' })
  else needs.push({ id: 'wifi', ok: true, text: 'The handheld has Wi-Fi.' })
  if (changeLineNewer) {
    needs.push({
      id: 'parts',
      ok: false,
      text: 'This system probably does not have the parts SSH needs. Original ArkOS probably cannot do this; dArkOS probably can. Neither is confirmed.'
    })
  } else needs.push({ id: 'parts', ok: true, text: 'Nothing on the card says this system lacks the parts.' })
  return needs
}

/* ---- Helpers for one call ---- */

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/** The only fingerprint comparison: an exact match of the SHA256 text. */
export function fingerprintMatch(computed: string, reported: string | null): boolean {
  return reported !== null && computed === reported
}

export function keyProblem(reason: string): string {
  if (reason === 'missing-tool') return 'ssh-keygen is not on this computer, so the key cannot be made. Install OpenSSH, then try again.'
  if (reason === 'timeout') return 'Making the key took too long. Try again.'
  if (reason === 'permissions') return "The key's private file could not be kept private. Nothing was changed."
  return "The key couldn't be made. Nothing was changed."
}

/* ---- The steps ---- */

export function makeFlow(deps: SshDeps) {
  const session = deps.session
  const keyPath = join(deps.dataDir, KEY_NAME)
  const knownPath = join(deps.dataDir, KNOWN_HOSTS_NAME)
  const configPath = join(deps.dataDir, CONFIG_NAME)

  async function status(): Promise<StatusResult> {
    const requestText = await deps.card.read('ssh-request.txt')
    const answerText = await deps.card.read('ssh-answer.txt')
    const saved = await stateFor(deps.dataDir, deps.cardKey)
    const helperTime = await lastStart(deps.card)
    const startedSince = saved !== null && helperTime !== saved.helperTime && helperTime !== null
    const changes = await deps.card.read('handheld-changes.txt')
    const partsNewer = typeof changes === 'string' && changes.includes(CHANGE_LINE) && startedSince
    const helper = await deps.helper()
    const view = viewFor({
      requestText,
      answerText,
      changeLine: partsNewer,
      startedSince,
      connectedAddress: session.connected
    })
    const command = session.connected !== null && (await exists(configPath)) ? terminalCommand(deps.platform, configPath) : null
    return {
      view,
      needs: await needsFor(deps, partsNewer, helper),
      command,
      connected: session.connected,
      switchBlocked: helper === 'not-installed'
    }
  }

  /** Turn on or off. Off reuses the key line already on the card, so it works without ssh-keygen. */
  async function setWish(wish: SshWish, confirmed: boolean): Promise<{ ok: true } | { ok: false; reason: string }> {
    if (wish.kind === 'on') {
      if (confirmed !== true) return { ok: false, reason: 'Tick the box first.' }
      if ((await deps.helper()) === 'not-installed') return { ok: false, reason: 'Add the handheld app to the card first.' }
    }
    let keyLine: string | null = null
    if (wish.kind === 'off') {
      const existing = await deps.card.read('ssh-request.txt')
      if (typeof existing === 'string') {
        const parsed = parseRequest(existing)
        if (parsed.ok) keyLine = parsed.value.keyLine
      }
    }
    if (keyLine === null) {
      const made = await ensureKey(deps.dataDir, deps.platform, deps.run)
      if (!made.ok) return { ok: false, reason: keyProblem(made.reason) }
      keyLine = made.publicKey
    }
    const request = requestFor(wish, keyLine)
    if (!request.ok) return { ok: false, reason: 'The key could not be used.' }
    const written = await deps.card.writeRequest(request.value)
    if (!written.ok) return written
    // A new request ends any connection this session had, and any code waiting for a compare.
    session.connected = null
    session.pending = null
    await saveState(deps.dataDir, deps.cardKey, { requestAt: deps.now().toISOString(), helperTime: await lastStart(deps.card) })
    return { ok: true }
  }

  /**
   * Looks up the host key and compares it. The card's answer is compared whatever the address is (addresses change).
   * A key that differs from one saved for this address is shown as a warning and then compared; it is replaced only by accept().
   */
  async function check(typed: string | null): Promise<CheckResult> {
    const answerText = await deps.card.read('ssh-answer.txt')
    const answer = typeof answerText === 'string' ? parseAnswer(answerText) : null
    let address: string | null = typed
    if (address === null && answer && answer.ok && answer.value.state === 'on') address = answer.value.address
    if (address === null) return { stage: 'stop', message: 'Type the handheld address first.' }
    const checked = privateAddress(address)
    if (!checked.ok) return { stage: 'stop', message: checked.reason }
    const scan = await deps.run('ssh-keyscan', ['-t', 'ed25519', '-T', '5', checked.address], SCAN_TIMEOUT_MS)
    if (scan.code === 'missing') return { stage: 'stop', message: 'ssh-keyscan is not on this computer, so the host key cannot be checked. Install OpenSSH, then try again.' }
    if (scan.code !== 'ok') return { stage: 'stop', message: 'The handheld did not answer on the network. Check it is on and on the same Wi-Fi, then try again.' }
    const parsed = parseKeyscan(scan.stdout)
    if (!parsed.ok) return { stage: 'stop', message: parsed.reason }
    const fingerprint = fingerprintOf(parsed.keyBase64)
    const known = await readFile(knownPath, 'utf8').catch(() => null)
    const changed = known !== null && known.startsWith(`${checked.address} `) && !known.includes(parsed.keyBase64)
    let matched = false
    if (answer && answer.ok && answer.value.state === 'on' && answer.value.fingerprint !== null) {
      if (!fingerprintMatch(fingerprint, answer.value.fingerprint)) {
        return { stage: 'stop', message: 'The host key does not match what the handheld reported. Nothing was connected. Check the handheld, then start again.' }
      }
      matched = true
    }
    session.pending = { address: checked.address, keyBase64: parsed.keyBase64, fingerprint, shortCode: shortCodeOf(fingerprint), matched, changed }
    const message = changed
      ? 'The handheld host key has changed since you last connected. It may be a new system on the card, or another device at this address. Compare the code again before the new key is saved.'
      : null
    return { stage: 'compare', address: checked.address, shortCode: session.pending.shortCode, matched, changed, message }
  }

  /** The person has compared the code (or the card matched). Saves the key, writes our config, runs the fixed check. */
  async function accept(): Promise<{ stage: 'connected'; address: string } | { stage: 'stop'; message: string }> {
    const pending = session.pending
    if (pending === null) return { stage: 'stop', message: 'Check the connection first.' }
    if (!(await exists(keyPath))) return { stage: 'stop', message: 'The key is not on this computer. Turn the switch on again first.' }
    session.pending = null
    await saveKnownHost(deps.dataDir, pending.address, pending.keyBase64)
    const config = configText({ keyPath, knownHostsPath: knownPath, address: pending.address, platform: deps.platform })
    if (!config.ok) return { stage: 'stop', message: config.reason }
    await writeFile(configPath, config.text, { mode: 0o600 })
    const run = await deps.run('ssh', checkArgs(configPath), SSH_TIMEOUT_MS)
    if (run.code === 'ok') {
      session.connected = pending.address
      return { stage: 'connected', address: pending.address }
    }
    if (run.code === 'missing') return { stage: 'stop', message: 'ssh is not on this computer. Install OpenSSH, then try again.' }
    if (run.code === 'timeout') return { stage: 'stop', message: 'The handheld did not answer in time. Check the handheld is on.' }
    return { stage: 'stop', message: 'The connection did not work. The handheld may still be starting, or SSH is off there.' }
  }

  /** Deletes only our own key files, known hosts and config. The handheld keeps the old key until SSH is off there and it has started. */
  async function forget(): Promise<void> {
    await forgetKey(deps.dataDir)
    session.pending = null
    session.connected = null
  }

  return { status, setWish, check, accept, forget }
}
