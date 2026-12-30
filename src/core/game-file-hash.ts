import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { headerRule } from './game-verify'
import type { FileHashes } from './game-fixes'

/*
 * SHA-1 and CRC-32 of one game file, for the known-fixes list (#301). The whole file is hashed, and also the file
 * after its header when headerRule() knows one for this console (the same rule the checksum lists use). Reads only.
 * Hashes are computed in one pass, so a large file is never held in memory.
 */

const HEAD_BYTES = 64

class Digests {
  private readonly sha = createHash('sha1')
  private crc = 0
  size = 0
  feed(bytes: Buffer): void {
    this.sha.update(bytes)
    this.crc = crc32(bytes, this.crc)
    this.size += bytes.length
  }
  done(): FileHashes {
    return { size: this.size, sha1: this.sha.digest('hex'), crc32: (this.crc >>> 0).toString(16).padStart(8, '0') }
  }
}

export interface GameFileHashes {
  full: FileHashes
  skipped: FileHashes | null
}

/** Hashes the file at `path`. `folder` is the console folder, which decides whether a header is skipped. */
export async function hashGameFile(path: string, folder: string, size: number): Promise<GameFileHashes> {
  const handle = await open(path, 'r')
  let head: Buffer
  try {
    const buf = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(buf, 0, HEAD_BYTES, 0)
    head = buf.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
  const rule = headerRule(folder, head, size)
  const full = new Digests()
  const skipped = rule ? new Digests() : null
  let position = 0
  for await (const chunk of createReadStream(path)) {
    const bytes = chunk as Buffer
    full.feed(bytes)
    if (skipped && rule) {
      const start = Math.max(0, rule.skip - position)
      if (start < bytes.length) skipped.feed(bytes.subarray(start))
    }
    position += bytes.length
  }
  if (full.size !== size) return { full: full.done(), skipped: null }
  return { full: full.done(), skipped: skipped ? skipped.done() : null }
}
