/**
 * Copy the handheld's saves to this computer over Wi-Fi (issue #127): the tool that joins the core (src/core/handheld-wifi-saves.ts)
 * to the card's answer file, the pairing record from "Let this computer connect" (#32), the vault and the window.
 *
 * Two steps: "look" finds the paired handheld and lists its saves (nothing is written); "copy" runs the plan that look made.
 * The window sends a plan id, never a path, and gets only plain words, counts and names from the handheld as text.
 */
import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { plainTitle } from '../../core/handheld-copies'
import { readSshText } from '../../core/handheld'
import { checkDrive } from '../../core/safety'
import { parseAnswer } from '../../core/ssh-access'
import {
  buildPlan,
  findPaired,
  HANDHELD_ROOTS,
  outcomeMessage,
  parseListing,
  parseStoredIndex,
  runCopy,
  sshLink,
  STORE_FOLDER,
  type CopyOutcome,
  type CopyPlan,
  type Link,
  type ListingParse,
  type PlanItem
} from '../../core/handheld-wifi-saves'
import { configText, CONFIG_NAME, KNOWN_HOSTS_NAME, privateAddress, sshDataDir } from '../../core/ssh-switch'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import { sendActions } from '../handheld-wifi-send'
import type { GameLink } from '../../core/handheld-wifi-games'

export const TITLE = 'Saves and games over Wi-Fi'
export const DEFAULT_PORT = 22
const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const SHOW_NAMES = 60

/** What the tool needs from the computer. Tests pass their own. */
export interface WifiSavesEnv {
  dataDir: string
  platform: string
  /** Makes the link for a config file. The real one runs ssh; tests pass a fake. */
  link(configPath: string): Link
  /** The games link for a config file. The real one runs ssh; tests pass a fake. Optional: the real one is used when absent. */
  games?(configPath: string): GameLink
  now(): Date
}

export function defaultEnv(): WifiSavesEnv {
  return {
    get dataDir() {
      return sshDataDir(app.getPath('userData'))
    },
    platform: process.platform,
    link: (configPath) => sshLink(configPath),
    now: () => new Date()
  } as WifiSavesEnv
}

interface StoredPlan {
  plan: CopyPlan
  vault: string
  configPath: string
  address: string
  port: number
  createdAt: number
}

/** The plans from "look", by id. A copy runs only a plan that this app made, and only once. */
const plans = new Map<string, StoredPlan>()
let running = false

function newPlanId(): string {
  return randomBytes(12).toString('hex')
}

function dropOldPlans(now: number): void {
  for (const [id, stored] of plans) {
    if (now - stored.createdAt > PLAN_MAX_AGE_MS) plans.delete(id)
  }
  while (plans.size >= PLAN_LIMIT) {
    const oldest = plans.keys().next().value
    if (oldest === undefined) break
    plans.delete(oldest)
  }
}

/** Writes the config and the known hosts line for the address the handheld reports, with the paired key. Nothing else. */
export async function pointConfigAt(env: WifiSavesEnv, address: string, port: number, keyBase64: string): Promise<{ ok: true; configPath: string } | { ok: false; message: string }> {
  const keyPath = join(env.dataDir, 'id_ed25519')
  const knownPath = join(env.dataDir, KNOWN_HOSTS_NAME)
  const configPath = join(env.dataDir, CONFIG_NAME)
  await mkdir(env.dataDir, { recursive: true })
  const host = port === DEFAULT_PORT ? address : `[${address}]:${port}`
  await writeFile(knownPath, `${host} ssh-ed25519 ${keyBase64}\n`, { mode: 0o600 })
  const config = configText({ keyPath, knownHostsPath: knownPath, address, platform: env.platform, ...(port === DEFAULT_PORT ? {} : { port }) })
  if (!config.ok) return { ok: false, message: config.reason }
  await writeFile(configPath, config.text, { mode: 0o600 })
  return { ok: true, configPath }
}

export async function knownHostsText(dataDir: string): Promise<string | null> {
  return readFile(join(dataDir, KNOWN_HOSTS_NAME), 'utf8').catch(() => null)
}

/** The address and port the handheld reported on the card, when it reported "on". */
export async function reportedAddress(context: ToolContext): Promise<{ address: string; port: number } | null> {
  const text = await readSshText(context.drive, 'ssh-answer.txt')
  if (typeof text !== 'string') return null
  const answer = parseAnswer(text)
  if (!answer.ok || answer.value.state !== 'on' || answer.value.address === null) return null
  return { address: answer.value.address, port: answer.value.port ?? DEFAULT_PORT }
}

function labelOf(root: string): string {
  return root.replace(/^\//, '')
}

/** One line per save to copy or to skip, plain text. The names are the handheld's own, shown as text only. */
function namesFor(plan: CopyPlan, action: PlanItem['action']): string[] {
  return plan.items
    .filter((item) => item.action === action)
    .slice(0, SHOW_NAMES)
    .map((item) => `${labelOf(item.root)}/${plainTitle(item.rel)}`)
}

/** The steps for "look": check the card, find the paired handheld, list its saves, build a plan. Writes nothing. */
async function look(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const safety = checkDrive(context.drive)
  if (!safety.ok) return { stage: 'stop', message: safety.reason }
  const typed = typeof args === 'object' && args !== null ? (args as { address?: unknown }).address : undefined
  if (typeof typed === 'string' && typed.length > 40) return { stage: 'stop', message: 'Type the handheld address as four numbers with dots, such as 192.168.1.20.' }
  let address: string | null = typeof typed === 'string' && typed.trim() !== '' ? typed.trim() : null
  let port = DEFAULT_PORT
  if (address === null) {
    const reported = await reportedAddress(context)
    if (reported === null) return { stage: 'stop', message: 'Type the handheld address first. The handheld has not reported one on this card yet.' }
    address = reported.address
    port = reported.port
  }
  const checked = privateAddress(address)
  if (!checked.ok) return { stage: 'stop', message: checked.reason }
  const link = env.link(join(env.dataDir, CONFIG_NAME))
  const found = await findPaired({ link, knownHostsText: await knownHostsText(env.dataDir), address: checked.address, port })
  if (!found.ok) return { stage: 'stop', message: found.message }

  const point = await pointConfigAt(env, found.address, found.port, found.keyBase64)
  if (!point.ok) return { stage: 'stop', message: point.message }
  const realLink = env.link(point.configPath)

  const listings: ListingParse[] = []
  const notes: string[] = []
  const folders: string[] = []
  for (const root of HANDHELD_ROOTS) {
    const out = await realLink.list(root, new AbortController().signal)
    if (!out.ok) {
      if (out.reason === 'link') return { stage: 'stop', message: 'The connection to the handheld dropped while the saves were being listed. Nothing was copied. Try again.' }
      if (out.reason === 'too-big') return { stage: 'stop', message: 'The list of saves on the handheld is too big to read in one go. Nothing was copied.' }
      notes.push(`${labelOf(root)} could not be read on the handheld, so its saves are not in the list.`)
      continue
    }
    if (!out.partial) folders.push(root)
    else notes.push(`Some folders in ${labelOf(root)} could not be read, so some saves may be missing from the list.`)
    listings.push(parseListing(out.data, root))
  }
  const vault = context.vault
  const index = parseStoredIndex(await readStoredIndex(vault), HANDHELD_ROOTS)
  if (index === null) return { stage: 'stop', message: 'The list of copies on this computer can’t be read, so nothing was copied. Nothing was changed.' }
  const plan = buildPlan(listings, index, notes)
  if ('refused' in plan) return { stage: 'stop', message: plan.refused }

  const now = env.now().getTime()
  dropOldPlans(now)
  const id = newPlanId()
  plans.set(id, { plan, vault, configPath: point.configPath, address: found.address, port: found.port, createdAt: now })
  return {
    stage: 'preview',
    planId: id,
    address: found.address,
    shortCode: found.shortCode,
    counts: plan.counts,
    bytesToCopy: plan.bytesToCopy,
    skipped: Object.entries(plan.skipped).map(([why, n]) => ({ why, n })),
    notes: plan.notes,
    toCopy: namesFor(plan, 'copy'),
    alreadyThere: namesFor(plan, 'unchanged').length,
    tooBig: namesFor(plan, 'too-big'),
    folders: folders.map(labelOf)
  }
}

async function readStoredIndex(vault: string): Promise<unknown> {
  const path = join(vault, STORE_FOLDER, 'index.json')
  const info = await stat(path).catch(() => null)
  if (info === null) return { format: 1, saves: {} }
  if (!info.isFile() || info.size > 64 * 1024 * 1024) return null
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

/** The steps for "copy": only a plan made by look, once, and only while nothing else is copying. */
async function copy(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const id = typeof args === 'object' && args !== null ? (args as { planId?: unknown }).planId : undefined
  if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) return { status: 'refused', message: 'Look at the saves first, then copy.' }
  const stored = plans.get(id)
  plans.delete(id)
  if (!stored || env.now().getTime() - stored.createdAt > PLAN_MAX_AGE_MS) return { status: 'refused', message: 'That list is out of date. Look at the saves again.' }
  if (running) return { status: 'refused', message: 'A copy is already running.' }
  running = true
  let outcome: CopyOutcome | { refused: string }
  try {
    const link = env.link(stored.configPath)
    outcome = await runCopy({
      vault: stored.vault,
      plan: stored.plan,
      link,
      signal: context.signal,
      progress: (done, total) => context.progress(done, total),
      roots: HANDHELD_ROOTS
    })
  } catch {
    outcome = { refused: 'The copy stopped on this computer. Nothing else was changed.' }
  } finally {
    running = false
  }
  if ('refused' in outcome) {
    await context.record({ action: 'copy', title: TITLE, items: [], result: 'failed', reason: outcome.refused })
    return { status: 'refused', message: outcome.refused }
  }
  const ok = outcome.status === 'done'
  await context.record({
    action: 'copy',
    title: `${TITLE}: ${outcome.copied} saved from the handheld`,
    items: [],
    result: ok ? 'done' : 'failed',
    ...(ok ? {} : { reason: outcome.message })
  })
  return { status: outcome.status, message: outcomeMessage(outcome), copied: outcome.copied, failed: outcome.failed, changed: outcome.changed }
}

/** What the window shows first: the reported address, and whether this computer has a pairing at all. Reads only. */
async function status(context: ToolContext, env: WifiSavesEnv): Promise<unknown> {
  const reported = await reportedAddress(context)
  const paired = (await knownHostsText(env.dataDir)) !== null
  return { reportedAddress: reported?.address ?? null, paired }
}

export function wifiActions(env: WifiSavesEnv): Record<string, ToolAction> & { status: ToolAction; look: ToolAction; copy: ToolAction } {
  return {
    status: (context) => status(context, env),
    look: (context, args) => look(context, env, args),
    copy: (context, args) => copy(context, env, args),
    ...sendActions(env)
  }
}

export const tool: MainTool = {
  id: 'handheld-wifi-saves',
  actions: wifiActions({
    get dataDir() {
      return sshDataDir(app.getPath('userData'))
    },
    platform: process.platform,
    link: (configPath) => sshLink(configPath),
    now: () => new Date()
  } as WifiSavesEnv)
}
