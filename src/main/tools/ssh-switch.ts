/**
 * "Let this computer connect" (SSH): the tool that joins the SSH steps (src/core/ssh-switch-flow.ts) to the window,
 * the card and the app's data folder. Nothing it returns or records holds key text: only addresses, short codes,
 * plain words and the request file's name.
 */
import { app } from 'electron'
import { fingerprintOf as cardFingerprint } from '../../core/save-vault'
import { defaultRun, sshDataDir, type Run } from '../../core/ssh-switch'
import { makeFlow, type CardPort, type HelperState, type SshSession, type StatusResult } from '../../core/ssh-switch-flow'
import { installHelper, readHandheld, readSshText, readWifiCheck, saveSshRequest, SSH_REQUEST_FILE } from '../../core/handheld'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { SshWish } from '../../core/ssh-access'

const TITLE = 'Let this computer connect'

/** One session per card, by drive id: a code waiting for a compare, and a connection checked here. */
const sessions = new Map<string, SshSession>()

export function sessionFor(driveId: string): SshSession {
  let session = sessions.get(driveId)
  if (!session) {
    session = { pending: null, connected: null }
    sessions.set(driveId, session)
  }
  return session
}

/** What the tool needs from the computer. Tests pass their own. */
export interface SshToolEnv {
  dataDir: string
  platform: string
  run: Run
  now(): Date
}

export function defaultEnv(): SshToolEnv {
  return { dataDir: sshDataDir(app.getPath('userData')), platform: process.platform, run: defaultRun, now: () => new Date() }
}

function confirmedFrom(args: unknown): boolean {
  return typeof args === 'object' && args !== null && (args as { confirmed?: unknown }).confirmed === true
}

function addressFrom(args: unknown): string | null {
  if (typeof args !== 'object' || args === null) return null
  const { address } = args as { address?: unknown }
  if (typeof address !== 'string' || address.length > 40) return null
  return address.trim() === '' ? null : address
}

/** The steps for one call, for this card. The card port records every write in the ledger, never with key text. */
export function flowFor(context: ToolContext, env: SshToolEnv, wish: 'on' | 'off' | null = null) {
  const drive = context.drive
  const card: CardPort = {
    read: (name) => readSshText(drive, name),
    writeRequest: async (text) => {
      const outcome = await context.change(() => saveSshRequest(drive, text))
      await context.record({
        action: 'add',
        title: `${TITLE}: ${wish === 'off' ? 'turn off' : 'turn on'}`,
        items: [{ name: SSH_REQUEST_FILE, to: `rk3326-studio/${SSH_REQUEST_FILE}` }],
        result: outcome.status === 'done' ? 'done' : 'failed',
        ...(outcome.status === 'done' ? {} : { reason: 'The request file could not be written.' })
      })
      return outcome.status === 'done' ? { ok: true as const } : { ok: false as const, reason: 'The file could not be written.' }
    }
  }
  return makeFlow({
    session: sessionFor(drive.id),
    cardKey: cardFingerprint(drive) ?? drive.id,
    dataDir: env.dataDir,
    platform: env.platform,
    run: env.run,
    card,
    wifi: async () => {
      const view = await readWifiCheck(drive)
      return view.kind === 'answer' ? view.state : view.kind === 'unreadable' ? 'unknown' : 'not-checked'
    },
    helper: async (): Promise<HelperState> => (await readHandheld(drive, { refreshThemes: false })).helper,
    now: env.now
  })
}

/** The actions, for a given computer environment. The window only sends ids, checkboxes and typed addresses. */
export function sshActions(env: SshToolEnv): Record<string, ToolAction> {
  const status: ToolAction = async (context): Promise<StatusResult> => flowFor(context, env).status()

  const on: ToolAction = async (context, args) => {
    if (!confirmedFrom(args)) return { ok: false, reason: 'Tick the box first.' }
    const result = await flowFor(context, env, 'on').setWish({ kind: 'on' }, true)
    return result
  }

  const off: ToolAction = async (context) => flowFor(context, env, 'off').setWish({ kind: 'off' } as SshWish, true)

  const check: ToolAction = async (context, args) => flowFor(context, env).check(addressFrom(args))

  const accept: ToolAction = async (context) => flowFor(context, env).accept()

  /** Forgets only our own key files. The window asks first. */
  const forget: ToolAction = async (context, args) => {
    if (!confirmedFrom(args)) return { ok: false, message: 'Confirm first.' }
    await flowFor(context, env).forget()
    return { ok: true }
  }

  /** The handheld app, added (or updated) only after the person said yes in the window. */
  const addHelper: ToolAction = async (context, args) => {
    if (!confirmedFrom(args)) return { status: 'refused', problems: ['Say yes first.'] }
    const outcome = await context.change(() => installHelper(context.drive))
    await context.record({
      action: 'helper',
      title: 'RK3326 Studio app on the handheld card',
      items: [],
      result: outcome.status === 'done' ? 'done' : 'failed',
      ...(outcome.status === 'done' ? {} : { reason: 'The handheld app could not be added.' })
    })
    return outcome.status === 'done' ? { status: 'done' } : { status: 'failed' }
  }

  return { status, on, off, check, accept, forget, addHelper }
}

export const tool: MainTool = {
  id: 'ssh-switch',
  actions: sshActions(defaultEnvLazy())
}

/** The Electron folder is looked up when an action runs, not when the module loads. */
function defaultEnvLazy(): SshToolEnv {
  return {
    get dataDir() {
      return sshDataDir(app.getPath('userData'))
    },
    platform: process.platform,
    run: defaultRun,
    now: () => new Date()
  } as SshToolEnv
}
