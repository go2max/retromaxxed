/**
 * Finds deleted files in one exFAT partition. Read only.
 *
 * A deleted entry set keeps its bytes but clears the "in use" bit of each entry's type (0x85 becomes 0x05, 0xC0
 * becomes 0x40, 0xC1 becomes 0x41). Its checksum was made with the bits set, so this file sets them back before
 * checking the checksum (exFAT specification, section 7.4). The allocation bitmap says which clusters are in use
 * today; the FAT still holds a deleted file's chain, unless something has cleared it.
 *
 * Bounded like the other readers: every folder is read at most once, every chain ends at a loop or at the card's
 * cluster count, and a damaged set is listed as "unknown", never as fine.
 */
import { readBoot, Volume, type ByteSource, type Geometry } from './exfat-check'
import { dosTimeToMs } from './exfat-read'
import { type DeletedFile, type PartitionScan, type Rating, SCAN_LIMITS, plainName, rate, rateRun } from './deleted-types'

const ATTR_DIRECTORY = 0x10
const NAME_CHARS_PER_ENTRY = 15

/** The 16-bit entry-set checksum of exFAT section 7.4: rotate right by one, add each byte. Skips bytes 2 and 3. */
export function entrySetChecksum(bytes: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < bytes.length; i++) {
    if (i === 2 || i === 3) continue
    sum = (((sum >>> 1) | ((sum & 1) << 15)) + (bytes[i] ?? 0)) & 0xffff
  }
  return sum
}

const u16 = (b: Uint8Array, o: number): number => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8)
const u32 = (b: Uint8Array, o: number): number => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0
const u64 = (b: Uint8Array, o: number): number => u32(b, o + 4) * 2 ** 32 + u32(b, o)

/** Reads a stream of UTF-16 name characters from name entries, `count` characters in all. */
function nameFrom(entries: Uint8Array[], count: number): string {
  let out = ''
  for (const e of entries) {
    for (let k = 0; k < NAME_CHARS_PER_ENTRY && out.length < count; k++) out += String.fromCharCode(u16(e, 2 + k * 2))
  }
  return out.slice(0, count)
}

interface RawDeleted {
  folder: string
  name: string
  nameWhole: boolean
  first: number
  size: number
  validLength: number
  noFatChain: boolean
  recordOk: boolean
  modifiedRaw: number
  modifiedTen: number
  modifiedOffset: number
}

interface FolderJob {
  path: string
  first: number
  length: number
  noFatChain: boolean
  depth: number
}

/** Scans one exFAT partition for deleted files. Returns a plain status when the partition can't be read. */
export async function scanExfat(source: ByteSource, partition: number, signal?: AbortSignal): Promise<PartitionScan> {
  const base = (status: PartitionScan['status'], message: string, extra: Partial<PartitionScan> = {}): PartitionScan => ({
    partition,
    format: 'exfat',
    status,
    message,
    found: [],
    notes: [],
    deletedFolders: 0,
    emptyDeleted: 0,
    ...extra
  })
  const head = await source.read(0, Math.min(512, source.size))
  if (String.fromCharCode(...head.subarray(3, 11)) !== 'EXFAT   ') {
    return { ...base('not-fat', 'This part is not FAT32 or exFAT, so this check can\u2019t read it.') }
  }
  const boot = await readBoot(source)
  if (!boot.ok) {
    return base('damaged', boot.damaged ? 'The start of this part is damaged, so its deleted files can\u2019t be looked for.' : 'This part\u2019s start could not be read as exFAT.')
  }
  const geo: Geometry = boot.geo
  const volume = new Volume(source, geo)
  const cb = geo.clusterBytes
  const notes: string[] = []
  const inRange = (c: number): boolean => c >= 2 && c < geo.clusterCount + 2

  /**
   * The first `count` clusters of a run or chain. `listed` is false when they can't all be followed; `clusters` then
   * holds the part that could be (so a cluster already in use can still be seen).
   */
  const clustersOf = async (first: number, count: number, noFatChain: boolean): Promise<{ clusters: number[]; listed: boolean }> => {
    if (count === 0) return { clusters: [], listed: true }
    if (noFatChain) {
      if (!inRange(first) || first + count - 1 > geo.clusterCount + 1) return { clusters: [], listed: false }
      return { clusters: Array.from({ length: count }, (_, k) => first + k), listed: true }
    }
    const chain = await volume.chain(first)
    return { clusters: chain.clusters.slice(0, count), listed: !chain.problem && chain.clusters.length >= count }
  }

  /** The whole of a folder's entries, or null when the folder can't be read in full. */
  const folderBytes = async (job: { first: number; length: number; noFatChain: boolean }): Promise<Uint8Array | null> => {
    let clusters: number[] | null
    if (job.noFatChain) {
      const run = await clustersOf(job.first, Math.ceil(job.length / cb), true)
      clusters = run.listed ? run.clusters : null
    } else {
      const chain = await volume.chain(job.first)
      clusters = chain.problem ? null : chain.clusters
    }
    if (!clusters || clusters.length * cb > SCAN_LIMITS.folderBytes) return null
    const out = new Uint8Array(clusters.length * cb)
    for (let k = 0; k < clusters.length; k++) {
      const c = clusters[k] as number
      out.set(await source.read(geo.heapOffset + (c - 2) * cb, cb), k * cb)
    }
    return out
  }

  // The root first: it holds the allocation bitmap's entry.
  const rootChain = await volume.chain(geo.rootCluster)
  if (rootChain.problem) {
    return base('damaged', 'The top folder of this part is damaged, so its deleted files can\u2019t be looked for.')
  }
  const rootJob: FolderJob = { path: '', first: geo.rootCluster, length: rootChain.clusters.length * cb, noFatChain: false, depth: 0 }

  const deleted: RawDeleted[] = []
  const liveRuns: { first: number; length: number; noFatChain: boolean }[] = []
  const queue: FolderJob[] = [rootJob]
  const visited = new Set<number>()
  let bitmapFirst = -1
  let bitmapLength = 0
  let entriesSeen = 0
  let folders = 0
  let unreadable = 0
  let deletedFolders = 0
  let emptyDeleted = 0
  let limitHit = false
  let cancelled = false

  while (queue.length > 0 && !limitHit) {
    if (signal?.aborted) {
      cancelled = true
      break
    }
    const job = queue.shift() as FolderJob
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
    const bytes = await folderBytes(job)
    if (!bytes) {
      unreadable++
      notes.push(`A folder${job.path ? ` (${job.path})` : ''} could not be read in full, so what is in it is not listed.`)
      continue
    }
    liveRuns.push({ first: job.first, length: job.length, noFatChain: job.noFatChain })
    const entries = bytes.length / 32
    let i = 0
    while (i < entries) {
      if (++entriesSeen > SCAN_LIMITS.entries) {
        limitHit = true
        break
      }
      const at = i * 32
      const e = bytes.subarray(at, at + 32)
      const t = e[0] ?? 0
      if (t === 0x00) break
      if (t === 0x81 && bitmapFirst < 0) {
        bitmapFirst = u32(e, 20)
        bitmapLength = u64(e, 24)
        i++
        continue
      }
      if (t === 0x85 || t === 0x05) {
        const sc = e[1] ?? 0
        const setCount = 1 + sc
        if (sc < 2 || i + setCount > entries) {
          // Too short to be a file set: the rest of this folder can't be trusted.
          if (t === 0x05) notes.push('A deleted record is too short to read, so it is not listed.')
          i++
          continue
        }
        const set = bytes.subarray(at, at + setCount * 32)
        const stream = set.subarray(32, 64)
        const nameEntries: Uint8Array[] = []
        for (let k = 2; k < setCount; k++) nameEntries.push(set.subarray(k * 32, k * 32 + 32))
        const nameLength = stream[3] ?? 0
        const isDir = (u16(e, 4) & ATTR_DIRECTORY) !== 0
        if (t === 0x85) {
          if (isDir && stream[0] === 0xc0) {
            const first = u32(stream, 20)
            const length = u64(stream, 24)
            const noFatChain = ((stream[1] ?? 0) & 0x02) !== 0
            const name = nameFrom(nameEntries, nameLength)
            if (first >= 2 && first < geo.clusterCount + 2) {
              queue.push({ path: job.path ? `${job.path}/${name}` : name, first, length, noFatChain, depth: job.depth + 1 })
            } else {
              unreadable++
              notes.push(`A folder${name ? ` (${name})` : ''} points outside the card's data, so it was not read.`)
            }
          }
          i += setCount
          continue
        }
        // A deleted set: type bytes go back to their "in use" values before the checksum is checked.
        if (isDir) {
          deletedFolders++
          i += setCount
          continue
        }
        const restored = new Uint8Array(set)
        restored[0] = 0x85
        let shapeOk = (stream[0] ?? 0) === 0x40
        for (let k = 1; k < setCount; k++) {
          const type = restored[k * 32] ?? 0
          if (k === 1 && type === 0x40) restored[k * 32] = 0xc0
          else if (k >= 2 && type === 0x41) restored[k * 32] = 0xc1
          else shapeOk = false
        }
        const stored = u16(e, 2)
        const sumOk = entrySetChecksum(restored) === stored
        const nameOk = nameEntries.length >= Math.ceil(nameLength / NAME_CHARS_PER_ENTRY) && nameLength > 0
        const size = u64(stream, 24)
        const first = u32(stream, 20)
        const validLength = u64(stream, 8)
        const sizeOk = size <= SCAN_LIMITS.maxFileBytes && size <= geo.clusterCount * cb && validLength <= size && (size === 0 || inRange(first))
        const recordOk = shapeOk && sumOk && nameOk && sizeOk
        if (size === 0 && recordOk) {
          emptyDeleted++
          i += setCount
          continue
        }
        const name = nameOk ? nameFrom(nameEntries, nameLength) : ''
        deleted.push({
          folder: job.path,
          name: name ? plainName(name) : '',
          nameWhole: nameOk,
          first,
          size,
          validLength: Math.min(validLength, size),
          noFatChain: ((stream[1] ?? 0) & 0x02) !== 0,
          recordOk,
          modifiedRaw: u32(e, 12),
          modifiedTen: e[21] ?? 0,
          modifiedOffset: e[23] ?? 0
        })
        i += setCount
        continue
      }
      i++
    }
    if (cancelled) break
  }

  if (cancelled) return base('cancelled', 'Stopped. Nothing was changed.', { notes })

  // The allocation bitmap says which clusters are in use today.
  let bitmap: Uint8Array | null = null
  if (bitmapFirst >= 2) {
    const want = Math.min(bitmapLength, Math.ceil(geo.clusterCount / 8))
    const run = await clustersOf(bitmapFirst, Math.ceil(want / cb), false)
    if (run.listed) {
      bitmap = new Uint8Array(run.clusters.length * cb)
      for (let k = 0; k < run.clusters.length; k++) bitmap.set(await source.read(geo.heapOffset + ((run.clusters[k] as number) - 2) * cb, cb), k * cb)
    }
  }
  if (!bitmap) notes.push('The card\u2019s list of used space could not be read, so the files below can\u2019t be checked against it.')
  const inUse = (c: number): boolean => bitmap !== null && ((bitmap[(c - 2) >> 3] ?? 0) & (1 << ((c - 2) & 7))) !== 0

  const found: DeletedFile[] = []
  for (const d of deleted) {
    if (found.length >= SCAN_LIMITS.deleted) {
      notes.push(`More than ${SCAN_LIMITS.deleted} deleted files; the rest are not listed.`)
      break
    }
    const count = Math.ceil(d.size / cb)
    // A chain whose first FAT entry is free is gone: rate the space the file would take in one piece instead.
    const gone = d.recordOk && !d.noFatChain && d.size > 0 && inRange(d.first) && (await volume.fat(d.first)) === 0
    let verdict: { rating: Rating; reason: string; savable: boolean }
    let clusters: number[] | null
    if (gone) {
      const runClusters = Array.from({ length: count }, (_, k) => d.first + k)
      const inRun = d.first + count - 1 <= geo.clusterCount + 1
      clusters = inRun ? runClusters : null
      verdict = rateRun({ recordOk: true, inRange: inRun, count, runUsed: inRun ? (bitmap ? runClusters.some((c) => inUse(c)) : null) : null })
    } else {
      const run = d.recordOk ? await clustersOf(d.first, count, d.noFatChain) : { clusters: [], listed: false }
      const listed = d.recordOk && run.listed
      clusters = listed ? run.clusters : null
      verdict = rate({ recordOk: d.recordOk, listed, usedByLive: bitmap ? run.clusters.some((c) => inUse(c)) : null })
    }
    found.push({
      key: `${partition}:${found.length + 1}`,
      partition,
      folder: d.folder,
      name: d.name || '(name not known)',
      nameWhole: d.nameWhole,
      size: d.size,
      modifiedMs: dosTimeToMs(d.modifiedRaw, d.modifiedTen, d.modifiedOffset),
      rating: verdict.rating,
      reason: verdict.reason,
      savable: verdict.savable && clusters !== null,
      layout: {
        format: 'exfat',
        clusterBytes: cb,
        dataOffset: geo.heapOffset,
        clusters,
        validLength: d.validLength
      }
    })
  }
  if (unreadable > 0) {
    notes.unshift(`${unreadable} folder${unreadable === 1 ? '' : 's'} could not be read in full. Files in ${unreadable === 1 ? 'it' : 'them'} are not listed.`)
  }
  const status = limitHit ? 'limit' : 'scanned'
  const message = limitHit
    ? `The scan stopped after ${SCAN_LIMITS.entries.toLocaleString('en-GB')} entries. What was not read is not listed.`
    : found.length === 0
      ? 'No deleted files were found in the folders that could be read. That does not mean nothing can be recovered, and recovery is never guaranteed.'
      : `${found.length} deleted file${found.length === 1 ? '' : 's'} found.`
  return base(status, message, { found, notes, deletedFolders, emptyDeleted })
}
