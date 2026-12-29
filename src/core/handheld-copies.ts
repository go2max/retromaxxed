import { createHash, randomBytes } from 'node:crypto'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { applySaves, saveRefusal, type SaveWrite } from './changes'
import { consoleName, consoleInfo } from './consoles'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import { fingerprintOf } from './save-vault'
import { decodeSaveHex } from './save-copies'
import type { ApplyOutcome, Drive, Partition } from './types'

/*
 * The save copies the handheld keeps on the card (handheld/payload/boot.sh). The Saves tab shows them and can put one
 * back. A copy is checked against its record (rk3326-studio/save-copies/s/<id>-<counter>.sha: "sha256 bytes") before it
 * is shown as good; a copy that does not match, or has no record, is shown as damaged and can't be put back.
 *
 * Names on the card are untrusted: a name is turned into a path only by decodeSaveHex and saveRefusal. A put-back is a
 * "saves" change from changes.ts, so the card's current save is kept first and History can undo it.
 * The handheld's clock may be wrong, so times are shown only as "about".
 */

export const COPY_FOLDER = 'rk3326-studio/save-copies'
const MAX_INDEX_BYTES = 4 * 1024 * 1024
const MAX_VERSIONS = 50_000
const MAX_COPY_BYTES = 4 * 1024 * 1024
const READ_GROUP = 200
const MAX_PICKS = 200
const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const VERSION_NAME = /^([0-9]{6})-([0-9]{9})\.save$/

export type CopyStatus = 'ok' | 'damaged' | 'no-record' | 'too-big'

export interface HandheldCopy {
  /** The games partition the copy is stored on (its label). */
  store: string
  id: number
  counter: number
  bytes: number
  /** ISO time of the copy's file, or null. Show only as "about". */
  modified: string | null
  status: CopyStatus
}

export interface HandheldCopyGame {
  /** The games partition the save belongs to (its label). */
  source: string
  /** The save's path inside the games folder, with "/" between folders. */
  path: string
  /** A plain name for the list: control characters replaced, and cut short. */
  title: string
  console: string
  consoleName: string
  /** Newest first, by counter. */
  copies: HandheldCopy[]
}

export interface HandheldCopiesView {
  /** The status line the handheld wrote for each games partition (what was copied, and what was not, and why). */
  status: string[]
  games: HandheldCopyGame[]
  /** Copies that could not be shown: a damaged index, a folder that could not be read, or entries with no save. */
  skipped: number
}

interface IndexEntry {
  rel: string | null
  root: string
  id: number
}

/** The text a name is shown as: control characters out, and at most 120 characters. */
export function plainTitle(path: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = path.replace(/[\u0000-\u001f\u007f]/g, '?')
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean
}

function parseIndex(text: string): Map<number, IndexEntry> {
  const out = new Map<number, IndexEntry>()
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line === '' || line.startsWith('#')) continue
    const f = line.split('\t')
    if (f.length !== 7) continue
    const [keyhex, root, idText, ss, sm, lc, lb] = f as [string, string, string, string, string, string, string]
    if (!/^[0-9]+$/.test(idText) || ![ss, sm, lc, lb].every((n) => /^[0-9]+$/.test(n))) continue
    const id = Number(idText)
    out.set(id, { rel: decodeSaveHex(keyhex), root, id })
  }
  return out
}

/** The games partition a copy's save belongs to: the same card with one partition, the other card with two. */
function sourceOf(store: Partition, parts: Partition[]): Partition | null {
  if (parts.length === 1) return store
  if (parts.length === 2) return parts.find((p) => p !== store) ?? null
  return null
}

async function readSmall(path: string, max: number): Promise<Buffer | null> {
  try {
    const st = await lstat(path)
    if (!st.isFile() || st.size > max) return null
    return await readFile(path)
  } catch {
    return null
  }
}

function isoOf(ms: number): string | null {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null
}

/** Reads the copies on every games partition of the card, and checks each against its record. Only reads. */
export async function readHandheldCopies(drive: Drive): Promise<HandheldCopiesView> {
  const parts = gamesPartitions(drive)
  const games = new Map<string, HandheldCopyGame>()
  const status: string[] = []
  let skipped = 0
  let seen = 0
  for (const store of parts) {
    if (!store.mountPath) continue
    const dir = `${store.mountPath}/${COPY_FOLDER}`
    const source = sourceOf(store, parts)
    const line = await readSmall(`${dir}/status.txt`, 2048)
    if (line !== null) status.push(plainTitle(line.toString('utf8').trim()))
    const index = await readSmall(`${dir}/index.tsv`, MAX_INDEX_BYTES)
    if (index === null) continue
    const entries = parseIndex(index.toString('utf8'))
    let names: string[]
    try {
      names = await readdir(`${dir}/s`)
    } catch {
      skipped += 1
      continue
    }
    const versions = names.map((n) => VERSION_NAME.exec(n)).filter((m): m is RegExpExecArray => m !== null)
    for (let i = 0; i < versions.length && seen < MAX_VERSIONS; i += READ_GROUP) {
      const group = versions.slice(i, i + READ_GROUP)
      const found = await Promise.all(group.map((m) => checkCopy(dir, m[0], m[1]!, m[2]!)))
      for (const copy of found) {
        seen += 1
        const entry = entries.get(copy.id)
        if (!entry || entry.rel === null || source === null || copy.skip) {
          skipped += 1
          continue
        }
        const key = `${source.label}\u0000${entry.rel}`
        let game = games.get(key)
        if (!game) {
          const top = entry.rel.split('/')[0] ?? ''
          const info = consoleInfo(top)
          game = {
            source: source.label ?? '',
            path: entry.rel,
            title: plainTitle(entry.rel),
            console: info ? top : '',
            consoleName: info ? consoleName(top) : 'Other',
            copies: []
          }
          games.set(key, game)
        }
        game.copies.push({ store: store.label ?? '', id: copy.id, counter: copy.counter, bytes: copy.bytes, modified: copy.modified, status: copy.status })
      }
    }
  }
  const list = [...games.values()]
  for (const g of list) g.copies.sort((a, b) => b.counter - a.counter)
  list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { status, games: list, skipped }
}

async function checkCopy(
  dir: string,
  name: string,
  idText: string,
  ctrText: string
): Promise<{ id: number; counter: number; bytes: number; modified: string | null; status: CopyStatus; skip: boolean }> {
  const id = Number(idText)
  const counter = Number(ctrText)
  const path = `${dir}/s/${name}`
  let st: { size: number; mtimeMs: number; isFile(): boolean } | null = null
  try {
    st = await lstat(path)
  } catch {
    st = null
  }
  const base = { id, counter, bytes: st?.size ?? 0, modified: st ? isoOf(st.mtimeMs) : null }
  if (!st || !st.isFile()) return { ...base, status: 'damaged', skip: true }
  if (st.size > MAX_COPY_BYTES) return { ...base, status: 'too-big', skip: false }
  const record = await readSmall(`${dir}/s/${name.replace(/\.save$/, '.sha')}`, 256)
  const data = await readSmall(path, MAX_COPY_BYTES)
  if (data === null) return { ...base, status: 'damaged', skip: false }
  if (record === null) return { ...base, status: 'no-record', skip: false }
  const [sum, size] = record.toString('utf8').trim().split(' ')
  const hash = createHash('sha256').update(data).digest('hex')
  const ok = sum === hash && size === String(data.length)
  return { ...base, status: ok ? 'ok' : 'damaged', skip: false }
}

/* ---- Putting one back ---- */

export interface CopyPick {
  store: string
  id: number
  counter: number
}

export interface CopyPreviewItem {
  title: string
  source: string
  path: string
  bytes: number
  /** True when the card has a save there now (it is kept as a copy first). */
  replaces: boolean
  modified: string | null
  counter: number
}

export interface CopyPreview {
  planId: string
  items: CopyPreviewItem[]
  refused: { title: string; reason: string }[]
}

interface PlannedCopy extends SaveWrite {
  label: string
  previousSha: string | null
}

interface StoredPlan {
  cardId: string
  writes: PlannedCopy[]
  createdMs: number
}

const plans = new Map<string, StoredPlan>()

function remember(plan: StoredPlan): string {
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  const now = Date.now()
  for (const [key, value] of plans) if (now - value.createdMs > PLAN_MAX_AGE_MS) plans.delete(key)
  while (plans.size > PLAN_LIMIT) plans.delete(plans.keys().next().value!)
  return id
}

async function currentSha(mount: string, rel: string): Promise<string | null | 'unreadable'> {
  const abs = `${mount}/${rel}`
  let st
  try {
    st = await lstat(abs)
  } catch {
    return null
  }
  if (!st.isFile()) return 'unreadable'
  try {
    const handle = await open(abs, 'r')
    try {
      return createHash('sha256').update(await handle.readFile()).digest('hex')
    } finally {
      await handle.close()
    }
  } catch {
    return 'unreadable'
  }
}

/** Works out what putting these copies back would do. Only reads; the picks are checked again against the card. */
export async function planHandheldRestore(drive: Drive, picks: CopyPick[]): Promise<CopyPreview | null> {
  if (!checkDrive(drive).ok || fingerprintOf(drive) === null) return null
  if (!Array.isArray(picks) || picks.length === 0 || picks.length > MAX_PICKS) return null
  const view = await readHandheldCopies(drive)
  const parts = gamesPartitions(drive)
  const items: CopyPreviewItem[] = []
  const refused: { title: string; reason: string }[] = []
  const writes: PlannedCopy[] = []
  for (const pick of picks) {
    const game = view.games.find((g) => g.copies.some((c) => c.store === pick.store && c.id === pick.id && c.counter === pick.counter))
    const copy = game?.copies.find((c) => c.store === pick.store && c.id === pick.id && c.counter === pick.counter)
    if (!game || !copy) {
      refused.push({ title: 'Save', reason: "This copy isn't on the card any more, so nothing was put back." })
      continue
    }
    if (copy.status !== 'ok') {
      refused.push({
        title: game.title,
        reason: copy.status === 'no-record' ? "This copy has no record, so it wasn't put back." : copy.status === 'too-big' ? 'This copy is too big to put back here.' : "This copy is damaged (it doesn't match its record), so it wasn't put back."
      })
      continue
    }
    const refusal = saveRefusal(game.path)
    if (refusal !== null) {
      refused.push({ title: game.title, reason: `This save ${refusal}, so it wasn't put back.` })
      continue
    }
    const part = parts.find((p) => p.label === game.source)
    if (!part?.mountPath) {
      refused.push({ title: game.title, reason: "The games partition for this save isn't on the card." })
      continue
    }
    const storeMount = parts.find((p) => p.label === pick.store)?.mountPath
    const data = storeMount ? await readCopyData(storeMount, pick) : null
    if (data === null) {
      refused.push({ title: game.title, reason: "This copy couldn't be read, so it wasn't put back." })
      continue
    }
    const prev = await currentSha(part.mountPath, game.path)
    if (prev === 'unreadable') {
      refused.push({ title: game.title, reason: "The card's copy of this save couldn't be read, so it was left alone." })
      continue
    }
    writes.push({ label: game.source, path: game.path, sha256: createHash('sha256').update(data).digest('hex'), data, previousSha: prev })
    items.push({ title: game.title, source: game.source, path: game.path, bytes: data.length, replaces: prev !== null, modified: copy.modified, counter: copy.counter })
  }
  const planId = remember({ cardId: fingerprintOf(drive)!, writes, createdMs: Date.now() })
  return { planId, items, refused }
}

/** The bytes of one copy from the store it is on, checked against its record again. Null when they don't match. */
async function readCopyData(storeMount: string, pick: CopyPick): Promise<Buffer | null> {
  const name = `${String(pick.id).padStart(6, '0')}-${String(pick.counter).padStart(9, '0')}`
  const dir = `${storeMount}/${COPY_FOLDER}/s`
  const data = await readSmall(`${dir}/${name}.save`, MAX_COPY_BYTES)
  const record = await readSmall(`${dir}/${name}.sha`, 256)
  if (data === null || record === null) return null
  const [sum, size] = record.toString('utf8').trim().split(' ')
  if (sum !== createHash('sha256').update(data).digest('hex') || size !== String(data.length)) return null
  return data
}

export interface CopyApplyOutcome {
  parts: { label: string; saves: number; outcome: ApplyOutcome }[]
  refused: string[]
  failure: 'changed-since-preview' | 'card-file-list' | 'other' | null
}

/** Puts back what a preview showed. Each games partition is one change that History can undo. */
export async function applyHandheldRestore(drive: Drive, planId: string): Promise<CopyApplyOutcome> {
  const stored = plans.get(planId)
  plans.delete(planId)
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return { parts: [], refused: [], failure: 'changed-since-preview' }
  const parts = gamesPartitions(drive)
  for (const write of stored.writes) {
    const part = parts.find((p) => p.label === write.label)
    if (!part?.mountPath) return { parts: [], refused: [], failure: 'changed-since-preview' }
    if ((await currentSha(part.mountPath, write.path)) !== write.previousSha) return { parts: [], refused: [], failure: 'changed-since-preview' }
  }
  const out: CopyApplyOutcome = { parts: [], refused: [], failure: null }
  for (const label of new Set(stored.writes.map((w) => w.label))) {
    const writes = stored.writes.filter((w) => w.label === label)
    const title = `Put back ${writes.length} ${writes.length === 1 ? 'save' : 'saves'} from the handheld's copies`
    const outcome = await applySaves(drive, writes.map((w) => ({ label, path: w.path, sha256: w.sha256, data: w.data })), title)
    out.parts.push({ label, saves: writes.length, outcome })
  }
  return out
}
