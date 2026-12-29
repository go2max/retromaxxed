import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { listGamesIn, type ListedFile } from './listing'
import { ownerOf } from './changes'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { Drive } from './types'

/*
 * Finds copies whose files are byte-for-byte the same. Only reads: nothing on the card is written.
 * Only files of equal size are read, and only when the person asks. Progress is counted per file.
 * A game counts only when it is one file, so a multi-file game is reported as "couldn't tell".
 */

export interface ContentCandidate {
  /** Game.id, as the window knows it. Never a path. */
  id: string
  bytes: number
  /** The file on the computer, or null when it can't be checked (several files, or not found). */
  path: string | null
}

export interface ContentProgress {
  done: number
  total: number
}

export interface SameContentResult {
  /** Each group holds the ids of copies whose contents are identical. Only groups of two or more. */
  groups: string[][]
  /** Ids that could not be read or checked. They are not counted as same or different. */
  unreadable: string[]
  /** True when the person pressed stop before every file was read. */
  stopped: boolean
  /** Files actually read. */
  checked: number
}

export interface SameContentOptions {
  signal?: AbortSignal
  onProgress?: (progress: ContentProgress) => void
  /** Replaces the SHA-256 reader. Used by tests. */
  hash?: (path: string, signal?: AbortSignal) => Promise<string>
}

/** SHA-256 of one file, read in pieces. Refuses anything that is not a plain file (links included). */
export async function sha256OfFile(path: string, signal?: AbortSignal): Promise<string> {
  const info = await lstat(path)
  if (!info.isFile()) throw new Error('not a plain file')
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    const onAbort = () => {
      stream.destroy()
      reject(Object.assign(new Error('stopped'), { name: 'AbortError' }))
    }
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    stream.on('end', () => {
      signal?.removeEventListener('abort', onAbort)
      resolve(hash.digest('hex'))
    })
  })
}

/**
 * Groups candidates whose files have the same size and the same SHA-256. Sizes that only one candidate
 * has are never read. A read error leaves that id in `unreadable`, never in a group.
 */
export async function findSameContent(
  candidates: ContentCandidate[],
  options: SameContentOptions = {}
): Promise<SameContentResult> {
  const hashOf = options.hash ?? sha256OfFile
  const unreadable: string[] = []
  const bySize = new Map<number, { id: string; path: string }[]>()
  for (const c of candidates) {
    if (c.path === null) {
      unreadable.push(c.id)
      continue
    }
    const bucket = bySize.get(c.bytes) ?? []
    bucket.push({ id: c.id, path: c.path })
    bySize.set(c.bytes, bucket)
  }
  const work = [...bySize.values()].filter((b) => b.length >= 2)
  const total = work.reduce((sum, b) => sum + b.length, 0)
  const groups: string[][] = []
  let done = 0
  let checked = 0
  let stopped = false

  outer: for (const bucket of work) {
    const byHash = new Map<string, string[]>()
    for (const file of bucket) {
      if (options.signal?.aborted) {
        stopped = true
        break outer
      }
      let digest: string
      try {
        digest = await hashOf(file.path, options.signal)
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          stopped = true
          break outer
        }
        unreadable.push(file.id)
        done++
        options.onProgress?.({ done, total })
        continue
      }
      checked++
      done++
      options.onProgress?.({ done, total })
      const ids = byHash.get(digest) ?? []
      ids.push(file.id)
      byHash.set(digest, ids)
    }
    for (const ids of byHash.values()) if (ids.length >= 2) groups.push(ids)
  }
  return { groups, unreadable, stopped, checked }
}

/**
 * The file on the computer for each game id, for games that are one file on the card. Games on another partition,
 * gone from the card, or made of several files get `path: null` (or are listed in `unreadable`). Only reads.
 */
export async function candidatesOnCard(
  drive: Drive,
  gameIds: string[]
): Promise<{ candidates: ContentCandidate[]; unreadable: string[] }> {
  if (!checkDrive(drive).ok) return { candidates: [], unreadable: gameIds }
  const partitions = gamesPartitions(drive)
  let target: (typeof partitions)[number] | null = null
  const wanted: { id: string; local: string }[] = []
  const notOnTarget: string[] = []
  for (const id of gameIds) {
    const owner = ownerOf(partitions, id)
    if (!owner) {
      notOnTarget.push(id)
      continue
    }
    if (target === null) target = owner.partition
    if (owner.partition !== target) {
      notOnTarget.push(id)
      continue
    }
    wanted.push({ id, local: owner.localId })
  }
  if (target === null || !target.mountPath) return { candidates: [], unreadable: gameIds }

  let listing
  try {
    listing = await listGamesIn(target.mountPath, { titles: false, files: true })
  } catch {
    return { candidates: [], unreadable: gameIds }
  }
  const gameFiles = listing.gameFiles ?? new Map<string, ListedFile[]>()
  const candidates: ContentCandidate[] = []
  for (const w of wanted) {
    const files = gameFiles.get(w.local)
    // A game with more than one file can't be compared as one thing.
    if (!files || files.length !== 1) {
      candidates.push({ id: w.id, bytes: -1, path: null })
      continue
    }
    const only = files[0]!
    candidates.push({ id: w.id, bytes: only.size, path: join(target.mountPath, ...only.path.split('/')) })
  }
  return { candidates, unreadable: notOnTarget }
}

/**
 * Works out the file path of each game on the card and compares them. `gameIds` are Game.id values.
 * Games on another partition, or gone from the card, are reported as unreadable.
 */
export async function compareCopiesOnCard(
  drive: Drive,
  gameIds: string[],
  options: SameContentOptions = {}
): Promise<SameContentResult> {
  const { candidates, unreadable } = await candidatesOnCard(drive, gameIds)
  const result = await findSameContent(candidates, options)
  return { ...result, unreadable: [...result.unreadable, ...unreadable] }
}
