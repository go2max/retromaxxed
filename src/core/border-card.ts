import { lstat, readFile } from 'node:fs/promises'
import { checkDrive } from './safety'
import type { Drive } from './types'
import { Changed, FOLDER, cardFor, readFileSafely, writeCard, writeFileSafely } from './handheld'
import {
  BORDER_LIST,
  BORDER_CORES,
  MAX_BORDER_BYTES,
  borderCfgText,
  borderFiles,
  formatBorderList,
  parseBorderList,
  type BorderCore,
  type BorderRow,
  type BorderScreen,
  type BorderShape
} from './border'

/*
 * Borders on the card: borders.txt lists the consoles that have one (with the screen and shape it was checked for), and
 * each has border-<slug>.png and border-<slug>.cfg beside it in the app's folder. The handheld copies them at its next
 * start (handheld/payload/boot.sh, apply_borders). The picture is checked by the main process before this is called;
 * this file only writes what it is given.
 */

const MAX_LIST_BYTES = 1024
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export type BordersRead =
  | { status: 'ok'; rows: BorderRow[]; version: string | null }
  | { status: 'failed'; reason: 'not-supported' | 'damaged'; detail?: string }

export async function readBorders(drive: Drive): Promise<BordersRead> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'not-supported' }
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'failed', reason: 'not-supported' }
    const file = await readFileSafely(`${card.root}/${FOLDER}/${BORDER_LIST}`, MAX_LIST_BYTES)
    if (file.kind === 'missing') return { status: 'ok', rows: [], version: null }
    if (file.kind !== 'file') return { status: 'failed', reason: 'damaged', detail: 'The border list is too big to be read.' }
    const parsed = parseBorderList(file.text)
    if (!parsed) return { status: 'failed', reason: 'damaged', detail: 'The border list has a row this app does not know.' }
    return { status: 'ok', rows: parsed, version: file.version }
  } catch {
    return { status: 'failed', reason: 'not-supported' }
  }
}

/** What the card says for one console's border: the screen (null when unknown) and the saved shape (null: leave as it is). */
export interface BorderContext {
  screen: BorderScreen | null
  shape: BorderShape | null
}

/** The picture check's outcome for the window. The PNG bytes come back only when the check passed. */
export type BorderPick = { status: 'ok'; png: Uint8Array; screen: BorderScreen; shape: BorderShape } | { status: 'refused'; reason: string } | { status: 'cancelled' }

export type BorderSave =
  | { status: 'done' }
  | { status: 'changed' }
  | { status: 'failed'; reason: 'not-png' | 'too-big' | 'card-full' | 'card-removed' | 'other' | 'not-supported' | 'damaged'; detail?: string }

/** The picture file on the card for one console, as bytes; null when it is missing, a link, or too big. */
export async function readBorderPicture(drive: Drive, core: string): Promise<Buffer | null> {
  if (!BORDER_CORES.some((c) => c.core === core)) return null
  try {
    const card = await cardFor(drive)
    if (!card.ok) return null
    const path = `${card.root}/${FOLDER}/${borderFiles(core).png}`
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_BORDER_BYTES) return null
    return await readFile(path)
  } catch {
    return null
  }
}

/**
 * Sets a border for one console (`png` given), or turns it off (`png` null: the console leaves the list; the card's
 * copy stays). The list is checked against the version read first, so a changed card is never overwritten silently.
 */
export async function saveBorder(drive: Drive, core: string, png: Buffer | null, version: string | null, screen: BorderScreen, shape: BorderShape): Promise<BorderSave> {
  if (!BORDER_CORES.some((c) => c.core === core)) return { status: 'failed', reason: 'other', detail: 'This console does not take a border.' }
  if (png !== null) {
    if (png.length > MAX_BORDER_BYTES) return { status: 'failed', reason: 'too-big' }
    if (!PNG_SIG.every((b, i) => png[i] === b)) return { status: 'failed', reason: 'not-png' }
  }
  const read = await readBorders(drive)
  if (read.status === 'failed') return { status: 'failed', reason: read.reason, detail: read.detail }
  if (version !== read.version) return { status: 'changed' }
  const others = read.rows.filter((r) => r.core !== core)
  const next = png === null ? others : [...others, { core: core as BorderCore, screen, shape }]
  const names = borderFiles(core)
  const outcome = await writeCard(drive, async (root) => {
    const now = await readFileSafely(`${root}/${FOLDER}/${BORDER_LIST}`, MAX_LIST_BYTES)
    if ((now.kind === 'file' ? now.version : null) !== version) throw new Changed()
    if (png !== null) {
      await writeFileSafely(`${root}/${FOLDER}`, names.png, png)
      await writeFileSafely(`${root}/${FOLDER}`, names.cfg, Buffer.from(borderCfgText(core), 'utf8'))
    }
    await writeFileSafely(`${root}/${FOLDER}`, BORDER_LIST, Buffer.from(formatBorderList(next), 'utf8'))
  })
  if (outcome.status === 'done') return { status: 'done' }
  if (outcome.status === 'changed') return { status: 'changed' }
  return { status: 'failed', reason: outcome.reason === 'card-full' || outcome.reason === 'card-removed' ? outcome.reason : 'other' }
}

/**
 * Records a new check for a border already on the card: the same picture, checked again for another screen or shape.
 * Only the list changes. The list is checked against the version read first.
 */
export async function recordBorderCheck(drive: Drive, core: string, version: string | null, screen: BorderScreen, shape: BorderShape): Promise<BorderSave> {
  const read = await readBorders(drive)
  if (read.status === 'failed') return { status: 'failed', reason: read.reason, detail: read.detail }
  if (version !== read.version) return { status: 'changed' }
  if (!read.rows.some((r) => r.core === core)) return { status: 'failed', reason: 'other', detail: 'This console has no border.' }
  const next = read.rows.map((r) => (r.core === core ? { core: r.core, screen, shape } : r))
  const outcome = await writeCard(drive, async (root) => {
    const now = await readFileSafely(`${root}/${FOLDER}/${BORDER_LIST}`, MAX_LIST_BYTES)
    if ((now.kind === 'file' ? now.version : null) !== version) throw new Changed()
    await writeFileSafely(`${root}/${FOLDER}`, BORDER_LIST, Buffer.from(formatBorderList(next), 'utf8'))
  })
  if (outcome.status === 'done') return { status: 'done' }
  if (outcome.status === 'changed') return { status: 'changed' }
  return { status: 'failed', reason: outcome.reason === 'card-full' || outcome.reason === 'card-removed' ? outcome.reason : 'other' }
}
