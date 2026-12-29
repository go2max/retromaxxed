/**
 * Writes a composed card (see compose.ts) and proves it. Pure core, like write.ts: it works on any file, so the tests
 * run it on regular files. The caller passes the drive steps in as hooks.
 *
 * Order of work:
 *  1. preparing: read the copy's system part once. Its SHA-256 must be the one in the job, and the part after the
 *     first MB is hashed too, so the copy cannot change between check and write without this noticing. No card touched.
 *  2. prepare (hook): the drive checks and the unmount or clear. From the first changing command on, a failure
 *     reports cardTouched: true.
 *  3. zero the first MB, so no old partition table can survive an interruption.
 *  4. writing: copy the system part after the first MB, then write the exFAT pieces into the games partition.
 *     Bytes not in the composition are left alone: the unused rest of the games partition and any tail.
 *  5. proof A: flush, reopen, read back what was written and compare it. Skipped when the user chose no check.
 *  6. the first MB, written last, flushed, and read back and compared. An interrupted card never looks finished,
 *     because the partition table is the last thing written.
 *  7. afterHeadWrite and afterProof (hooks): best effort. A failure after proof does not undo a proven card.
 */
import { createHash } from 'node:crypto'
import { open, type FileHandle } from 'node:fs/promises'
import type { FlashOutcome, FlashProgress, FlashStage } from '../move-types'
import { BLOCK_BYTES, HEAD_BYTES, cardFailure, closeQuietly, flush, readExact, Stop, writeExact, type DeviceHandle, type PrepareGate } from './write'
import type { Composition } from './compose'

export interface ComposedWriteOptions {
  /** Runs after the copy is checked and before the card changes. See the header. */
  prepare?: () => Promise<PrepareGate>
  /** Opens the card: 'write' for writing, 'read' for proofs. */
  openDevice?: (path: string, purpose: 'write' | 'read') => Promise<DeviceHandle>
  afterHeadWrite?: () => Promise<void>
  afterProof?: () => Promise<void>
  onProgress?: (progress: FlashProgress) => void
  signal?: AbortSignal
  /** false: nothing is read back. The result says checked: false. */
  verify: boolean
  /** Tests only. A multiple of 512, at least 1 MB. */
  blockBytes?: number
}

export interface ComposedWriteResult {
  outcome: FlashOutcome
  /** Card byte of the first place a proof found a difference, or null. */
  firstMismatch: number | null
  /** Card bytes this write did not touch: the free part of the games partition and any tail. */
  leftAloneBytes: number
}

type Read = (buffer: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>

export async function writeComposedCard(
  devicePath: string,
  copyPath: string,
  copySize: number,
  systemBytes: number,
  systemSha256: string,
  comp: Composition,
  options: ComposedWriteOptions
): Promise<ComposedWriteResult> {
  const block = options.blockBytes ?? BLOCK_BYTES
  if (block < HEAD_BYTES || block % 512 !== 0) throw new RangeError('blockBytes must be a multiple of 512 and at least 1 MB')
  const openDevice = options.openDevice ?? defaultOpen
  const signal = options.signal
  const verify = options.verify
  const total = comp.writtenBytes
  let touched = false
  let copy: FileHandle | null = null
  let dev: DeviceHandle | null = null
  const leftAlone = comp.leftAloneBytes

  const report = (stage: FlashStage, done: number) => {
    try {
      options.onProgress?.({ stage, done, total })
    } catch {
      // A broken progress listener must not stop a write.
    }
  }
  const abortCheck = () => {
    if (signal?.aborted) throw new Stop('cancelled', touched)
  }
  const copyRead: Read = (b, o, l, p) => copy!.read(b, o, l, p)
  const fail = (reason: 'card-removed' | 'did-not-match' | 'cancelled' | 'other', t: boolean, firstMismatch: number | null = null): ComposedWriteResult => ({
    outcome: { status: 'failed', reason, cardTouched: t },
    firstMismatch,
    leftAloneBytes: leftAlone
  })

  try {
    if (!Number.isSafeInteger(copySize) || copySize <= 0) return fail('other', false)
    try {
      copy = await open(copyPath, 'r')
    } catch {
      return fail('other', false)
    }
    const info = await copy.stat()
    if (!info.isFile() || info.size !== copySize) return fail('other', false)

    // 1. Read the system part once: the whole of it must match the job, and the part after the first MB is kept as a hash.
    abortCheck()
    report('preparing', 0)
    const whole = createHash('sha256')
    const rest = createHash('sha256')
    const chunk = Buffer.allocUnsafe(block)
    for (let off = 0; off < systemBytes; off += block) {
      abortCheck()
      const n = Math.min(block, systemBytes - off)
      if ((await readExact(copyRead, chunk, n, off, false, false)) !== n) return fail('other', false)
      whole.update(chunk.subarray(0, n))
      if (off + n > HEAD_BYTES) rest.update(chunk.subarray(Math.max(0, HEAD_BYTES - off), n))
      report('preparing', off + n)
    }
    if (whole.digest('hex') !== systemSha256) return fail('other', false)
    const restHash = rest.digest('hex')

    // 2. Prepare: the first changing command runs inside this hook.
    abortCheck()
    if (options.prepare) {
      let gate: PrepareGate
      try {
        gate = await options.prepare()
      } catch {
        return fail('other', true)
      }
      if (!gate.ok) return { outcome: gate.outcome, firstMismatch: null, leftAloneBytes: leftAlone }
      touched = gate.touched
    }

    abortCheck()
    try {
      dev = await openDevice(devicePath, 'write')
    } catch (error) {
      throw cardFailure(error, touched)
    }

    // 3. Zero the first MB, so nothing of an old table survives an interruption.
    abortCheck()
    touched = true
    await writeExact(dev, Buffer.alloc(HEAD_BYTES), 0, touched)

    // 4. The system part after the first MB, then the exFAT pieces. The bytes written are hashed for proof A.
    const writtenRest = createHash('sha256')
    let done = HEAD_BYTES
    report('writing', done)
    for (let off = HEAD_BYTES; off < systemBytes; off += block) {
      abortCheck()
      const n = Math.min(block, systemBytes - off)
      if ((await readExact(copyRead, chunk, n, off, false, touched)) !== n) throw new Stop('other', touched)
      writtenRest.update(chunk.subarray(0, n))
      await writeExact(dev, chunk.subarray(0, n), off, touched)
      done += n
      report('writing', done)
    }
    if (writtenRest.digest('hex') !== restHash) throw new Stop('other', touched)
    for (const piece of comp.pieces) {
      abortCheck()
      await writeExact(dev, Buffer.from(piece.bytes.buffer, piece.bytes.byteOffset, piece.bytes.length), piece.offset, touched)
      done += piece.bytes.length
      report('writing', done)
    }
    await flush(dev, touched)
    await closeQuietly(dev)
    dev = null

    // 5. Proof A: the system part after the first MB, and every exFAT piece, read back and compared.
    if (verify) {
      dev = await openDevice(devicePath, 'read').catch((error) => {
        throw cardFailure(error, touched)
      })
      const deviceRead: Read = (b, o, l, p) => dev!.read(b, o, l, p)
      report('checking', HEAD_BYTES)
      const back = createHash('sha256')
      for (let off = HEAD_BYTES; off < systemBytes; off += block) {
        abortCheck()
        const n = Math.min(block, systemBytes - off)
        if ((await readExact(deviceRead, chunk, n, off, true, touched)) !== n) return fail('did-not-match', true, off)
        back.update(chunk.subarray(0, n))
        report('checking', off + n)
      }
      if (back.digest('hex') !== restHash) {
        return fail('did-not-match', true, await firstDifference(deviceRead, copyRead, HEAD_BYTES, systemBytes, block, touched))
      }
      for (const piece of comp.pieces) {
        abortCheck()
        const got = Buffer.alloc(piece.bytes.length)
        if ((await readExact(deviceRead, got, got.length, piece.offset, true, touched)) !== got.length) return fail('did-not-match', true, piece.offset)
        if (!got.equals(Buffer.from(piece.bytes.buffer, piece.bytes.byteOffset, piece.bytes.length))) {
          return fail('did-not-match', true, piece.offset + firstByteDiff(got, piece.bytes))
        }
      }
      await closeQuietly(dev)
      dev = null
    }

    // 6. The first MB, last, then flushed and read back.
    dev = await openDevice(devicePath, 'write').catch((error) => {
      throw cardFailure(error, touched)
    })
    await writeExact(dev, Buffer.from(comp.head), 0, touched)
    await flush(dev, touched)
    await closeQuietly(dev)
    dev = null
    report('writing', total)
    if (verify) {
      dev = await openDevice(devicePath, 'read').catch((error) => {
        throw cardFailure(error, touched)
      })
      const headBack = Buffer.alloc(HEAD_BYTES)
      const got = await readExact((b, o, l, p) => dev!.read(b, o, l, p), headBack, HEAD_BYTES, 0, true, touched)
      if (got !== HEAD_BYTES) return fail('did-not-match', true, got)
      if (!headBack.equals(Buffer.from(comp.head))) return fail('did-not-match', true, firstByteDiff(headBack, comp.head))
      report('checking', total)
      await closeQuietly(dev)
      dev = null
    }

    // 7. Done. A failure in these hooks cannot undo a proven card.
    for (const step of [options.afterHeadWrite, options.afterProof]) {
      try {
        await step?.()
      } catch {
        // ignored on purpose
      }
    }
    return { outcome: { status: 'done', bytes: total, checked: verify }, firstMismatch: null, leftAloneBytes: leftAlone }
  } catch (error) {
    if (error instanceof Stop) return fail(error.reason, error.touched)
    return fail('other', touched)
  } finally {
    await closeQuietly(copy)
    await closeQuietly(dev)
  }
}

const defaultOpen = async (path: string, purpose: 'write' | 'read'): Promise<DeviceHandle> =>
  (await open(path, purpose === 'write' ? 'r+' : 'r')) as unknown as DeviceHandle

function firstByteDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) if (a[i] !== b[i]) return i
  return len
}

/** Finds the first card byte in [start, end) that differs from the copy, a block at a time. Only runs after a mismatch. */
async function firstDifference(card: Read, copy: Read, start: number, end: number, block: number, touched: boolean): Promise<number | null> {
  const a = Buffer.allocUnsafe(block)
  const b = Buffer.allocUnsafe(block)
  for (let off = start; off < end; off += block) {
    const n = Math.min(block, end - off)
    const gotCard = await readExact(card, a, n, off, true, touched)
    const gotCopy = await readExact(copy, b, n, off, false, touched)
    const len = Math.min(gotCard, gotCopy)
    for (let i = 0; i < len; i++) if (a[i] !== b[i]) return off + i
    if (gotCard !== gotCopy) return off + len
  }
  return null
}
