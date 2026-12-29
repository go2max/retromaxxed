import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { openPromise, type Entry, type ZipFile } from 'yauzl'
import { isMacExtra } from './archives'
import { readInnerHeader, type ByteSource, type InnerResult } from './rom-header'

/*
 * Reads the header of the one game inside a zip (issue #168). Only the first bytes of that one entry are read, up
 * to ZIP_READ_LIMIT, under a time limit, and the stream is always closed. A zip with no game, two games, a password,
 * or a damaged listing gets its own plain result, never a guess. The console folder decides which header to expect.
 * Uses yauzl, which the archive code already uses. 7z files are not opened: no reader here can read them.
 */

/** Enough for the largest header read (SNES HiROM at about 66 KB, with a copier header). */
export const ZIP_READ_LIMIT = 80 * 1024
export const ZIP_TIME_LIMIT_MS = 5000
export const ZIP_MAX_ENTRIES = 5000

/**
 * The file endings a game has inside a zip, by console folder. The zip itself is the game on the card, so these
 * are the endings of the game file inside it. A folder not listed here has no header read.
 */
export const INNER_ENDINGS: Record<string, string[]> = {
  gb: ['.gb'],
  gbc: ['.gbc', '.gb'],
  gba: ['.gba'],
  snes: ['.sfc', '.smc'],
  sfc: ['.sfc', '.smc'],
  megadrive: ['.md', '.gen', '.smd', '.bin'],
  genesis: ['.md', '.gen', '.smd', '.bin'],
  nds: ['.nds'],
  n64: ['.z64', '.n64', '.v64'],
  mastersystem: ['.sms'],
  gamegear: ['.gg']
}

class TooMany extends Error {}

/** A game file: a file (not a folder), outside macOS extras, with one of the console's game endings. */
export function isGameEntry(name: string, extensions: string[]): boolean {
  if (name.endsWith('/') || isMacExtra(name)) return false
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  return extensions.includes(name.slice(dot).toLowerCase())
}

async function readHead(zip: ZipFile, entry: Entry): Promise<Buffer> {
  const stream = await zip.openReadStreamPromise(entry)
  const chunks: Buffer[] = []
  let got = 0
  const timer = setTimeout(() => stream.destroy(new Error('time limit')), ZIP_TIME_LIMIT_MS)
  try {
    for await (const chunk of stream) {
      const bytes = chunk as Buffer
      const room = ZIP_READ_LIMIT - got
      if (room <= 0) break
      const take = bytes.subarray(0, room)
      chunks.push(take)
      got += take.length
      if (got >= ZIP_READ_LIMIT) break
    }
  } finally {
    clearTimeout(timer)
    stream.destroy()
  }
  return Buffer.concat(chunks)
}

export async function inspectZip(path: string, folder: string, signal: AbortSignal): Promise<InnerResult> {
  const extensions = INNER_ENDINGS[folder.toLowerCase()] ?? []
  if (extensions.length === 0) return { state: 'skipped', why: 'folder' }
  let zip: ZipFile
  try {
    zip = await openPromise(path, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, autoClose: false })
  } catch {
    return { state: 'bad' }
  }
  try {
    const games: Entry[] = []
    let count = 0
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: Entry) => {
        count++
        if (count > ZIP_MAX_ENTRIES) return reject(new TooMany())
        if (isGameEntry(entry.fileName, extensions)) games.push(entry)
        if (signal.aborted) return reject(new TooMany())
        zip.readEntry()
      })
      zip.on('end', () => resolve())
      zip.on('error', () => reject(new Error('damaged')))
      zip.readEntry()
    })
    if (games.length === 0) return { state: 'skipped', why: 'no-game' }
    if (games.length > 1) return { state: 'skipped', why: 'two-games' }
    const entry = games[0]!
    if (entry.generalPurposeBitFlag & 0x1) return { state: 'skipped', why: 'password' }
    const head = await readHead(zip, entry)
    const src: ByteSource = {
      size: entry.uncompressedSize,
      async read(offset, length) {
        return head.subarray(offset, offset + length)
      }
    }
    return await readInnerHeader(folder, src)
  } catch (error) {
    if (error instanceof TooMany) return { state: 'skipped', why: 'too-many' }
    return { state: 'bad' }
  } finally {
    zip.close()
  }
}

export type ZipGameHash =
  | { state: 'ok'; name: string; size: number; crc: string; md5: string; sha1: string }
  | { state: 'skipped'; why: 'folder' | 'no-game' | 'two-games' | 'password' | 'bad' | 'stopped' }

/**
 * CRC-32, MD5 and SHA-1 of the one game file inside a zip, for matching a checksum list. Reads that file in full,
 * stops when `signal` is aborted. A zip with no game, two or more games, a password or a damaged listing is not hashed.
 */
export async function hashZipGame(path: string, folder: string, signal: AbortSignal): Promise<ZipGameHash> {
  const extensions = INNER_ENDINGS[folder.toLowerCase()] ?? []
  if (extensions.length === 0) return { state: 'skipped', why: 'folder' }
  let zip: ZipFile
  try {
    zip = await openPromise(path, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, autoClose: false })
  } catch {
    return { state: 'skipped', why: 'bad' }
  }
  try {
    const games: Entry[] = []
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: Entry) => {
        if (signal.aborted) return reject(new TooMany())
        if (isGameEntry(entry.fileName, extensions)) games.push(entry)
        zip.readEntry()
      })
      zip.on('end', () => resolve())
      zip.on('error', () => reject(new Error('damaged')))
      zip.readEntry()
    })
    if (games.length === 0) return { state: 'skipped', why: 'no-game' }
    if (games.length > 1) return { state: 'skipped', why: 'two-games' }
    const entry = games[0]!
    if (entry.generalPurposeBitFlag & 0x1) return { state: 'skipped', why: 'password' }
    const stream = await zip.openReadStreamPromise(entry)
    const md5 = createHash('md5')
    const sha1 = createHash('sha1')
    let crc = 0
    let size = 0
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => stream.destroy(new TooMany())
      signal.addEventListener('abort', onAbort, { once: true })
      stream.on('data', (chunk: Buffer | string) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        md5.update(bytes)
        sha1.update(bytes)
        crc = crc32(bytes, crc)
        size += bytes.length
      })
      stream.on('error', reject)
      stream.on('end', () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
    const name = entry.fileName.split('/').pop() ?? entry.fileName
    return {
      state: 'ok',
      name,
      size,
      crc: (crc >>> 0).toString(16).padStart(8, '0'),
      md5: md5.digest('hex'),
      sha1: sha1.digest('hex')
    }
  } catch (error) {
    if (error instanceof TooMany) return { state: 'skipped', why: 'stopped' }
    return { state: 'skipped', why: 'bad' }
  } finally {
    zip.close()
  }
}
