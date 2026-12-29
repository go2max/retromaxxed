import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { applyPlan, applyStreamedFiles, planFiles, type StreamedFile } from '../../core/changes'
import { readHandheld, saveSettings } from '../../core/handheld'
import type { LedgerItem } from '../../core/ledger'
import {
  checkMusicAdds,
  consoleView,
  existingMusicNames,
  listMusic,
  MAX_ADD_BYTES,
  musicCardPaths,
  readTrackForPlay,
  type ConsoleRow,
  type MusicAddFile,
  type TrackList
} from '../../core/menu-music'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { ChangePlan } from '../../core/types'

/*
 * Menu background music. The window only sends track numbers from the last list, preview ids, and files it chose.
 * Card paths and computer paths stay in this process.
 */

/** Previews kept at once. Each one is used once and then dropped. */
const MAX_PREVIEWS = 20
/** The most that is read into memory for one add. */
const MAX_TOTAL_BYTES = 256 * 1024 * 1024

/** The names of the last list for each card, by track number. */
const lastList = new Map<string, string[]>()
/** The consoles of the last look, by row number. Rows hold the names of their own tracks, never a path. */
const lastConsoles = new Map<string, ConsoleRow[]>()
/** The prepared add waiting for "add". It holds the songs themselves, so only the latest one is kept. */
const adds = new Map<string, { driveId: string; folder: string | undefined; accepted: MusicAddFile[] }>()
/** Removal previews waiting for "remove", by plan id. */
const removals = new Map<string, { driveId: string; plan: ChangePlan }>()

/** The handheld setting that makes the menu play only the console's own folder. Its id in the emulator settings table. */
const SYSTEM_MUSIC_ID = 'persystem_music'
const SYSTEM_MUSIC_VALUES = ['true', 'false'] as const

/** What the card asks for the setting: "true", "false", or null when the card doesn't ask (the handheld keeps its own). */
const systemMusic: ToolAction = async (context) => {
  const status = await readHandheld(context.drive, { refreshThemes: false })
  const value = status.choices[SYSTEM_MUSIC_ID] ?? null
  return { helper: status.helper, value: value !== null && (SYSTEM_MUSIC_VALUES as readonly string[]).includes(value) ? value : null }
}

/**
 * Sets or gives back the setting. `value` "true" or "false" writes it; null removes the card's line, so the handheld
 * goes back to the value it had before the app first changed it. Only the choices line changes, through saveSettings.
 */
const setSystemMusic: ToolAction = async (context, args) => {
  const value = (args as { value?: unknown } | null)?.value
  if (value !== null && !(SYSTEM_MUSIC_VALUES as readonly unknown[]).includes(value)) throw new Error('Bad choice')
  const status = await readHandheld(context.drive, { refreshThemes: false })
  if (status.helper === 'not-installed') return { status: 'failed', reason: 'not-supported' }
  const choices = { ...status.choices }
  if (value === null) delete choices[SYSTEM_MUSIC_ID]
  else choices[SYSTEM_MUSIC_ID] = String(value)
  return saveSettings(context.drive, status.settings, status.version, choices)
}

const list: ToolAction = async (context) => {
  const result: TrackList = await listMusic(context.drive, context.signal)
  lastList.set(context.drive.id, result.tracks.map((t) => t.name))
  return {
    ...result,
    tracks: result.tracks.map((t, id) => ({ id, name: t.name, bytes: t.bytes, status: t.status, reason: t.reason }))
  }
}

/** The consoles on the card, with what plays for each. Rows are numbered; the window sends those numbers back. */
const consoles: ToolAction = async (context) => {
  const view = await consoleView(context.drive, context.signal)
  lastConsoles.set(context.drive.id, view.rows)
  return {
    state: view.state,
    message: view.message,
    rows: view.rows.map((row, id) => ({
      id,
      name: row.name,
      folder: row.folder,
      theme: row.theme,
      state: row.state,
      message: row.message,
      themeMusic: row.themeMusic,
      sharedPlaying: row.sharedPlaying,
      ownTracks: row.ownTracks.map((t, tid) => ({ id: tid, name: t.name, bytes: t.bytes, status: t.status, reason: t.reason }))
    }))
  }
}

const play: ToolAction = async (context, args) => {
  const name = trackName(context, args)
  const got = await readTrackForPlay(context.drive, name)
  if ('reason' in got) return { ok: false, reason: got.reason }
  return { ok: true, type: got.type, dataUrl: `data:${got.type};base64,${got.bytes.toString('base64')}` }
}

/** Files the person chose in a dialog. The dialog's paths are read here and never sent back. */
const chooseFiles: ToolAction = async (context, args) => {
  const folder = consoleFolder(context, args)
  const picked = await context.askOpen(['mp3', 'ogg'], { many: true })
  const files: { name: string; data: Uint8Array | null }[] = []
  const tooMany: { name: string; reason: string }[] = []
  let total = 0
  for (const path of picked.slice(0, 51)) {
    const name = basename(path)
    try {
      const info = await stat(path)
      if (info.size > MAX_ADD_BYTES) files.push({ name, data: null })
      else if (total + info.size > MAX_TOTAL_BYTES) tooMany.push({ name, reason: 'Too much for one go. Add this one next.' })
      else {
        total += info.size
        files.push({ name, data: await readFile(path) })
      }
    } catch {
      files.push({ name, data: null })
    }
  }
  const prepared = await prepare(context, files, folder)
  return { ...prepared, skipped: [...prepared.skipped, ...tooMany] }
}

/** Files dropped on the window. The window sends their names and bytes, never their paths. */
const dropped: ToolAction = async (context, args) => {
  const folder = consoleFolder(context, args)
  const raw = (args as { files?: unknown } | null)?.files
  if (!Array.isArray(raw) || raw.length > 50) throw new Error('Bad choice')
  let total = 0
  const files: { name: string; data: Uint8Array | null }[] = []
  for (const f of raw) {
    const item = f as { name?: unknown; data?: unknown } | null
    if (!item || typeof item.name !== 'string') throw new Error('Bad choice')
    const data = item.data instanceof Uint8Array ? item.data : null
    total += data?.byteLength ?? 0
    if (total > MAX_TOTAL_BYTES) throw new Error('Bad choice')
    files.push({ name: item.name, data })
  }
  return prepare(context, files, folder)
}

/**
 * The console folder (its theme name) an add or preview goes to, from the last look. No consoleId means the shared list.
 * A console with no known theme name is refused, so nothing goes to a guessed folder.
 */
function consoleFolder(context: ToolContext, args: unknown): string | undefined {
  const id = (args as { consoleId?: unknown } | null)?.consoleId
  if (id === undefined) return undefined
  const row = consoleRow(context, id)
  if (row.theme === null) throw new Error('That console has no known folder')
  return row.theme
}

function consoleRow(context: ToolContext, id: unknown): ConsoleRow {
  const rows = lastConsoles.get(context.drive.id)
  if (!rows) throw new Error('Look at the consoles first')
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= rows.length) throw new Error('Bad choice')
  return rows[id]!
}

async function prepare(context: ToolContext, files: { name: string; data: Uint8Array | null }[], folder: string | undefined) {
  const existing = await existingMusicNames(context.drive, folder)
  if (existing === null) {
    return { planId: null, files: [], bytes: 0, skipped: [{ name: 'The bgmusic folder', reason: "couldn't be read, so nothing was added." }] }
  }
  const check = checkMusicAdds(
    files.map((f) => ({ name: f.name, data: f.data ?? undefined })),
    existing
  )
  const skipped = check.skipped
  if (check.refused !== null || check.accepted.length === 0) {
    return { planId: null, files: [], bytes: 0, skipped: check.refused ? [{ name: '', reason: check.refused }] : skipped }
  }
  const planId = randomUUID()
  adds.clear()
  adds.set(planId, { driveId: context.drive.id, folder, accepted: check.accepted })
  return {
    planId,
    files: check.accepted.map((f) => ({ name: f.name, bytes: f.bytes })),
    bytes: check.accepted.reduce((sum, f) => sum + f.bytes, 0),
    skipped
  }
}

const add: ToolAction = async (context, args) => {
  const planId = planIdOf(args)
  const stored = adds.get(planId)
  if (!stored || stored.driveId !== context.drive.id) throw new Error('Prepare again first')
  adds.delete(planId)
  const { accepted, folder } = stored
  const title = accepted.length === 1 ? `Add menu music: ${accepted[0]!.name}` : `Add ${accepted.length} menu music tracks`
  const streamed: StreamedFile[] = accepted.map((f) => ({
    path: musicCardPaths([f.name], folder)[0]!,
    bytes: f.bytes,
    crc32: f.crc32,
    open: async () => (async function* () { yield f.data })()
  }))
  const outcome = await context.change(() => applyStreamedFiles(context.drive, streamed, title, (p) => context.progress(p.done, p.total), context.signal))
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    const items: LedgerItem[] = accepted.slice(0, 200).map((f) => ({ name: f.name, to: musicCardPaths([f.name], folder)[0] }))
    await context.record({
      action: 'add',
      title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  lastList.delete(context.drive.id)
  lastConsoles.delete(context.drive.id)
  return outcome
}

/** Tracks inside one console's folder, chosen from the last consoles look. Same preview and History as the shared list. */
const previewConsoleRemove: ToolAction = async (context, args) => {
  const row = consoleRow(context, (args as { consoleId?: unknown } | null)?.consoleId)
  if (row.theme === null) throw new Error('That console has no known folder')
  const ids = (args as { ids?: unknown } | null)?.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 5000) throw new Error('Bad choice')
  const names: string[] = []
  for (const id of new Set(ids)) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= row.ownTracks.length) throw new Error('Bad choice')
    names.push(row.ownTracks[id]!.name)
  }
  const plan = await planFiles(context.drive, musicCardPaths(names, row.theme), `Set aside ${names.length} menu ${names.length === 1 ? 'track' : 'tracks'} for ${row.name}`)
  if (plan.steps.length === 0) return { planId: null, files: 0, bytes: 0, skipped: plan.skipped }
  removals.set(plan.id, { driveId: context.drive.id, plan })
  while (removals.size > MAX_PREVIEWS) removals.delete(removals.keys().next().value!)
  return { planId: plan.id, files: plan.steps.length, bytes: plan.bytes, skipped: plan.skipped }
}

const previewRemove: ToolAction = async (context, args) => {
  const names = trackNames(context, args)
  const plan = await planFiles(context.drive, musicCardPaths(names), `Set aside ${names.length} menu ${names.length === 1 ? 'track' : 'tracks'}`)
  if (plan.steps.length === 0) return { planId: null, files: 0, bytes: 0, skipped: plan.skipped }
  removals.set(plan.id, { driveId: context.drive.id, plan })
  while (removals.size > MAX_PREVIEWS) removals.delete(removals.keys().next().value!)
  return { planId: plan.id, files: plan.steps.length, bytes: plan.bytes, skipped: plan.skipped }
}

const remove: ToolAction = async (context, args) => {
  const planId = planIdOf(args)
  const stored = removals.get(planId)
  if (!stored || stored.driveId !== context.drive.id) throw new Error('Preview again first')
  removals.delete(planId)
  const outcome = await context.change(() => applyPlan(context.drive, stored.plan))
  if (outcome.status === 'done' || outcome.status === 'interrupted') {
    const items: LedgerItem[] = stored.plan.steps.slice(0, 200).map((step) => ({
      name: step.from.slice(step.from.lastIndexOf('/') + 1),
      from: step.from,
      to: step.to
    }))
    await context.record({
      action: 'set-aside',
      title: stored.plan.title,
      items,
      result: outcome.status === 'done' ? 'done' : 'partly',
      undo: 'open History and press Undo on this change'
    })
  }
  lastList.delete(context.drive.id)
  lastConsoles.delete(context.drive.id)
  return outcome
}

export const tool: MainTool = {
  id: 'menu-music',
  actions: { list, consoles, systemMusic, setSystemMusic, play, chooseFiles, dropped, add, previewRemove, previewConsoleRemove, remove }
}

function planIdOf(args: unknown): string {
  const id = (args as { planId?: unknown } | null)?.planId
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) throw new Error('Bad choice')
  return id
}

/** One track name from the last list, by number. Anything else is refused. */
function trackName(context: ToolContext, args: unknown): string {
  return trackNames(context, { ids: [(args as { id?: unknown } | null)?.id] })[0]!
}

function trackNames(context: ToolContext, args: unknown): string[] {
  const names = lastList.get(context.drive.id)
  if (!names) throw new Error('Look at the list first')
  const ids = (args as { ids?: unknown } | null)?.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 5000) throw new Error('Bad choice')
  const seen = new Set<number>()
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || id >= names.length) throw new Error('Bad choice')
    seen.add(id)
  }
  return [...seen].map((id) => names[id]!)
}
