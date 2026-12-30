import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { findEntry } from './game-verify'
import { hashZipGame } from './game-zip'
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

export interface ListCheck {
  /** Ids whose file (or the one game file in their zip) matches an entry. */
  matched: Set<string>
  /** Ids that were not compared, with the reason in plain words. */
  notCompared: Map<string, string>
}

const ZIP_REASON: Record<string, string> = {
  'no-game': 'The zip holds no game file, so it was not compared.',
  'two-games': 'The zip holds more than one game file, so it was not compared.',
  password: 'The zip is password-protected, so it was not compared.',
  bad: "The zip couldn't be read, so it was not compared.",
  folder: "The app doesn't know this console's game files, so it was not compared.",
  stopped: 'The check was stopped, so this copy was not compared.'
}

/** The ids of the candidates whose file matches an entry of the list. Candidates with no path are skipped. */
export async function copiesOnList(list: ChecksumList, candidates: ContentCandidate[], signal?: AbortSignal): Promise<Set<string>> {
  return (await listCheck(list, candidates, signal)).matched
}

/** Like copiesOnList, and says why a zip with no single game file was not compared. */
export async function listCheck(list: ChecksumList, candidates: ContentCandidate[], signal?: AbortSignal): Promise<ListCheck> {
  const notCompared = new Map<string, string>()
  const sizes = new Set(list.entries.map((e) => e.size).filter((s): s is number => s !== null))
  const hasUnsized = list.entries.some((e) => e.size === null)
  const matched = new Set<string>()
  for (const c of candidates) {
    if (c.path !== null && signal?.aborted) break
    if (signal?.aborted) break
    if (c.path === null) continue
    if (!/\.zip$/i.test(c.path) && !hasUnsized && !sizes.has(c.bytes)) continue
    try {
      if (/\.zip$/i.test(c.path)) {
        // A zip: the one game file inside is hashed. Zero or several game files are not compared.
        const folder = c.id.split('/')[0] ?? ''
        const inner = await hashZipGame(c.path, folder, signal ?? new AbortController().signal)
        if (inner.state !== 'ok') {
          notCompared.set(c.id, ZIP_REASON[inner.why] ?? ZIP_REASON.bad!)
          continue
        }
        const entry = findEntry(list, inner, inner.name)
        if (entry) matched.add(c.id)
        continue
      }
      const hashes = await hashesOfFile(c.path)
      const entry = findEntry(list, hashes, c.path.split(/[\\/]/).pop() ?? '')
      if (entry) matched.add(c.id)
    } catch {
      // Unreadable: not counted as matching.
      notCompared.set(c.id, "The file couldn't be read, so it was not compared.")
    }
  }
  return { matched, notCompared }
}
