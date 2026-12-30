/**
 * The Wi-Fi network file: writes tools/wifikeyfile.txt on the card, so the handheld joins the network at its next start.
 * The window sends the name and password once, to write. Nothing here logs them, returns them, or puts them in a message.
 * A kept network is filled in here by id: the window never gets its password.
 */
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import { currentNetwork, type ComputerNetwork } from '../../core/computer-wifi'
import { isKeptId, type KeptList, type KeptStore } from '../../core/known-networks'
import {
  defaultPasswordRunner,
  isPendingToken,
  nameProblem,
  outcomeWords,
  PendingPasswords,
  readComputerPassword,
  type PasswordRunner
} from '../../core/computer-password'
import { checkWifiInput, WIFI_FILE, WIFI_TITLE, wifiFileState, wifiWriteProblem, writeWifiFile, type WifiFileState } from '../../core/wifi-file'

const MAX_INPUT = 200

type Credentials = { ssid: string; pass: string; knownId: string | null; keep: boolean; fromToken: string | null }

/** What the main process needs to read this computer's own password. Tests pass fakes. */
export interface ComputerOptions {
  platform: string
  run: PasswordRunner
  env: NodeJS.ProcessEnv
  pending: PendingPasswords
}

const defaultComputer: ComputerOptions = { platform: process.platform, run: defaultPasswordRunner, env: process.env, pending: new PendingPasswords() }
type Read = { ok: true; value: Credentials } | { ok: false; problems: string[] }

/**
 * Reads what the window sent. Either a name and password typed now, or a kept network's id.
 * Anything that is not text is refused, and nothing is echoed back.
 */
async function credentialsFrom(args: unknown, kept: () => Promise<KeptStore>, pending: PendingPasswords): Promise<Read> {
  if (typeof args !== 'object' || args === null) return { ok: false, problems: ['Type the network name and the password.'] }
  const { ssid, pass, knownId, keep, computerToken } = args as Record<string, unknown>
  if (computerToken !== undefined && computerToken !== null) {
    // Read from this computer on a button press. The password is held in memory only, under a random token.
    const token = isPendingToken(computerToken) ? computerToken : null
    const slot = token === null ? null : pending.peek(token)
    if (token === null || slot === null) return { ok: false, problems: ['The password from this computer is no longer here. Press the button again.'] }
    return { ok: true, value: { ssid: slot.ssid, pass: slot.pass, knownId: null, keep: keep === true, fromToken: token } }
  }
  if (knownId !== undefined && knownId !== null) {
    if (!isKeptId(knownId)) return { ok: false, problems: ['That kept network is not on this computer any more.'] }
    const network = await (await kept()).find(knownId)
    if (network === null) return { ok: false, problems: ['That kept network is not on this computer any more.'] }
    return { ok: true, value: { ssid: network.name, pass: network.pass, knownId, keep: false, fromToken: null } }
  }
  if (typeof ssid !== 'string' || typeof pass !== 'string') return { ok: false, problems: ['Type the network name and the password.'] }
  if (ssid.length > MAX_INPUT || pass.length > MAX_INPUT) return { ok: false, problems: ['Type the network name and the password.'] }
  return { ok: true, value: { ssid, pass, knownId: null, keep: keep === true, fromToken: null } }
}

/** Says why the input or the card can't be used, before anything is written. Never repeats the password. */
async function problemsFor(context: ToolContext, input: Credentials): Promise<string[]> {
  const problems = checkWifiInput(input)
  if (problems.length === 0) {
    const cardProblem = await wifiWriteProblem(context.drive)
    if (cardProblem) problems.push(cardProblem)
  }
  return problems
}

export type KeepNote = 'kept' | 'not-kept' | 'none'

/** The actions, with the kept list passed in. The app passes the real one; tests pass a fake. */
export function wifiActions(kept: () => Promise<KeptStore>, computer: ComputerOptions = defaultComputer): Record<string, ToolAction> {
  const status: ToolAction = async (context): Promise<WifiFileState> => wifiFileState(context.drive)

  /** The name of the network this computer is on. Only the name. */
  const network: ToolAction = async (): Promise<ComputerNetwork> => currentNetwork(process.platform)

  /** The kept list: names and dates only, and whether keeping is possible at all. */
  const known: ToolAction = async (): Promise<KeptList> => (await kept()).list()

  const check: ToolAction = async (context, args) => {
    const read = await credentialsFrom(args, kept, computer.pending)
    if (!read.ok) return { problems: read.problems }
    const problems = await problemsFor(context, read.value)
    // The kept name is shown on the preview; the password never is.
    return { problems, file: WIFI_FILE, keptName: read.value.knownId ? read.value.ssid : null }
  }

  const write: ToolAction = async (context, args) => {
    const read = await credentialsFrom(args, kept, computer.pending)
    if (!read.ok) return { status: 'refused', problems: read.problems }
    const input = read.value
    const problems = await problemsFor(context, input)
    if (problems.length > 0) return { status: 'refused', problems }

    const outcome = await context.change(() => writeWifiFile(context.drive, { ssid: input.ssid, pass: input.pass }))
    const items = [{ name: WIFI_FILE, to: `tools/${WIFI_FILE}` }]
    if (outcome.status !== 'done') {
      // Failures are said in plain words only: the reason is a code from the change system, never the input.
      await context.record({ action: 'add', title: WIFI_TITLE, items, result: 'failed', reason: 'The file could not be written.' })
      return { status: 'failed', problems: ["The file couldn't be written. Nothing was kept. Check the card is still in, then try again."] }
    }
    await context.record({ action: 'add', title: WIFI_TITLE, items, result: 'done' })
    if (input.fromToken !== null) computer.pending.drop(input.fromToken)

    // The card is written. Keeping comes after, and a problem there never undoes the card write.
    const store = await kept().catch(() => null)
    let note: KeepNote = 'none'
    let why: string | null = null
    if (input.knownId !== null) {
      await store?.touch(input.knownId)
    } else if (input.keep && store) {
      const result = await store.keep(input.ssid, input.pass).catch(() => ({ status: 'not-kept' as const, why: 'The kept list could not be saved, so nothing was kept.' }))
      if (result.status === 'kept') note = 'kept'
      else {
        note = 'not-kept'
        why = result.why
      }
    } else if (input.keep) {
      note = 'not-kept'
      why = 'The kept list could not be opened, so nothing was kept.'
    }
    return { status: 'done', file: WIFI_FILE, keep: note, keepWhy: why }
  }

  /**
   * Reads this computer's own saved password for one network. Only on a button press. The window gets the name and a token,
   * never the password. A refusal or a problem is one plain sentence, and nothing is changed.
   */
  const fromComputer: ToolAction = async (_context, args) => {
    const given = typeof args === 'object' && args !== null ? (args as { name?: unknown }).name : undefined
    let name: string
    if (typeof given === 'string') {
      if (given.length > MAX_INPUT) return { status: 'refused', message: 'Type the network name.' }
      name = given
    } else {
      const here = await currentNetwork(computer.platform, async (file, argv) => {
        const r = await computer.run(file, argv)
        return r.code === 0 && !r.timedOut && !r.tooBig ? r.stdout : null
      })
      if (here.status !== 'found') return { status: 'needs-name', message: here.message }
      name = here.name
    }
    const problem = nameProblem(name)
    if (problem !== null) return { status: 'refused', message: problem }
    const outcome = await readComputerPassword(computer.platform, name, computer.run, computer.env)
    if (outcome.status !== 'found') return { status: 'refused', message: outcomeWords(outcome) }
    const problems = checkWifiInput({ ssid: name, pass: outcome.pass })
    if (problems.length > 0) {
      return { status: 'refused', message: `The password on this computer can't be used by the handheld, so none was filled in. ${problems[0]}` }
    }
    return { status: 'filled', name, token: computer.pending.put(name, outcome.pass) }
  }

  /** Forgets one kept network, after the window asks for a confirm. */
  const forget: ToolAction = async (_context, args) => {
    const id = typeof args === 'object' && args !== null ? (args as { knownId?: unknown }).knownId : undefined
    if (!isKeptId(id)) return { status: 'missing' }
    return { status: await (await kept()).forget(id) }
  }

  /** Forgets every kept network, after the window asks for a confirm. */
  const forgetAll: ToolAction = async () => {
    const count = await (await kept()).forgetAll()
    return count === 'unreadable' ? { status: 'unreadable' } : { status: 'forgotten', count }
  }

  return { status, network, known, check, write, fromComputer, forget, forgetAll }
}

export const tool: MainTool = {
  id: 'wifi-file',
  actions: wifiActions(async () => (await import('../known-vault')).keptStore())
}
