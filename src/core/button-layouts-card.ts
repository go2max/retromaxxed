import { checkDrive } from './safety'
import type { Drive } from './types'
import { Changed, FOLDER, cardFor, readFileSafely, writeCard, writeFileSafely } from './handheld'
import { LAYOUT_FILE, MAX_LAYOUT_BYTES, formatLayoutFile, parseLayoutFile, type LayoutLine } from './button-layouts'

/*
 * Card reads and the one save for button layouts. The file is button-layouts.txt in the app's folder on the card. A save
 * checks every line first and keeps the version it read: if the card changed since, nothing is written. The handheld
 * applies the file at its next start (handheld/payload/boot.sh, apply_button_layouts).
 */

export type ButtonLayoutsRead =
  | { status: 'ok'; lines: LayoutLine[]; version: string | null }
  | { status: 'failed'; reason: 'not-supported' | 'damaged'; detail?: string }

export async function readButtonLayouts(drive: Drive): Promise<ButtonLayoutsRead> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'not-supported' }
  try {
    const card = await cardFor(drive)
    if (!card.ok) return { status: 'failed', reason: 'not-supported' }
    const file = await readFileSafely(`${card.root}/${FOLDER}/${LAYOUT_FILE}`, MAX_LAYOUT_BYTES)
    if (file.kind === 'missing') return { status: 'ok', lines: [], version: null }
    if (file.kind !== 'file') return { status: 'failed', reason: 'damaged', detail: 'The layout file is too big to be read.' }
    const parsed = parseLayoutFile(file.text)
    if (!parsed.ok) return { status: 'failed', reason: 'damaged', detail: parsed.reason }
    return { status: 'ok', lines: parsed.lines, version: file.version }
  } catch {
    return { status: 'failed', reason: 'not-supported' }
  }
}

export type ButtonLayoutsSave =
  | { status: 'done' }
  | { status: 'changed' }
  | { status: 'failed'; reason: 'invalid' | 'card-full' | 'card-removed' | 'other' | 'not-supported' | 'damaged'; detail?: string }

/** Saves all layouts at once. An empty list removes every layout the handheld has from the next start on. */
export async function saveButtonLayouts(drive: Drive, lines: LayoutLine[], version: string | null): Promise<ButtonLayoutsSave> {
  const read = await readButtonLayouts(drive)
  if (read.status === 'failed') return { status: 'failed', reason: read.reason, detail: read.detail }
  const text = formatLayoutFile(lines)
  if (text === null) return { status: 'failed', reason: 'invalid' }
  if (version !== read.version) return { status: 'changed' }
  const outcome = await writeCard(drive, async (root) => {
    const current = await readFileSafely(`${root}/${FOLDER}/${LAYOUT_FILE}`, MAX_LAYOUT_BYTES)
    const now = current.kind === 'file' ? current.version : null
    if (now !== version) throw new Changed()
    await writeFileSafely(`${root}/${FOLDER}`, LAYOUT_FILE, Buffer.from(text, 'utf8'))
  })
  if (outcome.status === 'done') return { status: 'done' }
  if (outcome.status === 'changed') return { status: 'changed' }
  return { status: 'failed', reason: outcome.reason === 'card-full' || outcome.reason === 'card-removed' ? outcome.reason : 'other' }
}
