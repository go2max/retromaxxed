/**
 * Byte sources for exfat-check.ts: an image file, a raw device the main process has opened, or a window onto part
 * of one. Only reads. A short read throws, so a damaged device is "couldn't check", never a partly filled answer.
 */
import { open, type FileHandle } from 'node:fs/promises'
import type { ByteSource } from './exfat-check'

/** Opens a file or device for reading only, as a source of `size` bytes starting at `offset`. */
export async function openReadOnly(file: string, offset: number, size: number): Promise<{ source: ByteSource; close: () => Promise<void> }> {
  const handle: FileHandle = await open(file, 'r')
  const source: ByteSource = {
    size,
    async read(at, length) {
      if (at < 0 || length < 0 || at + length > size) throw new Error('read outside the partition')
      const buffer = new Uint8Array(length)
      let got = 0
      while (got < length) {
        const { bytesRead } = await handle.read(buffer, got, length - got, offset + at + got)
        if (bytesRead === 0) throw new Error('short read')
        got += bytesRead
      }
      return buffer
    }
  }
  return {
    source,
    close: () => handle.close().catch(() => undefined)
  }
}

/** A window onto part of another source, for a partition inside a whole-card image. */
export function windowSource(inner: ByteSource, offset: number, size: number): ByteSource {
  return {
    size,
    read(at, length) {
      if (at < 0 || length < 0 || at + length > size) throw new Error('read outside the window')
      return inner.read(offset + at, length)
    }
  }
}
