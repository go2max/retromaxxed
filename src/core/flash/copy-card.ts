/**
 * Copies a whole card into one file, read only. The card is read once while SHA-256 is worked out, the file is read
 * again and compared, and only then is it renamed to its final name and made read-only. A small .json record sits
 * next to it: size, checksum, date and the card's layout. No serial numbers.
 *
 * The card is opened with purpose 'read' and only the read method of the handle is used here. The tests prove that
 * no write can happen: the handle given to this code has no write method, and the opener is asked for 'read' only.
 *
 * Stops leave nothing under the final name. The temporary files are made by this code, so they are the only files
 * removed here. Every other refusal is decided before anything is created.
 *
 * Results (CopyOutcome): done, or incomplete with a plain reason. A read error reports its byte position and never
 * pretends the copy is fine.
 */
import { createHash } from 'node:crypto'
import { chmod, chown, lstat, open, rename, rm, stat, statfs, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import type { Partition } from '../types'
import { MAX_CARD_BYTES } from '../safety'
import { isInside } from './guard'

export const COPY_VERSION = 3
export const COPY_KIND = 'copy'
export const COPY_BLOCK_BYTES = 4 * 1024 * 1024
/** Room kept free on top of the card's size: the record and the system's own needs. */
export const ROOM_MARGIN_BYTES = 64 * 1024 * 1024
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/

/** A read-only view of a card. There is no write method: the copy cannot write to the card. */
export interface ReadOnlyCard {
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

export interface CopyOptions {
  /** Opens the card for reading. Called once, with 'read'. */
  openCard: () => Promise<ReadOnlyCard>
  cardBytes: number
  /** The card's layout, as the app saw it. Written to the record: sizes and file system names only. */
  partitions: Partition[]
  /** The folder the person chose. Must exist and must not be on the card. */
  destFolder: string
  /** File name without extension: letters, digits, dot, dash and underscore. */
  baseName: string
  /**
   * Windows: the card cannot be unmounted, so it is read while it stays mounted, and then read a second time. The
   * second read is compared byte for byte with the file; any difference means a program changed the card.
   */
  twoReads?: boolean
  /** Windows: flushes the card's buffers before the second read. Changes no data. */
  flush?: () => Promise<void>
  /** Only when the person chose it: read past bad spots, fill what cannot be read with zeros, and list them as gaps. */
  gapsAllowed?: boolean
  /** Free bytes of the folder: a function, so tests can give a small number. */
  freeBytes?: (folder: string) => Promise<number>
  /** Makes the temporary image file. Default: a new file with 'wx'. Tests pass one that fails, to show a full folder. */
  createTemp?: (path: string) => Promise<Pick<FileHandle, 'write' | 'sync' | 'close'>>
  /** Who the new file belongs to on Unix when this runs as root: the folder's owner. */
  owner?: { uid: number; gid: number } | null
  now?: () => Date
  signal?: AbortSignal
  onProgress?: (done: number, total: number, stage: 'reading' | 'checking' | 'card-check') => void
  block?: number
}

export type CopyOutcome =
  | { status: 'done'; path: string; recordPath: string; bytes: number; sha256: string; gaps: Gap[] }
  | {
      status: 'incomplete'
      reason: 'read-error' | 'cancelled' | 'write-error' | 'check-mismatch' | 'record-missing' | 'exists' | 'too-little-room' | 'bad-name' | 'bad-folder' | 'on-card' | 'card-changed'
      /** Byte position of the read error, or of the first difference, when known. */
      position: number | null
      /** Room needed and room free, for 'too-little-room'. */
      needed?: number
      free?: number
      message: string
    }

export interface Gap {
  offset: number
  length: number
}

/** The 4 KB piece size used to find out which bytes of a bad block really cannot be read. */
const PIECE = 4096

/** Reads exactly n bytes at position into buf. A short read or an error is "not ok", with the first position it failed at. */
async function readRange(card: ReadOnlyCard, buf: Buffer, n: number, position: number): Promise<{ ok: true } | { ok: false; at: number; code: string }> {
  let got = 0
  while (got < n) {
    try {
      const r = await card.read(buf, got, n - got, position + got)
      if (r.bytesRead === 0) return { ok: false, at: position + got, code: 'short' }
      got += r.bytesRead
    } catch (e) {
      return { ok: false, at: position + got, code: codeOf(e) }
    }
  }
  return { ok: true }
}

/** Adds a gap, joining it to the one before when they touch. */
export function addGap(gaps: Gap[], offset: number, length: number): void {
  const last = gaps[gaps.length - 1]
  if (last && last.offset + last.length === offset) last.length += length
  else gaps.push({ offset, length })
}

/** True when a file that lies at [offset, offset + length) touches any gap. Such a file counts as damaged. */
export function gapsTouching(gaps: Gap[], offset: number, length: number): boolean {
  return gaps.some((g) => g.offset < offset + length && offset < g.offset + g.length)
}

export interface CopyRecord {
  format: 'rk3326-card-copy'
  version: 1
  file: string
  bytes: number
  sha256: string
  date: string
  /** Card layout: size and file system name per partition. No serial numbers, no names of the card's content. */
  card: { bytes: number; partitions: Array<{ filesystem: string | null; size: number | null }> }
  /** "complete", or "with gaps" when some bytes could not be read and were filled with zeros. */
  status: 'complete' | 'with gaps'
  /** Byte ranges filled with zeros because the card could not be read there. Empty for a complete copy. */
  gaps: Gap[]
  note: string
}

export function namesFor(baseName: string): { image: string; record: string; imageTemp: string; recordTemp: string } {
  return {
    image: `${baseName}.img`,
    // The record is named after the copy file, as the readers look for it (fill-source checkCopyRecord, compose.ts): x.img.json.
    record: `${baseName}.img.json`,
    imageTemp: `${baseName}.img.partial`,
    recordTemp: `${baseName}.img.json.partial`
  }
}

/** The part of a Node error that says what the system refused, for the record and the result. */
const codeOf = (e: unknown): string => (typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '')

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false
  )
}

/** Free bytes of the folder the file system reports to this user. */
export async function freeBytesOf(folder: string): Promise<number> {
  const s = await statfs(folder)
  return Number(s.bavail) * Number(s.bsize)
}

export function recordFor(opts: Pick<CopyOptions, 'cardBytes' | 'partitions'>, file: string, bytes: number, sha256: string, date: string, gaps: Gap[] = []): CopyRecord {
  return {
    format: 'rk3326-card-copy',
    version: 1,
    file,
    bytes,
    sha256,
    date,
    card: {
      bytes: opts.cardBytes,
      partitions: opts.partitions.map((p) => ({ filesystem: p.filesystem, size: p.size }))
    },
    status: gaps.length > 0 ? 'with gaps' : 'complete',
    gaps,
    note: 'A whole-card copy, read once and read again to check. Nothing has been written back to the card.'
  }
}

/** Local calendar date, YYYY-MM-DD. */
export function dateStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Copies the card. Returns the outcome; never throws for a card or disk problem. Only the temporary files it made are
 * removed, and only when it stops.
 */
export async function copyCard(opts: CopyOptions): Promise<CopyOutcome> {
  const block = opts.block ?? COPY_BLOCK_BYTES
  const total = opts.cardBytes
  const names = namesFor(opts.baseName)
  const finalPath = join(opts.destFolder, names.image)
  const recordPath = join(opts.destFolder, names.record)
  const imageTemp = join(opts.destFolder, names.imageTemp)
  const recordTemp = join(opts.destFolder, names.recordTemp)
  const fail = (reason: Extract<CopyOutcome, { status: 'incomplete' }>['reason'], message: string, position: number | null = null, extra: Partial<Extract<CopyOutcome, { status: 'incomplete' }>> = {}): CopyOutcome => ({
    status: 'incomplete',
    reason,
    position,
    message,
    ...extra
  })

  if (!NAME.test(opts.baseName)) return fail('bad-name', 'The file name is not allowed.')
  if (!Number.isSafeInteger(total) || total <= 0 || total > MAX_CARD_BYTES) return fail('bad-folder', 'The card size is not a size this app copies.')
  try {
    const s = await stat(opts.destFolder)
    if (!s.isDirectory()) return fail('bad-folder', 'The chosen place is not a folder.')
  } catch {
    return fail('bad-folder', 'The chosen folder is not there any more.')
  }
  for (const p of opts.partitions) {
    if (p.mountPath && isInside(opts.destFolder, p.mountPath, process.platform)) return fail('on-card', 'The copy would go onto the card. Choose another folder.')
  }

  // Room is checked first, before anything is made.
  const free = await (opts.freeBytes ?? freeBytesOf)(opts.destFolder).catch(() => 0)
  const needed = total + ROOM_MARGIN_BYTES
  if (free < needed) return fail('too-little-room', 'There is not enough room in that folder.', null, { needed, free })
  if ((await exists(finalPath)) || (await exists(recordPath))) return fail('exists', 'A file with this name is already in the folder.')
  if ((await exists(imageTemp)) || (await exists(recordTemp))) return fail('exists', 'An unfinished copy with this name is in the folder.')

  let card: ReadOnlyCard | null = null
  let out: FileHandle | null = null
  let madeImageTemp = false
  let madeRecordTemp = false
  const cleanup = async () => {
    if (out) await out.close().catch(() => undefined)
    out = null
    if (madeImageTemp) await rm(imageTemp, { force: true }).catch(() => undefined)
    if (madeRecordTemp) await rm(recordTemp, { force: true }).catch(() => undefined)
  }
  const cancelled = () => opts.signal?.aborted === true

  try {
    card = await opts.openCard()
    out = opts.createTemp ? ((await opts.createTemp(imageTemp)) as FileHandle) : await open(imageTemp, 'wx')
    madeImageTemp = true

    // 1. Read the card once, hashing and writing as it goes. A bad block is read again in 4 KB pieces when gaps are
    // allowed: pieces that still fail are filled with zeros and listed. Without gaps, the first error stops the copy.
    const first = createHash('sha256')
    const buf = Buffer.allocUnsafe(block)
    const gaps: Gap[] = []
    let done = 0
    opts.onProgress?.(0, total, 'reading')
    while (done < total) {
      if (cancelled()) {
        await cleanup()
        return fail('cancelled', 'The copy was stopped. Nothing was kept.', done)
      }
      const n = Math.min(block, total - done)
      const whole = await readRange(card, buf, n, done)
      if (whole.ok) {
        // ok
      } else if (!opts.gapsAllowed) {
        await cleanup()
        return fail('read-error', `The card could not be read at byte ${whole.at} (${whole.code || 'read error'}). The copy was not kept.`, whole.at)
      } else {
        for (let p = 0; p < n; p += PIECE) {
          const m = Math.min(PIECE, n - p)
          if (cancelled()) {
            await cleanup()
            return fail('cancelled', 'The copy was stopped. Nothing was kept.', done + p)
          }
          const piece = await readRange(card, buf.subarray(p), m, done + p)
          if (!piece.ok) {
            buf.fill(0, p, p + m)
            addGap(gaps, done + p, m)
          }
        }
      }
      first.update(buf.subarray(0, n))
      try {
        await writeAll(out, buf.subarray(0, n), done)
      } catch {
        await cleanup()
        return fail('write-error', 'The folder could not take the copy (it may be full). Nothing was kept.', done)
      }
      done += n
      opts.onProgress?.(done, total, 'reading')
    }
    await card.close()
    card = null
    const sha256 = first.digest('hex')
    try {
      await out.sync()
      await out.close()
    } catch {
      out = null
      await cleanup()
      return fail('write-error', 'The copy could not be saved. Nothing was kept.', null)
    }
    out = null

    // 1b. Windows only: flush, then read the whole card a second time and compare it with the file, byte for byte.
    // Any difference means something changed the card while it was being copied. Nothing is kept then.
    if (opts.twoReads) {
      if (cancelled()) {
        await cleanup()
        return fail('cancelled', 'The copy was stopped. Nothing was kept.', total)
      }
      try {
        await opts.flush?.()
      } catch {
        // The flush is a courtesy: a failure to flush is not a change to the card.
      }
      const again = await compareWithCard(opts, imageTemp, total, block, cancelled)
      if (again.kind === 'cancelled') {
        await cleanup()
        return fail('cancelled', 'The copy was stopped. Nothing was kept.', again.at)
      }
      if (again.kind === 'read-error') {
        await cleanup()
        return fail('read-error', `The card could not be read the second time at byte ${again.at}. Nothing was kept.`, again.at)
      }
      if (again.kind === 'file-error') {
        await cleanup()
        return fail('write-error', 'The copy could not be read back for the check. Nothing was kept.', null)
      }
      if (again.kind === 'different') {
        await cleanup()
        return fail('card-changed', `A program changed the card while it was copied: the first difference is at byte ${again.at}. Nothing was kept. You can try again.`, again.at)
      }
    }

    // 2. Read the file again and compare. A second look at the file, not at the card.
    if (cancelled()) {
      await cleanup()
      return fail('cancelled', 'The copy was stopped. Nothing was kept.', total)
    }
    const again = await hashFile(imageTemp, total, block, (d) => opts.onProgress?.(d, total, 'checking'))
    if (again.size !== total || again.sha256 !== sha256) {
      await cleanup()
      return fail('check-mismatch', 'The copy did not read back the same way. Nothing was kept.', again.firstDifference)
    }

    // 3. The record, then the renames. The record is written first, so a finished image always has one.
    const record = recordFor(opts, names.image, total, sha256, dateStamp((opts.now ?? (() => new Date()))()), gaps)
    const text = JSON.stringify(record, null, 2) + '\n'
    const recordHandle = await open(recordTemp, 'wx')
    madeRecordTemp = true
    try {
      await recordHandle.writeFile(text)
      await recordHandle.sync()
    } finally {
      await recordHandle.close()
    }

    if (opts.owner) {
      await chown(imageTemp, opts.owner.uid, opts.owner.gid).catch(() => undefined)
      await chown(recordTemp, opts.owner.uid, opts.owner.gid).catch(() => undefined)
    }
    if (process.platform !== 'win32') {
      await chmod(imageTemp, 0o444).catch(() => undefined)
      await chmod(recordTemp, 0o444).catch(() => undefined)
    }
    if ((await exists(finalPath)) || (await exists(recordPath))) {
      await cleanup()
      return fail('exists', 'A file with this name appeared in the folder while copying. Nothing was kept.')
    }
    try {
      await rename(imageTemp, finalPath)
    } catch {
      await cleanup()
      return fail('write-error', 'The copy could not be given its final name. Nothing was kept.')
    }
    madeImageTemp = false
    try {
      await rename(recordTemp, recordPath)
    } catch {
      // The image is complete and checked, but its record is not. Say so; do not pretend.
      await rm(recordTemp, { force: true }).catch(() => undefined)
      return fail('record-missing', 'The copy is complete and checked, but its record could not be saved next to it.')
    }
    madeRecordTemp = false
    return { status: 'done', path: finalPath, recordPath, bytes: total, sha256, gaps }
  } catch {
    await card?.close().catch(() => undefined)
    await cleanup()
    return fail('write-error', 'The copy stopped on an unexpected problem. Nothing was kept.')
  } finally {
    await card?.close().catch(() => undefined)
  }
}

async function writeAll(handle: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  let done = 0
  while (done < bytes.length) {
    const r = await handle.write(bytes, done, bytes.length - done, position + done)
    if (r.bytesWritten <= 0) throw new Error('short write')
    done += r.bytesWritten
  }
}

/**
 * Reads the card again from the start and compares every block with the file. Stops at the first difference.
 * Progress is reported as stage 'card-check'.
 */
async function compareWithCard(
  opts: CopyOptions,
  filePath: string,
  total: number,
  block: number,
  cancelled: () => boolean
): Promise<
  | { kind: 'same' }
  | { kind: 'different'; at: number }
  | { kind: 'read-error'; at: number }
  | { kind: 'file-error' }
  | { kind: 'cancelled'; at: number }
> {
  // The card is opened first and closed in the outer finally, whatever happens to the file handle.
  let card: ReadOnlyCard
  try {
    card = await opts.openCard()
  } catch {
    return { kind: 'read-error', at: 0 }
  }
  try {
    let file: FileHandle
    try {
      file = await open(filePath, 'r')
    } catch {
      return { kind: 'file-error' }
    }
    try {
      const a = Buffer.allocUnsafe(block)
      const b = Buffer.allocUnsafe(block)
      for (let off = 0; off < total; off += block) {
        if (cancelled()) return { kind: 'cancelled', at: off }
        const n = Math.min(block, total - off)
        const got = await readRange(card, a, n, off)
        if (!got.ok) return { kind: 'read-error', at: got.at }
        const fr = await file.read(b, 0, n, off)
        if (fr.bytesRead !== n) return { kind: 'different', at: off + Math.max(0, fr.bytesRead) }
        if (!a.subarray(0, n).equals(b.subarray(0, n))) {
          let i = 0
          while (a[i] === b[i]) i++
          return { kind: 'different', at: off + i }
        }
        opts.onProgress?.(off + n, total, 'card-check')
      }
      return { kind: 'same' }
    } finally {
      await file.close().catch(() => undefined)
    }
  } finally {
    await card.close().catch(() => undefined)
  }
}

/** Hashes a file of `size` bytes. Reports the first byte of a difference only when asked to compare. */
async function hashFile(path: string, size: number, block: number, progress: (done: number) => void): Promise<{ size: number; sha256: string; firstDifference: number | null }> {
  const h = await open(path, 'r')
  try {
    const hash = createHash('sha256')
    const buf = Buffer.allocUnsafe(block)
    let done = 0
    while (done < size) {
      const n = Math.min(block, size - done)
      let got = 0
      while (got < n) {
        const r = await h.read(buf, got, n - got, done + got)
        if (r.bytesRead === 0) return { size: done + got, sha256: '', firstDifference: done + got }
        got += r.bytesRead
      }
      hash.update(buf.subarray(0, n))
      done += n
      progress(done)
    }
    const extra = await h.read(Buffer.alloc(1), 0, 1, size)
    return { size: extra.bytesRead === 0 ? size : size + 1, sha256: hash.digest('hex'), firstDifference: null }
  } finally {
    await h.close()
  }
}
