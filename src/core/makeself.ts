/**
 * Reads a Makeself self-extracting archive without running it. Finds the gzip-tar payload from the script's own
 * header, checks the checksums the header publishes (MD5 and the POSIX cksum), then reads the tar with a strict
 * reader: regular files and folders only. Links, devices, extended headers, names with "..", absolute names and
 * bad header checksums are refused. Only the entries the caller asks for are written, to a folder the caller made
 * on the computer (never the card), and every size is capped.
 *
 * Nothing here runs the script, unpacks anything onto the card, or goes online.
 */
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { createGunzip } from 'node:zlib'

/** The most gzip-tar bytes read out of the payload. The whole PortMaster install is about 700 MB. */
export const MAX_TAR_BYTES = 2 * 1024 ** 3
/** Most headers read. A real archive has a few entries. */
export const MAX_ENTRIES = 500
/** How far into the file the header is looked for. */
const HEADER_MAX_BYTES = 64 * 1024
const HEADER_MAX_LINES = 400

export type Refusal = { ok: false; reason: string }

export interface MakeselfHeader {
  /** Byte offset where the gzip payload starts. */
  payloadOffset: number
  /** The header's own line count (its `skip=` value). */
  skipLines: number
  /** MD5 the header publishes, or null when it publishes none (all zeros or missing). */
  md5: string | null
  /** POSIX cksum the header publishes, or null when none. */
  cksum: number | null
}

export type HeaderResult = { ok: true; header: MakeselfHeader } | Refusal

/** Byte offset after the first `count` lines of `head`, counting each line's newline. Null when short. */
function offsetAfterLines(head: Buffer, count: number): number | null {
  let pos = 0
  for (let i = 0; i < count; i++) {
    const nl = head.indexOf(0x0a, pos)
    if (nl < 0) return null
    pos = nl + 1
  }
  return pos
}

/**
 * Reads the header of a Makeself file from its first bytes. The payload is where the header's `skip=` count of lines
 * ends. Makeself's own script counts the lines one way, so the offset one line earlier is also tried; the real
 * payload is the one that starts with the gzip signature (1f 8b). Nothing else is assumed.
 */
export function readMakeselfHeader(head: Buffer): HeaderResult {
  const cut = head.subarray(0, Math.min(head.length, HEADER_MAX_BYTES))
  const lines = cut.toString('latin1').split('\n').slice(0, HEADER_MAX_LINES)
  let skipLines: number | null = null
  let md5: string | null = null
  let cksum: number | null = null
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    const skip = /^skip=(\d{1,6})\s*;?\s*$/.exec(line)
    if (skip && skipLines === null) skipLines = Number(skip[1])
    const sum = /^MD5="?([0-9a-fA-F]{32})"?\s*$/.exec(line)
    if (sum && !/^0+$/.test(sum[1]!)) md5 = sum[1]!.toLowerCase()
    const crc = /^CRCsum="?(\d{1,10})"?\s*$/.exec(line)
    if (crc && Number(crc[1]) !== 0) cksum = Number(crc[1])
  }
  if (skipLines === null || skipLines < 1) {
    return { ok: false, reason: "This file has no Makeself header, so it couldn't be read. It may not be the PortMaster installer." }
  }
  for (const count of [skipLines, skipLines - 1]) {
    if (count < 1) continue
    const offset = offsetAfterLines(cut, count)
    if (offset !== null && cut[offset] === 0x1f && cut[offset + 1] === 0x8b) {
      return { ok: true, header: { payloadOffset: offset, skipLines, md5, cksum } }
    }
  }
  return { ok: false, reason: "The archive inside this file couldn't be found. The file may be damaged or cut off." }
}

const CKSUM_TABLE: number[] = (() => {
  const table: number[] = []
  for (let i = 0; i < 256; i++) {
    let c = i << 24
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? ((c << 1) ^ 0x04c11db7) >>> 0 : (c << 1) >>> 0
    table.push(c >>> 0)
  }
  return table
})()

/** POSIX cksum, as the `cksum` command prints it, computed over a stream of chunks. */
export class PosixCksum {
  private crc = 0
  private length = 0
  update(chunk: Uint8Array): void {
    for (const b of chunk) this.crc = ((this.crc << 8) ^ CKSUM_TABLE[((this.crc >>> 24) ^ b) & 0xff]!) >>> 0
    this.length += chunk.length
  }
  digest(): number {
    let len = this.length
    while (len > 0) {
      this.crc = ((this.crc << 8) ^ CKSUM_TABLE[((this.crc >>> 24) ^ (len & 0xff)) & 0xff]!) >>> 0
      len = Math.floor(len / 256)
    }
    return (~this.crc) >>> 0
  }
}

export type ChecksumState = 'matched' | 'not-given' | 'mismatch'

export interface PayloadCheck {
  bytes: number
  md5: ChecksumState
  cksum: ChecksumState
}

/** Reads the whole payload once, computing MD5 and cksum, and compares with what the header publishes. */
export async function checkPayload(abs: string, header: MakeselfHeader, signal?: AbortSignal): Promise<PayloadCheck> {
  const md5 = createHash('md5')
  const sum = new PosixCksum()
  let bytes = 0
  for await (const chunk of createReadStream(abs, { start: header.payloadOffset, highWaterMark: 1024 * 1024 })) {
    if (signal?.aborted) throw new Error('cancelled')
    const buf = chunk as Buffer
    md5.update(buf)
    sum.update(buf)
    bytes += buf.length
  }
  const md5Hex = md5.digest('hex')
  const cksum = sum.digest()
  return {
    bytes,
    md5: header.md5 === null ? 'not-given' : header.md5 === md5Hex ? 'matched' : 'mismatch',
    cksum: header.cksum === null ? 'not-given' : header.cksum === cksum ? 'matched' : 'mismatch'
  }
}

/** Reads exact byte counts from an async source of chunks. */
class Bytes {
  private buf: Buffer = Buffer.alloc(0)
  private done = false
  private total = 0
  constructor(private readonly it: AsyncIterator<Buffer>) {}
  private async fill(): Promise<boolean> {
    if (this.done) return false
    const next = await this.it.next()
    if (next.done) {
      this.done = true
      return false
    }
    this.total += next.value.length
    if (this.total > MAX_TAR_BYTES) throw new TarRefusal('The archive is bigger than this app will unpack.')
    this.buf = this.buf.length === 0 ? next.value : Buffer.concat([this.buf, next.value])
    return true
  }
  async take(n: number): Promise<Buffer> {
    while (this.buf.length < n) {
      if (!(await this.fill())) throw new TarRefusal('The archive ends too early. It may be cut off.')
    }
    const out = this.buf.subarray(0, n)
    this.buf = this.buf.subarray(n)
    return out
  }
  /** Moves `n` bytes to `sink` in pieces, never holding more than one chunk. */
  async copy(n: number, sink: (chunk: Buffer) => Promise<void>): Promise<void> {
    let left = n
    while (left > 0) {
      if (this.buf.length === 0 && !(await this.fill())) throw new TarRefusal('The archive ends too early. It may be cut off.')
      const part = this.buf.subarray(0, Math.min(left, this.buf.length))
      this.buf = this.buf.subarray(part.length)
      left -= part.length
      await sink(part)
    }
  }
  async skip(n: number): Promise<void> {
    await this.copy(n, async () => {})
  }
}

class TarRefusal extends Error {}

export interface TarEntry {
  name: string
  kind: 'file' | 'dir'
  size: number
}

/** Plain-words name check. Returns the cleaned name, or null when it must be refused. */
export function cleanArchiveName(raw: string): string | null {
  let name = raw
  while (name.startsWith('./')) name = name.slice(2)
  if (name.length === 0 || name.length > 1000) return null
  if (name.startsWith('/') || name.includes('\\') || /[\u0000-\u001f]/.test(name) || /^[A-Za-z]:/.test(name)) return null
  const parts = name.replace(/\/$/, '').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  return name.replace(/\/$/, '')
}

function octal(field: Buffer): number | null {
  if (field[0]! & 0x80) return null
  const text = field.toString('latin1').replace(/\0.*$/s, '').trim()
  if (!/^[0-7]*$/.test(text)) return null
  return text === '' ? 0 : parseInt(text, 8)
}

function headerSum(block: Buffer): { stored: number | null; actual: number } {
  let actual = 0
  for (let i = 0; i < 512; i++) actual += i >= 148 && i < 156 ? 0x20 : block[i]!
  return { stored: octal(block.subarray(148, 156)), actual }
}

export type TarResult = { ok: true; entries: TarEntry[] } | Refusal

/**
 * Reads a gzip-tar payload. For each regular file whose cleaned name `wanted` accepts, the bytes are written into
 * `outDir` under a name the caller can read (`wanted(name)` returns the file name to use, or null). Other files are
 * skipped. Anything the reader does not understand refuses the whole archive.
 */
export async function readTarGz(
  abs: string,
  payloadOffset: number,
  wanted: (name: string) => string | null,
  outDir: string,
  signal?: AbortSignal
): Promise<TarResult & { written: Map<string, { path: string; bytes: number }> }> {
  const written = new Map<string, { path: string; bytes: number }>()
  const entries: TarEntry[] = []
  const source = createReadStream(abs, { start: payloadOffset }).pipe(createGunzip())
  const bytes = new Bytes(source[Symbol.asyncIterator]() as AsyncIterator<Buffer>)
  let longName: string | null = null
  try {
    for (;;) {
      if (signal?.aborted) throw new TarRefusal('cancelled')
      const block = await bytes.take(512)
      if (block.every((b) => b === 0)) break
      const sum = headerSum(block)
      if (sum.stored === null || sum.stored !== sum.actual) return { ok: false, reason: 'The archive has a damaged header. Nothing was unpacked.', written }
      if (entries.length >= MAX_ENTRIES) return { ok: false, reason: 'The archive has too many files for this app.', written }

      const size = octal(block.subarray(124, 136))
      if (size === null || size > MAX_TAR_BYTES) return { ok: false, reason: 'A file in the archive has a size this app will not read.', written }
      const flag = String.fromCharCode(block[156]!)
      const magic = block.subarray(257, 262).toString('latin1')
      const padded = Math.ceil(size / 512) * 512

      if (flag === 'L') {
        const text = await readAll(bytes, size)
        await bytes.skip(padded - size)
        longName = text.replace(/\0.*$/s, '')
        continue
      }
      if (flag === 'x' || flag === 'g') return { ok: false, reason: 'The archive uses an extended header this app does not read. Nothing was unpacked.', written }
      if (flag !== '0' && flag !== '\0' && flag !== '5') {
        return { ok: false, reason: 'The archive holds a link or a special file. PortMaster installers never do, so nothing was unpacked.', written }
      }
      let rawName = longName ?? block.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '')
      if (longName === null && magic === 'ustar') {
        const prefix = block.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '')
        if (prefix) rawName = `${prefix}/${rawName}`
      }
      longName = null
      const name = cleanArchiveName(rawName)
      if (name === null) return { ok: false, reason: 'The archive has a file name that could escape its folder. Nothing was unpacked.', written }

      if (flag === '5') {
        entries.push({ name, kind: 'dir', size: 0 })
        await bytes.skip(padded)
        continue
      }
      entries.push({ name, kind: 'file', size })
      const outName = wanted(name)
      if (outName === null) {
        await bytes.skip(padded)
        continue
      }
      if (written.has(outName)) return { ok: false, reason: 'The archive holds two copies of a file this app needs.', written }
      const path = `${outDir}/${outName}`
      const out = createWriteStream(path, { flags: 'wx' })
      try {
        await bytes.copy(size, (chunk) => writeChunk(out, chunk))
        await bytes.skip(padded - size)
      } finally {
        await new Promise<void>((resolve) => out.end(() => resolve()))
      }
      written.set(outName, { path, bytes: size })
    }
  } catch (error) {
    if (error instanceof TarRefusal) return { ok: false, reason: error.message, written }
    return { ok: false, reason: 'The archive could not be read all the way through. It may be damaged.', written }
  }
  return { ok: true, entries, written }
}

async function readAll(bytes: Bytes, size: number): Promise<string> {
  const parts: Buffer[] = []
  await bytes.copy(size, async (chunk) => {
    parts.push(Buffer.from(chunk))
  })
  return Buffer.concat(parts).toString('utf8')
}

function writeChunk(out: NodeJS.WritableStream, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (out.write(chunk)) resolve()
    else out.once('drain', resolve)
    out.once('error', reject)
  })
}

/** Reads a file's first bytes, for a small text such as a version file. */
export async function headBytes(abs: string, max: number): Promise<Buffer> {
  const handle = await open(abs, 'r')
  try {
    const buf = Buffer.alloc(max)
    const { bytesRead } = await handle.read(buf, 0, max, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

