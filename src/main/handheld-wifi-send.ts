/**
 * Send games from this computer to the paired handheld over Wi-Fi (issue #127, the games step). Joins the core
 * (src/core/handheld-wifi-games.ts) and the import plan (src/core/game-import.ts) to the pairing from "Let this
 * computer connect" (#32), the vault and the window. Its actions are the second part of the "Copy saves over Wi-Fi"
 * tool (see handheld-wifi-saves.ts).
 *
 * Steps: "send-open" pairs with the handheld and reads the free space of its two games folders (nothing is written);
 * "send-pick" reads the files the person chose here and makes the preview; "send-plan" plans again with the console
 * choices the person made; "send-go" lists and measures the handheld again and sends only what was previewed.
 *
 * The window sends ids and choices, never paths. Computer paths stay here. Names are shown as plain text.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { consoleInfo, consoleName } from '../core/consoles'
import { consolesForExt, folderReason, MAX_IMPORT_FILES, MAX_SHEET_BYTES, planImport, type ImportPlan, type IncomingFile } from '../core/game-import'
import {
  clearOldTemps,
  existingKeys,
  rootLabel,
  sendFiles,
  sshGames,
  tempNameFor,
  writeSendRecord,
  type GameFile,
  type GameLink,
  type SendRecord,
  type StagedFile
} from '../core/handheld-wifi-games'
import { findPaired, HANDHELD_ROOTS } from '../core/handheld-wifi-saves'
import { CONFIG_NAME, privateAddress } from '../core/ssh-switch'
import { checkDrive } from '../core/safety'
import { kindOfName } from '../core/safe-check'
import type { ToolAction, ToolContext } from '../core/tool-types'
import { gateFile } from './safe-files-gate'
import { completeFor, COMPLETE_KINDS } from './tools/game-importer'
import { DEFAULT_PORT, knownHostsText, pointConfigAt, reportedAddress, TITLE, type WifiSavesEnv } from './tools/handheld-wifi-saves'

const SESSION_MAX_AGE_MS = 60 * 60 * 1000
const SESSION_LIMIT = 6
const EXT = /^\.[a-z0-9]{1,12}$/
const FOLDER = /^[a-z0-9_.-]{1,64}$/
const SHEET = /\.(cue|gdi|m3u)$/i
const ID = /^[0-9a-f]{24}$/

interface Session {
  planId: string
  /** "/roms" or "/roms2": one of the handheld's two games folders. */
  root: string
  address: string
  port: number
  configPath: string
  /** Computer paths of the picked files, by item id. Never sent to the window. */
  paths: string[]
  files: IncomingFile[]
  existing: Set<string>
  games: { folder: string; fileName: string }[]
  choices: Record<string, string>
  /** What the window was last shown: the plan's signature and the room. "send-go" must match it. */
  shown: string | null
  createdAt: number
}

const sessions = new Map<string, Session>()
let running = false

function dropOld(now: number): void {
  for (const [id, s] of sessions) if (now - s.createdAt > SESSION_MAX_AGE_MS) sessions.delete(id)
  while (sessions.size >= SESSION_LIMIT) {
    const oldest = sessions.keys().next().value
    if (oldest === undefined) break
    sessions.delete(oldest)
  }
}

/** The games folder the window named: only "roms" or "roms2". Anything else is refused. */
function rootFrom(raw: unknown): string | null {
  if (raw === 'roms' || raw === 'roms2') return `/${raw}`
  return null
}

/** Console choices by file type, as the window sends them. Anything not shaped right is refused, not guessed. */
function choicesFrom(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, string> = {}
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > 200) return null
  for (const [ext, folder] of entries) {
    if (!EXT.test(ext) || typeof folder !== 'string' || !FOLDER.test(folder)) return null
    if (!consoleInfo(folder)) return null
    if (consolesForExt(ext).every((c) => c.folder !== folder)) return null
    out[ext] = folder
  }
  return out
}

/** The games link for a config file: the test's own when the env gives one, otherwise the real one. */
function gamesOf(env: WifiSavesEnv, configPath: string): GameLink {
  return env.games ? env.games(configPath) : sshGames(configPath)
}

/** Pairs with the handheld at its address and points the config at it. The same check as "Copy saves over Wi-Fi". */
async function connect(context: ToolContext, env: WifiSavesEnv, typed: unknown): Promise<{ ok: true; configPath: string; address: string; port: number; shortCode: string } | { ok: false; message: string }> {
  let address: string | null = typeof typed === 'string' && typed.trim() !== '' ? typed.trim() : null
  let port = DEFAULT_PORT
  if (address !== null && address.length > 40) return { ok: false, message: 'Type the handheld address as four numbers with dots, such as 192.168.1.20.' }
  if (address === null) {
    const reported = await reportedAddress(context)
    if (reported === null) return { ok: false, message: 'Type the handheld address first. The handheld has not reported one on this card yet.' }
    address = reported.address
    port = reported.port
  }
  const checked = privateAddress(address)
  if (!checked.ok) return { ok: false, message: checked.reason }
  const found = await findPaired({ link: env.link(join(env.dataDir, CONFIG_NAME)), knownHostsText: await knownHostsText(env.dataDir), address: checked.address, port })
  if (!found.ok) return { ok: false, message: found.message }
  const point = await pointConfigAt(env, found.address, found.port, found.keyBase64)
  if (!point.ok) return { ok: false, message: point.message }
  return { ok: true, configPath: point.configPath, address: found.address, port: found.port, shortCode: found.shortCode }
}

/** The two games folders with their room. Reads only. */
async function open(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const safety = checkDrive(context.drive)
  if (!safety.ok) return { stage: 'stop', message: safety.reason }
  const typed = (args as { address?: unknown } | null)?.address
  const conn = await connect(context, env, typed)
  if (!conn.ok) return { stage: 'stop', message: conn.message }
  const link = gamesOf(env, conn.configPath)
  // A folder is "missing" only when the handheld says so; a folder whose room can't be read is "unreadable", never "missing".
  const folders: { root: string; label: string; freeBytes: number | null; state: 'ok' | 'missing' | 'unreadable' }[] = []
  for (const root of HANDHELD_ROOTS) {
    const space = await link.space(root, context.signal)
    if (!space.ok && space.reason === 'link') return { stage: 'stop', message: 'The connection to the handheld dropped while its free space was read. Try again.' }
    const state = space.ok ? 'ok' : space.reason === 'missing' ? 'missing' : 'unreadable'
    folders.push({ root: root.slice(1), label: rootLabel(root), freeBytes: space.ok ? space.freeBytes : null, state })
  }
  return { stage: 'folders', address: conn.address, shortCode: conn.shortCode, folders }
}

/** The preview the window shows. Names are text; no path ever appears. */
function previewOf(session: Session, plan: ImportPlan) {
  return {
    stage: 'preview' as const,
    planId: session.planId,
    shown: `${plan.signature}|${plan.freeBytes}`,
    root: session.root.slice(1),
    label: rootLabel(session.root),
    address: session.address,
    items: plan.items.map((i) => ({
      id: i.id,
      name: i.name,
      bytes: i.bytes,
      status: i.status,
      reason: i.reason,
      to: i.rel,
      console: i.folder ? consoleName(i.folder) : null,
      folder: i.folder,
      folderFrom: i.folderFrom,
      folderReason: i.folder ? folderReason(i.folderFrom, extname(i.name).toLowerCase(), consoleName(i.folder)) : null,
      group: i.group,
      warning: i.warning
    })),
    needChoice: plan.needChoice,
    typeChoices: plan.typeChoices.map((t) => ({ ...t, name: consoleName(t.folder), reason: folderReason(t.from, t.ext, consoleName(t.folder)) })),
    readyCount: plan.readyCount,
    readyBytes: plan.readyBytes,
    neededBytes: plan.neededBytes,
    freeBytes: plan.freeBytes,
    blocked: plan.blocked,
    notes: plan.notes
  }
}

/** Plans the session's files against the listing and room given. Pure: nothing is read or sent here. */
function planFor(session: Session, freeBytes: number, existing: Set<string>, games: { folder: string; fileName: string }[]): ImportPlan {
  return planImport({ files: session.files, choices: session.choices, existing, cardGames: games, freeBytes, fat: false })
}

/** The room and the listing of one games folder, read again now. */
async function freshFolder(link: GameLink, root: string, signal: AbortSignal): Promise<{ ok: true; freeBytes: number; files: GameFile[] } | { ok: false; message: string }> {
  const space = await link.space(root, signal)
  if (!space.ok) return { ok: false, message: space.reason === 'link' ? 'The connection to the handheld dropped. Nothing was sent.' : `${rootLabel(root)} could not be read on the handheld. Nothing was sent.` }
  const listed = await link.listing(root, signal)
  if (!listed.ok) return { ok: false, message: listed.reason === 'link' ? 'The connection to the handheld dropped. Nothing was sent.' : `${rootLabel(root)} could not be listed on the handheld. Nothing was sent.` }
  return { ok: true, freeBytes: space.freeBytes, files: listed.files }
}

/** Reads the picked files: name, size, a checksum, sheet text, and the completeness and safety checks the card import makes. */
async function readPicks(context: ToolContext, paths: string[]): Promise<{ files: IncomingFile[] } | { cancelled: true }> {
  const files: IncomingFile[] = []
  for (const path of paths) {
    const name = path.split(/[\\/]/).pop() ?? path
    const info = await lstat(path).catch(() => null)
    if (info === null) {
      files.push({ name, bytes: 0, text: null, link: false, unreadable: true })
      continue
    }
    if (info.isSymbolicLink()) {
      files.push({ name, bytes: 0, text: null, link: true })
      continue
    }
    if (!info.isFile()) {
      files.push({ name, bytes: 0, text: null, link: false, unreadable: true })
      continue
    }
    const ext = extname(name).toLowerCase()
    const text = (ext === '.cue' || ext === '.gdi' || ext === '.m3u') && info.size <= MAX_SHEET_BYTES ? await readFile(path, 'utf8').catch(() => null) : null
    const sha = createHash('sha256')
    let seen = 0
    let unreadable = false
    try {
      for await (const chunk of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
        if (context.signal.aborted) return { cancelled: true }
        sha.update(chunk as Uint8Array)
        seen += chunk.length
      }
    } catch {
      unreadable = true
    }
    const bad = unreadable || seen !== info.size
    const complete = bad || !COMPLETE_KINDS.has(ext) ? null : await completeFor(path, name, info.size)
    const safety = bad ? null : await gateFile(sha.digest('hex'), kindOfName(name))
    files.push({ name, bytes: info.size, text, link: false, unreadable: bad, complete, safety })
  }
  return { files }
}

/** Opens the picked files, lists the folder on the handheld, and makes the first preview. */
async function pick(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const safety = checkDrive(context.drive)
  if (!safety.ok) return { stage: 'stop', message: safety.reason }
  const root = rootFrom((args as { root?: unknown } | null)?.root)
  if (root === null) return { stage: 'stop', message: 'Choose a games folder first.' }
  const typed = (args as { address?: unknown } | null)?.address
  const conn = await connect(context, env, typed)
  if (!conn.ok) return { stage: 'stop', message: conn.message }
  const link = gamesOf(env, conn.configPath)
  const folder = await freshFolder(link, root, context.signal)
  if (!folder.ok) return { stage: 'stop', message: folder.message }

  const picked = await context.askOpen(['*'], { many: true })
  if (picked.length === 0) return { stage: 'cancelled' }
  if (picked.length > MAX_IMPORT_FILES) return { stage: 'stop', message: `Pick ${MAX_IMPORT_FILES} files or fewer at a time.` }
  const read = await readPicks(context, picked)
  if ('cancelled' in read) return { stage: 'cancelled' }

  dropOld(Date.now())
  const planId = randomBytes(12).toString('hex')
  const existing = existingKeys(folder.files)
  const games = folder.files.map((f) => ({ folder: f.folder, fileName: f.fileName }))
  const session: Session = {
    planId,
    root,
    address: conn.address,
    port: conn.port,
    configPath: conn.configPath,
    paths: picked,
    files: read.files,
    existing,
    games,
    choices: {},
    shown: null,
    createdAt: Date.now()
  }
  const plan = planFor(session, folder.freeBytes, existing, games)
  session.shown = `${plan.signature}|${plan.freeBytes}`
  sessions.set(planId, session)
  return previewOf(session, plan)
}

/** Plans again with the console choices the person made, against the listing and room from the last look. */
async function planAgain(_context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const id = (args as { planId?: unknown } | null)?.planId
  const session = typeof id === 'string' && ID.test(id) ? sessions.get(id) : undefined
  const choices = choicesFrom((args as { choices?: unknown } | null)?.choices)
  if (!session || choices === null) return { stage: 'stop', message: 'That list is out of date. Choose the files again.' }
  session.choices = choices
  const link = gamesOf(env, session.configPath)
  const folder = await freshFolder(link, session.root, new AbortController().signal)
  if (!folder.ok) return { stage: 'stop', message: folder.message }
  const existing = existingKeys(folder.files)
  const games = folder.files.map((f) => ({ folder: f.folder, fileName: f.fileName }))
  const plan = planFor(session, folder.freeBytes, existing, games)
  session.existing = existing
  session.games = games
  session.shown = `${plan.signature}|${plan.freeBytes}`
  return previewOf(session, plan)
}

/** Sends what was previewed, and only that. The handheld is listed and measured again first; any change stops it. */
async function send(context: ToolContext, env: WifiSavesEnv, args: unknown): Promise<unknown> {
  const safety = checkDrive(context.drive)
  if (!safety.ok) return { status: 'refused', message: safety.reason }
  const id = (args as { planId?: unknown } | null)?.planId
  const shown = (args as { shown?: unknown } | null)?.shown
  const session = typeof id === 'string' && ID.test(id) ? sessions.get(id) : undefined
  if (!session || session.shown === null || session.shown !== shown || Date.now() - session.createdAt > SESSION_MAX_AGE_MS) {
    return { status: 'refused', message: 'The list is out of date. Choose the files again, then send.' }
  }
  if (running) return { status: 'refused', message: 'A send is already running.' }
  running = true
  try {
    const link = gamesOf(env, session.configPath)
    const fresh = await freshFolder(link, session.root, context.signal)
    if (!fresh.ok) return { status: 'refused', message: fresh.message }
    const existing = existingKeys(fresh.files)
    const games = fresh.files.map((f) => ({ folder: f.folder, fileName: f.fileName }))
    const plan = planFor(session, fresh.freeBytes, existing, games)
    if (`${plan.signature}|${plan.freeBytes}` !== session.shown) {
      return { status: 'refused', message: 'The games folder on the handheld changed since the list was made. Nothing was sent. Choose the files again.' }
    }
    if (plan.blocked !== null) return { status: 'refused', message: plan.blocked }

    const folders = [...new Set(plan.items.filter((i) => i.status === 'ready' && i.folder !== null).map((i) => i.folder as string))]
    for (const folder of folders) {
      const made = await link.makeFolder(session.root, folder, context.signal)
      if (made !== 'ok') {
        return { status: 'refused', message: made === 'link' ? 'The connection to the handheld dropped. Nothing was sent.' : `The console folder ${folder} could not be made on the handheld. Nothing was sent.` }
      }
    }
    await clearOldTemps(session.root, link, context.signal)

    const staged: StagedFile[] = []
    for (const item of plan.items) {
      if (item.status !== 'ready' || item.folder === null) continue
      const path = session.paths[item.id]
      if (path === undefined) continue
      staged.push({
        folder: item.folder,
        name: item.name,
        temp: tempNameFor(),
        bytes: item.bytes,
        group: item.group,
        sheet: item.group !== null && SHEET.test(item.name),
        localPath: path
      })
    }
    if (staged.length === 0) return { status: 'refused', message: 'Nothing is ready to send.' }

    const outcome = await sendFiles({ root: session.root, link, files: staged, signal: context.signal, progress: (done, total) => context.progress(done, total) })
    const when = new Date()
    const record: SendRecord = {
      when: when.toISOString(),
      root: session.root,
      status: outcome.status,
      placed: outcome.placed.map((f) => ({ folder: f.folder, name: f.name, bytes: f.bytes, sha256: f.sha256 ?? '', group: f.group })),
      notPlaced: outcome.notPlaced.map((n) => ({ folder: n.file.folder, name: n.file.name, reason: n.reason }))
    }
    await writeSendRecord(context.vault, record, when).catch(() => false)
    const ok = outcome.status === 'done'
    await context.record({
      action: 'add',
      title: `${TITLE}: sent ${outcome.placed.length} ${outcome.placed.length === 1 ? 'file' : 'files'} to ${rootLabel(session.root)} on the handheld`,
      items: [],
      result: ok ? 'done' : 'partly',
      ...(ok ? {} : { reason: outcome.message })
    })
    sessions.delete(id as string)
    return { status: outcome.status, message: outcome.message, placed: outcome.placed.length, notPlaced: outcome.notPlaced.length }
  } catch {
    return { status: 'refused', message: 'The send stopped on this computer. Nothing else was changed.' }
  } finally {
    running = false
  }
}

export function sendActions(env: WifiSavesEnv): Record<'send-open' | 'send-pick' | 'send-plan' | 'send-go', ToolAction> {
  return {
    'send-open': (context, args) => open(context, env, args),
    'send-pick': (context, args) => pick(context, env, args),
    'send-plan': (context, args) => planAgain(context, env, args),
    'send-go': (context, args) => send(context, env, args)
  }
}

