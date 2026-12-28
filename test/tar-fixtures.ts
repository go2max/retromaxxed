import { gzipSync } from 'node:zlib'

/**
 * Writes small tar archives for tests. Only the parts the reader must handle: ustar headers, GNU long names ('L'),
 * pax path records ('x'), and a few damaged variants made on purpose.
 */

export interface TarEntry {
  name: string
  /** File contents. Empty when left out. */
  data?: Buffer
  /** Type flag. Defaults to a regular file. */
  type?: string
  /** Size written in the header, when it should differ from the data (used to make broken archives). */
  sizeField?: number
  /** Full name in a pax 'x' record, with a short name in the header. */
  paxPath?: string
}

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, '0') + '\0'
}

function header(name: string, size: number, type: string, prefix = ''): Buffer {
  const h = Buffer.alloc(512, 0)
  h.write(name, 0, 100, 'latin1')
  h.write(octal(0o644, 8), 100, 8, 'latin1')
  h.write(octal(0, 8), 108, 8, 'latin1')
  h.write(octal(0, 8), 116, 8, 'latin1')
  h.write(octal(size, 12), 124, 12, 'latin1')
  h.write(octal(1_700_000_000, 12), 136, 12, 'latin1')
  h.write('        ', 148, 8, 'latin1')
  h.write(type, 156, 1, 'latin1')
  h.write('ustar\0', 257, 6, 'latin1')
  h.write('00', 263, 2, 'latin1')
  h.write(prefix, 345, 155, 'latin1')
  let sum = 0
  for (const b of h) sum += b
  h.write(octal(sum, 7) + ' ', 148, 8, 'latin1')
  return h
}

function pad(data: Buffer): Buffer {
  const rest = (512 - (data.length % 512)) % 512
  return Buffer.concat([data, Buffer.alloc(rest, 0)])
}

/** A ustar header, with a prefix when the name is longer than 100 bytes and splits at a "/". */
function entryBlocks(entry: TarEntry): Buffer[] {
  const type = entry.type ?? '0'
  const data = entry.data ?? Buffer.alloc(0)
  const size = entry.sizeField ?? data.length
  const blocks: Buffer[] = []
  const bytes = Buffer.from(entry.name, 'utf8')
  if (entry.paxPath !== undefined) {
    const body = Buffer.from(paxRecord('path', entry.paxPath), 'utf8')
    blocks.push(header('PaxHeader', body.length, 'x'), pad(body))
    blocks.push(header('short.cfg', size, type))
  } else if (bytes.length > 100) {
    // GNU long name: an 'L' entry holds the full name, and the real entry gets a short one.
    const long = Buffer.concat([bytes, Buffer.from([0])])
    blocks.push(header('././@LongLink', long.length, 'L'), pad(long))
    blocks.push(header(bytes.subarray(0, 99).toString('utf8'), size, type))
  } else {
    blocks.push(header(entry.name, size, type))
  }
  if (data.length > 0) blocks.push(pad(data))
  return blocks
}

/** Un-gzipped tar bytes. */
export function tarBytes(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = []
  for (const entry of entries) blocks.push(...entryBlocks(entry))
  blocks.push(Buffer.alloc(1024, 0))
  return Buffer.concat(blocks)
}

/** One pax record: the length counts its own digits, a space, the key, "=", the value and a newline. */
function paxRecord(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`
  let length = rest.length + 1
  while (String(length).length + rest.length !== length) length++
  return `${length}${rest}`
}

/** A tar.gz archive from entries. */
export function makeTarGz(entries: TarEntry[]): Buffer {
  return gzipSync(tarBytes(entries))
}

/** Empty files, one header each. Used for the entry limit. */
export function manyEntries(count: number): TarEntry[] {
  const out: TarEntry[] = []
  for (let i = 0; i < count; i++) out.push({ name: `f${i}.cfg` })
  return out
}
