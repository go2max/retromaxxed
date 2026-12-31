/**
 * Read-only FAT32 reader for the deleted-file scan: the boot sector, the file allocation table, and the folders of
 * the card's live tree (to know which space is in use), plus the deleted entries in every live folder.
 *
 * Only what the scan needs: no writing, no repair, no link is followed. Every count is bounded (see SCAN_LIMITS), a
 * loop in a chain ends that chain, and a folder that can't be read is reported, never read as empty.
 *
 * FAT32 facts used (Microsoft's FAT specification): a deleted short entry starts with byte 0xE5. Its long-name
 * entries stay in place with their order byte lost, so their pieces are joined in reverse address order. Deleting
 * usually clears the file's FAT entries, so most deleted files come back as "unknown", not "likely complete".
 */
import type { ByteSource } from './exfat-check'
import { dosTimeToMs } from './exfat-read'
import { type DeletedFile, type PartitionScan, type Rating, SCAN_LIMITS, rate, rateRun } from './deleted-types'

export interface Fat32Geometry {
  bytesPerSector: number
  clusterBytes: number
  fatOffset: number
  dataOffset: number
  clusterCount: number
  rootCluster: number
}

const FAT_END = 0x0ffffff8
const FAT_BAD = 0x0ffffff7
const FAT_MASK = 0x0fffffff

/** Reads the boot sector. Returns the geometry, or null when the sector is not a FAT32 boot sector. */
export function readFat32Geometry(sector: Uint8Array, sizeBytes: number): Fat32Geometry | null {
  if (sector.length < 512 || sector[510] !== 0x55 || sector[511] !== 0xaa) return null
  const u16 = (o: number) => (sector[o] ?? 0) | ((sector[o + 1] ?? 0) << 8)
  const u32 = (o: number) => ((u16(o) | (u16(o + 2) << 16)) >>> 0)
  const bytesPerSector = u16(11)
  const spc = sector[13] ?? 0
  const reserved = u16(14)
  const numFats = sector[16] ?? 0
  const fatSize = u32(36)
  const rootCluster = u32(44)
  if (![512, 1024, 2048, 4096].includes(bytesPerSector)) return null
  if (spc === 0 || (spc & (spc - 1)) !== 0 || spc > 128) return null
  if (reserved < 1 || numFats < 1 || numFats > 2 || fatSize === 0) return null
  if (rootCluster < 2) return null
  let total = u32(32)
  if (total === 0) total = u16(19)
  total = Math.min(total, Math.floor(sizeBytes / bytesPerSector))
  const dataSector = reserved + numFats * fatSize
  if (total <= dataSector) return null
  const clusterCount = Math.floor((total - dataSector) / spc)
  // The FAT type is set by the cluster count, not by the label (FAT specification, section 3.5).
  if (clusterCount < 65525) return null
  const clusterBytes = spc * bytesPerSector
  const fatBytes = fatSize * bytesPerSector
  if (fatBytes > 256 * 1024 * 1024) return null
  return {
    bytesPerSector,
    clusterBytes,
    fatOffset: reserved * bytesPerSector,
    dataOffset: dataSector * bytesPerSector,
    clusterCount,
    rootCluster
  }
}

/** The allocation table, read once. Index = cluster number. Values are masked to 28 bits. */
export async function readFat(source: ByteSource, geo: Fat32Geometry): Promise<Uint32Array> {
  const count = geo.clusterCount + 2
  const raw = await source.read(geo.fatOffset, count * 4)
  const table = new Uint32Array(count)
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  for (let i = 0; i < count; i++) table[i] = dv.getUint32(i * 4, true) & FAT_MASK
  return table
}

const inRange = (geo: Fat32Geometry, c: number): boolean => c >= 2 && c < geo.clusterCount + 2

/**
 * The first `count` clusters of a chain. `listed` is false when the chain is missing (a free entry), ends early,
 * leaves the data area, or repeats a cluster (a loop). The count is what the file needs, so a long chain is cut short.
 */
export function chainOf(table: Uint32Array, geo: Fat32Geometry, first: number, count: number): { listed: boolean; clusters: number[] } {
  const out: number[] = []
  const seen = new Set<number>()
  let c = first
  while (out.length < count) {
    if (!inRange(geo, c) || seen.has(c)) return { listed: false, clusters: out }
    seen.add(c)
    out.push(c)
    const next = table[c] ?? 0
    if (out.length === count) break
    if (next === 0 || next === FAT_BAD || next >= FAT_END) return { listed: false, clusters: out }
    c = next
  }
  return { listed: true, clusters: out }
}

/** Reads a whole cluster chain of a directory, bounded by the cluster count. Null when it is damaged. */
async function readDirBytes(source: ByteSource, geo: Fat32Geometry, table: Uint32Array, first: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = []
  let total = 0
  let c = first
  const seen = new Set<number>()
  for (;;) {
    if (!inRange(geo, c) || seen.has(c)) return null
    seen.add(c)
    total += geo.clusterBytes
    if (total > SCAN_LIMITS.folderBytes) return null
    parts.push(await source.read(geo.dataOffset + (c - 2) * geo.clusterBytes, geo.clusterBytes))
    const next = table[c] ?? 0
    if (next >= FAT_END) break
    if (next === 0 || next === FAT_BAD) return null
    c = next
  }
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/** The text of a long-name piece's 13 UCS-2 characters. Stops at 0x0000, skips 0xFFFF. */
function lfnPiece(e: Uint8Array): string {
  const offsets = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]
  let out = ''
  for (const o of offsets) {
    const code = (e[o] ?? 0) | ((e[o + 1] ?? 0) << 8)
    if (code === 0) break
    if (code === 0xffff) continue
    out += String.fromCharCode(code)
  }
  return out
}

/** A short 8.3 name as printable text. Non-ASCII bytes are shown as "_" (their code page is not known). */
function shortName(e: Uint8Array, startsWithLostByte: boolean): string {
  const text = (from: number, to: number): string => {
    let s = ''
    for (let i = from; i < to; i++) {
      const b = e[i] ?? 0x20
      s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '_'
    }
    return s.replace(/ +$/, '')
  }
  const base = text(1, 8)
  const ext = text(8, 11)
  return (startsWithLostByte ? '?' : '') + base + (ext ? `.${ext}` : '')
}

interface RawDeleted {
  folder: string
  name: string
  nameWhole: boolean
  first: number
  size: number
  modifiedRaw: number
}

interface LiveFile {
  first: number
  size: number
}

interface DirJob {
  path: string
  first: number
  depth: number
}

/**
 * Scans one FAT32 partition: every live folder is walked (for the list of space in use), and each live folder's
 * deleted short entries are listed. The rating of each deleted file comes from that list and the FAT.
 */
export async function scanFat32(source: ByteSource, partition: number, signal?: AbortSignal): Promise<PartitionScan> {
  const base = (status: PartitionScan['status'], message: string, extra: Partial<PartitionScan> = {}): PartitionScan => ({
    partition,
    format: 'fat32',
    status,
    message,
    found: [],
    notes: [],
    deletedFolders: 0,
    emptyDeleted: 0,
    ...extra
  })
  const geo = readFat32Geometry(await source.read(0, Math.min(512, source.size)), source.size)
  // Not FAT at all: no file system is named, so the window does not say FAT32 for it.
  if (!geo) return base('not-fat', 'This part is not FAT32 or exFAT, so this check can\u2019t read it.', { format: null })
  const table = await readFat(source, geo)

  const deletedRaw: RawDeleted[] = []
  const liveFiles: LiveFile[] = []
  const liveDirs: number[] = []
  const notes: string[] = []
  let deletedFolders = 0
  let emptyDeleted = 0
  let entriesSeen = 0
  let folders = 0
  let unreadable = 0
  let limitHit = false
  const visited = new Set<number>()
  const queue: DirJob[] = [{ path: '', first: geo.rootCluster, depth: 0 }]

  while (queue.length > 0) {
    if (signal?.aborted) return base('cancelled', 'Stopped. Nothing was changed.', { found: [], notes })
    const job = queue.shift() as DirJob
    if (visited.has(job.first)) continue
    visited.add(job.first)
    if (++folders > SCAN_LIMITS.folders) {
      limitHit = true
      break
    }
    if (job.depth > SCAN_LIMITS.depth) {
      notes.push(`A folder deeper than ${SCAN_LIMITS.depth} levels was not read.`)
      continue
    }
    const bytes = await readDirBytes(source, geo, table, job.first)
    if (!bytes) {
      unreadable++
      notes.push(`A folder${job.path ? ` (${job.path})` : ''} could not be read in full, so what is in it is not listed.`)
      continue
    }
    liveDirs.push(...chainOf(table, geo, job.first, Math.ceil(bytes.length / geo.clusterBytes)).clusters)
    let lfn: Uint8Array[] = []
    for (let o = 0; o + 32 <= bytes.length; o += 32) {
      if (++entriesSeen > SCAN_LIMITS.entries) {
        limitHit = true
        break
      }
      const e = bytes.subarray(o, o + 32)
      const b0 = e[0] ?? 0
      if (b0 === 0x00) break
      const attr = e[11] ?? 0
      if ((attr & 0x3f) === 0x0f) {
        lfn.push(e)
        continue
      }
      const pieces = lfn
      lfn = []
      if ((attr & 0x08) !== 0 && (attr & 0x10) === 0) continue // volume label
      const deleted = b0 === 0xe5
      const first = (((e[20] ?? 0) | ((e[21] ?? 0) << 8)) << 16 | ((e[26] ?? 0) | ((e[27] ?? 0) << 8))) >>> 0
      if ((attr & 0x10) !== 0) {
        if (b0 === 0x2e) continue // "." and ".."
        if (deleted) {
          deletedFolders++
          continue
        }
        if (first < 2) continue
        queue.push({ path: job.path ? `${job.path}/${longOrShort(pieces, e)}` : longOrShort(pieces, e), first, depth: job.depth + 1 })
        continue
      }
      const size = ((e[28] ?? 0) | ((e[29] ?? 0) << 8) | ((e[30] ?? 0) << 16) | ((e[31] ?? 0) << 24)) >>> 0
      if (!deleted) {
        if (first >= 2 && size > 0) liveFiles.push({ first, size })
        continue
      }
      if (size === 0) {
        emptyDeleted++
        continue
      }
      const pieceText = pieces.map(lfnPiece).reverse().join('')
      const whole = pieceText.length > 0
      const name = whole ? pieceText : shortName(e, true)
      const modifiedRaw = (((e[24] ?? 0) | ((e[25] ?? 0) << 8)) << 16) | ((e[22] ?? 0) | ((e[23] ?? 0) << 8))
      deletedRaw.push({ folder: job.path, name, nameWhole: whole, first, size, modifiedRaw: modifiedRaw >>> 0 })
    }
    if (limitHit) break
  }

  // The space in use today: every live folder and file chain.
  const used = new Uint8Array(Math.ceil((geo.clusterCount + 2) / 8))
  const mark = (c: number): void => {
    used[c >> 3] = (used[c >> 3] ?? 0) | (1 << (c & 7))
  }
  const isUsed = (c: number): boolean => ((used[c >> 3] ?? 0) & (1 << (c & 7))) !== 0
  for (const c of liveDirs) mark(c)
  for (const f of liveFiles) for (const c of chainOf(table, geo, f.first, Math.ceil(f.size / geo.clusterBytes)).clusters) mark(c)

  const found: DeletedFile[] = []
  for (const d of deletedRaw) {
    if (found.length >= SCAN_LIMITS.deleted) {
      notes.push(`More than ${SCAN_LIMITS.deleted} deleted files; the rest are not listed.`)
      break
    }
    const count = Math.ceil(d.size / geo.clusterBytes)
    const recordOk = d.size <= SCAN_LIMITS.maxFileBytes
    // A chain whose first FAT entry is free is gone: rate the space the file would take in one piece instead.
    const gone = recordOk && inRange(geo, d.first) && (table[d.first] ?? 0) === 0
    let verdict: { rating: Rating; reason: string; savable: boolean }
    let clusters: number[] | null
    if (gone) {
      const run = Array.from({ length: count }, (_, k) => d.first + k)
      const inRun = d.first + count - 1 <= geo.clusterCount + 1
      clusters = inRun ? run : null
      verdict = rateRun({ recordOk, inRange: inRun, count, runUsed: inRun ? run.some((c) => isUsed(c)) : null })
    } else {
      const chain = recordOk ? chainOf(table, geo, d.first, count) : { listed: false, clusters: [] as number[] }
      clusters = chain.listed ? chain.clusters : null
      verdict = rate({ recordOk, listed: chain.listed, usedByLive: chain.clusters.some((c) => isUsed(c)) })
    }
    found.push({
      key: `${partition}:${found.length + 1}`,
      partition,
      folder: d.folder,
      name: d.name,
      nameWhole: d.nameWhole,
      size: d.size,
      modifiedMs: dosTimeToMs(d.modifiedRaw, 0, 0),
      rating: verdict.rating,
      reason: verdict.reason,
      savable: verdict.savable && clusters !== null,
      layout: {
        format: 'fat32',
        clusterBytes: geo.clusterBytes,
        dataOffset: geo.dataOffset,
        clusters,
        validLength: d.size
      }
    })
  }
  if (unreadable > 0) {
    notes.unshift(`${unreadable} folder${unreadable === 1 ? '' : 's'} could not be read in full. Files in ${unreadable === 1 ? 'it' : 'them'} are not listed.`)
  }
  if (limitHit) {
    return base('limit', `The scan stopped after ${SCAN_LIMITS.entries.toLocaleString('en-GB')} entries. What was not read is not listed.`, {
      found,
      notes,
      deletedFolders,
      emptyDeleted
    })
  }
  return base('scanned', found.length === 0 ? 'No deleted files were found in the folders that could be read. That does not mean nothing can be recovered, and recovery is never guaranteed.' : `${found.length} deleted file${found.length === 1 ? '' : 's'} found.`, {
    found,
    notes,
    deletedFolders,
    emptyDeleted
  })
}

function longOrShort(pieces: Uint8Array[], e: Uint8Array): string {
  const text = pieces.map(lfnPiece).reverse().join('')
  return text.length > 0 ? text : shortName(e, (e[0] ?? 0) === 0xe5)
}
