/*
 * Changes the picture one game shows on the handheld. A new PNG is written beside the old picture, and the console's
 * gamelist.xml is pointed at it. Both happen as ONE change through changes.ts, so one Undo reverses both.
 *
 * The old picture is never overwritten or deleted: it stays where it is, and the list simply stops pointing at it.
 * Pictures that other games in the same list also use are left alone for those games, and the preview says so.
 *
 * Only the picture tag inside gamelist.xml changes. Everything else in the list keeps its bytes.
 * This module never decodes a picture: sizes are read from the file header and checked before anything else happens.
 * Resizing happens in the main process (nativeImage), which hands over a PNG.
 */
import { createHash, randomBytes } from 'node:crypto'
import { lstat, readFile, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { applyPictureEdits, applyPictureNewList, type TextEdit } from './changes'
import { escapeValue, locateConsoleFolder, normalisePath, readList, readListBytes, strictText, type Entry } from './edit-details'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ArtImage, Drive } from './types'

/** Larger source files are refused before they are read in full. */
export const MAX_SOURCE_BYTES = 30 * 1024 * 1024
/** Checked from the header, before any decoding. A 40-megapixel picture is far bigger than box art needs. */
export const MAX_SOURCE_PIXELS = 40_000_000
/** The longest side of the new picture. Box art on a 640x480 screen never needs more. */
export const MAX_SIDE = 1024
/** Largest picture read from the card to show beside the new one. Same limit as the artwork reader. */
const MAX_OLD_BYTES = 10 * 1024 * 1024
/** Largest new PNG this change will write. */
const MAX_NEW_BYTES = 8 * 1024 * 1024
const MAX_TITLE = 300
const MAX_NAME = 200
const FOLDER = /^[A-Za-z0-9_-]{1,40}$/
const SHA256 = /^[0-9a-f]{64}$/

export interface PictureSize {
  type: 'png' | 'jpeg'
  width: number
  height: number
}

export type SourceCheck = { ok: true; size: PictureSize } | { ok: false; reason: string }

/** The size of a PNG or JPEG, read from its header only. Null when the bytes are neither, or the header is cut short. */
export function pictureSize(bytes: Uint8Array): PictureSize | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (b.length >= 24 && b.subarray(0, 8).equals(PNG_SIG) && b.subarray(12, 16).toString('latin1') === 'IHDR') {
    const width = b.readUInt32BE(16)
    const height = b.readUInt32BE(20)
    return width > 0 && height > 0 ? { type: 'png', width, height } : null
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return jpegSize(b)
  return null
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Walks JPEG segments to the first frame header. Bounded by the file length, so a broken file ends the loop. */
function jpegSize(b: Buffer): PictureSize | null {
  let i = 2
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null
    const marker = b[i + 1]!
    if (marker === 0xff) {
      i += 1
      continue
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    const length = b.readUInt16BE(i + 2)
    if (length < 2) return null
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrame) {
      if (i + 9 > b.length) return null
      const height = b.readUInt16BE(i + 5)
      const width = b.readUInt16BE(i + 7)
      return width > 0 && height > 0 ? { type: 'jpeg', width, height } : null
    }
    i += 2 + length
  }
  return null
}

/** Whether a picture may be used as a source: a known type, and few enough pixels to decode safely. */
export function checkSource(bytes: Uint8Array): SourceCheck {
  if (bytes.length > MAX_SOURCE_BYTES) return { ok: false, reason: 'This picture is too big to use.' }
  const size = pictureSize(bytes)
  if (size === null) return { ok: false, reason: "This file isn't a PNG or JPEG picture." }
  if (size.width * size.height > MAX_SOURCE_PIXELS) return { ok: false, reason: 'This picture has too many pixels to use.' }
  return { ok: true, size }
}

/** The size a picture is scaled to so its longest side is at most MAX_SIDE. Never larger than the original. */
export function fitWithin(width: number, height: number, max: number = MAX_SIDE): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= max) return { width, height }
  const scale = max / longest
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// ---- Requests ----

export interface PictureRequest {
  /** The game's id, such as "snes/Game.zip". The first part is the console folder. */
  gameId: string
  /** The SHA-256 of the list as it was when previewed. Null for a preview, which takes whatever is there now. */
  version: string | null
}

export function parsePictureRequest(raw: unknown, needVersion: boolean): { ok: true; value: PictureRequest } | { ok: false; reason: string } {
  const refuse = { ok: false as const, reason: 'Choose a game first.' }
  if (typeof raw !== 'object' || raw === null) return refuse
  const r = raw as Record<string, unknown>
  if (typeof r.gameId !== 'string' || r.gameId.length === 0 || r.gameId.length > 1000) return refuse
  if (needVersion) {
    if (typeof r.version !== 'string' || !SHA256.test(r.version)) return refuse
    return { ok: true, value: { gameId: r.gameId, version: r.version } }
  }
  return { ok: true, value: { gameId: r.gameId, version: null } }
}

// ---- Public: preview and apply ----

export interface PicturePreview {
  /** The game's name as its list shows it. Text from the card: show it as text only. */
  name: string
  /** The picture now, or null when there is none, or it isn't a picture this app can show. */
  old: { width: number; height: number; bytes: number } | null
  /** The list already names a picture for this game. False means the game has none yet. */
  listed: boolean
  /** The old picture is listed in gamelist.xml but isn't on the card. */
  oldMissing: boolean
  next: { width: number; height: number; bytes: number }
  /** Other games in this console's list that point at the same old picture. They keep it. */
  sharedWith: number
}

export type PreviewResult = { ok: true; preview: PicturePreview; oldImage: ArtImage | null; version: string } | { ok: false; reason: string }

/** What the window gets to preview a picture change: the old and new pictures, and the list's version for apply. */
export type PictureChangePreview =
  | { ok: true; preview: PicturePreview; oldImage: ArtImage | null; version: string; newImage: ArtImage }
  | { ok: false; reason: string }

/** What the window gets after a file is chosen: a token for it, and the sizes. Never a path. */
export type PickedPicture = { token: string; from: { width: number; height: number }; to: { width: number; height: number } } | { problem: string }

export type ArtPictureOutcome =
  | { status: 'done'; changeId: string }
  | { status: 'partly'; changeId: string; reason: string }
  | { status: 'changed' }
  | { status: 'failed'; reason: string }

/** Works out what the change would do, and shows the old picture. Only reads. */
export async function previewPictureChange(drive: Drive, raw: unknown, png: Uint8Array): Promise<PreviewResult> {
  const request = parsePictureRequest(raw, false)
  if (!request.ok) return request
  const planned = await plan(drive, request.value, png)
  if (!planned.ok) return planned
  const oldImage: ArtImage | null =
    planned.oldBytes !== null && planned.oldSize !== null
      ? { type: planned.oldSize.type === 'png' ? 'image/png' : 'image/jpeg', data: new Uint8Array(planned.oldBytes) }
      : null
  return {
    ok: true,
    oldImage,
    version: planned.version,
    preview: {
      name: planned.name,
      old: planned.oldBytes && planned.oldSize ? { width: planned.oldSize.width, height: planned.oldSize.height, bytes: planned.oldBytes.length } : null,
      listed: planned.oldRel !== null,
      oldMissing: planned.oldMissing,
      next: { width: planned.nextSize.width, height: planned.nextSize.height, bytes: png.length },
      sharedWith: planned.sharedWith
    }
  }
}

/**
 * Applies the change previewed: the same checks again, then one change through changes.ts. Nothing is written when a check fails.
 * Undo is one step in History.
 */
export async function applyPictureChange(drive: Drive, raw: unknown, png: Uint8Array): Promise<ArtPictureOutcome> {
  const request = parsePictureRequest(raw, true)
  if (!request.ok) return { status: 'failed', reason: request.reason }
  const planned = await plan(drive, request.value, png)
  if (!planned.ok) return planned.reason === 'changed' ? { status: 'changed' } : { status: 'failed', reason: planned.reason }
  const title = `Change the picture of ${planned.name} in ${planned.folder}`.slice(0, MAX_TITLE)
  // The picture is written first, so the list never names a file that isn't there yet.
  // A console with no list yet gets a new one: its file must not exist, so expectSha is null.
  const edits: TextEdit[] = [
    { path: `${planned.dir}/${planned.newRel}`, next: Buffer.from(png), expectSha: null },
    { path: `${planned.dir}/${planned.listName}`, next: Buffer.from(planned.next, 'utf8'), expectSha: planned.listExists ? planned.version : null }
  ]
  const apply = planned.listExists ? applyPictureEdits : applyPictureNewList
  const result = await apply(drive, { label: planned.label, title, edits })
  if (result.status === 'done') return { status: 'done', changeId: result.changeId }
  if (result.status === 'interrupted') {
    return { status: 'partly', changeId: result.changeId, reason: 'The change stopped part way and could not be put back yet. Use History to finish undoing it.' }
  }
  if (result.reason === 'changed-since-preview') return { status: 'changed' }
  if (result.reason === 'card-removed') return { status: 'failed', reason: 'The card was taken out. Nothing was changed.' }
  return { status: 'failed', reason: "The card couldn't be changed. Nothing was written." }
}

// ---- Planning (reads only) ----

type Plan =
  | {
      ok: true
      name: string
      folder: string
      /** The console folder as the card names it, and the partition label. */
      dir: string
      label: string | null
      /** The list's name on the card, and whether it exists yet. */
      listName: string
      listExists: boolean
      /** The list's SHA-256, or NO_LIST_VERSION when there is no list yet. */
      version: string
      next: string
      newRel: string
      nextSize: { width: number; height: number }
      oldRel: string | null
      oldBytes: Buffer | null
      oldSize: ReturnType<typeof pictureSize>
      oldMissing: boolean
      sharedWith: number
    }
  | { ok: false; reason: string }

async function plan(drive: Drive, request: PictureRequest, png: Uint8Array): Promise<Plan> {
  const refuse = (reason: string): { ok: false; reason: string } => ({ ok: false, reason })
  if (!checkDrive(drive).ok) return refuse('This drive is not a card this app may change.')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return refuse("The games partition couldn't be found, so nothing was changed.")
  const root = partitions[0]!.mountPath!

  const parts = request.gameId.split('/')
  const folder = parts[0] ?? ''
  const rest = parts.slice(1).join('/')
  if (!FOLDER.test(folder) || rest === '' || parts.some((p) => p === '' || p === '.' || p === '..')) {
    return refuse('Choose a game from the list.')
  }

  // The new picture must be a PNG that is small enough, and its header must say so, before anything else is looked at.
  if (!(png instanceof Uint8Array) || png.length > MAX_NEW_BYTES) return refuse('The new picture is too big, so nothing was changed.')
  const nextSize = pictureSize(png)
  if (nextSize === null || nextSize.type !== 'png' || Math.max(nextSize.width, nextSize.height) > MAX_SIDE) {
    return refuse('The new picture could not be prepared, so nothing was changed.')
  }

  const found = await locateConsoleFolder(drive, folder)
  if (!found) return refuse("That console's folder isn't on the card, so nothing was changed.")
  const consoleAbs = join(root, found.dir)

  // A console with no list yet starts from an empty list. Its version is a fixed value, so a list that appears later is refused.
  const located = found.list
  let bytes: Buffer | null = null
  if (located) {
    bytes = await readListBytes(located.listPath)
    if (bytes === null) return refuse("The game list couldn't be read, so nothing was changed.")
  }
  const version = bytes ? createHash('sha256').update(bytes).digest('hex') : NO_LIST_VERSION
  if (request.version !== null && request.version !== version) return refuse('changed')
  const text = bytes === null ? NEW_LIST_TEXT : strictText(bytes)
  const list = text === null ? null : readList(text)
  if (text === null || list === null) return refuse('This game list is damaged, so it was left alone. Fix it first.')

  const matches = list.entries.filter((e) => e.path === rest)
  if (matches.length > 1) return refuse('This game is listed more than once, so nothing was changed.')
  const entry = matches[0]
  if (!entry) {
    // A new entry is only made for a game that is really on the card. The game file itself is never changed.
    const gameInfo = await lstat(join(consoleAbs, ...rest.split('/'))).catch(() => null)
    if (gameInfo === null || !gameInfo.isFile()) return refuse("This game isn't on the card, so nothing was changed.")
  }
  const stem = posix.basename(rest).replace(/\.[^./]*$/, '') || 'picture'
  // The title for a new entry: the file name without its extension, with control characters removed.
  const newName = stem.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_NAME) || 'picture'
  const shownName = (entry?.children.find((c) => c.name === 'name')?.value.trim() || posix.basename(rest)).slice(0, MAX_NAME)

  const imageTag = entry?.children.find((c) => c.name === 'image')
  const oldRel = imageTag && imageTag.value.trim() !== '' ? normalisePath(imageTag.value) : null
  if (oldRel !== null && !isSafeRel(oldRel)) return refuse("This game's picture path can't be used, so nothing was changed.")
  let oldBytes: Buffer | null = null
  let oldSize: ReturnType<typeof pictureSize> = null
  let oldMissing = false
  if (oldRel !== null) {
    const abs = join(consoleAbs, ...oldRel.split('/'))
    const info = await lstat(abs).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? null : 'error' as const))
    if (info === 'error') return refuse("The current picture couldn't be read, so nothing was changed.")
    if (info === null) oldMissing = true
    else if (!info.isFile()) return refuse('The current picture is not a plain file, so it was left alone.')
    else if (info.size > MAX_OLD_BYTES) return refuse('The current picture is too big to change here.')
    else {
      oldBytes = await readFile(abs).catch(() => null)
      if (oldBytes === null) return refuse("The current picture couldn't be read, so nothing was changed.")
      oldSize = pictureSize(oldBytes)
    }
  }

  // The new file goes beside the old one (or in images/ when the list had no picture), and never over an existing file.
  const folderRel = oldRel !== null ? posix.dirname(oldRel) : await imagesFolderRel(consoleAbs)
  const newRel = posix.join(folderRel, `${stem}-new-${randomBytes(3).toString('hex')}.png`)
  if (newRel.length > MAX_NAME || !isSafeRel(newRel)) return refuse("A new file name couldn't be made, so nothing was changed.")
  if ((await lstat(join(consoleAbs, ...newRel.split('/'))).catch(() => null)) !== null) {
    return refuse('A file with the new name is already there, so nothing was changed. Try again.')
  }

  const sharedWith = oldRel === null || !entry ? 0 : list.entries.filter((e) => e !== entry && imageOf(e) === oldRel).length
  // Existing entry: only its picture tag moves. No entry yet: a minimal one (path, name, picture) is added before </gameList>.
  const next = entry ? pointAt(text, entry, `./${newRel}`) : addEntry(text, rest, newRel, newName)
  if (next === null) return refuse("The list couldn't be changed safely, so nothing was changed.")
  const check = readList(next)
  const expectedCount = list.entries.length + (entry ? 0 : 1)
  const after = check?.entries.find((e) => e.path === rest && e.occurrence === (entry?.occurrence ?? 0))
  if (!check || check.entries.length !== expectedCount || !after || normalisePath(after.children.find((c) => c.name === 'image')?.value ?? '') !== newRel) {
    return refuse("The list couldn't be changed safely, so nothing was changed.")
  }
  if (!entry && after.children.find((c) => c.name === 'name')?.value.trim() !== newName.trim()) {
    return refuse("The list couldn't be changed safely, so nothing was changed.")
  }

  return {
    ok: true,
    name: shownName,
    folder,
    dir: found.dir,
    label: found.label,
    listName: located?.listName ?? 'gamelist.xml',
    listExists: located !== null,
    version,
    next,
    newRel,
    nextSize,
    oldRel,
    oldBytes,
    oldSize,
    oldMissing,
    sharedWith
  }
}

/** The version of "no list yet": the SHA-256 of nothing. A list that appears before apply changes the version. */
const NO_LIST_VERSION = createHash('sha256').update('').digest('hex')
/** The text of a new, empty list, written when a console has none yet. */
const NEW_LIST_TEXT = '<?xml version="1.0"?>\n<gameList>\n</gameList>\n'

/**
 * The list text with one new entry (path, name and picture) added before </gameList>. Values are escaped, so a name
 * with "&" or "<" is written as text. Null when the list has no closing tag.
 */
export function addEntry(text: string, rest: string, picture: string, name: string): string | null {
  const close = text.lastIndexOf('</gameList>')
  if (close < 0) return null
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lineStart = text.lastIndexOf('\n', close - 1) + 1
  const blank = /^[ \t]*$/.test(text.slice(lineStart, close))
  const indent = blank ? text.slice(lineStart, close) : ''
  const lines = [
    `${indent}\t<game>`,
    `${indent}\t\t<path>${escapeValue('./' + rest)}</path>`,
    `${indent}\t\t<name>${escapeValue(name)}</name>`,
    `${indent}\t\t<image>${escapeValue('./' + picture)}</image>`,
    `${indent}\t</game>`
  ]
  const block = lines.join(eol) + eol + (blank ? '' : indent)
  return blank ? text.slice(0, lineStart) + block + text.slice(lineStart) : text.slice(0, close) + eol + block + text.slice(close)
}

function imageOf(entry: Entry): string | null {
  const tag = entry.children.find((c) => c.name === 'image')
  return tag && tag.value.trim() !== '' ? normalisePath(tag.value) : null
}

function isSafeRel(rel: string): boolean {
  if (rel.length === 0 || rel.length > 1000 || rel.startsWith('/') || /[\\:\u0000-\u001f]/.test(rel)) return false
  return rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** "images" when the console has that folder, else the console folder itself. Never creates a folder. */
async function imagesFolderRel(consoleAbs: string): Promise<string> {
  const info = await stat(join(consoleAbs, 'images')).catch(() => null)
  return info?.isDirectory() ? 'images' : '.'
}

/** The list text with one entry's picture set to `value`. Only that tag's bytes move. Null when the shape isn't clear. */
export function pointAt(text: string, entry: Entry, value: string): string | null {
  const escaped = escapeValue(value)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const tag = entry.children.find((c) => c.name === 'image')
  if (tag && tag.innerStart !== null && tag.innerEnd !== null) {
    return text.slice(0, tag.innerStart) + escaped + text.slice(tag.innerEnd)
  }
  if (tag) return text.slice(0, tag.start) + `<image>${escaped}</image>` + text.slice(tag.end)
  const last = entry.children[entry.children.length - 1]
  if (!last) return null
  const indent = indentAt(text, entry.children[0]?.start ?? last.start)
  return text.slice(0, last.end) + `${eol}${indent}<image>${escaped}</image>` + text.slice(last.end)
}

function indentAt(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const between = text.slice(lineStart, at)
  return /^[ \t]*$/.test(between) ? between : '\t\t'
}
