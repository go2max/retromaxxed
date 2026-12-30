/**
 * The one way the app writes a file to a card (issue #356). It writes a temporary file beside the target,
 * flushes it to the device, reads the temporary file back from the start and compares the SHA-256 of what
 * came back with the SHA-256 of what was written. Only then is the temporary file renamed to its name.
 * A difference, a short read, a full card or a pulled card throws, so the caller reports "not done" and its
 * undo runs. Nothing that failed the comparison is ever given the final name.
 *
 * Limits (see docs/maintainers/work-log/356-read-back.md): the read-back goes through the computer's file
 * cache. Node has no way to skip that cache on every system, so a match proves the bytes the system returns,
 * which is what the app can check. Use "Check again" after the card was taken out and put back to compare
 * with a cold read.
 *
 * Paths are built with "/" (never path.join), so this works on Windows card paths too.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, lstat, open, readFile, rename, truncate, unlink, writeFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

/** Read size for the read-back and for hashing files. Keeps memory flat for big files. */
export const VERIFY_CHUNK = 1024 * 1024

export type NotProvenReason =
  | 'did-not-match' // the bytes read back differ from the bytes written
  | 'short' // the file has a different size from what was asked for
  | 'exists' // the name is taken and overwrite is off
  | 'no-space' // the card is full
  | 'card-removed' // the card was pulled out or failed
  | 'cancelled'
  | 'read-only' // the card or folder refuses changes
  | 'failed' // any other error

/** Thrown when a write could not be proven. The name was not given to the file. */
export class WriteNotProven extends Error {
  readonly reason: NotProvenReason
  readonly bytes: number
  /** The system's error code when there was one (ENOSPC, EIO, EROFS…). Kept so older mappings still work. */
  readonly code?: string

  constructor(reason: NotProvenReason, bytes: number, code?: string) {
    super(`The file was not written and checked: ${reason}`)
    this.name = 'WriteNotProven'
    this.reason = reason
    this.bytes = bytes
    this.code = code
  }
}

export interface VerifiedWrite {
  /** Bytes written and read back. */
  bytes: number
  /** SHA-256 (hex) of the bytes written, which equals the bytes read back. */
  sha256: string
  /** CRC-32 of the bytes written, which equals the bytes read back. */
  crc32: number
}

/** A file this process wrote and proved, waiting to be written to the computer's "what was written" log. */
export interface WrittenNote {
  /** Absolute path on the card. */
  path: string
  bytes: number
  sha256: string
}

/** Cap on notes kept between two flushes. A flush happens after each tool action; this only guards memory. */
const MAX_NOTES = 200_000
let notes: WrittenNote[] = []

/** Returns the notes made since the last call, and clears them. */
export function takeWrittenNotes(): WrittenNote[] {
  const out = notes
  notes = []
  return out
}

/** Takes only the notes the test accepts; the rest stay for the card that made them. Two cards can be written at once. */
export function takeWrittenNotesWhere(accept: (path: string) => boolean): WrittenNote[] {
  const taken: WrittenNote[] = []
  const kept: WrittenNote[] = []
  for (const entry of notes) (accept(entry.path) ? taken : kept).push(entry)
  notes = kept
  return taken
}

function note(entry: WrittenNote): void {
  if (notes.length < MAX_NOTES) notes.push(entry)
}

export interface VerifiedWriteOptions {
  /** Absolute path of the final name. Built with "/". */
  path: string
  /** Small content, written in one go. Give this or `source`. */
  data?: Uint8Array
  /** Streamed content, for big files. Give this or `data`. Never held in memory whole. */
  source?: AsyncIterable<Uint8Array>
  /** Required size. A different size is "short". */
  expectBytes?: number
  /** Required SHA-256 of the content (for example, the one read from the source archive). */
  expectSha256?: string
  /** Required CRC-32 of the content, as the source archive records it. Checked on the read-back too. */
  expectCrc32?: number
  /** Replace an existing file. Default false: an existing name is refused. */
  overwrite?: boolean
  /**
   * The old bytes of the file being replaced. If the new file does not prove, these are written back, so the card keeps
   * what it had. Without them a file that did not prove is removed, and the caller's own copy is what brings the old one back.
   */
  restore?: Buffer
  signal?: AbortSignal
  /** Called with the bytes written so far (streamed writes only). */
  onBytes?: (written: number) => void
  /** Tests only: runs after the temporary file is written, before the read-back. Used to damage it on purpose. */
  afterWrite?: (temp: string) => Promise<void>
}

/** The folder part of a path, without the trailing "/". Handles "\" too, for paths from Windows. */
export function folderOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (cut < 0) return '.'
  return cut === 0 ? '/' : path.slice(0, cut)
}

/** The file name part of a path. */
export function nameOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(cut + 1)
}

function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
}

function reasonOf(error: unknown): NotProvenReason {
  if (error instanceof WriteNotProven) return error.reason
  const code = codeOf(error) ?? ''
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'no-space'
  if (code === 'EIO' || code === 'ENXIO' || code === 'ENODEV' || code === 'ENOENT') return 'card-removed'
  if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM') return 'read-only'
  return 'failed'
}

/** Flushes a folder's entries. Some systems (Windows, some readers) can't open folders: that is not an error. */
export async function syncFolder(dir: string): Promise<void> {
  try {
    const handle = await open(dir, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  } catch {
    /* not supported on this system */
  }
}

/** Streams a file and returns its size and SHA-256. Null if it cannot be read. Memory use is one chunk. */
export async function hashFileStreamed(
  path: string,
  signal?: AbortSignal
): Promise<{ bytes: number; sha256: string; crc32: number } | null> {
  const hash = createHash('sha256')
  let bytes = 0
  let crc = 0
  try {
    for await (const chunk of createReadStream(path, { highWaterMark: VERIFY_CHUNK })) {
      if (signal?.aborted) return null
      hash.update(chunk)
      crc = crc32(chunk, crc)
      bytes += chunk.byteLength
    }
  } catch {
    return null
  }
  return { bytes, sha256: hash.digest('hex'), crc32: crc }
}

/**
 * Writes `path` and proves it. Returns the size and SHA-256 when the read-back matches. Throws
 * WriteNotProven otherwise, and the temporary file is removed first.
 */
export async function writeVerified(options: VerifiedWriteOptions): Promise<VerifiedWrite> {
  const { path, data, source, expectBytes, expectSha256, expectCrc32, overwrite = false, restore, signal, onBytes, afterWrite } = options
  if ((data === undefined) === (source === undefined)) throw new Error('writeVerified needs data or source, not both')
  const dir = folderOf(path)
  const name = nameOf(path)
  const temp = `${dir}/.${name}.${randomBytes(4).toString('hex')}.tmp`
  let written = 0
  let sha = ''
  let crc = 0
  let replaced = false
  try {
    const handle = await open(temp, 'wx')
    try {
      const hash = createHash('sha256')
      if (data !== undefined) {
        hash.update(data)
        crc = crc32(data, crc)
        // writeFile, not write: a device failure (full card, pulled card) surfaces from here, as in the rest of the app.
        await handle.writeFile(data)
        written = data.byteLength
      } else {
        for await (const chunk of source!) {
          if (signal?.aborted) throw new WriteNotProven('cancelled', written)
          hash.update(chunk)
          crc = crc32(chunk, crc)
          let at = 0
          while (at < chunk.byteLength) at += (await handle.write(chunk, at, chunk.byteLength - at)).bytesWritten
          written += chunk.byteLength
          onBytes?.(written)
        }
      }
      sha = hash.digest('hex')
      if (expectBytes !== undefined && written !== expectBytes) throw new WriteNotProven('short', written)
      if (expectSha256 !== undefined && sha !== expectSha256) throw new WriteNotProven('did-not-match', written)
      if (expectCrc32 !== undefined && crc !== expectCrc32) throw new WriteNotProven('did-not-match', written)
      await handle.sync()
    } finally {
      await handle.close()
    }

    if (afterWrite) await afterWrite(temp)
    if (!overwrite && (await lstatOrNull(path)) !== null) throw new WriteNotProven('exists', written)
    // The one rename: atomic, so the name holds the old file or the new one, never half of each.
    await rename(temp, path)
    replaced = true

    // The read-back is of the name the file now has: the one read that proves what the card holds.
    const back = await hashFileStreamed(path, signal)
    if (back === null) throw new WriteNotProven('failed', written)
    if (back.bytes !== written) throw new WriteNotProven('short', back.bytes)
    if (back.sha256 !== sha || back.crc32 !== crc) throw new WriteNotProven('did-not-match', written)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    // The name now holds a file that did not prove. Put the old bytes back when the caller gave them, else remove it.
    // When the rename itself failed, the name is left as it was.
    if (replaced) {
      if (restore !== undefined) await writeFile(path, restore).catch((error) => console.error('verified-write: the old file could not be put back', path, error))
      else await unlink(path).catch(() => undefined)
    }
    if (error instanceof WriteNotProven) throw error
    throw new WriteNotProven(reasonOf(error), written, codeOf(error))
  }
  await syncFolder(dir)
  note({ path, bytes: written, sha256: sha })
  return { bytes: written, sha256: sha, crc32: crc }
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}

/**
 * Appends `text` to a log file and proves the new end: the whole file is read back and must equal what it was
 * before plus `text`. If it does not, the file is cut back to its earlier length, so nothing half-written stays.
 * Logs are small (one line per step), so the file is read in full.
 */
export async function appendVerified(path: string, text: string): Promise<void> {
  const before = await readOrEmpty(path)
  const expectBytes = before.byteLength + Buffer.byteLength(text, 'utf8')
  const expect = createHash('sha256')
  expect.update(before)
  expect.update(text, 'utf8')
  const expectSha = expect.digest('hex')
  await appendFile(path, text, 'utf8')
  const after = await hashFileStreamed(path)
  if (after === null || after.bytes !== expectBytes || after.sha256 !== expectSha) {
    // Cut the log back to what it was before this append. The file is ours; only its tail is removed.
    await truncate(path, before.byteLength).catch(() => undefined)
    throw new WriteNotProven(after === null ? 'failed' : 'did-not-match', text.length)
  }
  note({ path, bytes: expectBytes, sha256: expectSha })
}

async function readOrEmpty(path: string): Promise<Buffer> {
  try {
    return await readFile(path)
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT') return Buffer.alloc(0)
    throw error
  }
}
