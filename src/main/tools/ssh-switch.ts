/**
 * "Let this computer connect" (SSH): the tool that joins the SSH steps (src/core/ssh-switch-flow.ts) to the window,
 * the card and the app's data folder. Nothing it returns or records holds key text: only the address, the short
 * code, plain words, and the request file's name.
 */
import { app } from 'electron'
import { defaultRun, sshDataDir } from '../../core/ssh-switch'
import { makeFlow, type CardPort, type SshSession, type StatusResult } from '../../core/ssh-switch-flow'
import { installHelper, readHandheld, readSshText, readWifiCheck, saveSshRequest, SSH_REQUEST_FILE } from '../../core/handheld'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { SshWish } from '../../core/ssh-access'

const TITLE = 'Let this computer connect (SSH)'
const session: SshSession = { pending: null, connected: null }

function confirmedFrom(args: unknown): boolean {
  return typeof args === 'object' && args !== null && (args as { confirmed?: unknown }).confirmed === true
}

function addressFrom(args: unknown): string | null {
  if (typeof args !== 'object' || args === null) return null
  const { address } = args as { address?: unknown }
  if (typeof address !== 'string' || address.length > 40) return null
  return address.trim() === '' ? null : address
}

/** The steps for this call. Built fresh each time: the card and the busy flag belong to the call. */
function flowFor(context: ToolContext, record: (ok: boolean) => Promise<void>) {
  const card: CardPort = {
    read: (name) => readSshText(context.drive, name),
    write: async (text) => {
      const outcome = await context.change(() => saveSshRequest(context.drive, text))
      await record(outcome.status === 'done')
      return outcome.status === 'done' ? { ok: true as const } : { ok: false as const, reason: 'The file could not be written.' }
    }
  }
  return makeFlow({
    session,
    dataDir: sshDataDir(app.getPath('userData')),
    platform: process.platform,
    run: defaultRun,
    card,
    wifi: async () => {
      const view = await readWifiCheck(context.drive)
      return view.kind === 'answer' ? view.state : view.kind === 'unreadable' ? 'unknown' : 'not-checked'
    },
    helper: async () => (await readHandheld(context.drive, { refreshThemes: false })).helper,
    now: () => new Date()
  })
}

/** One ledger line per change to the card. It says what changed, never a key. */
function recorder(context: ToolContext, wish: SshWish['kind']) {
  return async (ok: boolean) => {
    const items = [{ name: SSH_REQUEST_FILE, to: `rk3326-studio/${SSH_REQUEST_FILE}` }]
    const reason = ok ? undefined : 'The request file could not be written.'
    await context.record({
      action: 'add',
      title: `${TITLE}: ${wish === 'on' ? 'turn on' : 'turn off'}`,
      items,
      result: ok ? 'done' : 'failed',
      ...(reason ? { reason } : {})
    })
  }
}

const status: ToolAction = async (context): Promise<StatusResult> => flowFor(context, async () => {}).status()

async function setWish(context: ToolContext, wish: SshWish, confirmed: boolean) {
  const record = recorder(context, wish.kind)
  return flowFor(context, record).setWish(wish, confirmed)
}

const on: ToolAction = async (context, args) => {
  if (!confirmedFrom(args)) return { ok: false, message: 'Tick the box first.' }
  return setWish(context, { kind: 'on' }, true)
}

const off: ToolAction = async (context) => setWish(context, { kind: 'off' }, true)

const check: ToolAction = async (context, args) => flowFor(context, async () => {}).check(addressFrom(args))

const accept: ToolAction = async (context) => flowFor(context, async () => {}).accept()

/** Forgets only our own key files. The window asks first. */
const forget: ToolAction = async (context, args) => {
  if (!confirmedFrom(args)) return { ok: false, message: 'Confirm first.' }
  await flowFor(context, async () => {}).forget()
  return { ok: true }
}

/** The handheld app, added only after the person said yes in the window. */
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

export const tool: MainTool = {
  id: 'ssh-switch',
  actions: { status, on, off, check, accept, forget, addHelper }
}
