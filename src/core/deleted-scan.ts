/**
 * Looks for deleted files in a copy of a card (.img), and copies chosen ones out to a folder on the computer.
 *
 * Reading only. The copy is opened read-only and is never written. A card in the reader is not read here: the
 * window asks for a full copy first (see the tool). Copies go to a new file that does not exist yet, never over an
 * existing one, and never into the folder the copy came from.
 */
import { link, open, stat, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { readPartitionTable, SECTOR, type SectorReader } from './partition-table'
import { openReadOnly } from './exfat-source'
import type { ByteSource } from './exfat-check'
import { scanExfat } from './deleted-exfat'
import { scanFat32 } from './fat32-dir'
import { type DeletedFile, type PartitionScan, SCAN_LIMITS } from './deleted-types'

/** Scans one partition (a window onto it). Tries exFAT, then FAT32. */
export async function scanPartition(source: ByteSource, partition: number, signal?: AbortSignal): Promise<PartitionScan> {
  const exfat = await scanExfat(source, partition, signal)
  if (exfat.status !== 'not-fat') return exfat
  return scanFat32(source, partition, signal)
}

export interface ImagePartition {
  number: number
  /** Byte offset of the partition in the copy. */
  offset: number
  size: number
  typeName: string
  scan: PartitionScan
}

export interface ImageScan {
  status: 'scanned' | 'unreadable' | 'cancelled'
  /** One plain sentence. */
  message: string
  partitions: ImagePartition[]
  notes: string[]
}

/**
 * Scans every part of a copy that the partition table lists. A copy with no table at all is scanned as one part,
 * in case it is a single file system. Parts that run past the end of the copy are listed, not scanned.
 */
export async function scanImageFile(file: string, signal?: AbortSignal): Promise<ImageScan> {
  let size: number
  try {
    const info = await stat(file)
    if (!info.isFile()) return { status: 'unreadable', message: 'That is not a file.', partitions: [], notes: [] }
    size = info.size
  } catch {
    return { status: 'unreadable', message: 'The file could not be opened.', partitions: [], notes: [] }
  }
  const handle = await open(file, 'r').catch(() => null)
  if (!handle) return { status: 'unreadable', message: 'The file could not be opened.', partitions: [], notes: [] }
  let table
  try {
    const read: SectorReader = async (position, length) => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, position)
      return buffer.subarray(0, bytesRead)
    }
    table = await readPartitionTable(read, size)
  } catch {
    return { status: 'unreadable', message: 'The copy could not be read.', partitions: [], notes: [] }
  } finally {
    await handle.close()
  }
  const notes: string[] = []
  const targets: { number: number; offset: number; size: number; typeName: string }[] = []
  const outcome = table.outcome
  if (outcome.status === 'read-failed') {
    return { status: 'unreadable', message: 'The copy\u2019s partition table could not be read.', partitions: [], notes }
  }
  if (outcome.status === 'parsed' && outcome.partitions.length > 0) {
    for (const p of outcome.partitions) {
      const offset = p.startSector * SECTOR
      const psize = p.sectorCount * SECTOR
      if (psize === 0) continue
      if (offset + psize > size) {
        notes.push(`Part ${p.number} runs past the end of the copy, so it was not looked at.`)
        continue
      }
      targets.push({ number: p.number, offset, size: psize, typeName: p.typeName })
    }
    notes.unshift(`The copy has a ${outcome.kind === 'gpt' ? 'GPT' : 'MBR'} partition table with ${outcome.partitions.length} part${outcome.partitions.length === 1 ? '' : 's'}.`)
  } else {
    notes.push('The copy has no partition table that this check can read, so the whole copy was looked at as one part.')
    targets.push({ number: 1, offset: 0, size, typeName: 'whole copy' })
  }

  const partitions: ImagePartition[] = []
  for (const t of targets) {
    if (signal?.aborted) return { status: 'cancelled', message: 'Stopped. Nothing was changed.', partitions, notes }
    const { source, close } = await openReadOnly(file, t.offset, t.size)
    try {
      const scan = await scanPartition(source, t.number, signal)
      partitions.push({ number: t.number, offset: t.offset, size: t.size, typeName: t.typeName, scan })
    } catch {
      partitions.push({
        number: t.number,
        offset: t.offset,
        size: t.size,
        typeName: t.typeName,
        scan: { partition: t.number, format: null, status: 'damaged', message: 'This part could not be read, so nothing can be said about it.', found: [], notes: [], deletedFolders: 0, emptyDeleted: 0 }
      })
    } finally {
      await close()
    }
  }
  if (signal?.aborted) return { status: 'cancelled', message: 'Stopped. Nothing was changed.', partitions, notes }
  return { status: 'scanned', message: 'Looked at the copy. Nothing on it was changed.', partitions, notes }
}

/**
 * Why a folder can't take the copies, or null. Refused: the copy's own folder (and folders inside it), and any folder
 * on a mounted removable drive (`cardMounts`, from the drive list). A folder above the copy is allowed.
 */
export function destinationProblem(folder: string, copyFile: string, cardMounts: string[] = []): string | null {
  const inside = (root: string): boolean => {
    const rel = relative(resolve(root), resolve(folder))
    return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
  }
  if (inside(dirname(copyFile))) return 'That is the folder the copy is in. Choose another folder, so nothing new is put next to the copy.'
  if (cardMounts.some((mount) => inside(mount))) return 'That folder is on a card or another removable drive. Choose a folder on this computer\u2019s own disk.'
  return null
}

export type CopyResult =
  | { ok: true; bytes: number; name: string }
  /** `taken` is true when a file with that name was already there: nothing was written or replaced. */
  | { ok: false; reason: string; name: string; partial: boolean; taken: boolean }

/**
 * Copies one deleted file out of a partition into a new file at `destination`, which must not exist. The copy goes
 * to a ".part" name first and is renamed only when every byte is written, so an incomplete copy is never named as
 * the whole file. Clusters that can't be read stop the copy with a plain reason.
 */
export async function copyDeleted(source: ByteSource, file: DeletedFile, destination: string, signal?: AbortSignal): Promise<CopyResult> {
  const name = destination.split(/[\\/]/).pop() ?? ''
  const clusters = file.layout.clusters
  if (!file.savable || !clusters) {
    return { ok: false, reason: 'The card no longer lists where this file was, so it can\u2019t be copied.', name, partial: false, taken: false }
  }
  if (file.size > SCAN_LIMITS.maxFileBytes) {
    return { ok: false, reason: 'This file is too big to copy in this tool.', name, partial: false, taken: false }
  }
  const temp = `${destination}.part`
  let handle
  try {
    handle = await open(temp, 'wx')
  } catch {
    return { ok: false, reason: 'A file with this name is already there, so nothing was written.', name, partial: false, taken: true }
  }
  const { layout } = file
  let written = 0
  let failure: string | null = null
  try {
    for (let k = 0; k < clusters.length && written < file.size; k++) {
      if (signal?.aborted) {
        failure = 'Stopped before the copy was finished.'
        break
      }
      const c = clusters[k] as number
      const want = Math.min(layout.clusterBytes, file.size - written)
      const at = layout.dataOffset + (c - 2) * layout.clusterBytes
      if (at < 0 || at + want > source.size) {
        failure = 'Part of the file is outside the card\u2019s data, so the copy stopped.'
        break
      }
      const bytes = new Uint8Array(await source.read(at, want))
      for (let i = 0; i < bytes.length; i++) if (written + i >= layout.validLength) bytes[i] = 0
      await handle.write(bytes, 0, bytes.length, null)
      written += bytes.length
    }
    if (!failure && written !== file.size) failure = 'The card gave less data than its record says, so the copy stopped.'
  } catch {
    failure = 'A part of the card could not be read, so the copy stopped.'
  } finally {
    await handle.close()
  }
  if (failure) {
    return { ok: false, reason: `${failure} The part copied so far is kept as ${temp.split(/[\\/]/).pop()}, and it is not the whole file.`, name, partial: true, taken: false }
  }
  // link() fails when the name is already taken, so nothing is replaced even if a file appeared meanwhile.
  try {
    await link(temp, destination)
  } catch {
    return { ok: false, reason: 'A file with this name is already there, so nothing was replaced. The copy is kept as a .part file.', name, partial: true, taken: true }
  }
  await unlink(temp).catch(() => undefined)
  return { ok: true, bytes: written, name }
}
