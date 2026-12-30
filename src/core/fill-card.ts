/**
 * Fill this card from a folder (issue #349). The source folder is only read. Its console folders (and saves, BIOS
 * files, artwork, themes and ports inside them) are copied onto the games partition of a card, through the same copy
 * loop as "Move to a new system" (copyJobs in src/core/bring-over.ts).
 *
 *   planFill     reads the source and the target, changes nothing: what will be copied, what is left out and why,
 *                what is already on the card, and whether the files fit.
 *   runFill      copies the chosen sections. Saves, themes, BIOS files and small sections come first. A file that finished is written to
 *                .rk3326-studio/fill-state.jsonl with its size and SHA-256, so a stop, a pulled card or a restart
 *                carries on without copying it again.
 *   checkFilled  reads every finished file again and compares it with the stored SHA-256.
 *
 * Paths on the card are built with "/" (never path.join). Names from the source are untrusted text and are only ever
 * used as path parts after checks.
 */
import { createHash } from 'node:crypto'
import { ListBuilder, pathProblem, readList, writeList, type ListEntry } from './file-list'
import { checkCopyRecord, openGamesPartition, type FillSource } from './fill-source'
import { createReadStream, existsSync, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, statfs } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { consoleInfo, consoleName } from './consoles'
import { isNeverIndexName } from './never-index'
import { isSaveFileName } from './saves'
import { copyJobs, nameProblem, reservedNameProblem, STUDIO, toJob, type Job, type PlacedRecord, type SourceFile } from './bring-over'
import type { CopyOutcome } from './move-types'
import { checkCardGames, type CardGame } from './game-complete-card'

// ---- Public types ----

export type ItemKind = 'game' | 'save' | 'bios' | 'artwork' | 'theme' | 'port' | 'list'

/** One section of the source: a console folder, or BIOS, themes or ports. Its key is the folder name as the card has it. */
export interface FillSection {
  key: string
  /** The name people know it by. */
  name: string
  files: number
  bytes: number
  /** Files by kind, so the preview can say "12 saves, 40 pictures". */
  kinds: Partial<Record<ItemKind, number>>
  /** Files already on the card with the same size (checked when copied). */
  alreadyOnCard: number
  /** Files already on the card with a different size: never overwritten, asked. */
  differentOnCard: number
  /** Files an earlier run of this flow already copied and checked (size and stored SHA-256). */
  doneEarlier: number
  /** Set for sections the app leaves out by default (tools folder), with the reason. */
  leftOutReason: string | null
  /** Recognised console folder, or a system folder such as bios or themes. */
  isConsole: boolean
}

export interface FillLeftOut {
  rel: string
  reason: string
}

export interface FillPlan {
  /** Null when the fill can go ahead. Otherwise the plain sentence to show. */
  refusal: string | null
  /** The folder on this computer that the consoles were found in. Never sent to the window. */
  sourceRoot: string | null
  /** The games partition's folder. Never sent to the window. */
  targetRoot: string
  sections: FillSection[]
  /** Files and folders left out, with the reason. Capped; `leftOutCount` is the full count. */
  leftOut: FillLeftOut[]
  leftOutCount: number
  /** Plain sentences to read before starting. */
  notes: string[]
  /** Bytes that need new space on the card. */
  neededBytes: number
  /** Free bytes on the card, or null when the computer didn't say. */
  freeBytes: number | null
  /** Space the copy keeps back on top of the files. */
  marginBytes: number
  /** The card's block size: each file takes whole blocks, and so does each new folder. 0 when there is no plan. */
  blockBytes: number
  /** Null when it fits. Otherwise how many bytes are missing, so the person can untick sections. */
  shortBytes: number | null
  /** Jobs, in copy order. Used by runFill; not for display. */
  jobs: Job[]
  /** Jobs' section key for each job index, for runFill to filter by. */
  jobSection: string[]
  /** For a card copy: releases the copy file. The tool calls it when the plan is replaced. */
  closeSource?: () => Promise<void>
  /** For a card copy: where the known good and damaged list is written while copying. */
  listFile?: string
  /** For a card copy: the files that can't be read whole, for that list. */
  damagedEntries?: { kind: 'damaged'; path: string; reason: string }[]
}

export interface RunOptions {
  /** The section keys the person ticked. Anything else is not copied. */
  selected: string[]
  /** 'saves' copies only the saves (phase 0); 'rest' everything else; 'all' both. Lets the page say "Saves are done". */
  part?: 'saves' | 'rest' | 'all'
  /**
   * Test hook: stop after at least this many files have been placed (checked after each batch). Deterministic,
   * unlike a stop from the window. Not used by the page.
   */
  stopAfterFiles?: number
  signal?: AbortSignal
  onProgress?: (p: { files: number; totalFiles: number; bytes: number; totalBytes: number }) => void
}

export interface RunResult {
  outcome: CopyOutcome
  /** Files that were already done from an earlier run and were skipped without reading them. */
  doneEarlier: number
}

// ---- Constants ----

/** Free space kept back on the card, on top of the files' own size. Same as the move flow. */
export const FILL_MARGIN = 256 * 1024 * 1024
/** Computer leftovers. Never copied, listed as left out. */
const LEFTOVER_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', '.localized', '.trashes', '.spotlight-v100', '.fseventsd', '.temporaryitems', '.metadata_never_index'])
const LEFTOVER_FOLDERS = new Set(['system volume information', '$recycle.bin', 'trash', '.trash', '.trashes', '.spotlight-v100', '.fseventsd', '.temporaryitems'])
const SAVE_FOLDERS = new Set(['savedata', 'ppsspp_state', 'savestates'])
const ARTWORK_FOLDERS = new Set(['downloaded_media', 'images', 'videos', 'covers', 'marquees', 'screenshots', 'media', 'artwork'])
const MAX_LISTED = 200
const MAX_DEPTH = 12
/** Reads per group when checking files again. */
const STATE_FILE = 'fill-state.jsonl'
const TOOLS = 'tools'

/** Reserved words the card can't hold, in addition to the shared name check. */
function nameOk(name: string): string | null {
  return reservedNameProblem(name) ?? nameProblem(name, 'exfat')
}

function lower(text: string): string {
  return text.toLowerCase()
}

// ---- Time estimate ----

export { estimateSeconds, fillTimeRange, timeLeftSeconds } from './fill-estimate'

// ---- Source scan (read only) ----

interface ScanEntry {
  rel: string
  abs: string
  size: number
  mtimeMs: number
  section: string
  kind: ItemKind
}

/**
 * Finds where the console folders are. A folder that holds console folders is used as it is. Otherwise, when exactly
 * one folder inside it holds console folders (a card's root, with "roms" inside), that one is used. Two or more: the
 * person must choose, so nothing is used.
 */
export async function findSourceRoot(folder: string): Promise<{ root: string | null; refusal: string | null }> {
  if (!isAbsolute(folder)) return { root: null, refusal: 'Choose a folder on this computer.' }
  const top = await childFolders(folder)
  if (top === null) return { root: null, refusal: "That folder couldn't be read." }
  if (top.some(isSectionName)) return { root: folder, refusal: null }
  const holders: string[] = []
  for (const name of top) {
    const inner = await childFolders(join(folder, name))
    if (inner && inner.some(isSectionName)) holders.push(name)
  }
  if (holders.length === 1) return { root: join(folder, holders[0]!), refusal: null }
  if (holders.length > 1) {
    return { root: null, refusal: 'More than one folder inside it holds console folders. Choose the one to copy.' }
  }
  return { root: null, refusal: 'No console folders were found there (folders such as gb, snes or psx).' }
}

/** The system folders a card can hold next to its consoles. "roms", "images" and the like are not sections. */
const SYSTEM_SECTIONS = new Set(['bios', 'themes', 'ports', TOOLS])

/** A console folder, or one of the system folders above. Matched without regard to case. */
function isSectionName(name: string): boolean {
  return consoleInfo(lower(name)) !== undefined || SYSTEM_SECTIONS.has(lower(name))
}

async function childFolders(dir: string): Promise<string[] | null> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory() && !LEFTOVER_FOLDERS.has(lower(e.name))).map((e) => e.name).sort()
  } catch {
    return null
  }
}

/** The size a file takes on the card: whole clusters. Zero-byte files take none. */
export function roundedSize(size: number, cluster: number): number {
  if (size <= 0) return 0
  if (cluster <= 0) return size
  return Math.ceil(size / cluster) * cluster
}

/** The cluster size to plan with. Below 32 KB, the card's report is not trusted: 128 KB is used (exFAT). */
export function clusterBytesFor(bsize: number): number {
  return bsize >= 32 * 1024 ? bsize : 128 * 1024
}

/** The kind of a file, from its place and name. */
function kindOf(section: string, parts: string[], name: string): ItemKind {
  if (isSaveFileName(name) || parts.slice(0, -1).some((p) => SAVE_FOLDERS.has(lower(p)))) return 'save'
  if (section === 'bios') return 'bios'
  if (section === 'themes') return 'theme'
  if (section === 'ports') return 'port'
  if (lower(name) === 'gamelist.xml') return 'list'
  if (parts.slice(0, -1).some((p) => ARTWORK_FOLDERS.has(lower(p)))) return 'artwork'
  return 'game'
}

interface Walked {
  entries: ScanEntry[]
  leftOut: FillLeftOut[]
  leftOutCount: number
  /** Card copy only: the files that can't be read whole, for the known list. */
  damaged?: { rel: string; reason: string }[]
}

function note(walk: Walked, rel: string, reason: string): void {
  walk.leftOutCount++
  if (walk.leftOut.length < MAX_LISTED) walk.leftOut.push({ rel, reason })
}

/**
 * Lists every file under one section folder. Links are never followed. Leftover names are noted and skipped. A folder
 * that can't be read is noted, not hidden. Only the file's own size and time are kept.
 */
async function walkSection(root: string, section: string, relParts: string[], depth: number, walk: Walked): Promise<void> {
  const dirAbs = join(root, section, ...relParts)
  let entries
  try {
    entries = await readdir(dirAbs, { withFileTypes: true })
  } catch {
    note(walk, [section, ...relParts].join('/'), "This folder couldn't be read, so it was left out.")
    return
  }
  if (depth > MAX_DEPTH) {
    note(walk, [section, ...relParts].join('/'), 'This folder is nested too deeply, so it was left out.')
    return
  }
  for (const e of entries) {
    const rel = [...relParts, e.name].join('/')
    const full = [section, rel].join('/')
    const low = lower(e.name)
    if (e.isSymbolicLink()) {
      note(walk, full, 'A link: links are never followed, so it was left out.')
      continue
    }
    if (isNeverIndexName(e.name)) continue
    if (low.startsWith('._') || LEFTOVER_NAMES.has(low)) {
      note(walk, full, 'A computer leftover (not a game).')
      continue
    }
    if (e.isDirectory()) {
      if (LEFTOVER_FOLDERS.has(low) || low === STUDIO) {
        note(walk, full, 'A computer leftover folder (not a game).')
        continue
      }
      await walkSection(root, section, [...relParts, e.name], depth + 1, walk)
      continue
    }
    if (!e.isFile()) {
      note(walk, full, 'Not a plain file, so it was left out.')
      continue
    }
    const abs = join(root, section, ...relParts, e.name)
    let st: Stats
    try {
      st = await lstat(abs)
    } catch {
      note(walk, full, "This file couldn't be read, so it was left out.")
      continue
    }
    const parts = [...relParts, e.name]
    walk.entries.push({ rel, abs, size: st.size, mtimeMs: st.mtimeMs, section: lower(section), kind: kindOf(lower(section), [section, ...parts], e.name) })
  }
}

/** Walks the chosen source root. Only the top-level folders that hold console or system folders are read. */
async function walkSource(root: string): Promise<Walked> {
  const walk: Walked = { entries: [], leftOut: [], leftOutCount: 0 }
  let top
  try {
    top = await readdir(root, { withFileTypes: true })
  } catch {
    throw new Error('unreadable')
  }
  for (const e of top.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const low = lower(e.name)
    if (e.isSymbolicLink()) {
      note(walk, e.name, 'A link: links are never followed, so it was left out.')
      continue
    }
    if (isNeverIndexName(e.name)) continue
    if (low.startsWith('._') || LEFTOVER_NAMES.has(low) || LEFTOVER_FOLDERS.has(low)) {
      note(walk, e.name, 'A computer leftover (not a game).')
      continue
    }
    if (low === STUDIO) {
      note(walk, e.name, "This card's own history. It belongs to that card, so it was left out.")
      continue
    }
    if (!e.isDirectory()) {
      note(walk, e.name, 'A file at the top of the folder, not inside a console folder, so it was left out.')
      continue
    }
    if (!isSectionName(e.name)) {
      note(walk, e.name, 'Not a console folder this app knows, so it was left out.')
      continue
    }
    await walkSection(root, e.name, [], 0, walk)
  }
  return walk
}

// ---- Plan ----

/** Resume records: rel -> size and SHA-256, written after a file was copied, read back and renamed. */
export async function readState(targetRoot: string): Promise<Map<string, { size: number; sha256: string; at: number }>> {
  const map = new Map<string, { size: number; sha256: string; at: number }>()
  let text: string
  try {
    text = await readFile(join(targetRoot, STUDIO, STATE_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return map
    throw error
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line) as { rel?: unknown; size?: unknown; sha256?: unknown; at?: unknown }
      if (typeof o.rel === 'string' && typeof o.size === 'number' && typeof o.sha256 === 'string' && /^[0-9a-f]{64}$/.test(o.sha256)) {
        map.set(o.rel, { size: o.size, sha256: o.sha256, at: typeof o.at === 'number' ? o.at : 0 })
      }
    } catch {
      // A line cut off by a stop: skipped, so that file is copied again.
    }
  }
  return map
}

async function writeState(targetRoot: string, records: PlacedRecord[]): Promise<void> {
  const dir = join(targetRoot, STUDIO)
  await mkdir(dir, { recursive: true })
  const at = Date.now()
  const text = records.map((r) => JSON.stringify({ rel: r.rel, size: r.size, sha256: r.sha256, at }) + '\n').join('')
  const h = await open(join(dir, STATE_FILE), 'a')
  try {
    await h.write(text)
    await h.sync()
  } finally {
    await h.close()
  }
}

/** True when `child` is `parent` or inside it. Both are real paths. Uses the platform separator only for the check. */
function isInside(child: string, parent: string): boolean {
  const c = resolve(child)
  const p = resolve(parent)
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
}

/** Disc and image types the complete-game check can judge from their own bytes. */
const CHECKABLE = /\.(bin|iso|img|cue|chd|cso|gdi|pbp|zip|7z)$/i
const MAX_CHECKED = 10_000

/**
 * Runs the complete-game check on the source's game files that it can judge. A file called incomplete or damaged is
 * left out and listed with the reason. "Can't tell" is copied and noted. Returns the set of leftover ids ("key/rel").
 */
async function cutOffSet(root: string, entries: ScanEntry[], walk: Walked, source: FillSource | null = null): Promise<Set<string>> {
  const games: CardGame[] = []
  for (const e of entries) {
    if (e.kind !== 'game' || !CHECKABLE.test(e.rel)) continue
    if (games.length >= MAX_CHECKED) break
    const name = e.rel.split('/').pop()!
    games.push({ id: `${e.section}/${e.rel}`, consoleFolder: e.section, fileName: name, bytes: e.size })
  }
  const out = new Set<string>()
  if (games.length === 0) return out
  const result = await checkCardGames(root, games, { source: source ?? undefined })
  for (const row of result.rows) {
    if (row.verdict === 'incomplete' || row.verdict === 'looks-damaged') {
      out.add(row.id)
      note(walk, row.id, `Looks cut off or damaged, so it was not copied (${row.reason})`)
    }
  }
  if (result.couldNotOpen > 0) note(walk, '(checked games)', `${result.couldNotOpen} could not be opened to check, and were copied as can't tell.`)
  return out
}

/**
 * Lists a card copy the way the folder walk lists a folder: the same leftover rules, the same console-folder rule,
 * the same notes. A file that can't be read whole is noted with its reason; a save gets its own line.
 */
async function walkCardCopy(source: FillSource, look = false): Promise<Walked> {
  const walk: Walked = { entries: [], leftOut: [], leftOutCount: 0, damaged: [] }
  const notedOnce = new Set<string>()
  for (const item of await source.list()) {
    if (item.kind === 'damaged') {
      if (item.rel !== '') walk.damaged!.push({ rel: item.rel, reason: item.reason })
      if (item.rel === '') {
        note(walk, '(the copy)', item.reason)
      } else if (kindOfRel(item.rel) === 'save') {
        note(walk, item.rel, `A save that can't be read whole, so it was NOT copied. ${item.reason}`)
      } else {
        note(walk, item.rel, `Can't be read whole, so it was left out. ${item.reason}`)
      }
      continue
    }
    const parts = item.rel.split('/')
    const top = parts[0] ?? ''
    const low = lower(top)
    const name = parts[parts.length - 1] ?? ''
    // The Spotlight marker stays on the card on purpose: it is not a game, not copied, and not counted or listed.
    if (isNeverIndexName(name)) continue
    if (parts.length === 1) {
      // Same order as the folder walk: a computer leftover is named as one, before the "top of the folder" rule.
      const leftover = lower(top).startsWith('._') || LEFTOVER_NAMES.has(lower(top))
      note(walk, item.rel, leftover ? 'A computer leftover (not a game).' : 'A file at the top of the folder, not inside a console folder, so it was left out.')
      continue
    }
    // A folder is noted once, the way the folder walk notes it, not once per file inside it.
    const once = (rel: string, reason: string): void => {
      if (!notedOnce.has(rel)) {
        notedOnce.add(rel)
        note(walk, rel, reason)
      }
    }
    if (LEFTOVER_FOLDERS.has(low) && parts.length > 1) {
      once(top, 'A computer leftover (not a game).')
      continue
    }
    if (look) {
      // The look: tools, BIOS, themes and the settings files of the handheld folder. Each file that is not part of it is named.
      if (low === STUDIO_HANDHELD) {
        if (parts.length === 2 && LOOK_STUDIO_FILES.has(lower(name))) {
          walk.entries.push({ rel: name, abs: '', size: item.size, mtimeMs: item.mtimeMs ?? 0, section: low, kind: 'list' })
        } else {
          note(walk, item.rel, "Left out. The handheld folder's history and records belong to the old card, and the handheld app is added only when you say so.")
        }
        continue
      }
      if (!LOOK_TOP.has(low)) {
        once(top, 'Games are not part of the look. They go on the games card, so this was left out.')
        continue
      }
    }
    if (low === STUDIO) {
      once(top, "This card's own history. It belongs to that card, so it was left out.")
      continue
    }
    if (!isSectionName(top)) {
      once(top, 'Not a console folder this app knows, so it was left out.')
      continue
    }
    if (lower(name).startsWith('._') || LEFTOVER_NAMES.has(lower(name))) {
      note(walk, item.rel, 'A computer leftover (not a game).')
      continue
    }
    const inner = parts.slice(1)
    const leftoverFolder = inner.slice(0, -1).findIndex((p) => LEFTOVER_FOLDERS.has(lower(p)) || lower(p) === STUDIO)
    if (leftoverFolder >= 0) {
      // Same wording as the folder walk: a name on the leftover-name list is a plain leftover, the others are folders.
      const hit = inner[leftoverFolder] ?? ''
      const reason = LEFTOVER_NAMES.has(lower(hit)) ? 'A computer leftover (not a game).' : 'A computer leftover folder (not a game).'
      once([top, ...inner.slice(0, leftoverFolder + 1)].join('/'), reason)
      continue
    }
    walk.entries.push({ rel: inner.join('/'), abs: '', size: item.size, mtimeMs: item.mtimeMs ?? 0, section: low, kind: kindOf(low, parts, name) })
  }
  return walk
}

/** Plans a fill from a card copy file. Changes nothing. The copy is read only; it stays open until closeSource runs. */
/**
 * The look of the menu, copied from an old card's copy onto a new system card (src/core/look-copy.ts). Only the
 * tools, BIOS files, themes and a few settings of the handheld folder are planned; games are not.
 */
export const LOOK_TOP = new Set(['tools', 'bios', 'themes', 'rk3326-studio'])
/**
 * The handheld folder's files that carry the person's settings. Everything else in it (state, game lists, records,
 * history, install problems, the handheld app itself) belongs to the old card or is added only when the person says so.
 */
export const LOOK_STUDIO_FILES = new Set(['settings.conf', 'themes.conf', 'screen-effects.txt', 'help-level.txt'])
const STUDIO_HANDHELD = 'rk3326-studio'

export interface PlanFromCopyOptions {
  /** Plan the look only (LOOK_TOP and LOOK_STUDIO_FILES). The normal fill of games does not use it. */
  look?: boolean
  /** A copy the person had (issue #365): no record is required beside it, and no list file is written beside it. */
  ownCopy?: boolean
}

export async function planFillFromCopy(copyFile: string, targetRoot: string, options: PlanFromCopyOptions = {}): Promise<FillPlan> {
  const refuse = (refusal: string): FillPlan => ({
    refusal,
    sourceRoot: null,
    targetRoot,
    sections: [],
    leftOut: [],
    leftOutCount: 0,
    notes: [],
    neededBytes: 0,
    freeBytes: null,
    marginBytes: FILL_MARGIN,
    blockBytes: 0,
    shortBytes: null,
    jobs: [],
    jobSection: []
  })
  try {
    if (!isAbsolute(targetRoot)) return refuse('The new card could not be found.')
    if (!isAbsolute(copyFile)) return refuse('Choose the copy file again.')
    if (!(await realpath(targetRoot).catch(() => null))) return refuse("The card's games folder couldn't be opened.")
    // A copy the person had may have no record beside it (issue #365): it is read as it is. A record that is there counts.
    if (!options.ownCopy || existsSync(`${copyFile}.json`)) {
      const record = await checkCopyRecord(copyFile)
      if (!record.ok) return refuse(record.reason)
    }
    const look = options.look === true
    const opened = await openGamesPartition(copyFile, (names) => names.some(isSectionName) || (look && names.some((n) => LOOK_TOP.has(lower(n)))))
    if ('refusal' in opened) return refuse(opened.refusal)
    const walk = await walkCardCopy(opened, look)
    const plan = await planFromWalk({ targetRoot, sourceRoot: dirname(copyFile), walk, cutRoot: null, source: opened, look })
    return {
      ...plan,
      closeSource: () => opened.close(),
      listFile: options.ownCopy ? undefined : `${copyFile}.list.jsonl`,
      damagedEntries: (walk.damaged ?? []).map((d) => ({ kind: 'damaged' as const, path: d.rel, reason: d.reason }))
    }
  } catch {
    return refuse("The copy couldn't be checked safely. Nothing was copied.")
  }
}

/** What the planner needs about the source: its walk, and where its bytes come from. */
interface PlanInput {
  targetRoot: string
  /** The folder the source's files sit in: for a folder, the chosen root; for a card copy, the copy file's folder. */
  sourceRoot: string
  walk: Walked
  /** The folder for the cut-off check (folder source). Null when `source` is used instead. */
  cutRoot: string | null
  /** A card copy. Its files are read through it (random reads for the check, streams for the copy). */
  source: FillSource | null
  /** The look only: tools are wanted here, and the handheld folder contributes its settings files. */
  look?: boolean
}

/** Plans a fill from a walked source. Changes nothing. Shared by the folder and the card copy. */
async function planFromWalk(input: PlanInput): Promise<FillPlan> {
  const { targetRoot, walk } = input
  const empty = (refusal: string, sourceRoot: string | null = null): FillPlan => ({
    refusal,
    sourceRoot,
    targetRoot,
    sections: [],
    leftOut: [],
    leftOutCount: 0,
    notes: [],
    neededBytes: 0,
    freeBytes: null,
    marginBytes: FILL_MARGIN,
    blockBytes: 0,
    shortBytes: null,
    jobs: [],
    jobSection: []
  })
  try {
    const state = await readState(targetRoot)
    // Discs that the complete-game check calls incomplete or damaged are listed and not copied. Read only.
    const cut = await cutOffSet(input.cutRoot ?? '', walk.entries, walk, input.source)

    const bySection = new Map<string, ScanEntry[]>()
    for (const e of walk.entries) {
      const list = bySection.get(e.section)
      if (list) list.push(e)
      else bySection.set(e.section, [e])
    }

    const sections: FillSection[] = []
    const jobs: Job[] = []
    const jobSection: string[] = []
    const notes: string[] = []
    let neededBytes = 0
    // Space: each file takes whole clusters, and each new folder takes one.
    const cluster = clusterBytesFor(await statfs(targetRoot).then((st) => Number(st.bsize)).catch(() => 0))
    const knownDirs = new Set<string>()
    const ordered = [...bySection.keys()].sort()
    const sectionBytes = new Map<string, number>(ordered.map((k) => [k, (bySection.get(k) ?? []).reduce((s, e) => s + e.size, 0)]))
    // Saves first (phase 0). Then what the handheld needs to look and work right: without the themes its menu cuts names
    // off and shows no highlight, which looks broken (seen on a real Tekko). Then each section, smallest first, so small
    // systems are playable early.
    const needed = (key: string): number => ['themes', 'bios'].indexOf(key.toLowerCase())
    const early = (key: string): number => (needed(key) === -1 ? 2 : needed(key))
    const copyOrder = [...ordered].sort((a, b) => early(a) - early(b) || sectionBytes.get(a)! - sectionBytes.get(b)! || (a < b ? -1 : 1))
    let rank = 1
    const phaseOf = new Map<string, number>()
    for (const key of copyOrder) phaseOf.set(key, rank++)

    for (const key of ordered) {
      const list = (bySection.get(key) ?? []).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
      const info = consoleInfo(key)
      const kinds: Partial<Record<ItemKind, number>> = {}
      const section: FillSection = {
        key,
        name: info ? info.name : key === 'bios' ? 'BIOS files' : key === 'themes' ? 'Themes' : key === 'ports' ? 'Ports' : consoleName(key),
        files: 0,
        bytes: 0,
        kinds,
        alreadyOnCard: 0,
        differentOnCard: 0,
        doneEarlier: 0,
        leftOutReason: key === TOOLS && !input.look ? 'The tools folder was made for the old system. The new system sets up its own.' : null,
        isConsole: info !== undefined
      }
      for (const e of list) {
        if (cut.has(`${key}/${e.rel}`)) continue
        const parts = e.rel.split('/')
        const bad = parts.map(nameOk).find((p) => p !== null)
        if (bad) {
          note(walk, `${key}/${e.rel}`, `Its name can't be stored on the card (${bad}), so it was left out.`)
          continue
        }
        const dest = join(targetRoot, key, ...parts)
        const destRel = `${key}/${e.rel}`
        section.files++
        section.bytes += e.size
        kinds[e.kind] = (kinds[e.kind] ?? 0) + 1
        for (let d = 0; d < parts.length - 1; d++) {
          const dir = join(targetRoot, key, ...parts.slice(0, d))
          if (knownDirs.has(dir)) continue
          knownDirs.add(dir)
          if (!(await lstat(dir).catch(() => null))) neededBytes += cluster
        }
        const found2 = await lstat(dest).catch(() => null)
        if (state.get(destRel)?.size === e.size && found2?.isFile() && found2.size === e.size) {
          section.doneEarlier++
        } else if (found2) {
          if (found2.isFile() && found2.size === e.size) section.alreadyOnCard++
          else section.differentOnCard++
        } else {
          neededBytes += roundedSize(e.size, cluster)
        }
        const file: SourceFile = {
          rel: e.rel,
          abs: e.abs,
          srcRoot: input.source ? input.sourceRoot : join(input.sourceRoot, key),
          size: e.size,
          mtimeMs: e.mtimeMs,
          sha256: null,
          source: input.source ?? undefined,
          sourceRel: `${key}/${e.rel}`
        }
        const job = toJob(file, key, key, targetRoot, destRel)
        job.phase = e.kind === 'save' ? 0 : phaseOf.get(key)!
        jobs.push(job)
        jobSection.push(key)
      }
      if (section.leftOutReason) {
        // Tools are left out as a whole: their files are not in the copy and are counted in the list.
        note(walk, key, section.leftOutReason)
        section.files = 0
        section.bytes = 0
        section.doneEarlier = 0
        section.alreadyOnCard = 0
        section.differentOnCard = 0
      }
      sections.push(section)
    }
    // Tools are not copied in a normal fill. Saves (phase 0) come first; the sort is stable, so each section keeps its order.
    // The look (input.look) is the one place that copies tools: the system step asks for them explicitly (look-copy.ts).
    const paired = jobs.map((job, i) => ({ job, section: jobSection[i]! })).filter((x) => x.section !== TOOLS || input.look === true)
    paired.sort((a, b) => a.job.phase - b.job.phase)
    const jobs2 = paired.map((x) => x.job)
    const jobSection2 = paired.map((x) => x.section)

    if (sections.length === 0 || jobs2.length === 0) return empty('There are no games or saves to fill this card with.', input.sourceRoot)

    let freeBytes: number | null = null
    try {
      const st = await statfs(targetRoot)
      freeBytes = Number(st.bavail) * Number(st.bsize)
    } catch {
      freeBytes = null
    }
    const shortBytes = freeBytes === null ? null : neededBytes + FILL_MARGIN > freeBytes ? neededBytes + FILL_MARGIN - freeBytes : null
    if (walk.leftOutCount > 0) notes.push(`${walk.leftOutCount} files or folders are left out (see the list).`)
    notes.push('Files already on the card with the same size are checked before they are skipped. A different file is never overwritten.')
    return {
      refusal: null,
      sourceRoot: input.sourceRoot,
      targetRoot,
      sections,
      leftOut: walk.leftOut,
      leftOutCount: walk.leftOutCount,
      notes,
      neededBytes,
      freeBytes,
      marginBytes: FILL_MARGIN,
      blockBytes: cluster,
      shortBytes,
      jobs: jobs2,
      jobSection: jobSection2
    }
  } catch {
    return empty("The folder couldn't be checked safely. Nothing was copied.")
  }
}

/**
 * Reads the source and the target and works out the copy. Changes nothing.
 * `targetRoot` is the games partition's folder. `sourceFolder` is the folder the person chose.
 */
export async function planFill(sourceFolder: string, targetRoot: string): Promise<FillPlan> {
  const empty = (refusal: string, sourceRoot: string | null = null): FillPlan => ({
    refusal,
    sourceRoot,
    targetRoot,
    sections: [],
    leftOut: [],
    leftOutCount: 0,
    notes: [],
    neededBytes: 0,
    freeBytes: null,
    marginBytes: FILL_MARGIN,
    blockBytes: 0,
    shortBytes: null,
    jobs: [],
    jobSection: []
  })
  try {
    if (!isAbsolute(targetRoot)) return empty('The new card could not be found.')
    const target = await realpath(targetRoot).catch(() => null)
    if (!target) return empty("The card's games folder couldn't be opened.")
    const found = await findSourceRoot(sourceFolder)
    if (!found.root) return empty(found.refusal ?? 'Choose a folder.')
    const source = await realpath(found.root).catch(() => null)
    if (!source) return empty("That folder couldn't be opened.")
    if (isInside(source, target) || isInside(target, source)) {
      return empty('The folder and the card are the same place or one is inside the other. Choose a folder on this computer.')
    }
    const walk = await walkSource(found.root)
    return planFromWalk({ targetRoot, sourceRoot: found.root, walk, cutRoot: found.root, source: null })
  } catch {
    return empty("The folder couldn't be checked safely. Nothing was copied.")
  }
}

// ---- Run ----

/**
 * Copies the ticked sections. Files already done by an earlier run (same size, stored SHA-256) are skipped without
 * being read. Each file that finishes is recorded. A stop leaves no partial file under a real name.
 */
export async function runFill(plan: FillPlan, options: RunOptions): Promise<RunResult> {
  if (plan.refusal) return { outcome: { status: 'failed', reason: 'not-allowed', copied: 0 }, doneEarlier: 0 }
  const chosen = new Set(options.selected)
  const part = options.part ?? 'all'
  const state = await readState(plan.targetRoot)
  const jobs: Job[] = []
  let doneEarlier = 0
  const earlierRows: { rel: string; size: number; sha256: string }[] = []
  for (let i = 0; i < plan.jobs.length; i++) {
    const job = plan.jobs[i]!
    if (!chosen.has(plan.jobSection[i]!)) continue
    const isSave = job.phase === 0
    if (part === 'saves' && !isSave) continue
    if (part === 'rest' && isSave) continue
    const stored = state.get(job.rel)
    if (stored && stored.size === job.size) {
      const here = await lstat(join(job.root, ...job.rel.split('/'))).catch(() => null)
      if (here?.isFile() && here.size === job.size) {
        doneEarlier++
        earlierRows.push({ rel: job.rel, size: job.size, sha256: stored.sha256 })
        continue
      }
    }
    job.sha256 = stored && stored.size === job.size ? stored.sha256 : null
    jobs.push(job)
  }
  // The known good and damaged list: written from what was placed and checked, never from what was only planned.
  const list = new ListBuilder()
  for (const d of plan.damagedEntries ?? []) list.add(d)
  for (const row of earlierRows) list.add({ kind: 'good', path: row.rel, size: row.size, sha256: row.sha256 })
  const stopper = new AbortController()
  const onAbort = () => stopper.abort()
  options.signal?.addEventListener('abort', onAbort)
  let placed = 0
  let outcome: CopyOutcome
  try {
    outcome = await copyJobs(jobs, [], {
      signal: stopper.signal,
      onProgress: options.onProgress,
      onPlaced: async (records) => {
        await writeState(plan.targetRoot, records)
        for (const r of records) list.add({ kind: 'good', path: r.rel, size: r.size, sha256: r.sha256 })
        placed += records.length
        if (options.stopAfterFiles !== undefined && placed >= options.stopAfterFiles) stopper.abort()
      }
    })
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
  }
  if (plan.listFile) await writeListSafely(plan.listFile, list.entries())
  return { outcome, doneEarlier }
}

/**
 * Writes the known list. A fill can take several runs (saves first, going on after a stop), so the list keeps what earlier
 * runs found; for a file in both, this run counts. Entries with a path the list can't hold are left out, and a failed write is not a copy failure.
 */
async function writeListSafely(file: string, entries: ListEntry[]): Promise<void> {
  const all = new ListBuilder()
  for (const e of entries) if (pathProblem(e.path) === null) all.add(e)
  const before = await readList(file)
  if (before.ok) for (const e of before.entries) all.add(e)
  await writeList(file, all.entries()).catch(() => undefined)
}

// ---- Read back ----

/** Files read at the same time. More than this makes an SD card thrash. */
export const CHECK_PARALLEL = 4
const CHECK_CHUNK = 1024 * 1024

export type CheckStatus = 'fine' | 'differs' | 'changed-since-copy' | 'missing' | 'unreadable'

export interface CheckRow {
  rel: string
  status: CheckStatus
  kind: ItemKind
}

export interface CheckResult {
  rows: CheckRow[]
  /** Files in the record that were read. */
  checked: number
  /** Files the plan expected that are not in the record (already on the card before this flow). Not read here. */
  notRecorded: number
  /** True when the person's stop ended the check early. The rows so far are kept. */
  stopped: boolean
}

export interface CheckOptions {
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  /** Relative paths the plan expected. Used only to count the ones not in the record. */
  expected?: string[]
}

/** Kind of a file on the card, from its path. Saves and gamelists can change after play, so they are told apart. */
export function kindOfRel(rel: string): ItemKind {
  const parts = rel.split('/')
  const name = parts[parts.length - 1]!
  if (lower(name) === 'gamelist.xml') return 'list'
  if (isSaveFileName(name) || parts.slice(1, -1).some((p) => SAVE_FOLDERS.has(lower(p)))) return 'save'
  if (parts[0] === 'bios') return 'bios'
  return 'game'
}

async function hashOf(abs: string): Promise<string> {
  const h = createHash('sha256')
  await new Promise<void>((ok, fail) => {
    const s = createReadStream(abs, { highWaterMark: CHECK_CHUNK })
    s.on('data', (chunk) => h.update(chunk))
    s.on('error', fail)
    s.on('end', () => ok())
  })
  return h.digest('hex')
}

async function checkOne(targetRoot: string, rel: string, want: { size: number; sha256: string; at: number }): Promise<CheckRow> {
  const kind = kindOfRel(rel)
  const abs = join(targetRoot, ...rel.split('/'))
  const st = await lstat(abs).catch(() => null)
  if (!st) return { rel, status: 'missing', kind }
  if (!st.isFile()) return { rel, status: 'differs', kind }
  if (st.size === want.size) {
    try {
      if ((await hashOf(abs)) === want.sha256) return { rel, status: 'fine', kind }
    } catch {
      return { rel, status: 'unreadable', kind }
    }
  } else {
    // A different size may still be a read problem; the bytes are compared only when the sizes match.
  }
  // Different from the copy. A save or gamelist, or a file changed after the copy, is "changed since copied", not a fault.
  const changed = kind === 'save' || kind === 'list' || st.mtimeMs > want.at
  return { rel, status: changed ? 'changed-since-copy' : 'differs', kind }
}

/**
 * Reads every file in the record again and compares its SHA-256 with the stored one. Four at a time. A file that
 * can't be read is "unreadable", never "fine". The surest check is after the card is taken out and put back in:
 * the computer may answer from its memory.
 */
export async function checkFilled(targetRoot: string, options: CheckOptions = {}): Promise<CheckResult> {
  const state = await readState(targetRoot)
  const entries = [...state.entries()]
  const rows: CheckRow[] = []
  let stopped = false
  let done = 0
  for (let i = 0; i < entries.length; i += CHECK_PARALLEL) {
    if (options.signal?.aborted) {
      stopped = true
      break
    }
    const group = entries.slice(i, i + CHECK_PARALLEL)
    const results = await Promise.all(group.map(([rel, want]) => checkOne(targetRoot, rel, want)))
    rows.push(...results)
    done += group.length
    options.onProgress?.(done, entries.length)
  }
  const notRecorded = options.expected ? options.expected.filter((rel) => !state.has(rel)).length : 0
  return { rows, checked: rows.length, notRecorded, stopped }
}

/** Rows to copy again: differing or missing files. Their records are dropped, so the next run copies them. */
export async function forgetRows(targetRoot: string, rows: CheckRow[]): Promise<number> {
  const bad = new Set(rows.filter((r) => r.status !== 'fine' && r.status !== 'unreadable').map((r) => r.rel))
  if (bad.size === 0) return 0
  const state = await readState(targetRoot)
  const keep = [...state.entries()].filter(([rel]) => !bad.has(rel)).map(([rel, v]) => ({ rel, size: v.size, sha256: v.sha256, at: v.at }))
  const dir = join(targetRoot, STUDIO)
  await mkdir(dir, { recursive: true })
  const text = keep.map((r) => JSON.stringify(r) + '\n').join('')
  const h = await open(join(dir, STATE_FILE), 'w')
  try {
    await h.write(text)
    await h.sync()
  } finally {
    await h.close()
  }
  return bad.size
}

export interface SetAsideResult {
  /** Files moved into the app's folder, so the next copy writes them again. */
  movedRels: string[]
  /** Saves and gamelists that differ: never moved without the person's yes. Asked, not done. */
  asks: string[]
  /** Files that could not be moved. Left as they are. */
  failed: string[]
}

/**
 * Moves files that this flow wrote and that no longer match, into .rk3326-studio/fill-set-aside/<stamp>/, so the copy
 * can write them again. Saves and gamelists are never moved here: they probably changed because someone played.
 */
export async function setAsideRows(targetRoot: string, rows: CheckRow[], stamp: string): Promise<SetAsideResult> {
  const result: SetAsideResult = { movedRels: [], asks: [], failed: [] }
  for (const row of rows) {
    if (row.status !== 'differs' && row.status !== 'changed-since-copy') continue
    if (row.kind === 'save' || row.kind === 'list') {
      result.asks.push(row.rel)
      continue
    }
    const from = join(targetRoot, ...row.rel.split('/'))
    const to = join(targetRoot, STUDIO, 'fill-set-aside', stamp, ...row.rel.split('/'))
    try {
      await mkdir(join(targetRoot, STUDIO, 'fill-set-aside', stamp, ...row.rel.split('/').slice(0, -1)), { recursive: true })
      if (await lstat(to).catch(() => null)) throw new Error('taken')
      await rename(from, to)
      result.movedRels.push(row.rel)
    } catch {
      result.failed.push(row.rel)
    }
  }
  if (result.movedRels.length) await forgetRows(targetRoot, rows.filter((r) => result.movedRels.includes(r.rel)))
  return result
}
