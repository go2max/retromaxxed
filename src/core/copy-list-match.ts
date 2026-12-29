import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { findEntry } from './game-verify'
import type { ChecksumList } from './checksum-lists'
import type { ContentCandidate } from './duplicate-content'

/*
 * Which copies match the checksum list the person gave. Only reads. A copy is looked at only when some list entry
 * has its size, so most copies are never opened. A copy counts as matching when its CRC, size and any MD5 or SHA-1
 * in the list agree with one entry (the same rule the card check uses). Reading errors make a copy "not matching".
 */

interface Hashes {
  size: number
  crc: string
  md5: string
  sha1: string
}

/** CRC-32, MD5 and SHA-1 of one plain file, read in pieces. */
export async function hashesOfFile(path: string): Promise<Hashes> {
  const info = await lstat(path)
  if (!info.isFile()) throw new Error('not a plain file')
  return new Promise<Hashes>((resolve, reject) => {
    const md5 = createHash('md5')
    const sha1 = createHash('sha1')
    let crc = 0
    let size = 0
    const stream = createReadStream(path)
    stream.on('data', (chunk: Buffer | string) => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      md5.update(bytes)
      sha1.update(bytes)
      crc = crc32(bytes, crc)
      size += bytes.length
    })
    stream.on('error', reject)
    stream.on('end', () =>
      resolve({ size, crc: (crc >>> 0).toString(16).padStart(8, '0'), md5: md5.digest('hex'), sha1: sha1.digest('hex') })
    )
  })
}

/** The ids of the candidates whose file matches an entry of the list. Candidates with no path are skipped. */
export async function copiesOnList(list: ChecksumList, candidates: ContentCandidate[], signal?: AbortSignal): Promise<Set<string>> {
  const sizes = new Set(list.entries.map((e) => e.size).filter((s): s is number => s !== null))
  const hasUnsized = list.entries.some((e) => e.size === null)
  const matched = new Set<string>()
  for (const c of candidates) {
    if (signal?.aborted) break
    if (c.path === null) continue
    if (!hasUnsized && !sizes.has(c.bytes)) continue
    try {
      const hashes = await hashesOfFile(c.path)
      const entry = findEntry(list, hashes, c.path.split(/[\\/]/).pop() ?? '')
      if (entry) matched.add(c.id)
    } catch {
      // Unreadable: not counted as matching.
    }
  }
  return matched
}
