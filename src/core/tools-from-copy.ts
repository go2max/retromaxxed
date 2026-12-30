/*
 * Puts back missing or cut-off tool files from a full copy of this card (issue #386). Normal backups hold no tools
 * folder, so a whole-card copy is the only source. Reads only, until Yes.
 *
 * A copy is used only when all of these hold (otherwise the reason is said, and nothing is offered):
 * 1. The copy is finished: its record is there, is ours, and its size matches (checkCopyRecord).
 * 2. The copy's record has no gaps (no unreadable spot), and no part of the copy reads as damaged. A file that might
 *    lie in a gap is never offered, so with any gap nothing is offered from that copy.
 * 3. The record's card layout is this card's: total size, and each partition's size and file system, in order.
 *    The record holds no volume ids, so this is the same size test the backups use. It proves "the same layout", not
 *    "the same card". A record with volume ids would prove more.
 * 4. The copy's games partition has the tools folder, and the card's games partition has one too.
 *
 * Offered (add or replace), only for an expected tool file that is:
 * - missing on the card (add), or
 * - cut off on the card (replace): empty, all zeros, or shorter than the copy and equal to the copy's beginning.
 * A file that is on the card and differs from the copy is "changed": named, never offered. It may be the person's own
 * change. A file that is newer on the card is not damaged by that alone.
 *
 * Writes go through applyToolFiles (changes.ts): one change, the card's file copied first, read back, Undo byte for byte.
 * The preview is kept with the card's mark; apply refuses if the card changed since.
 */
import { createHash, randomBytes } from 'node:crypto'
import { lstat, open, readFile } from 'node:fs/promises'
import { consoleInfo } from './consoles'
import { cardMark } from './card-mark'
import { applyToolFiles } from './changes'
import { checkCopyRecord, openGamesPartition, type FillSource } from './fill-source'
import { EXPECTED_TOOLS, checkToolFile } from './expected-tools'
import { readCopyGaps } from './flash/compose'
import { checkDrive } from './safety'
import { compareVolumeSerial, serialFromBootSector } from './volume-serial'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, Drive } from './types'

/** The largest tool file compared whole. Bigger ones are named, not compared. */
export const MAX_COMPARED_BYTES = 1024 * 1024

export interface ToolOffer {
  name: string
  action: 'add' | 'replace'
  /** One plain sentence. */
  why: string
}

export interface ToolNamed {
  name: string
  /** One plain sentence. */
  why: string
}

export interface ToolCopyReport {
  /** The copy's file name only (never its folder). */
  copy: string | null
  planId: string | null
  offers: ToolOffer[]
  /** Files that differ from the copy. Never selected, never offered. */
  changed: ToolNamed[]
  /** Everything else that is not put back, with the reason. */
  named: ToolNamed[]
  /**
   * Whether the copy is from this card, by the volume serial. "same": offers are as usual. "unknown": the card has no
   * serial to compare, so the offers need the person's tick ("This copy was made from this card") before Yes works.
   */
  identity: 'same' | 'unknown' | null
  /** One plain sentence, when identity is "unknown". */
  identityNote: string | null
  notes: string[]
}

export type ToolCopyOutcome = { status: 'report'; report: ToolCopyReport } | { status: 'refused'; reason: string }

interface StoredPlan {
  mark: string
  /** True when the copy's serial can't be compared: Yes needs the person's tick for this plan. */
  needsTick: boolean
  items: { path: string; sha256: string; data: Buffer; expectBefore: string | null }[]
}

const plans = new Map<string, StoredPlan>()
const PLAN_LIMIT = 8

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex')

const isConsoleFolder = (name: string): boolean => consoleInfo(name.toLowerCase()) !== undefined

function emptyReport(copy: string | null, notes: string[], named: ToolNamed[]): ToolCopyReport {
  return { copy, planId: null, offers: [], changed: [], named, identity: null, identityNote: null, notes }
}

/** The record's card layout against this card: total size, and each partition's size and file system, in order. */
function layoutMatches(record: unknown, drive: Drive): boolean {
  const card = (record as { card?: { bytes?: unknown; partitions?: unknown } }).card
  if (!card || card.bytes !== drive.size || !Array.isArray(card.partitions)) return false
  if (card.partitions.length !== drive.partitions.length) return false
  return card.partitions.every((rp, i) => {
    const p = drive.partitions[i]!
    if (!rp || typeof rp !== 'object') return false
    const r = rp as { size?: unknown; filesystem?: unknown }
    if (typeof r.size !== 'number' || r.size !== p.size) return false
    if (r.filesystem !== null && p.filesystem !== null && r.filesystem !== p.filesystem) return false
    return true
  })
}

/** Reads a whole file of at most MAX_COMPARED_BYTES from the card. Null when it can't be read whole. */
async function readCardFile(path: string, size: number): Promise<Buffer | null> {
  if (size > MAX_COMPARED_BYTES) return null
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return null
  try {
    const buf = Buffer.alloc(size)
    const { bytesRead } = await handle.read(buf, 0, size, 0)
    return bytesRead === size ? buf : null
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

const allZero = (b: Uint8Array): boolean => b.every((x) => x === 0)

/** Whole copy file of one tool from the copy source, or a reason it can't be used. */
async function copyToolBytes(source: FillSource, rel: string, size: number): Promise<Buffer | string> {
  if (size > MAX_COMPARED_BYTES) return 'it is larger than the app compares, so it is not put back'
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of source.open(rel)) {
      total += chunk.length
      if (total > size) return "it couldn't be read whole from the copy"
      chunks.push(chunk)
    }
  } catch {
    return "it couldn't be read whole from the copy, so it may lie in a damaged spot"
  }
  if (total !== size) return "it couldn't be read whole from the copy"
  return Buffer.concat(chunks)
}

/**
 * Compares the card's expected tools with one whole-card copy, and says what can be put back. Reads only. The copy
 * is read; the card is read; nothing is written here.
 */
export async function planToolsFromCopy(drive: Drive, copyFile: string): Promise<ToolCopyOutcome> {
  const copyName = copyFile.slice(Math.max(copyFile.lastIndexOf('/'), copyFile.lastIndexOf('\\')) + 1)
  if (!checkDrive(drive).ok) return { status: 'refused', reason: 'This card is not one the app can use right now.' }
  const games = gamesPartitions(drive)
  if (games.length !== 1 || !games[0]!.mountPath) {
    return { status: 'refused', reason: 'The games part is not open on this computer, so the tools were not compared.' }
  }
  const root = games[0]!.mountPath
  const notes: string[] = []
  const named: ToolNamed[] = EXPECTED_TOOLS.map((t) => ({ name: t.name, why: 'Not looked at yet.' }))

  const record = await checkCopyRecord(copyFile)
  if (!record.ok) return { status: 'refused', reason: `${record.reason} Nothing is offered from it.` }
  let gaps
  try {
    gaps = await readCopyGaps(copyFile)
  } catch {
    return { status: 'refused', reason: 'The record of this copy could not be read, so nothing is offered from it.' }
  }
  const recordText = JSON.parse(await readFile(`${copyFile}.json`, 'utf8')) as unknown
  if (!layoutMatches(recordText, drive)) {
    return {
      status: 'refused',
      reason:
        "The record of this copy holds a different card layout, so it can't be shown to be this card. Nothing is offered. A record with the card's volume ids would be needed to prove it."
    }
  }
  const opened = await openGamesPartition(copyFile, (names) => names.some(isConsoleFolder))
  if ('refusal' in opened) return { status: 'refused', reason: `${opened.refusal} Nothing is offered from it.` }
  try {
    const sector = await readFirstSector(copyFile, opened.startOffset ?? 0)
    const identity = compareVolumeSerial(sector === null ? null : serialFromBootSector(sector), games[0]!.volumeId)
    if (identity === 'different') return { status: 'refused', reason: 'This copy is from another card.' }
    const items = await opened.list()
    if (gaps.length > 0) {
      notes.push(`This copy has ${gaps.length === 1 ? 'an unreadable spot' : `${gaps.length} unreadable spots`}. The app can't tell whether a tool lies in one, so nothing is offered from this copy.`)
      return { status: 'report', report: emptyReport(copyName, notes, named.map((n) => ({ ...n, why: 'The copy has unreadable spots, so this file is not offered.' }))) }
    }
    if (items.some((i) => i.kind === 'damaged')) {
      notes.push('Part of this copy can\'t be read, so nothing is offered from it. Tools are only named.')
      return { status: 'report', report: emptyReport(copyName, notes, named.map((n) => ({ ...n, why: 'Part of the copy can\'t be read, so this file is not offered.' }))) }
    }
    const toolsHere = await lstat(`${root}/tools`).catch(() => null)
    if (!toolsHere || !toolsHere.isDirectory()) {
      notes.push('The card has no tools folder, so nothing is put back: a tool is only put back into the folder it came from.')
      return { status: 'report', report: emptyReport(copyName, notes, named.map((n) => ({ ...n, why: 'The card has no tools folder.' }))) }
    }
    const offers: ToolOffer[] = []
    const changed: ToolNamed[] = []
    const left: ToolNamed[] = []
    const planItems: StoredPlan['items'] = []
    for (const tool of EXPECTED_TOOLS) {
      const rel = `tools/${tool.name}`
      const cardPath = `${root}/${rel}`
      const card = await checkToolFile(cardPath, tool.name)
      if (card.state === 'present') {
        const bytes = await readCardFile(cardPath, (await lstat(cardPath)).size)
        const copyItem = items.find((i) => i.kind === 'file' && i.rel === rel)
        if (!copyItem || copyItem.kind !== 'file') {
          left.push({ name: tool.name, why: 'The copy has no such file to compare with.' })
          continue
        }
        const copyBytes = await copyToolBytes(opened, rel, copyItem.size)
        if (typeof copyBytes === 'string') {
          left.push({ name: tool.name, why: `The copy's file ${copyBytes}.` })
          continue
        }
        if (bytes === null) {
          left.push({ name: tool.name, why: 'The card file is too large to compare, so it is not changed here.' })
          continue
        }
        if (sha(bytes) === sha(copyBytes)) continue
        const cardSize = bytes.length
        if (cardSize < copyBytes.length && copyBytes.subarray(0, cardSize).equals(bytes) && !allZero(bytes) && cardSize > 0) {
          // Shorter than the copy and equal to its beginning: cut off. Only a copy that is itself whole can put it back.
          if (allZero(copyBytes) || copyBytes.length === 0) {
            left.push({ name: tool.name, why: 'The card file looks cut off, but the copy is empty or all zeros, so nothing is put back.' })
            continue
          }
          offers.push({ name: tool.name, action: 'replace', why: `${tool.name} on the card is cut off: it is shorter than the same file in the copy and starts the same way. Nothing is put back until you say yes.` })
          planItems.push({ path: rel, sha256: sha(copyBytes), data: copyBytes, expectBefore: sha(bytes) })
          continue
        }
        changed.push({ name: tool.name, why: `${tool.name} on the card is not the same as the copy. It may be your own change, so it is not selected. Nothing is put back from it.` })
        continue
      }
      if (card.state === 'cut-off' || card.state === 'missing') {
        const copyItem = items.find((i) => i.kind === 'file' && i.rel === rel)
        if (!copyItem || copyItem.kind !== 'file') {
          left.push({ name: tool.name, why: card.state === 'missing' ? 'It is missing here, and the copy has no such file.' : 'It is cut off here, and the copy has no such file.' })
          continue
        }
        const copyBytes = await copyToolBytes(opened, rel, copyItem.size)
        if (typeof copyBytes === 'string') {
          left.push({ name: tool.name, why: `The copy's file ${copyBytes}.` })
          continue
        }
        if (copyBytes.length === 0 || allZero(copyBytes)) {
          left.push({ name: tool.name, why: "The copy's file is empty or all zeros too, so nothing is put back." })
          continue
        }
        if (card.state === 'missing') {
          offers.push({ name: tool.name, action: 'add', why: `${tool.name} is not on the card. The copy has it. Nothing is put back until you say yes.` })
          planItems.push({ path: rel, sha256: sha(copyBytes), data: copyBytes, expectBefore: null })
        } else {
          const cardBytes = await readCardFile(cardPath, (await lstat(cardPath)).size)
          if (cardBytes === null) {
            left.push({ name: tool.name, why: 'The card file is empty or too large to read whole, so it is not put back here.' })
            continue
          }
          offers.push({ name: tool.name, action: 'replace', why: `${tool.name} on the card is cut off (empty or all zeros). The copy has the whole file. Nothing is put back until you say yes.` })
          planItems.push({ path: rel, sha256: sha(copyBytes), data: copyBytes, expectBefore: sha(cardBytes) })
        }
        continue
      }
      left.push({ name: tool.name, why: card.why })
    }

    let planId: string | null = null
    const identityNote =
      identity === 'unknown'
        ? "The app can't tell whether this copy is from this card: the card has no volume serial to compare with (a Mac gives only a UUID). Tick the box to say it was made from this card."
        : null
    if (offers.length > 0) {
      if (plans.size >= PLAN_LIMIT) plans.delete(plans.keys().next().value as string)
      planId = randomBytes(12).toString('hex')
      plans.set(planId, { mark: cardMark(drive), needsTick: identity === 'unknown', items: planItems })
    }
    return {
      status: 'report',
      report: { copy: copyName, planId, offers, changed, named: left, identity: identity === 'same' ? 'same' : 'unknown', identityNote, notes }
    }
  } finally {
    await opened.close()
  }
}

/** The first 512 bytes of the games partition inside the copy file. Null when they can't be read whole. */
async function readFirstSector(copyFile: string, offset: number): Promise<Uint8Array | null> {
  const handle = await open(copyFile, 'r').catch(() => null)
  if (!handle) return null
  try {
    const buf = Buffer.alloc(512)
    const { bytesRead } = await handle.read(buf, 0, 512, offset)
    return bytesRead === 512 ? new Uint8Array(buf) : null
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

/**
 * Puts back the files of one preview. Refuses when the card is not the one previewed, and, for a plan whose copy
 * serial could not be compared, when the request has no tick for this plan (the plan is kept, so the tick can follow).
 */
export async function applyToolCopyPlan(
  drive: Drive,
  planId: string,
  madeFromThisCard: boolean
): Promise<ApplyOutcome | { status: 'refused'; reason: string }> {
  const stored = plans.get(planId)
  if (!stored) return { status: 'refused', reason: 'That preview is no longer there. Look again.' }
  if (stored.needsTick && madeFromThisCard !== true) {
    return { status: 'refused', reason: 'Tick "This copy was made from this card" first. Nothing was put back.' }
  }
  plans.delete(planId)
  if (cardMark(drive) !== stored.mark) return { status: 'refused', reason: 'The card changed since the preview, so nothing was put back.' }
  return applyToolFiles(drive, stored.items, 'Put back tools from a card copy', () => {})
}

