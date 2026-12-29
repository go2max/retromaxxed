/**
 * Writes an image to a card and proves the card. This is the pure core: it works on any file path, so
 * tests run it on regular files. It knows nothing about drives or administrator rights; the caller
 * passes those steps in as hooks.
 *
 * Order of work:
 *  1. preparing: hash the whole image. Nothing on the card is touched yet.
 *  2. prepare (hook): list and check the drives, unmount or clear the card. The first changing command
 *     starts here, and from then on any failure reports cardTouched: true.
 *  3. writing: zero the first MB (so no old partition table can survive), write everything after the
 *     first MB, and hash the image as it is read. Nothing in the first MB is written yet.
 *  4. proof A: flush, reopen, read back everything after the first MB and compare it with what was written.
 *  5. writing: write the first MB (the partition table) last, flush.
 *  6. proof B: reopen and compare the first MB. Both parts came from one pass whose hash equals the image's
 *     SHA-256, so the two proofs together cover the whole image. Only then is the write done.
 *  7. afterHeadWrite and afterProof (hooks): best effort. A failure does not undo a proven card.
 */
import { createHash } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import type { FlashOutcome, FlashProgress, FlashStage } from '../move-types'

export const BLOCK_BYTES = 4 * 1024 * 1024
/** The start of the card. The partition table lives here, so this part is written last. */
export const HEAD_BYTES = 1024 * 1024

/** Error codes that mean the card was pulled out or has failed. Anything else is a plain failure. */
export const REMOVAL_CODES = new Set(['EIO', 'ENXIO', 'ENOENT', 'ENODEV'])

/** The part of a file handle the writer uses. Tests pass fakes with the same shape. */
export interface DeviceHandle {
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
  write(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>
  sync(): Promise<void>
  close(): Promise<void>
}

/** What the preparation found. `touched` is true when a changing command has already run. */
export type PrepareGate = { ok: true; touched: boolean } | { ok: false; outcome: FlashOutcome }

export interface WriteOptions {
  /** How big the card is. Must be at least the image size. */
  cardBytes: number
  /** What the image is supposed to be, from the check made before the write. */
  image: { size: number; sha256: string }
  /** Runs after the image is hashed and before the card changes. See the header. */
  prepare?: () => Promise<PrepareGate>
  /** Opens the card. 'write' for writing (exclusive where the system supports it), 'read' for proofs. */
  openDevice?: (path: string, purpose: 'write' | 'read') => Promise<DeviceHandle>
  /** Runs first after both proofs pass, such as asking for a rescan. A failure is ignored: the card is proven. */
  afterHeadWrite?: () => Promise<void>
  /** Runs after both proofs pass. A failure is ignored: the card is proven. */
  afterProof?: () => Promise<void>
  onProgress?: (progress: FlashProgress) => void
  /** Aborting it stops the work at the next block. */
  signal?: AbortSignal
  /**
   * false: the user chose to skip the check. The image is still written in the same order, but nothing is read
   * back, so the result says checked: false. Default true.
   */
  verify?: boolean
  /** Only for tests. Must be a multiple of 512 and at least HEAD_BYTES. */
  blockBytes?: number
}

export interface WriteResult {
  outcome: FlashOutcome
  /** Byte offset of the first place the card differs from the image, when a proof did not match. */
  firstMismatch: number | null
}

/** Why a write failed. 'not-permitted': the card could not be opened (EPERM), e.g. macOS removable-volume permission. */
export type WriteFailure = 'cancelled' | 'card-removed' | 'did-not-match' | 'not-permitted' | 'other'

export class Stop extends Error {
  readonly reason: WriteFailure
  readonly touched: boolean

  constructor(reason: WriteFailure, touched: boolean) {
    super(reason)
    this.reason = reason
    this.touched = touched
  }
}

const defaultOpen = async (path: string, purpose: 'write' | 'read'): Promise<DeviceHandle> =>
  (await open(path, purpose === 'write' ? 'r+' : 'r')) as unknown as DeviceHandle

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
}

/** Maps a failure on the card to card-removed, not-permitted (EPERM) or other. */
export function cardFailure(error: unknown, touched: boolean): Stop {
  if (error instanceof Stop) return error
  const code = codeOf(error)
  if (code === 'EPERM') return new Stop('not-permitted', touched)
  return new Stop(code && REMOVAL_CODES.has(code) ? 'card-removed' : 'other', touched)
}

function failed(reason: WriteFailure, touched: boolean, firstMismatch: number | null = null): WriteResult {
  return { outcome: { status: 'failed', reason, cardTouched: touched }, firstMismatch }
}

type Read = (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>

export async function readExact(read: Read, buffer: Buffer, length: number, position: number, device: boolean, touched: boolean): Promise<number> {
  let got = 0
  while (got < length) {
    let result: { bytesRead: number }
    try {
      result = await read(buffer, got, length - got, position + got)
    } catch (error) {
      throw device ? cardFailure(error, touched) : new Stop('other', touched)
    }
    if (result.bytesRead === 0) break
    got += result.bytesRead
  }
  return got
}

export async function writeExact(handle: DeviceHandle, buffer: Buffer, position: number, touched: boolean): Promise<void> {
  let done = 0
  while (done < buffer.length) {
    let result: { bytesWritten: number }
    try {
      result = await handle.write(buffer, done, buffer.length - done, position + done)
    } catch (error) {
      throw cardFailure(error, touched)
    }
    if (result.bytesWritten <= 0) throw new Stop('other', touched)
    done += result.bytesWritten
  }
}

export async function flush(handle: DeviceHandle, touched: boolean): Promise<void> {
  try {
    await handle.sync()
  } catch (error) {
    throw cardFailure(error, touched)
  }
}

export async function closeQuietly(handle: { close(): Promise<void> } | null): Promise<void> {
  await handle?.close().catch(() => undefined)
}

/** Hashes an image file of exactly `size` bytes. Returns null if the file is not that size or cannot be read. */
export async function hashImageFile(path: string, size: number, block: number = BLOCK_BYTES): Promise<string | null> {
  let img: FileHandle
  try {
    img = await open(path, 'r')
  } catch {
    return null
  }
  try {
    const info = await img.stat()
    if (!info.isFile() || info.size !== size) return null
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(block)
    for (let off = 0; off < size; off += block) {
      const n = Math.min(block, size - off)
      let got = 0
      while (got < n) {
        const r = await img.read(chunk, got, n - got, off + got)
        if (r.bytesRead === 0) return null
        got += r.bytesRead
      }
      hash.update(chunk.subarray(0, n))
    }
    return hash.digest('hex')
  } catch {
    return null
  } finally {
    await img.close().catch(() => undefined)
  }
}

export async function writeImage(devicePath: string, imagePath: string, options: WriteOptions): Promise<WriteResult> {
  const block = options.blockBytes ?? BLOCK_BYTES
  if (block < HEAD_BYTES || block % 512 !== 0) throw new RangeError('blockBytes must be a multiple of 512 and at least 1 MB')
  const size = options.image.size
  const expected = options.image.sha256
  const openDevice = options.openDevice ?? defaultOpen
  const signal = options.signal
  const headBytes = Math.min(HEAD_BYTES, size)
  const verify = options.verify !== false
  let touched = false
  let img: FileHandle | null = null
  let dev: DeviceHandle | null = null

  const report = (stage: FlashStage, done: number, total: number) => {
    try {
      options.onProgress?.({ stage, done, total })
    } catch {
      // A broken progress listener must not stop a write.
    }
  }
  const abortCheck = () => {
    if (signal?.aborted) throw new Stop('cancelled', touched)
  }
  const imageRead: Read = (b, o, l, p) => img!.read(b, o, l, p)

  try {
    if (!Number.isSafeInteger(size) || size <= 0 || size > options.cardBytes) return failed('other', false)

    // 1. Hash the whole image. The card is not touched.
    abortCheck()
    report('preparing', 0, size)
    try {
      img = await open(imagePath, 'r')
    } catch {
      return failed('other', false)
    }
    const info = await img.stat()
    if (!info.isFile() || info.size !== size) return failed('other', false)
    const chunk = Buffer.allocUnsafe(block)
    const pre = createHash('sha256')
    for (let off = 0; off < size; off += block) {
      abortCheck()
      const n = Math.min(block, size - off)
      if ((await readExact(imageRead, chunk, n, off, false, false)) !== n) return failed('other', false)
      pre.update(chunk.subarray(0, n))
      report('preparing', off + n, size)
    }
    if (pre.digest('hex') !== expected) return failed('other', false)

    // 2. Prepare: the first changing command runs inside this hook.
    abortCheck()
    if (options.prepare) {
      let gate: PrepareGate
      try {
        gate = await options.prepare()
      } catch {
        return failed('other', true)
      }
      if (!gate.ok) return { outcome: gate.outcome, firstMismatch: null }
      touched = gate.touched
    }

    abortCheck()
    try {
      dev = await openDevice(devicePath, 'write')
    } catch (error) {
      throw cardFailure(error, touched)
    }

    // 3. Zero the first MB, then write everything after it, hashing the image as it is read.
    abortCheck()
    touched = true
    await writeExact(dev, Buffer.alloc(Math.min(HEAD_BYTES, options.cardBytes)), 0, touched)
    const head = Buffer.alloc(headBytes)
    const full = createHash('sha256')
    const rest = createHash('sha256')
    for (let off = 0; off < size; off += block) {
      abortCheck()
      const n = Math.min(block, size - off)
      if ((await readExact(imageRead, chunk, n, off, false, touched)) !== n) throw new Stop('other', touched)
      full.update(chunk.subarray(0, n))
      let from = 0
      if (off === 0) {
        chunk.copy(head, 0, 0, headBytes)
        from = headBytes
      }
      if (from < n) {
        rest.update(chunk.subarray(from, n))
        await writeExact(dev, chunk.subarray(from, n), off + from, touched)
      }
      report('writing', off + n, size)
    }
    // The image changed while it was being read: stop before the partition table is written.
    if (full.digest('hex') !== expected) throw new Stop('other', touched)
    await flush(dev, touched)
    await closeQuietly(dev)
    dev = null

    // 4. Proof A: everything after the first MB, read back and compared with what was written.
    // Skipped when the user chose to skip the check: no read happens at all.
    let deviceRead: Read | null = null
    if (verify) {
      dev = await openDevice(devicePath, 'read').catch((error) => {
        throw cardFailure(error, touched)
      })
      report('checking', headBytes, size)
      const restBack = createHash('sha256')
      deviceRead = (b: Buffer, o: number, l: number, p: number) => dev!.read(b, o, l, p)
      for (let off = headBytes; off < size; off += block) {
        abortCheck()
        const n = Math.min(block, size - off)
        const got = await readExact(deviceRead, chunk, n, off, true, touched)
        if (got !== n) return failed('did-not-match', true, off + got)
        restBack.update(chunk.subarray(0, n))
        report('checking', off + n, size)
      }
      if (restBack.digest('hex') !== rest.digest('hex')) {
        return failed('did-not-match', true, await firstMismatch(dev, img, size, block, touched, headBytes))
      }
      await closeQuietly(dev)
      dev = null
    }

    // 5. The first MB, written last, then flushed.
    dev = await openDevice(devicePath, 'write').catch((error) => {
      throw cardFailure(error, touched)
    })
    await writeExact(dev, head, 0, touched)
    report('writing', size, size)
    await flush(dev, touched)
    await closeQuietly(dev)
    dev = null

    // 6. Proof B: only the first MB is read back. Everything after it was proven in step 4, and the bytes of both
    // came from one pass whose hash equals the image's. Reading the whole card again here could fail wrongly:
    // the card has a partition table now, so the computer may already have opened it and written to it.
    if (verify) {
      dev = await openDevice(devicePath, 'read').catch((error) => {
        throw cardFailure(error, touched)
      })
      const headBack = Buffer.alloc(headBytes)
      const gotHead = await readExact(deviceRead!, headBack, headBytes, 0, true, touched)
      if (gotHead !== headBytes) return failed('did-not-match', true, gotHead)
      if (!headBack.equals(head)) return failed('did-not-match', true, firstDifference(headBack, head))
      report('checking', size, size)
      await closeQuietly(dev)
      dev = null
    }

    // 7. Done. A failure here cannot undo a proven card.
    for (const step of [options.afterHeadWrite, options.afterProof]) {
      try {
        await step?.()
      } catch {
        // ignored on purpose
      }
    }
    return { outcome: { status: 'done', bytes: size, checked: verify }, firstMismatch: null }
  } catch (error) {
    if (error instanceof Stop) return failed(error.reason, error.touched)
    return failed('other', touched)
  } finally {
    await closeQuietly(img)
    await closeQuietly(dev)
  }
}

function firstDifference(a: Buffer, b: Buffer): number | null {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) if (a[i] !== b[i]) return i
  return a.length === b.length ? null : len
}

/** Finds the first byte that differs from the image, a block at a time, starting at `start`. */
async function firstMismatch(dev: DeviceHandle | null, img: FileHandle | null, size: number, block: number, touched: boolean, start: number): Promise<number | null> {
  if (!dev || !img) return null
  const a = Buffer.allocUnsafe(block)
  const b = Buffer.allocUnsafe(block)
  for (let off = start; off < size; off += block) {
    const n = Math.min(block, size - off)
    const gotCard = await readExact((x, o, l, p) => dev.read(x, o, l, p), a, n, off, true, touched)
    const gotImage = await readExact((x, o, l, p) => img.read(x, o, l, p), b, n, off, false, touched)
    const len = Math.min(gotCard, gotImage)
    for (let i = 0; i < len; i++) if (a[i] !== b[i]) return off + i
    if (gotCard !== gotImage) return off + len
  }
  return null
}
