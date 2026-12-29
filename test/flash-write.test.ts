import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, open, readFile, rm, stat, writeFile, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BLOCK_BYTES, HEAD_BYTES, writeImage, type DeviceHandle } from '../src/core/flash/write'
import type { FlashStage } from '../src/core/move-types'

// Temporary regular files only. Never a real device.
// The OS temporary folder, resolved to its real path. Nothing is written anywhere else.
const SCRATCH = realpathSync.native(tmpdir())
const WORK = join(SCRATCH, `write-${process.pid}`)
const MB = 1024 * 1024
const IMAGE_SIZE = 6 * MB + 1536
const CARD_SIZE = 8 * MB

let seq = 0
const fileName = (label: string) => join(WORK, `${label}-${seq++}.bin`)

/** A pseudo-random image with a valid MBR signature at the end of its first sector. */
async function makeImage(size: number, label = 'image'): Promise<{ path: string; sha256: string }> {
  const path = fileName(label)
  const data = randomBytes(size)
  data[510] = 0x55
  data[511] = 0xaa
  await writeFile(path, data)
  return { path, sha256: sha256(data) }
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
    .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}

async function makeCard(size = CARD_SIZE, fill = 0xaa): Promise<string> {
  const path = fileName('card')
  await writeFile(path, Buffer.alloc(size, fill))
  return path
}

const headOf = async (path: string, n = HEAD_BYTES) => (await readFile(path)).subarray(0, n)

interface Log {
  writes: { pos: number; len: number; first: number }[]
  maxRequest: number
  reads: number
}

interface Faults {
  /** Throw this on the next matching operation. */
  failOpen?: Error
  failWriteAt?: number
  failWriteError?: Error
  failRead?: Error
  failRreadAfter?: number
  failSync?: Error
  failCloseNever?: boolean
  /** Flip the byte at this offset when reading back. */
  flipReadAt?: number
}

/** Opens the card like the real code does, but records every request and can inject faults. */
function fakeOpener(log: Log, faults: Faults = {}) {
  return async (path: string, purpose: 'write' | 'read'): Promise<DeviceHandle> => {
    if (faults.failOpen && (purpose === 'write' || faults.failOpen.message !== 'read-only')) throw faults.failOpen
    const fh = await open(path, purpose === 'write' ? 'r+' : 'r')
    let readCount = 0
    return {
      async read(buffer, offset, length, position) {
        readCount++
        log.reads++
        log.maxRequest = Math.max(log.maxRequest, length)
        if (faults.failRead && readCount > (faults.failRreadAfter ?? 0)) throw faults.failRead
        const r = await fh.read(buffer, offset, length, position)
        if (faults.flipReadAt !== undefined && faults.flipReadAt >= position && faults.flipReadAt < position + r.bytesRead) {
          buffer[offset + (faults.flipReadAt - position)]! ^= 0xff
        }
        return { bytesRead: r.bytesRead }
      },
      async write(buffer, offset, length, position) {
        if (faults.failWriteError && (faults.failWriteAt === undefined || faults.failWriteAt === log.writes.length)) {
          throw faults.failWriteError
        }
        log.maxRequest = Math.max(log.maxRequest, length)
        log.writes.push({ pos: position, len: length, first: buffer[offset] ?? -1 })
        const r = await fh.write(buffer, offset, length, position)
        return { bytesWritten: r.bytesWritten }
      },
      async sync() {
        if (faults.failSync) throw faults.failSync
        await fh.sync()
      },
      async close() {
        await fh.close()
      }
    }
  }
}

function codeError(code: string, message = code): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}

const newLog = (): Log => ({ writes: [], maxRequest: 0, reads: 0 })

beforeAll(async () => {
  await mkdir(WORK, { recursive: true })
})

afterAll(async () => {
  await rm(WORK, { recursive: true, force: true })
})

describe('writeImage: a full write and read-back', () => {
  it('writes the image to a regular file and the read-back matches', async () => {
    const image = await makeImage(IMAGE_SIZE)
    const card = await makeCard()
    const result = await writeImage(card, image.path, { cardBytes: CARD_SIZE, image: { size: IMAGE_SIZE, sha256: image.sha256 } })
    expect(result).toEqual({ outcome: { status: 'done', bytes: IMAGE_SIZE, checked: true }, firstMismatch: null })
    expect(await hashFile(card)).not.toBe(sha256(Buffer.alloc(CARD_SIZE, 0xaa)))
    expect((await headOf(card, IMAGE_SIZE)).equals(await readFile(image.path))).toBe(true)
  })

  it('works with small blocks, so many blocks and a short last block are exercised', async () => {
    const image = await makeImage(IMAGE_SIZE, 'small')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB
    })
    expect(result.outcome).toEqual({ status: 'done', bytes: IMAGE_SIZE, checked: true })
  })

  it('reports progress in order: preparing, writing, checking', async () => {
    const image = await makeImage(IMAGE_SIZE, 'progress')
    const card = await makeCard()
    const seen: { stage: FlashStage; done: number; total: number }[] = []
    await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      onProgress: (p) => seen.push(p)
    })
    const stages = [...new Set(seen.map((p) => p.stage))]
    expect(stages).toEqual(['preparing', 'writing', 'checking'])
    // Preparing and writing only move forward. Checking runs two proofs, so it restarts once, at the first MB.
    for (const stage of ['preparing', 'writing'] as const) {
      const done = seen.filter((p) => p.stage === stage).map((p) => p.done)
      expect(done).toEqual([...done].sort((a, b) => a - b))
    }
    expect(seen.at(-1)).toEqual({ stage: 'checking', done: IMAGE_SIZE, total: IMAGE_SIZE })
  })

  it('a listener that throws does not stop the write', async () => {
    const image = await makeImage(IMAGE_SIZE, 'listener')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      onProgress: () => {
        throw new Error('broken listener')
      }
    })
    expect(result.outcome.status).toBe('done')
  })

  it('refuses a block size that is not a multiple of 512 or is under 1 MB', async () => {
    const image = await makeImage(IMAGE_SIZE, 'badblock')
    const card = await makeCard()
    const options = { cardBytes: CARD_SIZE, image: { size: IMAGE_SIZE, sha256: image.sha256 } }
    await expect(writeImage(card, image.path, { ...options, blockBytes: 1000 })).rejects.toThrow(RangeError)
    await expect(writeImage(card, image.path, { ...options, blockBytes: 512 * 1024 })).rejects.toThrow(RangeError)
  })
})

describe('writeImage: order and what a stopped write leaves behind', () => {
  it('zeroes the first 1 MB first and writes the saved first 1 MB last', async () => {
    const image = await makeImage(IMAGE_SIZE, 'order')
    const card = await makeCard()
    const log = newLog()
    await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(log)
    })
    const writes = log.writes
    expect(writes[0]).toEqual({ pos: 0, len: HEAD_BYTES, first: 0 })
    const last = writes.at(-1)!
    expect(last).toEqual({ pos: 0, len: HEAD_BYTES, first: (await headOf(image.path))[0] })
    // Between them, the rest of block 0 (from 1 MB) and the later blocks go out; nothing else touches the first megabyte.
    expect(writes.slice(1, -1)[0]).toEqual({ pos: HEAD_BYTES, len: BLOCK_BYTES - HEAD_BYTES, first: expect.any(Number) })
    expect(writes.slice(1, -1).some((w) => w.pos < HEAD_BYTES)).toBe(false)
  })

  it('a write stopped half-way leaves no valid partition table', async () => {
    const image = await makeImage(IMAGE_SIZE, 'halfway')
    const card = await makeCard(CARD_SIZE, 0xaa)
    const cardBefore = (await readFile(card)).subarray(0, HEAD_BYTES)
    expect(cardBefore[510]).toBe(0xaa)
    const controller = new AbortController()
    let seenWriting = 0
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'writing' && p.done > 0) {
          seenWriting++
          if (seenWriting === 2) controller.abort()
        }
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: true })
    const head = await headOf(card)
    expect(head.every((b) => b === 0)).toBe(true)
    expect(head[510] === 0x55 && head[511] === 0xaa).toBe(false)
  })
})

describe('writeImage: cancel at each stage', () => {
  it('cancelled before anything starts: card untouched', async () => {
    const image = await makeImage(IMAGE_SIZE, 'c0')
    const card = await makeCard()
    const before = await hashFile(card)
    const controller = new AbortController()
    controller.abort()
    const result = await writeImage(card, image.path, { cardBytes: CARD_SIZE, image: { size: IMAGE_SIZE, sha256: image.sha256 }, signal: controller.signal })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: false })
    expect(await hashFile(card)).toBe(before)
  })

  it('cancelled while preparing (hashing the image): card untouched', async () => {
    const image = await makeImage(IMAGE_SIZE, 'c1')
    const card = await makeCard()
    const before = await hashFile(card)
    const controller = new AbortController()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'preparing' && p.done > 0) controller.abort()
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: false })
    expect(await hashFile(card)).toBe(before)
  })

  it('cancelled while writing: reports the card as touched', async () => {
    const image = await makeImage(IMAGE_SIZE, 'c2')
    const card = await makeCard()
    const controller = new AbortController()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'writing' && p.done > 0) controller.abort()
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: true })
  })

  it('cancelled while checking: reports the card as touched and never says done', async () => {
    const image = await makeImage(IMAGE_SIZE, 'c3')
    const card = await makeCard()
    const controller = new AbortController()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'checking' && p.done > 0) controller.abort()
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: true })
  })
})

describe('writeImage: removal errors at each stage', () => {
  it.each(['EIO', 'ENXIO', 'ENOENT', 'ENODEV'])('%s when opening the card: card-removed, untouched', async (code) => {
    const image = await makeImage(IMAGE_SIZE, `open-${code}`)
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { failOpen: codeError(code) })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: false })
  })

  it.each(['EIO', 'ENXIO', 'ENOENT', 'ENODEV'])('%s while writing: card-removed, touched', async (code) => {
    const image = await makeImage(IMAGE_SIZE, `write-${code}`)
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { failWriteAt: 2, failWriteError: codeError(code) })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it('a write of the first megabyte failing at the very end is still card-removed', async () => {
    const image = await makeImage(IMAGE_SIZE, 'lastwrite')
    const card = await makeCard()
    // Writes: zero, then one per block. Count is large enough to hit the final head write.
    let writes = 0
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      openDevice: async (p, purpose) => {
        const handle = await fakeOpener(newLog(), {})(p, purpose)
        return {
          ...handle,
          write: async (b, o, l, pos) => {
            // The zeroing write is the first at 0; the saved first MB is the last write at 0.
            writes++
            if (pos === 0 && writes > 1) throw codeError('EIO')
            return handle.write(b, o, l, pos)
          }
        }
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it.each(['EIO', 'ENXIO', 'ENOENT', 'ENODEV'])('%s on sync: card-removed, touched', async (code) => {
    const image = await makeImage(IMAGE_SIZE, `sync-${code}`)
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { failSync: codeError(code) })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it.each(['EIO', 'ENXIO', 'ENOENT', 'ENODEV'])('%s while reading back: card-removed, touched', async (code) => {
    const image = await makeImage(IMAGE_SIZE, `read-${code}`)
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { failRead: codeError(code), failRreadAfter: 0 })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  /** Runs `action` just before the last read-back, when the card already has its partition table. */
  const beforeLastProof = (action: () => Promise<void>) => {
    let reads = 0
    return async (path: string, purpose: 'write' | 'read') => {
      if (purpose === 'read' && ++reads === 2) await action()
      return (await open(path, purpose === 'write' ? 'r+' : 'r')) as unknown as DeviceHandle
    }
  }

  it('removal after the first MB is written (before the final proof): card-removed, touched', async () => {
    const image = await makeImage(IMAGE_SIZE, 'before-check')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: beforeLastProof(async () => {
        throw codeError('ENOENT')
      })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it.each([
    ['its own files, when the computer opens the new card', HEAD_BYTES + 5000, 'done'],
    ['the partition table', 440, 'failed']
  ])('a change to %s before the last proof: %#', async (_what, at, status) => {
    const image = await makeImage(IMAGE_SIZE, 'mounted')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: beforeLastProof(async () => {
        const handle = await open(card, 'r+')
        const old = Buffer.alloc(1)
        await handle.read(old, 0, 1, at)
        await handle.write(Buffer.from([old[0]! ^ 0xff]), 0, 1, at)
        await handle.close()
      })
    })
    expect(result.outcome.status).toBe(status)
    expect(result.firstMismatch).toBe(status === 'done' ? null : at)
  })

  it('an error that is not a removal code is a plain other failure', async () => {
    const image = await makeImage(IMAGE_SIZE, 'eacces')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { failWriteAt: 1, failWriteError: codeError('EACCES') })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: true })
  })
})

describe('writeImage: read-back and changes to the image', () => {
  it('a flipped byte on read-back is did-not-match, and the first differing offset is found', async () => {
    const image = await makeImage(IMAGE_SIZE, 'flip')
    const card = await makeCard()
    const flipAt = 5_000_000
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { flipReadAt: flipAt })
    })
    expect(result).toEqual({ outcome: { status: 'failed', reason: 'did-not-match', cardTouched: true }, firstMismatch: flipAt })
  })

  it('a card that holds less than the image is did-not-match', async () => {
    const image = await makeImage(IMAGE_SIZE, 'short')
    const card = await makeCard(CARD_SIZE)
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: async (p, purpose) => {
        const handle = await fakeOpener(newLog())(p, purpose)
        return purpose === 'read'
          ? { ...handle, read: async (b, o, l, pos) => handle.read(b, o, Math.min(l, Math.max(0, IMAGE_SIZE - 1 - pos)), pos) }
          : handle
      }
    })
    expect(result.outcome.status).toBe('failed')
    expect(result.outcome).toMatchObject({ reason: 'did-not-match', cardTouched: true })
  })

  it('an image that changed after it was checked is refused before the card is touched', async () => {
    const image = await makeImage(IMAGE_SIZE, 'changed-before')
    const card = await makeCard()
    const before = await hashFile(card)
    const bytes = await readFile(image.path)
    bytes[1000]! ^= 0x01
    await writeFile(image.path, bytes)
    const log = newLog()
    const result = await writeImage(card, image.path, { cardBytes: CARD_SIZE, image: { size: IMAGE_SIZE, sha256: image.sha256 }, openDevice: fakeOpener(log) })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
    expect(log.writes).toEqual([])
    expect(await hashFile(card)).toBe(before)
  })

  it('an image that changes during the write stops before the first megabyte is written', async () => {
    const image = await makeImage(IMAGE_SIZE, 'changed-during')
    const card = await makeCard()
    const log = newLog()
    let changed = false
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      openDevice: fakeOpener(log),
      onProgress: (p) => {
        // After block 0 has been read, change a byte in the next block, which has not been read yet.
        if (p.stage === 'writing' && p.done >= BLOCK_BYTES && !changed) {
          changed = true
          const bytes = readFileSync(image.path)
          bytes[5 * MB]! ^= 0x01
          writeFileSync(image.path, bytes)
        }
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: true })
    // The saved first megabyte was never written: the card has no partition table.
    const head = await headOf(card)
    expect(head.every((b) => b === 0)).toBe(true)
    expect(log.writes.filter((w) => w.pos === 0).length).toBe(1)
  })

  it('a card smaller than the image is refused as other, untouched', async () => {
    const image = await makeImage(IMAGE_SIZE, 'toosmall')
    const card = await makeCard(MB)
    const before = await hashFile(card)
    const result = await writeImage(card, image.path, { cardBytes: MB, image: { size: IMAGE_SIZE, sha256: image.sha256 } })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
    expect(await hashFile(card)).toBe(before)
  })
})

describe('writeImage: a 300 MB image in low memory', () => {
  it('writes it, never holding more than one block of image or card data at a time', async () => {
    const size = 300 * MB
    const path = fileName('big')
    await writeFile(path, Buffer.alloc(0))
    // Fill the image with pseudo-random data in pieces, so the test itself is light on memory.
    const h = await open(path, 'r+')
    const hash = createHash('sha256')
    for (let off = 0; off < size; off += MB) {
      const piece = randomBytes(MB)
      await h.write(piece, 0, MB, off)
      hash.update(piece)
    }
    await h.close()
    const expected = hash.digest('hex')
    const card = fileName('bigcard')
    await writeFile(card, Buffer.alloc(0))
    await truncate(card, size + 4 * MB)
    const log = newLog()
    let peak = 0
    const result = await writeImage(card, path, {
      cardBytes: size + 4 * MB,
      image: { size, sha256: expected },
      openDevice: fakeOpener(log),
      onProgress: () => {
        peak = Math.max(peak, process.memoryUsage().arrayBuffers)
      }
    })
    expect(result.outcome).toEqual({ status: 'done', bytes: size, checked: true })
    expect(log.maxRequest).toBeLessThanOrEqual(BLOCK_BYTES)
    // Peak external memory stays near the 4 MB block size plus the 1 MB head, not the 300 MB image.
    expect(peak).toBeLessThan(64 * MB)
    expect((await stat(card)).size).toBe(size + 4 * MB)
  }, 120_000)
})

describe('writeImage: the order of the two proofs and the prepare hook', () => {
  it('everything after the first MB is read back and proven before the first MB is written', async () => {
    const image = await makeImage(IMAGE_SIZE, 'prooforder')
    const card = await makeCard()
    const ops: string[] = []
    const opener = fakeOpener(newLog())
    await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      openDevice: async (p, purpose) => {
        const h = await opener(p, purpose)
        return {
          read: async (b, o, l, pos) => {
            ops.push(`read ${pos}`)
            return h.read(b, o, l, pos)
          },
          write: async (b, o, l, pos) => {
            ops.push(`write ${pos} ${l}`)
            return h.write(b, o, l, pos)
          },
          sync: () => h.sync(),
          close: () => h.close()
        }
      }
    })
    const headWrite = ops.lastIndexOf('write 0 1048576')
    expect(headWrite).toBeGreaterThan(0)
    // The read-back of everything after the first MB comes before the head write.
    const restReads = ops.map((o, i) => ({ o, i })).filter(({ o }) => /^read (\d+)$/.test(o) && Number(o.split(' ')[1]) >= HEAD_BYTES)
    expect(restReads.some(({ i }) => i < headWrite)).toBe(true)
    // Everything after the first MB is written before the first MB is.
    const restWrites = ops.map((o, i) => ({ o, i })).filter(({ o }) => /^write (\d+) /.test(o) && Number(o.split(' ')[1]) >= HEAD_BYTES)
    expect(restWrites.length).toBeGreaterThan(0)
    expect(restWrites.every(({ i }) => i < headWrite)).toBe(true)
    // After the head write, the whole card is read back from 0 again.
    expect(ops.slice(headWrite + 1)).toContain('read 0')
  })

  it('a flipped byte in the first MB is caught by the second proof', async () => {
    const image = await makeImage(IMAGE_SIZE, 'headflip')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { flipReadAt: 100 })
    })
    expect(result).toEqual({ outcome: { status: 'failed', reason: 'did-not-match', cardTouched: true }, firstMismatch: 100 })
  })

  it('a failure in afterProof does not undo a proven card: still done', async () => {
    const image = await makeImage(IMAGE_SIZE, 'afterproof')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      afterProof: async () => {
        throw codeError('EIO', 'letters could not be given back')
      }
    })
    expect(result.outcome).toEqual({ status: 'done', bytes: IMAGE_SIZE, checked: true })
  })

  it('a bad image never reaches prepare: no changing command can run', async () => {
    const image = await makeImage(IMAGE_SIZE, 'badimg')
    const card = await makeCard()
    const bytes = await readFile(image.path)
    bytes[7]! ^= 0x10
    await writeFile(image.path, bytes)
    let prepared = 0
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      prepare: async () => {
        prepared++
        return { ok: true, touched: true }
      }
    })
    expect(prepared).toBe(0)
    expect(result.outcome).toEqual({ status: 'failed', reason: 'other', cardTouched: false })
  })

  it('a cancel while hashing never reaches prepare', async () => {
    const image = await makeImage(IMAGE_SIZE, 'cancelhash')
    const card = await makeCard()
    const controller = new AbortController()
    let prepared = 0
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      blockBytes: MB,
      signal: controller.signal,
      onProgress: (p) => {
        if (p.stage === 'preparing' && p.done > 0) controller.abort()
      },
      prepare: async () => {
        prepared++
        return { ok: true, touched: false }
      }
    })
    expect(prepared).toBe(0)
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: false })
  })

  it('a refusal from prepare is returned as is, and nothing is written', async () => {
    const image = await makeImage(IMAGE_SIZE, 'refuse')
    const card = await makeCard()
    const before = await hashFile(card)
    const log = newLog()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(log),
      prepare: async () => ({ ok: false, outcome: { status: 'refused', reason: 'changed' } })
    })
    expect(result.outcome).toEqual({ status: 'refused', reason: 'changed' })
    expect(log.writes).toEqual([])
    expect(await hashFile(card)).toBe(before)
  })

  it('touched from prepare is kept: a failure after a changing command reports cardTouched true', async () => {
    const image = await makeImage(IMAGE_SIZE, 'touchedkept')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      prepare: async () => ({ ok: true, touched: true }),
      openDevice: fakeOpener(newLog(), { failOpen: codeError('ENXIO') })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it('cancel after a changing command: cancelled, cardTouched true, and no writes', async () => {
    const image = await makeImage(IMAGE_SIZE, 'cancelafter')
    const card = await makeCard()
    const controller = new AbortController()
    const log = newLog()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      signal: controller.signal,
      openDevice: fakeOpener(log),
      prepare: async () => {
        controller.abort()
        return { ok: true, touched: true }
      }
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'cancelled', cardTouched: true })
    expect(log.writes).toEqual([])
  })
})

describe('writeImage: the check can be skipped, and then nothing says it was checked', () => {
  it('verify: false writes the whole image, reads nothing back, and reports checked: false', async () => {
    const image = await makeImage(IMAGE_SIZE, 'skip')
    const card = await makeCard()
    const log = newLog()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      verify: false,
      openDevice: fakeOpener(log)
    })
    expect(result).toEqual({ outcome: { status: 'done', bytes: IMAGE_SIZE, checked: false }, firstMismatch: null })
    expect(log.reads).toBe(0)
    expect((await headOf(card, IMAGE_SIZE)).equals(await readFile(image.path))).toBe(true)
  })

  it('verify: false does not notice a flipped byte, which is why the outcome must say not checked', async () => {
    const image = await makeImage(IMAGE_SIZE, 'skipflip')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      verify: false,
      openDevice: fakeOpener(newLog(), { flipReadAt: 5_000_000 })
    })
    expect(result.outcome).toEqual({ status: 'done', bytes: IMAGE_SIZE, checked: false })
  })

  it('verify: false still stops and reports a failure when the card is removed during the write, never done', async () => {
    const image = await makeImage(IMAGE_SIZE, 'skipgone')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      verify: false,
      openDevice: fakeOpener(newLog(), { failWriteAt: 2, failWriteError: codeError('EIO') })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'card-removed', cardTouched: true })
  })

  it('verify defaults to on: a flipped byte is still caught and the outcome is checked', async () => {
    const image = await makeImage(IMAGE_SIZE, 'defaulton')
    const card = await makeCard()
    const result = await writeImage(card, image.path, {
      cardBytes: CARD_SIZE,
      image: { size: IMAGE_SIZE, sha256: image.sha256 },
      openDevice: fakeOpener(newLog(), { flipReadAt: 5_000_000 })
    })
    expect(result.outcome).toEqual({ status: 'failed', reason: 'did-not-match', cardTouched: true })
  })
})

