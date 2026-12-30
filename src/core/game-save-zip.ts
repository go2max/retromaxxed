import { createReadStream, createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import { openPromise, type Entry, type ZipFile } from 'yauzl'
import * as yazl from 'yazl'
import { consoleInfo } from './consoles'
import { INNER_ENDINGS } from './game-zip'
import { megabytes, type ImportItem, type ImportPlan } from './game-import'

/*
 * "Save room: store as .zip" (issue #357, part 1). A cartridge game the person adds can be stored as a zip with the
 * same name and the game file inside, so the emulator still finds the game and its saves (same stem).
 *
 * Only where the console's own list accepts .zip (data/consoles.json, from es_systems.cfg) and the file is a
 * cartridge game ending (INNER_ENDINGS, without .bin). Each zip is unpacked again on the computer and compared byte
 * by byte with the original before it counts. A zip that does not save at least 10 % stays as the original file.
 * Nothing here writes to the card: the copy goes through applyStreamedFiles in changes.ts, which reads back the card.
 */

/** A zip must be at most this share of the original, or the original stays as it is. */
export const ZIP_MAX_SHARE = 0.9
/** Bigger games are not zipped here: they would take too long to pack while the person waits. */
export const ZIP_MAX_SOURCE_BYTES = 256 * 1024 * 1024

/** Where a zip of one game is made and checked. */
export interface MadeZip {
  /** Computer path of the zip file. Never sent to the window. */
  abs: string
  bytes: number
  crc32: number
  /** The original file's size, for the measured saving. */
  originalBytes: number
}

/** The zip's own name: the game's name with the game ending replaced by .zip. */
export function zipNameFor(name: string): string {
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.zip`
}

/**
 * Whether a file of this console may be stored as a zip. The console must accept .zip in its own list, be a console
 * that takes a game file (not arcade, not a program folder), and the file must be a cartridge game ending.
 */
export function zipOffered(folder: string, name: string): boolean {
  const info = consoleInfo(folder)
  if (!info || info.arcade || info.noUnpack) return false
  if (!info.extensions.includes('.zip')) return false
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  const ext = name.slice(dot).toLowerCase()
  if (ext === '.bin') return false
  return (INNER_ENDINGS[folder.toLowerCase()] ?? []).includes(ext)
}

/** Writes a zip with one entry (the game file, under its own name) to a new file. Never overwrites. */
async function writeOneEntryZip(sourceAbs: string, entryName: string, zipAbs: string): Promise<void> {
  const zip = new yazl.ZipFile()
  zip.addReadStream(createReadStream(sourceAbs), entryName, { compress: true, compressionLevel: 9 })
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(zipAbs, { flags: 'wx' }))
}

/** CRC-32 and size of a whole file, read in pieces. */
export async function fileCrcAndSize(abs: string): Promise<{ crc32: number; bytes: number }> {
  let crc = 0
  let bytes = 0
  // The zlib crc32 takes the running value as its second argument, so the file is read once in pieces.
  for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) {
    const part = chunk as Buffer
    crc = crc32(part, crc)
    bytes += part.length
  }
  return { crc32: crc >>> 0, bytes }
}

/** True when two byte streams hold the same bytes and end together. Compares in pieces, so memory stays small. */
export async function sameBytes(a: AsyncIterable<Uint8Array>, b: AsyncIterable<Uint8Array>): Promise<boolean> {
  const ia = a[Symbol.asyncIterator]()
  const ib = b[Symbol.asyncIterator]()
  let ba: Buffer = Buffer.alloc(0)
  let bb: Buffer = Buffer.alloc(0)
  let doneA = false
  let doneB = false
  try {
    for (;;) {
      if (ba.length === 0 && !doneA) {
        const r = await ia.next()
        if (r.done) doneA = true
        else ba = Buffer.from(r.value)
      }
      if (bb.length === 0 && !doneB) {
        const r = await ib.next()
        if (r.done) doneB = true
        else bb = Buffer.from(r.value)
      }
      if (ba.length === 0 || bb.length === 0) {
        if (ba.length === 0 && !doneA) continue
        if (bb.length === 0 && !doneB) continue
        return ba.length === 0 && bb.length === 0
      }
      const n = Math.min(ba.length, bb.length)
      if (!ba.subarray(0, n).equals(bb.subarray(0, n))) return false
      ba = ba.subarray(n)
      bb = bb.subarray(n)
    }
  } finally {
    await ia.return?.()
    await ib.return?.()
  }
}

export type ZipCheck = { ok: true } | { ok: false; reason: string }

/**
 * Unpacks the zip again and compares it with the original, byte for byte. The zip must hold exactly one entry, with
 * the original's name and size. Any damage, password, or difference is a plain reason, never a pass.
 */
export async function checkZipAgainst(zipAbs: string, sourceAbs: string, entryName: string, bytes: number): Promise<ZipCheck> {
  let zip: ZipFile
  try {
    zip = await openPromise(zipAbs, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, autoClose: false })
  } catch {
    return { ok: false, reason: "The zip couldn't be opened to check it." }
  }
  try {
    const entries: Entry[] = []
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: Entry) => {
        entries.push(entry)
        if (entries.length > 1) return reject(new Error('many'))
        zip.readEntry()
      })
      zip.on('end', () => resolve())
      zip.on('error', () => reject(new Error('damaged')))
      zip.readEntry()
    })
    if (entries.length !== 1) return { ok: false, reason: 'The zip does not hold exactly one file.' }
    const entry = entries[0]!
    if (entry.fileName !== entryName) return { ok: false, reason: 'The file inside the zip has another name.' }
    if (entry.generalPurposeBitFlag & 0x1) return { ok: false, reason: 'The zip is password protected.' }
    if (entry.uncompressedSize !== bytes) return { ok: false, reason: 'The file inside the zip has another size.' }
    const stream = await zip.openReadStreamPromise(entry)
    const same = await sameBytes(stream as AsyncIterable<Uint8Array>, createReadStream(sourceAbs, { highWaterMark: 1024 * 1024 }))
    stream.destroy()
    return same ? { ok: true } : { ok: false, reason: 'The file inside the zip is not the same as the original.' }
  } catch {
    return { ok: false, reason: "The zip couldn't be read back, so it is not used." }
  } finally {
    zip.close()
  }
}

/**
 * Makes the zip at zipAbs (a new file), reads it back, and checks it against the original. Returns the measured
 * size, or null with the reason. A zip that fails its check is removed by the caller.
 */
export async function makeCheckedZip(sourceAbs: string, name: string, zipAbs: string): Promise<{ made: MadeZip } | { reason: string }> {
  const info = await stat(sourceAbs)
  if (!info.isFile()) return { reason: 'The file is not a plain file.' }
  if (info.size > ZIP_MAX_SOURCE_BYTES) return { reason: 'The file is too big to pack here, so it is kept as it is.' }
  try {
    await writeOneEntryZip(sourceAbs, name, zipAbs)
  } catch {
    return { reason: "The zip couldn't be written, so the file is kept as it is." }
  }
  const zipped = await fileCrcAndSize(zipAbs).catch(() => null)
  if (zipped === null) return { reason: "The zip couldn't be read, so the file is kept as it is." }
  const check = await checkZipAgainst(zipAbs, sourceAbs, name, info.size)
  if (!check.ok) return { reason: check.reason }
  if (zipped.bytes > info.size * ZIP_MAX_SHARE) {
    return { reason: `Zipping saves too little here (${percentSaved(info.size, zipped.bytes)} %), so the file stays as it is.` }
  }
  return { made: { abs: zipAbs, bytes: zipped.bytes, crc32: zipped.crc32, originalBytes: info.size } }
}

/** Whole percent saved, never more than 100 and never negative. */
export function percentSaved(original: number, stored: number): number {
  if (original <= 0) return 0
  return Math.max(0, Math.min(100, Math.round(((original - stored) / original) * 100)))
}

export interface ZipAdjust {
  plan: ImportPlan
  /** Ids of the items now stored as a zip. */
  zipped: Set<number>
  /** Reasons for items that stay as they are although zipping was asked for. */
  kept: Map<number, string>
}

/**
 * Moves the zipped items to their .zip names and sizes, then works the totals out again. An item whose .zip name is
 * already on the card stays as it is, with the reason. Pure: the plan it is given is not changed.
 */
export function applyZipsToPlan(
  plan: ImportPlan,
  made: Map<number, MadeZip>,
  existing: Set<string>,
  freeBytes: number,
  kept: Map<number, string> = new Map()
): ZipAdjust {
  const zipped = new Set<number>()
  const reasons = new Map(kept)
  // Names the batch already holds: a picked .zip with the same name as a zip made here must not be replaced by it.
  const inBatch = new Set(plan.items.filter((i) => i.status === 'ready' && i.rel !== null).map((i) => i.rel!.toLowerCase()))
  const items: ImportItem[] = plan.items.map((item) => {
    const zip = made.get(item.id)
    if (!zip || item.status !== 'ready' || item.rel === null) return item
    const newRel = zipNameRel(item.rel)
    if (existing.has(newRel.toLowerCase())) {
      reasons.set(item.id, 'A zip with this name is already on the card, so the file stays as it is.')
      return item
    }
    if (inBatch.has(newRel.toLowerCase())) {
      reasons.set(item.id, 'Another file picked with this name is a zip, so the file stays as it is.')
      return item
    }
    zipped.add(item.id)
    return { ...item, rel: newRel, bytes: zip.bytes }
  })
  const readyItems = items.filter((i) => i.status === 'ready' && i.rel !== null)
  const readyBytes = readyItems.reduce((sum, i) => sum + i.bytes, 0)
  const neededBytes = readyBytes + (plan.neededBytes - plan.readyBytes)
  let blocked: string | null = null
  if (readyItems.length > 0 && neededBytes > freeBytes) {
    blocked = `There is not enough space on the card. The copy needs ${megabytes(neededBytes)} MB, including 64 MB kept free, and the card has ${megabytes(freeBytes)} MB.`
  }
  const signature = JSON.stringify(items.map((i) => [i.name, i.bytes, i.status, i.rel, i.warning, zipped.has(i.id)]))
  return {
    plan: { ...plan, items, readyBytes, neededBytes, freeBytes, blocked, signature },
    zipped,
    kept: reasons
  }
}

/** "Folder/Name.gba" becomes "Folder/Name.zip". The name is the last part of the path. */
function zipNameRel(rel: string): string {
  const slash = rel.lastIndexOf('/')
  const folder = slash >= 0 ? rel.slice(0, slash + 1) : ''
  const name = rel.slice(slash + 1)
  return `${folder}${zipNameFor(name)}`
}
