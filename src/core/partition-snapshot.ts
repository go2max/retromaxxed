/**
 * Saves a record of a card's partition table into the backups folder: a readable text part, then the raw
 * sectors. It never writes to a card and never replaces an older snapshot.
 *
 * File layout (one file, `.partition-snapshot`):
 *   "text length: 0000001234\n"  (a fixed 22-byte line: the byte length of the text part)
 *   the text part, UTF-8                 (the readable record; it also gives the raw byte counts)
 *   the raw bytes                        (the first and last sectors, exactly as read)
 */
import { randomBytes } from 'node:crypto'
import { copyFile, link, lstat, mkdir, open, readFile, rm, unlink } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { join } from 'node:path'
import { cleanLabel, SECTOR, type TableReadResult, type TablePartition } from './partition-table'

export const SNAPSHOT_EXTENSION = '.partition-snapshot'
const LENGTH_LINE = /^text length: (\d{10})\n$/
const LENGTH_LINE_BYTES = 'text length: 0000000000\n'.length
const MAX_TRIES = 100
const RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

export interface SnapshotInput {
  /** The card's name as the computer gives it. Untrusted text. */
  cardName: string
  /** The card's size in bytes, as the computer reports it. */
  cardBytes: number
  takenAt: Date
  result: TableReadResult
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** Local date and time, in a form that sorts by name. */
export function stampOf(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`
}

/** A file-name part that Windows, macOS and Linux all accept. */
export function safeNamePart(name: string): string {
  const cleaned = cleanLabel(name)
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 40)
    .trim()
  if (cleaned === '') return 'card'
  return RESERVED_NAMES.test(cleaned) ? `card ${cleaned}` : cleaned
}

function describePartition(p: TablePartition, cardBytes: number): string {
  const startByte = p.startSector * SECTOR
  const sizeBytes = p.sectorCount * SECTOR
  const name = p.label === '' ? '(no name)' : p.label
  return [
    `  ${p.number}. start sector ${p.startSector}, ${p.sectorCount} sectors`,
    `     start byte ${startByte}, size ${sizeBytes} bytes${startByte + sizeBytes > cardBytes ? ' (runs past the card end)' : ''}`,
    `     type: ${p.typeName} (${p.type})`,
    `     name: ${name}`,
    `     file system: not stored in the table. Couldn't tell from here.`
  ].join('\n')
}

/** The readable part. It states plainly what was and wasn't read. */
export function snapshotText(input: SnapshotInput): string {
  const { result, cardBytes } = input
  const lines: string[] = [
    'Partition table snapshot',
    `Taken: ${input.takenAt.toISOString()}`,
    `Card: ${cleanLabel(input.cardName) || '(no name)'}`,
    `Card size: ${cardBytes} bytes`,
    ''
  ]
  const o = result.outcome
  if (o.status === 'parsed') {
    lines.push(`Table: ${o.kind === 'gpt' ? 'GPT' : 'MBR'}`)
    lines.push(`Partitions: ${o.partitions.length}`)
    for (const p of o.partitions) lines.push(describePartition(p, cardBytes))
    for (const note of o.notes) lines.push(note)
  } else if (o.status === 'empty') {
    lines.push('Table: none found')
    for (const note of o.notes) lines.push(note)
  } else if (o.status === 'could-not-parse') {
    lines.push('Table: could not parse')
    lines.push(`Reason: ${o.reason}`)
    lines.push('The raw sectors are saved below, so they can be looked at by hand.')
  } else {
    lines.push('Table: could not be read')
    lines.push(`Reason: ${o.reason}`)
    lines.push('This record is incomplete. Nothing was concluded from the missing part.')
  }
  lines.push('')
  lines.push(`Raw first sectors saved: ${result.head ? result.head.length : 0} bytes`)
  lines.push(`Raw last sectors saved: ${result.tail ? result.tail.length : 0} bytes`)
  lines.push('')
  lines.push('This is a record of the layout only. It is not a backup of the files on the card.')
  return lines.join('\n') + '\n'
}

/** The raw part of a snapshot: the first sectors, then the last sectors. Missing parts count as zero bytes. */
export function rawOf(result: TableReadResult): Buffer {
  return Buffer.concat([result.head ?? Buffer.alloc(0), result.tail ?? Buffer.alloc(0)])
}

export function encodeSnapshot(text: string, raw: Buffer): Buffer {
  const body = Buffer.from(text, 'utf8')
  const length = `text length: ${String(body.length).padStart(10, '0')}\n`
  return Buffer.concat([Buffer.from(length, 'latin1'), body, raw])
}

/** Splits a snapshot file back into its text and raw bytes. Throws when the file is not a snapshot. */
export function decodeSnapshot(file: Buffer): { text: string; raw: Buffer } {
  const first = file.subarray(0, LENGTH_LINE_BYTES).toString('latin1')
  const match = LENGTH_LINE.exec(first)
  if (!match) throw new Error('not a partition snapshot')
  const textLength = Number(match[1])
  const textEnd = LENGTH_LINE_BYTES + textLength
  if (textEnd > file.length) throw new Error('partition snapshot is cut short')
  return {
    text: file.subarray(LENGTH_LINE_BYTES, textEnd).toString('utf8'),
    raw: file.subarray(textEnd)
  }
}

export type SaveResult = { ok: true; path: string } | { ok: false; reason: string }

/**
 * Saves the snapshot in `vault`. Steps: write a temporary file, flush it to disk, read it back and compare,
 * then publish it under a name that is not taken. Publishing uses a hard link (or a no-overwrite copy),
 * because a rename would replace an older snapshot with the same name.
 */
export async function saveSnapshot(vault: string, input: SnapshotInput): Promise<SaveResult> {
  const bytes = encodeSnapshot(snapshotText(input), rawOf(input.result))
  try {
    const existing = await lstat(vault).catch(() => null)
    if (existing && existing.isSymbolicLink()) return { ok: false, reason: 'the backups folder is a link' }
    await mkdir(vault, { recursive: true })
  } catch {
    return { ok: false, reason: 'the backups folder could not be made' }
  }

  const partial = join(vault, `.${randomBytes(6).toString('hex')}.partial`)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(partial, 'wx')
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close()
    handle = null
    const back = await readFile(partial)
    if (!back.equals(bytes)) throw new Error('read back does not match')
  } catch {
    if (handle) await handle.close().catch(() => undefined)
    await rm(partial, { force: true }).catch(() => undefined)
    return { ok: false, reason: 'the snapshot could not be written and checked' }
  }

  const base = `${stampOf(input.takenAt)} ${safeNamePart(input.cardName)} partition table`
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    const count = attempt === 1 ? '' : ` (${attempt})`
    const target = join(vault, `${base}${count}${SNAPSHOT_EXTENSION}`)
    try {
      await link(partial, target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') continue
      try {
        await copyFile(partial, target, fsConstants.COPYFILE_EXCL)
      } catch (copyError) {
        if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue
        await rm(target, { force: true }).catch(() => undefined)
        await rm(partial, { force: true }).catch(() => undefined)
        return { ok: false, reason: 'the snapshot could not be saved' }
      }
    }
    await unlink(partial).catch(() => undefined)
    return { ok: true, path: target }
  }
  await rm(partial, { force: true }).catch(() => undefined)
  return { ok: false, reason: 'too many snapshots with this name' }
}
