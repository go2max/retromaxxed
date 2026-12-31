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
import {
  compareGo,
  compareLook,
  goMessage,
  listWrites,
  readRecord,
  sshWriteLink,
  undoRecord,
  type CompareRow,
  type RowResult,
  type WriteLink
} from '../../core/handheld-wifi-compare'
import { loadIndex, locked, storeDirs } from '../../core/handheld-wifi-saves'
import { sshScreenLink, takePicture, type OpenScreenLink } from '../../core/handheld-screen-reader'
import { LIVE_STOPPED, liveView, type LiveShown } from '../../core/handheld-screen-live'
import type { Turn } from '../../core/handheld-screen-picture'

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
  /** The write link for a config file (Compare saves). The real one runs ssh; tests pass a fake. */
  writes?(configPath: string): WriteLink
  /** The games link for a config file. The real one runs ssh; tests pass a fake. Optional: the real one is used when absent. */
  games?(configPath: string): GameLink
  /** The screen reader's link for a config file (Take a picture, live view). The real one runs ssh; tests pass a fake. Optional. */
  screen?: OpenScreenLink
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

/**
 * Finds the paired handheld for the address typed, or else the one on the card, and points the config at it. The same
 * checks for Look, Copy and Compare: the card first, then the host key, then the config. Writes only the pairing files.
 */
export async function pairedHandheld(context: ToolContext, env: WifiSavesEnv, typedAddress: unknown): Promise<{ ok: true; configPath: string; address: string; port: number; shortCode: string; link: Link } | { ok: false; message: string }> {
  const safety = checkDrive(context.drive)
  if (!safety.ok) return { ok: false, message: safety.reason }
  const typed = typedAddress
  if (typeof typed === 'string' && typed.length > 40) return { ok: false, message: 'Type the handheld address as four numbers with dots, such as 192.168.1.20.' }
  let address: string | null = typeof typed === 'string' && typed.trim() !== '' ? typed.trim() : null
  let port = DEFAULT_PORT
  if (address === null) {
    const reported = await reportedAddress(context)
    if (reported === null) return { ok: false, message: 'Type the handheld address first. The handheld has not reported one on this card yet.' }
    address = reported.address
    port = reported.port
  }
  const checked = privateAddress(address)
  if (!checked.ok) return { ok: false, message: checked.reason }
  const link = env.link(join(env.dataDir, CONFIG_NAME))
  const found = await findPaired({ link, knownHostsText: await knownHostsText(env.dataDir), address: checked.address, port })
  if (!found.ok) return { ok: false, message: found.message }
  const point = await pointConfigAt(env, found.address, found.port, found.keyBase64)
  if (!point.ok) return { ok: false, message: point.message }
  return { ok: true, configPath: point.configPath, address: found.address, port: found.port, shortCode: found.shortCode, link: env.link(point.configPath) }
}

/** The steps for "look": check the card, find the paired handheld, list its saves, build a plan. Writes nothing. */
async function look(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const typed = typeof args === 'object' && args !== null ? (args as { address?: unknown }).address : undefined
  const paired = await pairedHandheld(context, env, typed)
  if (!paired.ok) return { stage: 'stop', message: paired.message }
  const found = { address: paired.address, port: paired.port, shortCode: paired.shortCode }
  const realLink = paired.link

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
  plans.set(id, { plan, vault, configPath: paired.configPath, address: found.address, port: found.port, createdAt: now })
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

/* ---- A picture of the handheld's screen (issue #358, first step). Nothing is kept on the card or sent. ---- */

const PICTURE_KEEP_MS = 10 * 60 * 1000
/** The last picture, kept only in memory so "Save as PNG" can write it. It is replaced by the next picture. */
let lastPicture: { png: Buffer; createdAt: number } | null = null
let pictureRunning = false
const TURN_STEPS: readonly number[] = [0, 90, 180, 270]

function turnArg(args: unknown): Turn | null {
  const extra = typeof args === 'object' && args !== null ? (args as { turn?: unknown }).turn : 0
  return typeof extra === 'number' && TURN_STEPS.includes(extra) ? (extra as Turn) : null
}

/** The last picture is kept for "Save as PNG" (ten minutes). Each live picture replaces it. */
function keepPicture(png: Buffer, now: number): void {
  lastPicture = { png, createdAt: now }
}

async function screenTake(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const turn = turnArg(args)
  if (turn === null) return { status: 'refused', message: 'Turn the picture by quarter turns only.' }
  if (pictureRunning || liveView.running) return { status: 'refused', message: 'A picture is already being taken, or the live view is on.' }
  const paired = await pairedHandheld(context, env, undefined)
  if (!paired.ok) return { status: 'stop', message: paired.message }
  pictureRunning = true
  let out
  try {
    const link = (env.screen ?? sshScreenLink)(paired.configPath, context.signal)
    out = await takePicture({ link, extraTurn: turn })
  } catch {
    out = { ok: false as const, message: 'The picture stopped on this computer. Nothing was changed.' }
  } finally {
    pictureRunning = false
  }
  if (!out.ok) {
    lastPicture = null
    return { status: 'stop', message: out.message }
  }
  keepPicture(out.png, env.now().getTime())
  return { status: 'picture', png: out.png.toString('base64'), width: out.width, height: out.height, turn: out.turn, blended: out.blended, notes: out.notes }
}

/** Starts the live view: the same reader, one open link, one picture at a time. The window polls `live-status`. */
async function liveStart(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const turn = turnArg(args)
  if (turn === null) return { status: 'refused', message: 'Turn the picture by quarter turns only.' }
  if (pictureRunning || liveView.running) return { status: 'refused', message: 'A picture is already being taken, or the live view is on.' }
  const paired = await pairedHandheld(context, env, undefined)
  if (!paired.ok) return { status: 'stop', message: paired.message }
  const started = liveView.start({
    open: env.screen ?? sshScreenLink,
    configPath: paired.configPath,
    turn,
    now: () => env.now().getTime(),
    onShown: (shown: LiveShown) => keepPicture(shown.png, env.now().getTime())
  })
  return started ? { status: 'started' } : { status: 'refused', message: 'The live view is already on.' }
}

async function liveStatus(env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const since = typeof args === 'object' && args !== null ? (args as { since?: unknown }).since : 0
  const seen = typeof since === 'number' && Number.isSafeInteger(since) && since >= 0 ? since : 0
  const snap = liveView.snapshot(seen, env.now().getTime())
  const shown = snap.shown
  return {
    status: 'live',
    running: snap.running,
    message: snap.message,
    note: snap.note,
    count: snap.count,
    rate: snap.rate,
    remainingSeconds: Math.ceil(snap.remainingMs / 1000),
    seq: snap.seq,
    picture: shown ? { seq: shown.seq, png: shown.png.toString('base64'), width: shown.width, height: shown.height, notes: shown.notes, blended: shown.blended } : null
  }
}

/** Stops the live view, if it is on. Called by the window on Stop, when it closes, and when the app quits. */
export function stopLiveView(): void {
  liveView.stop()
}

function stopLivePicture(): { status: 'stopped'; message: string } {
  liveView.stop()
  return { status: 'stopped', message: LIVE_STOPPED }
}

/** Writes the last picture where the person chooses. The window never gets a path. */
async function screenSave(context: ToolContext, env: WifiSavesEnv): Promise<unknown> {
  if (lastPicture === null || env.now().getTime() - lastPicture.createdAt > PICTURE_KEEP_MS) {
    lastPicture = null
    return { status: 'refused', message: 'Take a picture first, then save it.' }
  }
  const path = await context.askSave('handheld-screen.png', ['png'])
  if (path === null) return { status: 'cancelled', message: 'Nothing was saved.' }
  await writeFile(path, lastPicture.png)
  return { status: 'saved', message: 'The picture is saved. Nothing else was kept or sent.' }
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

/* ---- Compare saves (issue #127, last step): one answer per save, and a preview before any change ---- */

interface ComparePlanStored {
  rows: CompareRow[]
  vault: string
  configPath: string
  address: string
  createdAt: number
}

const comparePlans = new Map<string, ComparePlanStored>()
const COMPARE_ROW_LIMIT = 400

function newCompareId(): string {
  return randomBytes(12).toString('hex')
}

/** One line for the window: the save's name as text, and what was done with it. */
const RESULT_WORDS: Record<RowResult, string> = {
  copied: 'copied to this computer',
  written: 'put on the handheld',
  unconfirmed: 'could not be checked on the handheld. Look again before anything else',
  changed: 'changed on the handheld since the preview, so not replaced',
  running: 'not put: a game is running, or it could not be told',
  'link-lost': 'not finished: the connection dropped. The old save is still there',
  stopped: 'not finished: Stop was pressed. The old save is still there',
  failed: 'not done: it could not be checked. Nothing was replaced',
  'not-chosen': 'left alone: no choice was made',
  'not-done': 'not started: an earlier step did not finish'
}

async function compareLookAction(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const typed = typeof args === 'object' && args !== null ? (args as { address?: unknown }).address : undefined
  const includeStates = typeof args === 'object' && args !== null && (args as { includeStates?: unknown }).includeStates === true
  const paired = await pairedHandheld(context, env, typed)
  if (!paired.ok) return { stage: 'stop', message: paired.message }
  const listings: ListingParse[] = []
  const notes: string[] = []
  for (const root of HANDHELD_ROOTS) {
    const out = await paired.link.list(root, new AbortController().signal)
    if (!out.ok) {
      if (out.reason === 'link') return { stage: 'stop', message: 'The connection to the handheld dropped while the saves were being listed. Nothing was changed. Try again.' }
      if (out.reason === 'too-big') return { stage: 'stop', message: 'The list of saves on the handheld is too big to read in one go. Nothing was changed.' }
      notes.push(`${labelOf(root)} could not be read on the handheld, so its saves are not compared.`)
      continue
    }
    if (out.partial) notes.push(`Some folders in ${labelOf(root)} could not be read, so some saves may be missing from the comparison.`)
    listings.push(parseListing(out.data, root))
  }
  const index = parseStoredIndex(await readStoredIndex(context.vault), HANDHELD_ROOTS)
  if (index === null) return { stage: 'stop', message: 'The list of copies on this computer can’t be read, so nothing was compared. Nothing was changed.' }
  const found = await compareLook({ link: paired.link, listings, index, includeStates, signal: context.signal })
  if (!found.ok) {
    return { stage: 'stop', message: found.reason === 'stopped' ? 'The comparison was stopped. Nothing was changed.' : 'The connection to the handheld dropped while the saves were being compared. Nothing was changed. Try again.' }
  }
  const wl = (env.writes ?? sshWriteLink)(paired.configPath)
  const busy = await wl.busy(context.signal)
  const game = busy === 'idle' ? 'none' : busy === 'running' ? 'running' : 'unknown'
  const now = env.now().getTime()
  for (const [oldId, stored] of comparePlans) if (now - stored.createdAt > PLAN_MAX_AGE_MS) comparePlans.delete(oldId)
  const id = newCompareId()
  const rows = found.rows.slice(0, COMPARE_ROW_LIMIT)
  if (found.rows.length > COMPARE_ROW_LIMIT) notes.push(`Only the first ${COMPARE_ROW_LIMIT} saves are in this list. Look again after the first ones are done.`)
  comparePlans.set(id, { rows, vault: context.vault, configPath: paired.configPath, address: paired.address, createdAt: now })
  const names = (answer: CompareRow['answer']) => rows.filter((r) => r.answer === answer).map((r) => ({ id: r.id, name: `${labelOf(r.root)}/${plainTitle(r.rel)}`, bytes: r.bytes }))
  return {
    stage: 'preview',
    planId: id,
    address: paired.address,
    shortCode: paired.shortCode,
    game,
    counts: { same: rows.filter((r) => r.answer === 'same').length, handheldNewer: names('handheld-newer').length, computerNewer: names('computer-newer').length, both: names('both').length, notChecked: names('not-checked').length },
    sameCount: rows.filter((r) => r.answer === 'same').length,
    handheldNewer: names('handheld-newer'),
    computerNewer: names('computer-newer'),
    both: names('both'),
    notChecked: names('not-checked').map((n) => n.name),
    leftOut: found.leftOut,
    computerOnly: found.computerOnly,
    notes: [...notes, ...found.notes]
  }
}

async function compareGoAction(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const body = typeof args === 'object' && args !== null ? (args as { planId?: unknown; choices?: unknown }) : {}
  const id = body.planId
  if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) return { status: 'refused', message: 'Compare the saves first, then press Yes.' }
  const stored = comparePlans.get(id)
  comparePlans.delete(id)
  if (!stored || env.now().getTime() - stored.createdAt > PLAN_MAX_AGE_MS) return { status: 'refused', message: 'That comparison is out of date. Compare the saves again.' }
  const choices: Record<string, string> = {}
  const known = new Set(stored.rows.filter((r) => r.answer === 'both').map((r) => r.id))
  if (typeof body.choices === 'object' && body.choices !== null) {
    for (const [rowId, value] of Object.entries(body.choices as Record<string, unknown>)) {
      if (!known.has(rowId)) return { status: 'refused', message: 'One choice does not match a save in the list. Compare the saves again.' }
      if (value !== 'handheld' && value !== 'computer') return { status: 'refused', message: 'Choose the handheld or this computer for each save that changed on both sides.' }
      choices[rowId] = value
    }
  }
  if (running) return { status: 'refused', message: 'A copy is already running.' }
  running = true
  let out
  try {
    out = await compareGo({
      vault: stored.vault,
      rows: stored.rows,
      choices,
      link: env.link(stored.configPath),
      wl: (env.writes ?? sshWriteLink)(stored.configPath),
      signal: context.signal,
      progress: (done, total) => context.progress(done, total),
      roots: HANDHELD_ROOTS
    })
  } catch {
    out = { status: 'refused' as const, results: {}, recordIds: {}, copy: null, refused: 'The comparison stopped on this computer. Look at the handheld and this computer before trying again.' }
  } finally {
    running = false
  }
  const message = goMessage(out)
  const lines = stored.rows
    .filter((r) => out.results[r.id] !== undefined)
    .map((r) => ({ name: `${labelOf(r.root)}/${plainTitle(r.rel)}`, result: RESULT_WORDS[out.results[r.id] as RowResult], recordId: out.recordIds[r.id] ?? null }))
  const done = out.status === 'done' && Object.values(out.results).every((r) => r === 'copied' || r === 'written' || r === 'not-chosen')
  await context.record({ action: 'copy', title: `${TITLE}: compare saves`, items: [], result: done ? 'done' : 'failed', ...(done ? {} : { reason: message }) })
  return { status: out.status, message, lines }
}

/** Puts a kept version back on the handheld, with the same steps as a put. Needs the handheld to answer now. */
async function compareUndoAction(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const body = typeof args === 'object' && args !== null ? (args as { recordId?: unknown; address?: unknown }) : {}
  const id = body.recordId
  if (typeof id !== 'string' || !/^\d{8}-\d{6}-[0-9a-f]{6}$/.test(id)) return { status: 'refused', message: 'Choose a put from the list to undo.' }
  const record = await readRecord(context.vault, id)
  if (record === null) return { status: 'refused', message: 'That record can’t be read, so nothing was undone.' }
  if (record.state !== 'written' && record.state !== 'pending') return { status: 'refused', message: 'That put is already undone, or was not finished.' }
  const paired = await pairedHandheld(context, env, body.address)
  if (!paired.ok) return { status: 'refused', message: paired.message }
  if (running) return { status: 'refused', message: 'A copy is already running.' }
  running = true
  let message: string
  let ok = false
  try {
    const dirs = await storeDirs(context.vault)
    if (dirs === null) message = 'The copy folder on this computer could not be used. Nothing was changed.'
    else {
      const result = await locked(dirs.root, async () => {
        const index = await loadIndex(dirs.root, HANDHELD_ROOTS)
        if (index === null) return null
        const wl = (env.writes ?? sshWriteLink)(paired.configPath)
        return undoRecord({ dirs, index, link: paired.link, wl, signal: context.signal, now: () => env.now() }, record)
      })
      if (result === null) message = 'The list of copies on this computer can’t be read. Nothing was changed.'
      else if (result.outcome === 'written') {
        ok = true
        message = 'The kept save is back on the handheld.'
      } else if (result.outcome === 'undone-already') message = 'That put is already undone.'
      else if (result.outcome === 'changed') message = 'The save on the handheld changed since that put, so it was not put back. Nothing was changed.'
      else if (result.outcome === 'running') message = 'A game is running on the handheld, or it could not be told. Close it first. Nothing was changed.'
      else if (result.outcome === 'unconfirmed') message = 'The save could not be checked on the handheld after the put back. Look at it before anything else. The kept copy is still on this computer.'
      else message = 'The put back did not finish. The save is either the old one or the one that was put back. Try again.'
    }
  } catch {
    message = 'The put back stopped on this computer. Nothing else was changed.'
  } finally {
    running = false
  }
  await context.record({ action: 'undo', title: `${TITLE}: put back a kept save`, items: [], result: ok ? 'done' : 'failed', ...(ok ? {} : { reason: message }) })
  return { status: ok ? 'done' : 'refused', message }
}

async function compareWritesAction(context: ToolContext): Promise<unknown> {
  const writes = await listWrites(context.vault)
  return { writes: writes.map((w) => ({ id: w.id, name: `${labelOf(w.root)}/${plainTitle(w.rel)}`, at: w.at, state: w.state, canUndo: w.canUndo })) }
}

export function wifiActions(env: WifiSavesEnv): Record<string, ToolAction> & { status: ToolAction; look: ToolAction; copy: ToolAction } {
  return {
    status: (context) => status(context, env),
    look: (context, args) => look(context, env, args),
    copy: (context, args) => copy(context, env, args),
    'compare-look': (context, args) => compareLookAction(context, env, args),
    'compare-go': (context, args) => compareGoAction(context, env, args),
    'compare-undo': (context, args) => compareUndoAction(context, env, args),
    'compare-list': (context) => compareWritesAction(context),
    'screen-take': (context, args) => screenTake(context, env, args),
    'live-start': (context, args) => liveStart(context, env, args),
    'live-status': (context, args) => liveStatus(env, args),
    'live-stop': () => Promise.resolve(stopLivePicture()),
    'screen-save': (context) => screenSave(context, env),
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
