import { randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rmdir, unlink, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { listGamesIn, type ListedFile } from './listing'
import { isSaveFileName } from './saves'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type {
  ApplyOutcome,
  BackupProgress,
  ChangeFailure,
  ChangePlan,
  ChangeRecord,
  Drive,
  MoveStep,
  Partition,
  UndoOutcome
} from './types'

type OnProgress = (progress: BackupProgress) => void

/*
 * Set-aside changes. Every file move happens inside ONE games partition and is recorded first, so it can be
 * put back. Nothing here overwrites a file, copies across partitions or follows a symbolic link.
 *
 * On the card:
 *   .rk3326-studio/history/<changeId>.json          the record (state: running, done or undone)
 *   .rk3326-studio/archive/<changeId>/<from path>    files that were set aside
 */

const STUDIO = '.rk3326-studio'
const CHANGE_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const RECORD_FILE = /^(\d{8}-\d{6}-[0-9a-f]{6})\.json$/
const MAX_RECORD_BYTES = 1024 * 1024
const MAX_RECORDS = 1000
/** Larger plans are split: a record holds every step, and must stay under MAX_RECORD_BYTES to be listed. */
const MAX_STEPS = 2000
/** FAT and exFAT store times in 2-second steps. */
const MTIME_TOLERANCE_MS = 2000
const PROTECTED_FOLDERS = new Set(['savedata', 'ppsspp_state'])
const MOVE_FAILED = "This file couldn't be moved."
const MAX_PREVIEWS = 200

/** A stop that is already explained in plain terms. */
class Stop extends Error {
  constructor(readonly reason: ChangeFailure) {
    super(reason)
  }
}

interface StoredRecord {
  id: string
  title: string
  /** ISO 8601. */
  created: string
  state: 'running' | 'done' | 'undone'
  steps: MoveStep[]
}

// ---- Concurrency ----

/** Only one apply or undo at a time in this process. */
let busy = false

async function exclusive<T>(run: () => Promise<T>, refused: T): Promise<T> {
  if (busy) return refused
  busy = true
  try {
    return await run()
  } finally {
    busy = false
  }
}

// ---- Plan memory ----

/**
 * Which games partition each preview was made for. A plan carries no partition, so when a card has two
 * games partitions, apply needs this to know which one to use. Lost on restart, which is safe: apply then refuses.
 */
const previews = new Map<string, { label: string | null }>()

function remember(planId: string, label: string | null): void {
  previews.set(planId, { label })
  if (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
}

// ---- Public functions ----

/** Works out how to set games aside in the card's archive folder. Only reads. `gameIds` are Game.id values. */
export async function planArchive(drive: Drive, gameIds: string[]): Promise<ChangePlan> {
  const id = newChangeId()
  const safety = checkDrive(drive)
  if (!safety.ok) return emptyPlan(id, [safety.reason])

  const partitions = gamesPartitions(drive)
  const skipped: string[] = []
  let target: Partition | null = null
  const wanted: string[] = []
  const seen = new Set<string>()
  for (const gameId of gameIds) {
    if (typeof gameId !== 'string' || seen.has(gameId)) continue
    seen.add(gameId)
    const owner = ownerOf(partitions, gameId)
    if (!owner) {
      skipped.push(`${baseName(gameId)} is no longer on the card.`)
      continue
    }
    if (target === null) target = owner.partition
    else if (owner.partition !== target) {
      skipped.push(`${baseName(gameId)} is on another games partition, so it is not in this change.`)
      continue
    }
    wanted.push(owner.localId)
  }
  if (target === null) return emptyPlan(id, skipped)

  let listing
  try {
    listing = await listGamesIn(target.mountPath!, { titles: false, files: true })
  } catch {
    return emptyPlan(id, [...skipped, "The games partition couldn't be read."])
  }
  const gameFiles = listing.gameFiles ?? new Map<string, ListedFile[]>()
  const titles = new Map(listing.games.map((g) => [g.id, g.title]))

  const archived: string[] = []
  for (const local of wanted) {
    if (!gameFiles.has(local)) {
      skipped.push(`${baseName(local)} is no longer on the card.`)
    } else if (!archived.includes(local)) {
      archived.push(local)
    }
  }

  // Files that a game NOT being set aside also uses. Those stay where they are.
  const archivedSet = new Set(archived)
  const kept = new Map<string, string>()
  for (const [gameId, files] of gameFiles) {
    if (archivedSet.has(gameId)) continue
    for (const f of files) kept.set(f.path.toLowerCase(), titles.get(gameId) ?? baseName(gameId))
  }

  const steps: MoveStep[] = []
  const claimed = new Set<string>()
  const notes: string[] = []
  let games = 0
  for (const gameId of archived) {
    const name = titles.get(gameId) ?? baseName(gameId)
    const gameSteps: MoveStep[] = []
    const gameClaims: string[] = []
    for (const f of gameFiles.get(gameId)!) {
      const key = f.path.toLowerCase()
      const fileName = baseName(f.path)
      if (claimed.has(key) || gameClaims.includes(key)) continue
      if (!isSafeRelative(f.path) || isStudioPath(f.path)) {
        notes.push(`${fileName} has a name this app can't move safely, so it stays where it is.`)
        continue
      }
      if (isProtected(f.path)) {
        notes.push(`${fileName} is save data, so it stays where it is.`)
        continue
      }
      const other = kept.get(key)
      if (other !== undefined) {
        notes.push(`${fileName} is also used by ${other}, which is not being set aside, so it stays where it is.`)
        continue
      }
      gameSteps.push({
        from: f.path,
        to: `${STUDIO}/archive/${id}/${f.path}`,
        bytes: f.size,
        modifiedMs: f.mtimeMs
      })
      gameClaims.push(key)
    }
    if (steps.length + gameSteps.length > MAX_STEPS) {
      notes.push(`${name} was left out: this change would hold too many files.`)
      continue
    }
    if (gameSteps.length === 0) continue
    steps.push(...gameSteps)
    for (const key of gameClaims) claimed.add(key)
    games++
  }

  if (steps.length === 0) return emptyPlan(id, [...skipped, ...notes])
  remember(id, target.label)
  return {
    id,
    title: titleFor(games),
    steps,
    bytes: steps.reduce((sum, s) => sum + s.bytes, 0),
    skipped: [...skipped, ...notes]
  }
}

/** Carries out a plan exactly as previewed, or not at all. Never overwrites or deletes. */
export async function applyPlan(drive: Drive, plan: ChangePlan, onProgress: OnProgress = () => {}): Promise<ApplyOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  return exclusive(() => runApply(drive, plan, onProgress), { status: 'failed', reason: 'other' })
}

/** Changes made to this card, newest first. */
export async function listChanges(drive: Drive): Promise<ChangeRecord[]> {
  try {
    if (!checkDrive(drive).ok) return []
    const seen = new Set<string>()
    const out: ChangeRecord[] = []
    let scanned = 0
    for (const partition of gamesPartitions(drive)) {
      const dir = await historyFolder(partition.mountPath!)
      if (dir === null) continue
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        continue
      }
      for (const name of names) {
        const match = RECORD_FILE.exec(name)
        if (!match) continue
        if (scanned >= MAX_RECORDS) break
        scanned++
        const id = match[1]!
        if (seen.has(id)) continue
        const record = await readRecordAt(join(dir, name), id)
        if (!record) continue
        seen.add(id)
        out.push(toChangeRecord(record))
      }
    }
    return out.sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.id < b.id ? 1 : -1))
  } catch {
    return []
  }
}

/** Puts a change's files back. Never overwrites. Safe to run again after a failure. */
export async function undoChange(drive: Drive, changeId: string, onProgress: OnProgress = () => {}): Promise<UndoOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  if (typeof changeId !== 'string' || !CHANGE_ID.test(changeId)) return { status: 'failed', reason: 'other' }
  return exclusive(() => runUndo(drive, changeId, onProgress), { status: 'failed', reason: 'other' })
}

// ---- Planning helpers ----

function emptyPlan(id: string, skipped: string[], games = 0): ChangePlan {
  return { id, title: titleFor(games), steps: [], bytes: 0, skipped }
}

function titleFor(games: number): string {
  return `Set aside ${games} ${games === 1 ? 'game' : 'games'}`
}

/** Which partition an id belongs to. With one partition ids have no label; with two, each id starts with its label. */
function ownerOf(partitions: Partition[], gameId: string): { partition: Partition; localId: string } | null {
  if (partitions.length === 1) return { partition: partitions[0]!, localId: gameId }
  for (const partition of partitions) {
    const prefix = `${partition.label}/`
    if (gameId.startsWith(prefix)) return { partition, localId: gameId.slice(prefix.length) }
  }
  return null
}

function newChangeId(now: Date = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return `${day}-${time}-${randomBytes(3).toString('hex')}`
}

// ---- Path rules ----

/** A path inside the games partition: "/" separated, no empty, "." or ".." parts, no backslash, colon or control character. */
function isSafeRelative(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000) return false
  if (/[\\:\u0000-\u001f]/.test(value)) return false
  if (value.startsWith('/')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

function isStudioPath(rel: string): boolean {
  return rel.split('/').some((part) => part.toLowerCase() === STUDIO)
}

/** Save files, including save-state folders on PSP, and game lists never move. */
function isProtected(rel: string): boolean {
  const parts = rel.split('/')
  const name = parts[parts.length - 1]!
  if (isSaveFileName(name) || name.toLowerCase() === 'gamelist.xml') return true
  return parts.slice(1, -1).some((part) => PROTECTED_FOLDERS.has(part.toLowerCase()))
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

/**
 * Checks a list of steps from an untrusted plan or record. Every path must be safe, `to` must be exactly
 * the archive path for this id, and no two steps may share a name (case-insensitively, as exFAT does).
 */
function validateSteps(id: string, raw: unknown): MoveStep[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) return null
  const prefix = `${STUDIO}/archive/${id}/`
  const froms = new Set<string>()
  const tos = new Set<string>()
  const out: MoveStep[] = []
  for (const item of raw) {
    if (!isObject(item)) return null
    const { from, to, bytes, modifiedMs } = item
    if (!isSafeRelative(from) || !isSafeRelative(to)) return null
    if (isStudioPath(from) || isProtected(from)) return null
    if (to !== prefix + from) return null
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return null
    if (typeof modifiedMs !== 'number' || !Number.isFinite(modifiedMs)) return null
    const fromKey = from.toLowerCase()
    const toKey = to.toLowerCase()
    if (froms.has(fromKey) || tos.has(toKey)) return null
    froms.add(fromKey)
    tos.add(toKey)
    out.push({ from, to, bytes, modifiedMs })
  }
  return out
}

function parseRecord(text: string, expectedId: string): StoredRecord | null {
  if (!CHANGE_ID.test(expectedId)) return null
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObject(data) || data.id !== expectedId) return null
  const title = typeof data.title === 'string' && data.title.length <= 300 ? data.title : null
  const created = typeof data.created === 'string' && !Number.isNaN(Date.parse(data.created)) ? data.created : null
  if (title === null || created === null) return null
  if (data.state !== 'running' && data.state !== 'done' && data.state !== 'undone') return null
  const steps = validateSteps(expectedId, data.steps)
  if (steps === null) return null
  return { id: expectedId, title, created, state: data.state, steps }
}

function serialise(record: StoredRecord): string {
  const data = {
    format: 1,
    id: record.id,
    title: record.title,
    created: record.created,
    state: record.state,
    steps: record.steps.map((s) => ({ from: s.from, to: s.to, bytes: s.bytes, modifiedMs: s.modifiedMs }))
  }
  return JSON.stringify(data, null, 2) + '\n'
}

function toChangeRecord(record: StoredRecord): ChangeRecord {
  return {
    id: record.id,
    title: record.title,
    created: record.created,
    files: record.steps.length,
    bytes: record.steps.reduce((sum, s) => sum + s.bytes, 0),
    state: record.state === 'running' ? 'interrupted' : record.state
  }
}

// ---- File system helpers ----

function absOf(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return null
    throw error
  }
}

/** Whether the games partition folder is still there. */
async function rootPresent(root: string): Promise<boolean> {
  try {
    return (await lstat(root)).isDirectory()
  } catch {
    return false
  }
}

async function checkRoot(root: string): Promise<void> {
  let info: Stats
  try {
    info = await lstat(root)
  } catch {
    throw new Stop('card-removed')
  }
  if (!info.isDirectory()) throw new Stop('other')
}

/**
 * Checks that every folder in `parts` is a real folder (not a link). Returns 'missing' if one doesn't exist yet.
 * Done before any lstat of a path below it, because lstat follows links in the middle of a path.
 */
async function ancestorState(root: string, parts: string[]): Promise<'ok' | 'missing'> {
  let rel = ''
  for (const part of parts) {
    rel = rel ? `${rel}/${part}` : part
    const info = await lstatOrNull(absOf(root, rel))
    if (info === null) return 'missing'
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Stop('other')
  }
  return 'ok'
}

/** The entry at a path inside the games partition, or null if it isn't there. */
async function entryAt(root: string, rel: string): Promise<Stats | null> {
  const parts = rel.split('/')
  if ((await ancestorState(root, parts.slice(0, -1))) === 'missing') return null
  return lstatOrNull(absOf(root, rel))
}

/** Creates the folders in `parts` that don't exist, recording each one made (relative to root) in `created`. */
async function ensureDirs(root: string, parts: string[], created: string[]): Promise<void> {
  let rel = ''
  for (const part of parts) {
    rel = rel ? `${rel}/${part}` : part
    const abs = absOf(root, rel)
    const info = await lstatOrNull(abs)
    if (info === null) {
      await mkdir(abs)
      created.push(rel)
    } else if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Stop('other')
    }
  }
}

/** Removes folders we made, deepest first. rmdir only removes empty folders, so nothing else can go. */
async function removeCreated(root: string, created: string[]): Promise<void> {
  for (const rel of [...created].reverse()) {
    await rmdir(absOf(root, rel)).catch(() => {})
  }
}

async function fsyncFolder(dir: string): Promise<void> {
  // Folders can't be synced on every system (Windows, some card readers). That is not an error.
  try {
    const handle = await open(dir, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    /* ignored */
  }
}

/** Writes a record in one step: a temp file, fsync, rename over the record, then fsync the folder. */
async function writeRecord(root: string, record: StoredRecord, created: string[]): Promise<void> {
  await ensureDirs(root, [STUDIO, 'history'], created)
  const dir = absOf(root, `${STUDIO}/history`)
  const finalPath = join(dir, `${record.id}.json`)
  const temp = join(dir, `.${record.id}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    const handle = await open(temp, 'wx')
    try {
      await handle.writeFile(serialise(record), 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temp, finalPath)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
  await fsyncFolder(dir)
}

/** Turns any error into one of the plain reasons. Read-only is detected from the error; a missing card from the root. */
async function failureOf(error: unknown, root: string): Promise<ChangeFailure> {
  if (error instanceof Stop) return error.reason
  const c = code(error)
  if (c === 'EROFS' || c === 'EACCES' || c === 'EPERM') return 'read-only'
  if ((c === 'ENOENT' || c === 'EIO' || c === 'ENXIO' || c === 'ENODEV') && !(await rootPresent(root))) {
    return 'card-removed'
  }
  return 'other'
}

/** Which games partition a plan belongs to. */
function rootForPlan(drive: Drive, planId: string): { root: string } | { reason: ChangeFailure } {
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { reason: 'card-removed' }
  const known = previews.get(planId)
  if (partitions.length === 1) {
    const only = partitions[0]!
    if (known && known.label !== only.label) return { reason: 'other' }
    return { root: only.mountPath! }
  }
  if (!known) return { reason: 'other' }
  const match = partitions.find((p) => p.label === known.label)
  return match ? { root: match.mountPath! } : { reason: 'other' }
}

/** The history folder of a games partition, or null if there isn't one (or it's unsafe to use). */
async function historyFolder(root: string): Promise<string | null> {
  try {
    if ((await ancestorState(root, [STUDIO, 'history'])) === 'missing') return null
  } catch {
    return null
  }
  return absOf(root, `${STUDIO}/history`)
}

async function readRecordAt(path: string, id: string): Promise<StoredRecord | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_RECORD_BYTES) return null
    const text = await readFile(path, 'utf8')
    return parseRecord(text, id)
  } catch {
    return null
  }
}

// ---- Apply ----

async function runApply(drive: Drive, plan: ChangePlan, onProgress: OnProgress): Promise<ApplyOutcome> {
  const failed = (reason: ChangeFailure): ApplyOutcome => ({ status: 'failed', reason })
  const valid = validatePlan(plan)
  if (valid === null) return failed('other')
  const located = rootForPlan(drive, valid.id)
  if ('reason' in located) return failed(located.reason)
  const root = located.root
  const id = valid.id
  const steps = valid.steps
  const created: string[] = []
  const moved: MoveStep[] = []
  const record = (state: StoredRecord['state']): StoredRecord => ({
    id,
    title: valid.title,
    created: createdAt,
    state,
    steps
  })
  const createdAt = new Date().toISOString()

  // 1 to 3: check every step, then write the record as "running", before anything moves.
  try {
    await checkRoot(root)
    await preflight(root, steps, id)
    if (Buffer.byteLength(serialise(record('running'))) > MAX_RECORD_BYTES) throw new Stop('other')
    await writeRecord(root, record('running'), created)
  } catch (error) {
    const reason = await failureOf(error, root)
    await removeCreated(root, created)
    return failed(reason)
  }

  // 4: move each file. Stop at the first problem.
  let failure: ChangeFailure | null = null
  const total = steps.length
  for (let i = 0; i < total; i++) {
    const step = steps[i]!
    try {
      await checkRoot(root)
      await ensureDirs(root, step.to.split('/').slice(0, -1), created)
      if ((await entryAt(root, step.to)) !== null) throw new Stop('changed-since-preview')
      try {
        await rename(absOf(root, step.from), absOf(root, step.to))
      } catch (error) {
        // A rename can fail after it has already happened. Only count it as moved if it has.
        if (await hasMoved(root, step)) moved.push(step)
        throw error
      }
      moved.push(step)
      const landed = await entryAt(root, step.to)
      if (!landed || !landed.isFile() || landed.size !== step.bytes) throw new Stop('other')
      if ((await entryAt(root, step.from)) !== null) throw new Stop('other')
      onProgress({ done: i + 1, total })
    } catch (error) {
      failure = await failureOf(error, root)
      break
    }
  }

  // 6: everything moved. Mark the record done.
  if (failure === null) {
    try {
      await writeRecord(root, record('done'), created)
      return { status: 'done', changeId: id, files: total }
    } catch (error) {
      return { status: 'interrupted', changeId: id, reason: await failureOf(error, root) }
    }
  }

  // 5: put back what moved, in reverse. Try every step, even after one fails.
  let allBack = true
  for (let j = moved.length - 1; j >= 0; j--) {
    try {
      await putBack(root, moved[j]!)
    } catch {
      allBack = false
    }
  }
  if (!allBack) return { status: 'interrupted', changeId: id, reason: failure }

  // All back: remove the record and the folders we made. If the record can't be removed, leave it so undo can finish.
  try {
    await unlink(absOf(root, `${STUDIO}/history/${id}.json`))
  } catch (error) {
    if (code(error) !== 'ENOENT') return { status: 'interrupted', changeId: id, reason: failure }
  }
  await removeCreated(root, created)
  return failed(failure)
}

function validatePlan(plan: unknown): { id: string; title: string; steps: MoveStep[] } | null {
  if (!isObject(plan)) return null
  const { id, title } = plan
  if (typeof id !== 'string' || !CHANGE_ID.test(id)) return null
  if (typeof title !== 'string' || title.length > 300) return null
  const steps = validateSteps(id, plan.steps)
  return steps === null ? null : { id, title, steps }
}

/** Step 2: every file is still as previewed, and nothing is in the way. Changes nothing. */
async function preflight(root: string, steps: MoveStep[], id: string): Promise<void> {
  if ((await entryAt(root, `${STUDIO}/history/${id}.json`)) !== null) throw new Stop('other')
  for (const step of steps) {
    await checkRoot(root)
    const from = await entryAt(root, step.from)
    if (!from || !from.isFile()) throw new Stop('changed-since-preview')
    if (from.size !== step.bytes || Math.abs(from.mtimeMs - step.modifiedMs) > MTIME_TOLERANCE_MS) {
      throw new Stop('changed-since-preview')
    }
    if ((await entryAt(root, step.to)) !== null) throw new Stop('changed-since-preview')
  }
}

async function hasMoved(root: string, step: MoveStep): Promise<boolean> {
  try {
    const from = await entryAt(root, step.from)
    const to = await entryAt(root, step.to)
    return from === null && to !== null && to.isFile()
  } catch {
    return false
  }
}

/** Moves one set-aside file back. Refuses to overwrite anything. */
async function putBack(root: string, step: MoveStep): Promise<void> {
  await checkRoot(root)
  const from = await entryAt(root, step.from)
  const to = await entryAt(root, step.to)
  if (from === null && to !== null && to.isFile()) {
    await rename(absOf(root, step.to), absOf(root, step.from))
    const back = await entryAt(root, step.from)
    if (!back || !back.isFile()) throw new Stop('other')
    return
  }
  // Already back, or something is in the way. Either way, nothing to do.
  if (from !== null && to === null) return
  throw new Stop('other')
}

// ---- Undo ----

async function findRecord(
  drive: Drive,
  id: string
): Promise<{ root: string; record: StoredRecord } | { reason: ChangeFailure }> {
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return { reason: 'card-removed' }
  const found: { root: string; text: string }[] = []
  for (const partition of partitions) {
    const root = partition.mountPath!
    let dir: string | null
    try {
      dir = await historyFolder(root)
    } catch {
      return { reason: 'other' }
    }
    if (dir === null) continue
    const path = join(dir, `${id}.json`)
    const info = await lstatOrNull(path).catch(() => null)
    if (!info || !info.isFile() || info.size > MAX_RECORD_BYTES) continue
    const text = await readFile(path, 'utf8').catch(() => null)
    if (text !== null) found.push({ root, text })
  }
  if (found.length !== 1) return { reason: 'other' }
  const record = parseRecord(found[0]!.text, id)
  return record ? { root: found[0]!.root, record } : { reason: 'other' }
}

async function runUndo(drive: Drive, id: string, onProgress: OnProgress): Promise<UndoOutcome> {
  const failed = (reason: ChangeFailure): UndoOutcome => ({ status: 'failed', reason })
  const found = await findRecord(drive, id).catch((): { reason: ChangeFailure } => ({ reason: 'other' }))
  if ('reason' in found) return failed(found.reason)
  const { root, record } = found
  if (record.state === 'undone') return { status: 'done', files: 0 }

  const total = record.steps.length
  const left: { path: string; reason: string }[] = []
  try {
    for (let i = 0; i < total; i++) {
      const step = record.steps[i]!
      try {
        const reason = await undoStep(root, step)
        if (reason !== null) left.push({ path: step.from, reason })
      } catch {
        if (!(await rootPresent(root))) return failed('card-removed')
        left.push({ path: step.from, reason: MOVE_FAILED })
      }
      onProgress({ done: i + 1, total })
    }
  } catch (error) {
    return failed(await failureOf(error, root))
  }

  if (left.length > 0) return { status: 'partial', files: total - left.length, left }

  try {
    await writeRecord(root, { ...record, state: 'undone' }, [])
  } catch (error) {
    return failed(await failureOf(error, root))
  }
  await removeEmptyArchive(root, record)
  return { status: 'done', files: total }
}

/** Puts one file back. Returns a plain reason if it was left alone, or null when it is in its place. */
async function undoStep(root: string, step: MoveStep): Promise<string | null> {
  await checkRoot(root)
  const from = await entryAt(root, step.from)
  const to = await entryAt(root, step.to)
  if (from !== null && to !== null) return 'Another file with this name is there now.'
  if (from === null && to === null) return 'This file is missing from the card.'
  if (from !== null) return null // Already back.
  if (!to!.isFile()) return MOVE_FAILED
  if (to!.size !== step.bytes) return 'This file has changed since it was set aside.'
  await ensureDirs(root, step.from.split('/').slice(0, -1), [])
  if ((await entryAt(root, step.from)) !== null) return 'Another file with this name is there now.'
  await rename(absOf(root, step.to), absOf(root, step.from))
  const back = await entryAt(root, step.from)
  if (!back || !back.isFile()) throw new Stop('other')
  return null
}

/** Removes the archive folders of a change that are now empty, deepest first. */
async function removeEmptyArchive(root: string, record: StoredRecord): Promise<void> {
  const base = `${STUDIO}/archive/${record.id}`
  const dirs = new Set<string>([base, `${STUDIO}/archive`])
  for (const step of record.steps) {
    const parts = step.to.split('/').slice(0, -1)
    for (let k = 1; k <= parts.length; k++) dirs.add(parts.slice(0, k).join('/'))
  }
  const ordered = [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)
  for (const rel of ordered) {
    await rmdir(absOf(root, rel)).catch(() => {})
  }
}
