/*
 * Make pictures smaller: finds the pictures already on the card that are bigger than the chosen size, and makes
 * them smaller with the same name and type. gamelist.xml is never changed, so the lists need no edit.
 *
 * Planning only reads. Applying reads each picture again, checks it has not changed since the preview, resizes it
 * here (through the codec the main process passes in), and writes all of them as ONE change through changes.ts.
 * Each original is kept as a copy, so one Undo puts every picture back byte for byte.
 *
 * A picture is "too big" when its longest side (after its rotation mark is applied) is more than the chosen size.
 * Pictures are never enlarged. Damaged pictures, pictures that can't be read, and pictures that are missing are
 * listed with the reason, and never changed. A picture that more than one game uses is handled once.
 */
import { createHash } from 'node:crypto'
import { lstat, readFile, statfs } from 'node:fs/promises'
import { posix } from 'node:path'
import { applyPictureResize, MAX_RESIZE_BATCH, type TextEdit } from './changes'
import { listConsoles, locateConsoleFolder, normalisePath, readList, readListBytes, strictText, type Entry } from './edit-details'
import { fitWithin } from './picture-change'
import { orientedSize, readPictureHeader, SPACE_MARGIN, type PictureHeader } from './personal-photos'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, Drive } from './types'

export const SHRINK_SIZES = [320, 480] as const
export type ShrinkSize = (typeof SHRINK_SIZES)[number]
export const DEFAULT_SHRINK_SIZE: ShrinkSize = 480

/** Pictures are read whole only when smaller than this. Bigger ones are listed as too large and left alone. */
export const MAX_SHRINK_READ = 10 * 1024 * 1024
/** Folder the app keeps its own files in. Pictures there are never listed. */
const STUDIO = '.rk3326-studio'
/** Left-alone pictures shown in the list, at most. The counts always cover all of them. */
export const MAX_LISTED_ROWS = 1000
/** Pictures to change shown in the list, at most. The batch covers all of them. */
export const MAX_SHOWN_CHANGES = 300
/** JPEG quality for a smaller copy. Each re-encode loses a little detail, so this is kept high. */
export const SHRINK_JPEG_QUALITY = 90

export interface PictureCodec {
  /** The width and height after the rotation mark is applied, or null when the picture can't be decoded. */
  decode(bytes: Uint8Array, header: PictureHeader): { width: number; height: number } | null
  /** A copy at `to`, the same type (PNG stays PNG, JPEG stays JPEG), rotation applied. Null when it fails. */
  resize(bytes: Uint8Array, header: PictureHeader, to: { width: number; height: number }): Uint8Array | null
}

export type ShrinkState = 'to-shrink' | 'damaged' | 'unreadable' | 'too-large' | 'missing' | 'not-a-file' | 'bigger'

export interface ShrinkRow {
  /** The picture's path on the card, with "/" between parts. Shown as text. */
  path: string
  /** The console folder it sits in, as the card names it. */
  console: string
  /** The first game that uses it, by its name in the list. Text from the card: shown as text only. */
  name: string
  /** How many games' entries use this picture. Each picture is changed once, however many use it. */
  games: number
  state: ShrinkState
  reason: string
  before: { width: number; height: number } | null
  after: { width: number; height: number } | null
  bytes: number
  /** A rough guess at the size after shrinking. The real size is known only when it is written. */
  aboutAfter: number
}

export interface ShrinkCounts {
  toShrink: number
  damaged: number
  unreadable: number
  tooLarge: number
  missing: number
  notAFile: number
  /** Smaller pixels, but a copy would take more bytes. Left alone: the change never makes the card fuller. */
  bigger: number
  /** Pictures already within the size. Counted, not listed. */
  fine: number
}

/** One picture the plan will change. Kept in memory between the preview and the apply. */
export interface ShrinkCandidate {
  path: string
  sha: string
  bytes: number
  header: PictureHeader
  before: { width: number; height: number }
  after: { width: number; height: number }
  aboutAfter: number
}

export interface ShrinkPlan {
  size: ShrinkSize
  /** The one games partition's label, or null when the card has one partition. Apply uses it. */
  label: string | null
  counts: ShrinkCounts
  /** The pictures this run changes: the first MAX_RESIZE_BATCH of the to-shrink list, in path order. */
  batch: ShrinkCandidate[]
  /** How many to-shrink pictures were not looked at yet, for later runs. */
  left: number
  /** Total bytes of the batch now, and the saving (exact: each smaller copy was made to measure it). */
  batchBytes: number
  aboutSaved: number
  /** Free space the change needs, and what the card has now. */
  needBytes: number
  freeBytes: number | null
  rows: ShrinkRow[]
  /** Consoles whose list couldn't be read, so their pictures weren't checked. */
  consoleProblems: string[]
}

export type ShrinkScan = { ok: true; plan: ShrinkPlan } | { ok: false; reason: string }

interface Seen {
  path: string
  console: string
  name: string
  games: number
  state: ShrinkState | 'fine'
  reason: string
  before: { width: number; height: number } | null
  after: { width: number; height: number } | null
  bytes: number
  aboutAfter: number
  candidate: ShrinkCandidate | null
}

/** Games-partition path check: plain relative parts only, never the app's own folder. */
export function safeCardPath(rel: string): boolean {
  if (rel.length === 0 || rel.length > 1000 || rel.startsWith('/') || /[\\:\u0000-\u001f]/.test(rel)) return false
  const parts = rel.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..') && parts[0] !== STUDIO
}

/** The picture's path from its console folder and the list's value. Null when it points outside the card. */
export function pictureRel(consoleDir: string, value: string): string | null {
  const joined = posix.normalize(posix.join(consoleDir, normalisePath(value)))
  return safeCardPath(joined) ? joined : null
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function listedName(entry: Entry, fallback: string): string {
  const name = entry.children.find((c) => c.name === 'name')?.value.trim()
  return (name || fallback).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200)
}

/** The size the picture shows at: its logical size after the rotation mark, or null for a picture we can't read. */
function logicalSize(header: PictureHeader): { width: number; height: number } {
  return orientedSize(header.width, header.height, header.orientation)
}

/**
 * The one rule for a smaller copy, used by the preview and by the apply: the copy is made by the codec, its header must
 * say the same type and the planned size with no rotation mark, and it must take fewer bytes than the original.
 * Returns the copy's size, or why not. Reads one picture.
 */
export async function copyFor(
  root: string,
  c: ShrinkCandidate,
  codec: PictureCodec
): Promise<{ ok: true; bytes: Uint8Array; originalBytes: number } | { ok: false; state: 'changed' | 'damaged' | 'bigger'; reason: string }> {
  const abs = `${root}/${c.path}`
  // lstat first: a link is never followed, so a picture that is now a link counts as changed.
  const info = await lstat(abs).catch(() => null)
  if (!info || !info.isFile()) return { ok: false, state: 'changed', reason: 'It changed after it was looked at, so it was left alone.' }
  const bytes = await readFile(abs).catch(() => null)
  if (bytes === null || sha256(bytes) !== c.sha) return { ok: false, state: 'changed', reason: 'It changed after it was looked at, so it was left alone.' }
  const header = readPictureHeader(bytes)
  if (header === null || 'refused' in header) return { ok: false, state: 'changed', reason: 'It changed after it was looked at, so it was left alone.' }
  const next = codec.resize(bytes, header, c.after)
  const check = next === null ? null : readPictureHeader(next)
  if (next === null || check === null || 'refused' in check || check.type !== header.type || check.width !== c.after.width || check.height !== c.after.height) {
    return { ok: false, state: 'damaged', reason: 'The smaller copy could not be made, so it was left alone.' }
  }
  // The turn is already in the pixels, so the copy must not carry a rotation mark of its own.
  if (check.orientation !== 1) return { ok: false, state: 'damaged', reason: 'The smaller copy still carries a rotation mark, so it was left alone.' }
  if (next.length >= bytes.length) {
    return { ok: false, state: 'bigger', reason: 'A smaller copy would take more space than the original, so it was left alone.' }
  }
  return { ok: true, bytes: next, originalBytes: bytes.length }
}

/** Free bytes on the card's games partition, or null when the system won't say. */
async function freeOn(root: string): Promise<number | null> {
  const s = await statfs(root).catch(() => null)
  return s ? Number(s.bavail) * Number(s.bsize) : null
}

/**
 * Looks at every listed picture on the card and says what would change. Reads only. `signal` stops it with no plan.
 * Each picture is read once, however many games use it.
 */
export async function planShrink(
  drive: Drive,
  size: ShrinkSize,
  codec: PictureCodec,
  options: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}
): Promise<ShrinkScan> {
  if (!checkDrive(drive).ok) return { ok: false, reason: 'This drive is not a card this app may change.' }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return { ok: false, reason: "The games partition couldn't be found, so nothing was read." }
  const root = partitions[0]!.mountPath!
  const { signal, onProgress } = options

  const { consoles, note } = await listConsoles(drive)
  if (note !== null) return { ok: false, reason: note }
  const seen = new Map<string, Seen>()
  const consoleProblems: string[] = []
  for (const [ci, c] of consoles.entries()) {
    if (signal?.aborted) return { ok: false, reason: 'stopped' }
    onProgress?.(ci, consoles.length)
    const found = await locateConsoleFolder(drive, c.folder)
    if (!found?.list) continue
    const bytes = await readListBytes(found.list.listPath)
    const text = bytes === null ? null : strictText(bytes)
    const parsed = text === null ? null : readList(text)
    if (parsed === null) {
      consoleProblems.push(`${c.name}: its game list can't be read, so its pictures were not checked.`)
      continue
    }
    for (const entry of parsed.entries) {
      if (signal?.aborted) return { ok: false, reason: 'stopped' }
      const value = entry.children.find((ch) => ch.name === 'image')?.value.trim() ?? ''
      if (value === '') continue
      const rel = pictureRel(found.dir, value)
      const game = listedName(entry, posix.basename(entry.path))
      const existing = rel === null ? undefined : seen.get(rel)
      if (existing) {
        existing.games++
        continue
      }
      if (rel === null) {
        seen.set(`!${c.folder}/${seen.size}`, {
          path: normalisePath(value).slice(0, 200),
          console: c.name,
          name: game,
          games: 1,
          state: 'not-a-file',
          reason: 'It points outside the card, so it was left alone.',
          before: null,
          after: null,
          bytes: 0,
          aboutAfter: 0,
          candidate: null
        })
        continue
      }
      const item = await examine(root, rel, size, codec)
      seen.set(rel, { ...item, path: rel, console: c.name, name: game, games: 1 })
    }
  }

  const counts: ShrinkCounts = { toShrink: 0, damaged: 0, unreadable: 0, tooLarge: 0, missing: 0, notAFile: 0, bigger: 0, fine: 0 }
  const candidates: ShrinkCandidate[] = []
  const problems: ShrinkRow[] = []
  for (const s of seen.values()) {
    if (s.state === 'fine') counts.fine++
    else if (s.state === 'to-shrink') {
      counts.toShrink++
      if (s.candidate) candidates.push(s.candidate)
    } else {
      if (s.state === 'damaged') counts.damaged++
      else if (s.state === 'unreadable') counts.unreadable++
      else if (s.state === 'too-large') counts.tooLarge++
      else if (s.state === 'missing') counts.missing++
      else if (s.state === 'bigger') counts.bigger++
      else counts.notAFile++
      problems.push(toRow(s))
    }
  }
  if (signal?.aborted) return { ok: false, reason: 'stopped' }
  candidates.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  // The batch is filled with pictures whose real smaller copy saves space. Copies are made here, so the saving shown is exact.
  const batch: ShrinkCandidate[] = []
  let examined = 0
  for (const c of candidates) {
    if (batch.length >= MAX_RESIZE_BATCH) break
    if (signal?.aborted) return { ok: false, reason: 'stopped' }
    examined++
    const made = await copyFor(root, c, codec)
    if (made.ok) {
      c.aboutAfter = made.bytes.length
      batch.push(c)
      continue
    }
    counts[made.state === 'changed' ? 'unreadable' : made.state === 'bigger' ? 'bigger' : 'damaged']++
    counts.toShrink--
    const found = seen.get(c.path)!
    problems.push(toRow({ ...found, state: made.state === 'bigger' ? 'bigger' : made.state === 'changed' ? 'unreadable' : 'damaged', reason: made.reason }))
  }
  // Not yet looked at: they may still be made smaller in a later run.
  const left = candidates.length - examined
  const batchOld = batch.reduce((n, c) => n + c.bytes, 0)
  const batchNew = batch.reduce((n, c) => n + c.aboutAfter, 0)
  const batchRows = batch.slice(0, MAX_SHOWN_CHANGES).map((c) => toRow(seen.get(c.path)!))
  // Every picture that is left alone is listed, up to the cap. The counts above always cover all of them.
  const rows = [...problems.slice(0, MAX_LISTED_ROWS), ...batchRows]

  const freeBytes = await freeOn(root)
  return {
    ok: true,
    plan: {
      size,
      label: partitions[0]!.label,
      counts,
      batch,
      left,
      batchBytes: batchOld,
      aboutSaved: Math.max(0, batchOld - batchNew),
      // Each original is kept twice at most (once in the change's copies, once in originals/), plus the new pictures.
      needBytes: 2 * batchOld + batchNew + SPACE_MARGIN,
      freeBytes,
      rows,
      consoleProblems
    }
  }
}

/** Looks at one picture once. Never follows a link, never reads more than the limit. */
async function examine(root: string, rel: string, size: ShrinkSize, codec: PictureCodec): Promise<Omit<Seen, 'path' | 'console' | 'name' | 'games'>> {
  const base = { reason: '', before: null, after: null, bytes: 0, aboutAfter: 0, candidate: null }
  const abs = `${root}/${rel}`
  const info = await lstat(abs).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : 'error' as const))
  if (info === 'error') return { ...base, state: 'unreadable', reason: "It couldn't be read, so it was left alone." }
  if (info === null) return { ...base, state: 'missing', reason: 'The list names it, but it is not on the card, so nothing was changed.' }
  if (!info.isFile()) return { ...base, state: 'not-a-file', reason: 'It is not a plain file, so it was left alone.' }
  if (info.size > MAX_SHRINK_READ) return { ...base, state: 'too-large', reason: 'It is too large to change here, so it was left alone.', bytes: info.size }
  const bytes = await readFile(abs).catch(() => null)
  if (bytes === null) return { ...base, state: 'unreadable', reason: "It couldn't be read, so it was left alone.", bytes: info.size }
  const header = readPictureHeader(bytes)
  if (header === null) return { ...base, state: 'unreadable', reason: "This isn't a PNG or JPEG picture this app can read, so it was left alone.", bytes: bytes.length }
  if ('refused' in header) return { ...base, state: 'too-large', reason: `This picture ${header.refused}, so it was left alone.`, bytes: bytes.length }
  const logical = logicalSize(header)
  const before = { width: logical.width, height: logical.height }
  const longest = Math.max(logical.width, logical.height)
  if (longest <= size) return { ...base, state: 'fine', before, bytes: bytes.length }
  if (codec.decode(bytes, header) === null) {
    return { ...base, state: 'damaged', reason: 'It could not be opened, so it was left alone.', before, bytes: bytes.length }
  }
  const after = fitWithin(logical.width, logical.height, size)
  const aboutAfter = Math.min(bytes.length, Math.round((bytes.length * (after.width * after.height)) / (logical.width * logical.height)))
  const candidate: ShrinkCandidate = { path: rel, sha: sha256(bytes), bytes: bytes.length, header, before, after, aboutAfter }
  return { state: 'to-shrink', reason: '', before, after, bytes: bytes.length, aboutAfter, candidate }
}

function toRow(s: Seen): ShrinkRow {
  return {
    path: s.path,
    console: s.console,
    name: s.name,
    games: s.games,
    state: s.state as ShrinkState,
    reason: s.reason,
    before: s.before,
    after: s.after,
    bytes: s.bytes,
    aboutAfter: s.aboutAfter
  }
}

export type PreparedShrink = { ok: true; edits: TextEdit[]; beforeBytes: number; afterBytes: number; skipped: { path: string; reason: string }[] } | { ok: false; reason: 'changed' | 'stopped' | 'failed'; message: string }

/**
 * Reads each planned picture again, checks it is the one previewed, and makes the smaller copy. Nothing is written.
 * Runs before the card is locked, so long reading never holds the busy flag. A picture that changed since the preview
 * refuses the whole run. A copy that doesn't come out as planned is skipped and listed.
 */
export async function prepareShrink(drive: Drive, plan: ShrinkPlan, codec: PictureCodec, signal?: AbortSignal): Promise<PreparedShrink> {
  if (!checkDrive(drive).ok) return { ok: false, reason: 'failed', message: 'This drive is not a card this app may change.' }
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return { ok: false, reason: 'failed', message: "The games partition couldn't be found." }
  const root = partitions[0]!.mountPath!
  const edits: TextEdit[] = []
  const skipped: { path: string; reason: string }[] = []
  let beforeBytes = 0
  let afterBytes = 0
  for (const c of plan.batch) {
    if (signal?.aborted) return { ok: false, reason: 'stopped', message: 'Stopped. Nothing was changed.' }
    const made = await copyFor(root, c, codec)
    if (!made.ok) {
      if (made.state === 'changed') return { ok: false, reason: 'changed', message: 'A picture changed after the preview. Nothing was changed. Look again.' }
      skipped.push({ path: c.path, reason: made.reason })
      continue
    }
    edits.push({ path: c.path, next: Buffer.from(made.bytes), expectSha: c.sha })
    beforeBytes += made.originalBytes
    afterBytes += made.bytes.length
  }
  return { ok: true, edits, beforeBytes, afterBytes, skipped }
}

export type ShrinkApplyOutcome =
  | { status: 'done'; changeId: string; files: number; savedBytes: number; skipped: { path: string; reason: string }[] }
  | { status: 'partly'; changeId: string; reason: string }
  | { status: 'changed' }
  | { status: 'no-space'; needBytes: number; freeBytes: number }
  | { status: 'failed'; reason: string }

/** Writes the prepared copies as one change, after a last free-space check. Undo restores every original. */
export async function writeShrink(drive: Drive, plan: ShrinkPlan, prepared: Extract<PreparedShrink, { ok: true }>, title: string): Promise<ShrinkApplyOutcome> {
  if (prepared.edits.length === 0) return { status: 'failed', reason: 'Nothing to change.' }
  const root = gamesPartitions(drive)[0]?.mountPath ?? null
  const free = root ? await freeOn(root) : null
  const needBytes = 2 * prepared.beforeBytes + prepared.afterBytes + SPACE_MARGIN
  if (free !== null && free < needBytes) return { status: 'no-space', needBytes, freeBytes: free }
  const result: ApplyOutcome = await applyPictureResize(drive, { label: plan.label, title: title.slice(0, 300), edits: prepared.edits })
  if (result.status === 'done') {
    return { status: 'done', changeId: result.changeId, files: result.files, savedBytes: prepared.beforeBytes - prepared.afterBytes, skipped: prepared.skipped }
  }
  if (result.status === 'interrupted') {
    return { status: 'partly', changeId: result.changeId, reason: 'The change stopped part way and could not be put back yet. Use History to finish undoing it.' }
  }
  if (result.status === 'failed' && result.reason === 'changed-since-preview') return { status: 'changed' }
  if (result.status === 'failed' && result.reason === 'card-removed') return { status: 'failed', reason: 'The card was taken out. Nothing was changed.' }
  return { status: 'failed', reason: "The pictures couldn't be changed. Nothing was written." }
}

/** Plain words for a count of bytes, rounded for the screen. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
