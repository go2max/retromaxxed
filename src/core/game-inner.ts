import { open, lstat } from 'node:fs/promises'
import { HEADER_FOLDERS, readInnerHeader, type ByteSource, type InnerResult } from './rom-header'

/*
 * Reads the header inside each game file, for the "Also look inside the game files" switch (issue #168). Only the
 * few bytes a header needs are read, never the whole file. Files are opened one at a time, in steps of 200, with a
 * turn of the event loop between steps, and the signal is checked between files. Links and non-files are refused.
 */

export const INNER_CHUNK = 200

export interface InnerGame {
  id: string
  consoleFolder: string
  /** Size and time from the card listing, so a changed file is read again. */
  bytes: number
  modified: number
  /** Where the file is, as a path the caller built with "/" between parts. */
  path: string
}

export interface InnerCounts {
  read: number
  noTitle: number
  unreadable: number
  /** Games in folders whose headers aren't read (not counted as unreadable). */
  notLooked: number
}

export interface InnerRun {
  results: Map<string, InnerResult>
  counts: InnerCounts
}

/** The cache key of one file's header: path, size and time. */
export function innerKey(game: InnerGame): string {
  return `${game.path}|${game.bytes}|${game.modified}`
}

export interface OpenedSource {
  src: ByteSource
  close(): Promise<void>
}

/** Opens a regular file for reading a few bytes. Links, folders and anything else give null. */
export async function openGameFile(path: string): Promise<OpenedSource | null> {
  const info = await lstat(path).catch(() => null)
  if (!info || !info.isFile()) return null
  const handle = await open(path, 'r').catch(() => null)
  if (!handle) return null
  return {
    src: {
      size: info.size,
      async read(offset, length) {
        const want = Math.max(0, Math.min(length, 4096))
        const buffer = Buffer.alloc(want)
        const { bytesRead } = await handle.read(buffer, 0, want, offset)
        return buffer.subarray(0, bytesRead)
      }
    },
    close: () => handle.close().then(() => undefined, () => undefined)
  }
}

/**
 * Reads the headers of the given games. `cache` holds results from earlier runs by key; a hit is used without a read.
 * Returns null when the signal stops it, so nothing half-read is used.
 */
export async function readInnerHeaders(
  games: InnerGame[],
  options: {
    signal: AbortSignal
    open?: (path: string) => Promise<OpenedSource | null>
    cache?: Map<string, InnerResult>
    progress?: (done: number, total: number) => void
  }
): Promise<InnerRun | null> {
  const results = new Map<string, InnerResult>()
  const counts: InnerCounts = { read: 0, noTitle: 0, unreadable: 0, notLooked: 0 }
  const openFile = options.open ?? openGameFile
  for (let i = 0; i < games.length; i++) {
    if (i % INNER_CHUNK === 0) {
      if (options.signal.aborted) return null
      options.progress?.(i, games.length)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    const game = games[i]!
    if (!HEADER_FOLDERS.has(game.consoleFolder.toLowerCase())) {
      counts.notLooked++
      continue
    }
    // Archives are not opened: no reader here can read bytes out of a zip or 7z file yet.
    if (/\.(zip|7z)$/i.test(game.path)) {
      counts.notLooked++
      continue
    }
    const key = innerKey(game)
    let result = options.cache?.get(key)
    if (!result) {
      const opened = await openFile(game.path)
      if (options.signal.aborted) return null
      if (!opened) result = { state: 'bad' }
      else {
        try {
          result = await readInnerHeader(game.consoleFolder, opened.src)
        } catch {
          result = { state: 'bad' }
        } finally {
          await opened.close()
        }
      }
      options.cache?.set(key, result)
    }
    results.set(game.id, result)
    if (result.state === 'read') counts.read++
    else if (result.state === 'no-title') counts.noTitle++
    else if (result.state === 'bad') counts.unreadable++
    else counts.notLooked++
  }
  if (options.signal.aborted) return null
  options.progress?.(games.length, games.length)
  return { results, counts }
}
