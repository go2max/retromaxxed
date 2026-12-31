/**
 * The "Map of the card" (#130): the card's parts drawn in order, to scale, with gaps.
 *
 * Two sources, and the map always says which one it used:
 *   - a card copy (.img): its partition table is read through partition-table.ts. Starts, sizes and gaps are known.
 *   - a card in the reader: only what the computer lists (order, size, label, format), with no start offsets.
 *     No administrator rights are asked for, and no raw disk is read. Gaps between parts can't be seen, so the
 *     space no part covers is shown as one unplaced block.
 *
 * Read only. Nothing here writes a card or a copy. A damaged or unknown table is "couldn't read it", never "empty".
 * Names from a card are untrusted text: cleanLabel() strips control characters and caps the length.
 */
import { open, stat, type FileHandle } from 'node:fs/promises'
import { cleanLabel, readPartitionTable, SECTOR, type TableOutcome, type TablePartition } from './partition-table'
import type { Drive, Partition } from './types'

export type PartRole = 'start-up' | 'system' | 'games' | 'unknown'

export interface MapPart {
  kind: 'part'
  /** "Part 1", "Part 2": in the table's order, or in the order the computer lists them. */
  name: string
  /** The name on the card, cleaned. Empty when the card has none. */
  label: string
  /** The format in plain words, or "not known". */
  format: string
  sizeBytes: number
  /** Byte offset from the start of the card. Null when the computer doesn't say where a part starts. */
  startByte: number | null
  role: PartRole
  roleText: string
}

export interface MapGap {
  kind: 'gap'
  name: string
  sizeBytes: number
  /** Null when the position isn't known (the computer lists parts without where they start). */
  startByte: number | null
  note: string
}

export type MapItem = MapPart | MapGap

export type PartitionMap =
  | {
      status: 'map'
      source: 'card-copy' | 'system-list'
      cardBytes: number
      /** True only when every start is known, so gaps are drawn where they really are. */
      offsetsKnown: boolean
      items: MapItem[]
      notes: string[]
    }
  | {
      status: 'couldnt-read'
      source: 'card-copy' | 'system-list'
      cardBytes: number
      /** One plain sentence on why the map could not be drawn. */
      reason: string
    }

export const DARKOS_NOTE =
  'dArkOS uses this space by itself at its first start, and makes the games part bigger. You don\u2019t need to do anything.'
const BEFORE_NOTE =
  'The start-up code of many handhelds sits here, before the first part. It is not free space. Never use it.'
const BETWEEN_NOTE = 'No part covers this space. Couldn\u2019t tell what it holds.'
const UNPLACED_NOTE =
  'The computer lists the parts but not where each one starts, so this space is not placed. It may be the start-up code area, unused space at the end, or both. Where it sits can\u2019t be seen from here. If it is the unused space at the end, dArkOS uses it by itself at its first start.'

const LINUX_FORMATS = /linux|^ext[234]$|^btrfs$|^xfs$/i

/** Plain words for a part's role. Only the label EASYROMS or BOOT decides a role; a format alone is not enough to guess. */
export function roleOf(label: string, format: string): { role: PartRole; roleText: string } {
  const name = label.trim().toUpperCase()
  if (name === 'BOOT') {
    return { role: 'start-up', roleText: 'Start-up part. The handheld reads its start-up files from here.' }
  }
  if (name === 'EASYROMS') {
    return { role: 'games', roleText: 'Games. Your games and their pictures are kept here.' }
  }
  if (LINUX_FORMATS.test(format)) {
    return { role: 'system', roleText: 'System. The handheld\u2019s Linux system. Leave it alone.' }
  }
  return { role: 'unknown', roleText: 'Unknown. Couldn\u2019t tell what this part is for.' }
}

/** The one thing to do after "couldn't read it". Every such reason ends with it. */
export const COULDNT_READ_ACTION = 'Copy off what can still be read, back up, then set the card up again.'

const couldntRead = (
  source: 'card-copy' | 'system-list',
  cardBytes: number,
  reason: string
): PartitionMap => ({ status: 'couldnt-read', source, cardBytes, reason: `${reason}. ${COULDNT_READ_ACTION}` })

/** Builds the map from a card's partition table read from a copy. Overlapping or impossible parts are "couldn't read it". */
export function mapOfTable(outcome: TableOutcome, cardBytes: number): PartitionMap {
  const source = 'card-copy' as const
  if (outcome.status === 'read-failed') return couldntRead(source, cardBytes, outcome.reason)
  if (outcome.status === 'could-not-parse') return couldntRead(source, cardBytes, `the partition table is damaged (${outcome.reason})`)
  if (outcome.status === 'empty') {
    return couldntRead(source, cardBytes, 'the first sectors are all zeros, so no partition table could be read')
  }
  if (outcome.partitions.length === 0) return couldntRead(source, cardBytes, 'the table lists no parts')

  const sorted = [...outcome.partitions].sort((a, b) => a.startSector - b.startSector)
  let previousEnd = 0
  for (const p of sorted) {
    if (p.startSector < previousEnd) return couldntRead(source, cardBytes, 'two parts overlap in the table')
    previousEnd = p.startSector + p.sectorCount
  }
  const diskBytes = outcome.diskSectors * SECTOR
  if (previousEnd > outcome.diskSectors) return couldntRead(source, cardBytes, 'a part runs past the end of the card')

  const items: MapItem[] = []
  let cursor = 0
  sorted.forEach((p, index) => {
    const startByte = p.startSector * SECTOR
    if (startByte > cursor) items.push(gapAt(cursor, startByte - cursor, index === 0 ? BEFORE_NOTE : BETWEEN_NOTE, index === 0 ? 'Before the first part' : 'Space between parts'))
    items.push(partOf(p, index + 1, startByte, p.sectorCount * SECTOR))
    cursor = startByte + p.sectorCount * SECTOR
  })
  if (diskBytes > cursor) items.push(gapAt(cursor, diskBytes - cursor, DARKOS_NOTE, 'Unused space at the end'))
  return { status: 'map', source, cardBytes, offsetsKnown: true, items, notes: [...outcome.notes] }
}

function partOf(p: TablePartition, position: number, startByte: number, sizeBytes: number): MapPart {
  const label = cleanLabel(p.label)
  const format = p.typeName === 'unknown type' ? 'not known' : p.typeName
  return { kind: 'part', name: `Part ${position}`, label, format, sizeBytes, startByte, ...roleOf(label, format) }
}

function gapAt(startByte: number, sizeBytes: number, note: string, name: string): MapGap {
  return { kind: 'gap', name, sizeBytes, startByte, note }
}

/** Builds the map from what the computer lists for a card in the reader. No raw disk is read. */
export function mapOfSystemList(drive: Drive): PartitionMap {
  const source = 'system-list' as const
  const cardBytes = drive.size ?? 0
  if (!drive.size || drive.size <= 0) return couldntRead(source, cardBytes, 'the computer did not say how big the card is')
  const listed: Partition[] = drive.partitions
  // On Linux an unpartitioned disk is listed as itself. That is not a part.
  const onlyItself = listed.length === 1 && listed[0]!.device != null && listed[0]!.device === drive.id
  if (listed.length === 0 || onlyItself) return couldntRead(source, cardBytes, 'the computer lists no parts for this card')
  if (listed.some((p) => p.size === null || p.size <= 0)) {
    return couldntRead(source, cardBytes, 'the computer did not say how big one of the parts is')
  }
  const sizes = listed.map((p) => p.size!)
  const total = sizes.reduce((sum, s) => sum + s, 0)
  if (total > drive.size) return couldntRead(source, cardBytes, 'the part sizes add up to more than the card')

  const items: MapItem[] = listed.map((p, index) => {
    const label = cleanLabel(p.realLabel ?? p.label ?? '')
    const format = p.filesystem?.trim() ? p.filesystem.trim() : 'not known'
    return { kind: 'part' as const, name: `Part ${index + 1}`, label, format, sizeBytes: p.size!, startByte: null, ...roleOf(label, format) }
  })
  if (total < drive.size) {
    items.push({ kind: 'gap', name: 'Not in any listed part', sizeBytes: drive.size - total, startByte: null, note: UNPLACED_NOTE })
  }
  return {
    status: 'map',
    source,
    cardBytes,
    offsetsKnown: false,
    items,
    notes: ['The computer lists these parts in its own order, without where each one starts. Gaps between them can\u2019t be seen.']
  }
}

/**
 * Reads a card copy (.img) and maps its partition table. Opens the file for reading only, and reads just the
 * first and last sectors plus the GPT list. The file is never written.
 */
export async function mapOfImage(path: string): Promise<PartitionMap> {
  const source = 'card-copy' as const
  let size: number
  try {
    const info = await stat(path)
    if (!info.isFile()) return couldntRead(source, 0, 'that is not a file')
    size = info.size
  } catch {
    return couldntRead(source, 0, 'the file could not be opened')
  }
  let handle: FileHandle
  try {
    handle = await open(path, 'r')
  } catch {
    return couldntRead(source, size, 'the file could not be opened')
  }
  try {
    const { outcome } = await readPartitionTable(async (position, length) => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, position)
      return buffer.subarray(0, bytesRead)
    }, size)
    return mapOfTable(outcome, size)
  } catch {
    return couldntRead(source, size, 'the file could not be read')
  } finally {
    await handle.close()
  }
}
