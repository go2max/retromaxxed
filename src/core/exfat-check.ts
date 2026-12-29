/**
 * Read-only check of the structure of one exFAT partition: boot sector, volume flags, FAT, allocation bitmap,
 * up-case table, and every folder with its entry sets. It never writes, never repairs and never takes a path.
 *
 * The layout comes from Microsoft's exFAT file system specification ("exFAT file system specification", Microsoft
 * Learn, Win32 apps, file I/O). Sections used: 3.1 (boot sector fields), 3.4 (boot checksum), 4.1 (FAT entries),
 * 6.3 and 6.3.3 (file entry sets and their checksum), 6.4 (name hash), 7.1 (allocation bitmap), 7.2 (up-case table,
 * its TableChecksum and identity-run compression).
 *
 * Every number read from the card is untrusted. Limits keep memory bounded on a 512 GB card (one bit per cluster for
 * the bitmap and the claimed map), stop loops, refuse folders over 64 MB and stop after 100,000 files.
 *
 * Verdicts: "fine", "dont-write" (a finding that can lose or overwrite files), "could-not-check". A problem that
 * couldn't be read is never "fine". Verdicts are made once, after all reading has finished or stopped.
 */

export interface ByteSource {
  readonly size: number
  /** Reads exactly `length` bytes at `offset`, counted from the start of the partition. Throws when it can't. */
  read(offset: number, length: number): Promise<Uint8Array>
}

export const LIMITS = {
  /** Files (not folders) in one check. More than this stops the check: "couldn't check". */
  files: 100_000,
  /** Folders in one check. */
  folders: 100_000,
  /** Biggest folder read, in bytes: 64 MB, about two million entries. */
  folderBytes: 64 * 1024 * 1024,
  /** Most clusters the volume may have. 2^28 clusters is 512 GB at 2 KB per cluster. */
  clusters: 2 ** 28,
  /** Biggest up-case table: 65,536 characters of 2 bytes each. */
  upcaseBytes: 131_072,
  /** Longest name the format allows. */
  nameChars: 255,
  /** FAT pages kept in memory, each PAGE_BYTES long. */
  fatPages: 64,
  /** Paths kept per finding. The rest are only counted. */
  listed: 200
} as const

const PAGE_BYTES = 65_536
const ENTRY = 32
const END_OF_CHAIN = 0xfffffff8
const BAD_CLUSTER = 0xfffffff7

export type Verdict = 'fine' | 'dont-write' | 'could-not-check'

export type FindingKind =
  | 'free-but-used'
  | 'cross-linked'
  | 'loop'
  | 'chain-short'
  | 'leaves-partition'
  | 'bad-cluster'
  | 'valid-length'
  | 'entry-checksum'
  | 'entry-structure'
  | 'duplicate-name'
  | 'upcase-damaged'
  | 'boot-copy'
  | 'boot-damaged'
  | 'bitmap-damaged'
  | 'media-failure'
  | 'unowned-used'
  | 'dirty'

/** Findings that can lose, overwrite or hide files. Any one of them gives "dont-write". */
export const SERIOUS: ReadonlySet<FindingKind> = new Set<FindingKind>([
  'free-but-used',
  'cross-linked',
  'loop',
  'chain-short',
  'leaves-partition',
  'bad-cluster',
  'valid-length',
  'entry-checksum',
  'entry-structure',
  'duplicate-name',
  'upcase-damaged',
  'boot-copy',
  'boot-damaged',
  'bitmap-damaged',
  'media-failure'
])

const SENTENCES: Record<FindingKind, string> = {
  'free-but-used': 'Space these files and folders use is marked as free. New files could be written over them.',
  'cross-linked': 'Some space is used by two files at once. Changing one can damage the other.',
  loop: "A file's list of space loops back on itself.",
  'chain-short': "A file's list of space ends before its size says it should.",
  'leaves-partition': "A file's list of space points outside the card's data.",
  'bad-cluster': 'A file uses space the card marks as bad.',
  'valid-length': 'A file says it holds more data than its size. That cannot be right.',
  'entry-checksum': "A file's entry in its folder has a wrong checksum.",
  'entry-structure': "A file's entry in its folder is not laid out the way the format says.",
  'duplicate-name': 'Two names in one folder are the same apart from capital letters.',
  'upcase-damaged': "The card's capital-letter table is damaged or missing.",
  'boot-copy': 'The main start of the card is damaged. The backup copy was used.',
  'boot-damaged': 'The start of the card is damaged.',
  'bitmap-damaged': "The card's record of which space is free is too short.",
  'media-failure': 'The card reports media failures.',
  'unowned-used': 'Some space is marked as used but no file or folder uses it. This is harmless for now.',
  dirty: 'The card was not closed properly the last time it was used.'
}
/** The sentence for a card that was not closed properly (#356 reads it from the stored lines). */
export const DIRTY_SENTENCE = SENTENCES.dirty

export interface Finding {
  kind: FindingKind
  /** How many times it was seen. */
  count: number
  /** Up to LIMITS.listed paths, with "/" between names. Card text only, never a computer path. */
  paths: string[]
  /** How many paths there are in all. */
  pathCount: number
  sentence: string
}

export type Stop = 'cancelled' | 'limit' | 'unreadable' | 'not-exfat' | 'unsupported'

export interface ExfatCheck {
  verdict: Verdict
  /** The first line the person reads. */
  headline: string
  /** Plain sentences: one per finding, then why the check stopped, if it did. */
  lines: string[]
  findings: Finding[]
  stop: Stop | null
  /** The reason in plain words, when the check stopped early. */
  stopReason: string | null
  files: number
  folders: number
  clustersUsed: number
  clusterCount: number
  dirty: boolean
  elapsedMs: number
}

export interface CheckOptions {
  signal?: AbortSignal
  /** Called now and then with clusters done out of clusters in all. A throw from it is ignored. */
  progress?: (done: number, total: number) => void
  now?: () => number
}

// ---- Small helpers ----

export class Stopped extends Error {
  constructor(
    readonly stop: Stop,
    readonly reason: string
  ) {
    super(reason)
  }
}

const u8 = (b: Uint8Array, o: number): number => b[o] ?? 0
const u16 = (b: Uint8Array, o: number): number => u8(b, o) | (u8(b, o + 1) << 8)
const u32 = (b: Uint8Array, o: number): number => (u16(b, o) | (u16(b, o + 2) << 16)) >>> 0
/** 64-bit little-endian. Huge values come back as Infinity, which every range check rejects. */
function u64(b: Uint8Array, o: number): number {
  const hi = u32(b, o + 4)
  if (hi >= 2 ** 21) return Number.POSITIVE_INFINITY
  return hi * 2 ** 32 + u32(b, o)
}
const ceilDiv = (a: number, b: number): number => Math.floor((a + b - 1) / b)
const rotateRight32 = (x: number): number => ((x >>> 1) | ((x & 1) << 31)) >>> 0
const rotateRight16 = (x: number): number => ((x >>> 1) | ((x & 1) << 15)) & 0xffff
const bitGet = (bits: Uint8Array, index: number): boolean => ((bits[index >> 3] ?? 0) & (1 << (index & 7))) !== 0
const bitSet = (bits: Uint8Array, index: number): void => {
  bits[index >> 3] = (bits[index >> 3] ?? 0) | (1 << (index & 7))
}

/** Boot checksum of a byte run (sections 3.4 and 7.2.2): rotate right by one, then add each byte. */
export function checksumOfBytes(bytes: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < bytes.length; i++) sum = (rotateRight32(sum) + (bytes[i] ?? 0)) >>> 0
  return sum
}

// ---- Boot sector (section 3) ----

export interface Geometry {
  bytesPerSector: number
  clusterBytes: number
  /** Byte offsets from the start of the partition. */
  fatOffset: number
  fatBytes: number
  heapOffset: number
  clusterCount: number
  rootCluster: number
  volumeBytes: number
  volumeFlags: number
}

type BootRegion = { ok: true; geo: Geometry } | { ok: false; reason: string }

/** Checks one copy of the boot region (12 sectors). A wrong byte is damage: the caller decides what that means. */
function parseBootRegion(region: Uint8Array): BootRegion {
  const shift = u8(region, 108)
  if (shift < 9 || shift > 12) return { ok: false, reason: 'the sector size in the boot sector is wrong' }
  const bps = 1 << shift
  for (let i = 11; i < 64; i++) if (u8(region, i) !== 0) return { ok: false, reason: 'a field that must be zero is not zero' }
  if (u16(region, bps - 2) !== 0xaa55) return { ok: false, reason: 'the boot signature is missing' }
  let sum = 0
  for (let i = 0; i < bps * 11; i++) {
    if (i === 106 || i === 107 || i === 112) continue
    sum = (rotateRight32(sum) + (region[i] ?? 0)) >>> 0
  }
  for (let i = 0; i < bps; i += 4) {
    if (u32(region, bps * 11 + i) !== sum) return { ok: false, reason: 'the boot checksum is wrong' }
  }
  const spcShift = u8(region, 109)
  if (spcShift > 25 - shift) return { ok: false, reason: 'the cluster size in the boot sector is wrong' }
  const fatOffsetSectors = u32(region, 80)
  const fatLengthSectors = u32(region, 84)
  const heapSectors = u32(region, 88)
  const clusterCount = u32(region, 92)
  const rootCluster = u32(region, 96)
  const volumeSectors = u64(region, 72)
  const fats = u8(region, 110)
  if (fats < 1 || fats > 2) return { ok: false, reason: 'the number of FATs is wrong' }
  if (fatOffsetSectors < 24 || fatLengthSectors < 1) return { ok: false, reason: 'the FAT position is wrong' }
  if (heapSectors < fatOffsetSectors + fatLengthSectors * fats) return { ok: false, reason: 'the cluster area starts inside the FAT' }
  if (clusterCount > LIMITS.clusters) throw new Stopped('unsupported', 'This card is bigger than this version can check.')
  if (clusterCount < 1) return { ok: false, reason: 'the card has no clusters' }
  const spc = 1 << spcShift
  if (volumeSectors < heapSectors + clusterCount * spc) return { ok: false, reason: 'the volume is too short for its clusters' }
  if (fatLengthSectors * bps < (clusterCount + 2) * 4) return { ok: false, reason: 'the FAT is too short for the clusters' }
  if (rootCluster < 2 || rootCluster > clusterCount + 1) return { ok: false, reason: 'the root folder is not on the card' }
  return {
    ok: true,
    geo: {
      bytesPerSector: bps,
      clusterBytes: bps * spc,
      fatOffset: fatOffsetSectors * bps,
      fatBytes: fatLengthSectors * bps,
      heapOffset: heapSectors * bps,
      clusterCount,
      rootCluster,
      volumeBytes: volumeSectors * bps,
      volumeFlags: u16(region, 106)
    }
  }
}

export type Boot = { ok: true; geo: Geometry; copy: 'main' | 'backup' } | { ok: false; damaged: boolean; reason: string }

/** Main boot region first, then the backup (sectors 12 to 23). Read errors are thrown, never reported as damage. */
export async function readBoot(source: ByteSource): Promise<Boot> {
  if (source.size < 512) return { ok: false, damaged: false, reason: 'the partition is smaller than one sector' }
  const first = await source.read(0, 512)
  if (String.fromCharCode(...first.subarray(3, 11)) !== 'EXFAT   ') return { ok: false, damaged: false, reason: 'this partition is not exFAT' }
  const shift = u8(first, 108)
  if (shift < 9 || shift > 12) return { ok: false, damaged: true, reason: 'the sector size in the boot sector is wrong' }
  const bps = 1 << shift
  if (source.size < bps * 24) return { ok: false, damaged: false, reason: 'the partition is too short to hold its boot sectors' }
  const main = parseBootRegion(await source.read(0, bps * 12))
  if (main.ok) return { ok: true, geo: main.geo, copy: 'main' }
  const backup = parseBootRegion(await source.read(bps * 12, bps * 12))
  if (backup.ok) return { ok: true, geo: backup.geo, copy: 'backup' }
  return { ok: false, damaged: true, reason: `${main.reason}; the backup copy is not usable either (${backup.reason}).` }
}

// ---- The FAT and the heap ----

export class Volume {
  private pages = new Map<number, Uint8Array>()

  constructor(
    readonly source: ByteSource,
    readonly geo: Geometry
  ) {}

  inRange(cluster: number): boolean {
    return cluster >= 2 && cluster <= this.geo.clusterCount + 1
  }

  /** One FAT entry. Pages are cached, so most walks don't wait on the card. */
  async fat(cluster: number): Promise<number> {
    const offset = this.geo.fatOffset + cluster * 4
    const page = Math.floor(offset / PAGE_BYTES)
    let bytes = this.pages.get(page)
    if (bytes) {
      this.pages.delete(page)
      this.pages.set(page, bytes)
    } else {
      const start = page * PAGE_BYTES
      bytes = await this.source.read(start, Math.min(PAGE_BYTES, this.geo.fatOffset + this.geo.fatBytes - start))
      this.pages.set(page, bytes)
      if (this.pages.size > LIMITS.fatPages) this.pages.delete(this.pages.keys().next().value as number)
    }
    return u32(bytes, offset - page * PAGE_BYTES)
  }

  /** The cluster after `cluster`, or -1 when the chain ends or the value can't be followed. */
  private async next(cluster: number): Promise<number> {
    const v = await this.fat(cluster)
    if (v >= END_OF_CHAIN || v === 0 || v === BAD_CLUSTER) return -1
    return this.inRange(v) ? v : -1
  }

  /**
   * Walks a FAT chain. Brent's cycle test runs first, so a loop is known before a cluster is counted.
   * `clusters` is the full chain when `problem` is null, and the part read before the problem otherwise.
   */
  async chain(first: number, signal?: AbortSignal): Promise<{ clusters: number[]; problem: 'loop' | 'short' | 'leaves' | 'bad' | 'free' | null }> {
    if (!this.inRange(first)) return { clusters: [], problem: 'leaves' }
    let tortoise = first
    let hare = await this.next(first)
    let power = 1
    let lambda = 1
    while (hare !== -1 && hare !== tortoise) {
      if (power === lambda) {
        tortoise = hare
        power *= 2
        lambda = 0
      }
      hare = await this.next(hare)
      lambda++
      if (signal?.aborted) throw new Stopped('cancelled', 'Stopped.')
    }
    if (hare !== -1) return { clusters: [], problem: 'loop' }
    const clusters: number[] = []
    let c = first
    for (;;) {
      clusters.push(c)
      if ((clusters.length & 0xfff) === 0 && signal?.aborted) throw new Stopped('cancelled', 'Stopped.')
      const v = await this.fat(c)
      if (v >= END_OF_CHAIN) break
      if (v === 0) return { clusters, problem: 'free' }
      if (v === BAD_CLUSTER) return { clusters, problem: 'bad' }
      if (!this.inRange(v)) return { clusters, problem: 'leaves' }
      c = v
    }
    return { clusters, problem: null }
  }

  async clusterBytes(cluster: number): Promise<Uint8Array> {
    return this.source.read(this.geo.heapOffset + (cluster - 2) * this.geo.clusterBytes, this.geo.clusterBytes)
  }
}

/** Clusters a run needs for `length` bytes. */
const clustersFor = (length: number, clusterBytes: number): number => ceilDiv(length, clusterBytes)

/**
 * The bytes of a folder or system file, read along its chain (or as one run with NoFatChain). Problems come back
 * as a name, so the caller can say what it found. An empty chain returns no bytes.
 */
export async function readRun(
  volume: Volume,
  first: number,
  length: number,
  noFatChain: boolean,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; problem: 'loop' | 'short' | 'leaves' | 'bad' | 'free' | null }> {
  const cb = volume.geo.clusterBytes
  if (length === 0) return { bytes: new Uint8Array(0), problem: null }
  const needed = clustersFor(length, cb)
  if (noFatChain) {
    if (!volume.inRange(first) || first + needed - 1 > volume.geo.clusterCount + 1) return { bytes: new Uint8Array(0), problem: 'leaves' }
    return { bytes: await volume.source.read(volume.geo.heapOffset + (first - 2) * cb, length), problem: null }
  }
  const chain = await volume.chain(first, signal)
  if (chain.problem) return { bytes: new Uint8Array(0), problem: chain.problem }
  if (chain.clusters.length < needed) return { bytes: new Uint8Array(0), problem: 'short' }
  const out = new Uint8Array(length)
  for (let i = 0; i < needed; i++) {
    const part = await volume.clusterBytes(chain.clusters[i] as number)
    out.set(part.subarray(0, Math.min(cb, length - i * cb)), i * cb)
  }
  return { bytes: out, problem: null }
}

// ---- Names and the up-case table (sections 6.4 and 7.2) ----

/** Up-case table with identity runs decoded. Characters it doesn't list map to themselves. */
export function decodeUpcase(raw: Uint8Array): Uint16Array {
  const map = new Uint16Array(0x10000)
  for (let i = 0; i < map.length; i++) map[i] = i
  let index = 0
  for (let o = 0; o + 1 < raw.length && index < 0x10000; o += 2) {
    const value = u16(raw, o)
    if (value === 0xffff) {
      index += u16(raw, o + 2)
      o += 2
      continue
    }
    map[index] = value
    index++
  }
  return map
}

const upcaseName = (name: string, map: Uint16Array): string => {
  let out = ''
  for (let i = 0; i < name.length; i++) out += String.fromCharCode(map[name.charCodeAt(i)] ?? 0)
  return out
}

/** NameHash (section 6.4): over the up-cased name, byte by byte, low byte first. */
function nameHashOf(name: string, map: Uint16Array): number {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    const c = map[name.charCodeAt(i)] ?? 0
    hash = (rotateRight16(hash) + (c & 0xff)) & 0xffff
    hash = (rotateRight16(hash) + (c >> 8)) & 0xffff
  }
  return hash
}

// ---- Folders (section 7.6 and 6.3) ----

/** One file or folder read from a folder's entry set. Nothing is claimed yet. */
export interface FileRecord {
  path: string
  name: string
  isFolder: boolean
  first: number
  dataLength: number
  validLength: number
  noFatChain: boolean
  storedHash: number
  checksumOk: boolean
  structureOk: boolean
  /** Raw DOS time of the last change, its 10 ms part and UTC offset byte (entry offsets 12, 22 and 23). */
  modifiedRaw: number
  modifiedTen: number
  modifiedOffset: number
}

interface SystemEntry {
  first: number
  dataLength: number
  checksum: number
}

/** Collects findings. A path is listed under its kind; a count can be added with no path. */
export class Collector {
  private byKind = new Map<FindingKind, { count: number; paths: string[]; pathCount: number }>()

  add(kind: FindingKind, path: string | null, times = 1): void {
    const entry = this.byKind.get(kind) ?? { count: 0, paths: [], pathCount: 0 }
    entry.count += times
    if (path !== null) {
      entry.pathCount++
      if (entry.paths.length < LIMITS.listed) entry.paths.push(path)
    }
    this.byKind.set(kind, entry)
  }

  list(): Finding[] {
    return [...this.byKind].map(([kind, e]) => ({ kind, count: e.count, paths: e.paths, pathCount: e.pathCount, sentence: SENTENCES[kind] }))
  }
}

/**
 * Reads a folder's entry sets. Claims nothing: that happens after the bitmap is known.
 * The root also gives the allocation bitmap (0x81) and up-case table (0x82).
 */
export async function readFolder(
  volume: Volume,
  folderPath: string,
  first: number,
  dataLength: number,
  noFatChain: boolean,
  isRoot: boolean,
  findings: Collector,
  signal?: AbortSignal
): Promise<{ records: FileRecord[]; bitmap: SystemEntry | null; upcase: SystemEntry | null }> {
  const where = folderPath || '/'
  if (dataLength > LIMITS.folderBytes) throw new Stopped('limit', 'A folder on this card is too big for this check.')
  const run = await readRun(volume, first, dataLength, noFatChain, signal)
  if (run.problem) {
    const kind: FindingKind = run.problem === 'bad' ? 'bad-cluster' : run.problem === 'leaves' ? 'leaves-partition' : run.problem === 'loop' ? 'loop' : 'chain-short'
    findings.add(kind, where)
    return { records: [], bitmap: null, upcase: null }
  }
  const buf = run.bytes
  const count = Math.floor(buf.length / ENTRY)
  const records: FileRecord[] = []
  let bitmap: SystemEntry | null = null
  let upcase: SystemEntry | null = null
  let i = 0
  while (i < count) {
    if (signal?.aborted) throw new Stopped('cancelled', 'Stopped.')
    const o = i * ENTRY
    const type = u8(buf, o)
    if (type === 0) break
    if ((type & 0x80) === 0) {
      i++
      continue
    }
    if (type === 0x81 && isRoot) {
      bitmap ??= { first: u32(buf, o + 20), dataLength: u64(buf, o + 24), checksum: 0 }
      i++
      continue
    }
    if (type === 0x82 && isRoot) {
      upcase ??= { first: u32(buf, o + 20), dataLength: u64(buf, o + 24), checksum: u32(buf, o + 4) }
      i++
      continue
    }
    if (type === 0xc0 || type === 0xc1) {
      // A name or stream entry with no file entry before it.
      findings.add('entry-structure', where)
      i++
      continue
    }
    if (type !== 0x85) {
      i++
      continue
    }
    const secondary = u8(buf, o + 1)
    if (secondary < 2 || secondary > 18 || i + secondary > count - 1) {
      findings.add('entry-structure', where)
      i++
      continue
    }
    const last = i + secondary
    let shapeOk = u8(buf, (i + 1) * ENTRY) === 0xc0
    for (let j = i + 2; j <= last && shapeOk; j++) if (u8(buf, j * ENTRY) !== 0xc1) shapeOk = false
    // Checksum over the whole set, skipping its own two bytes (6.3.3).
    let sum = 0
    const setEnd = (secondary + 1) * ENTRY
    for (let k = 0; k < setEnd; k++) {
      if (k === 2 || k === 3) continue
      sum = (rotateRight16(sum) + u8(buf, o + k)) & 0xffff
    }
    const stream = o + ENTRY
    const nameLength = u8(buf, stream + 3)
    let name = ''
    if (shapeOk && nameLength >= 1 && nameLength <= LIMITS.nameChars) {
      let got = 0
      for (let j = i + 2; j <= last && got < nameLength; j++) {
        for (let k = 0; k < 15 && got < nameLength; k++, got++) name += String.fromCharCode(u16(buf, j * ENTRY + 2 + k * 2))
      }
    }
    const structureOk = shapeOk && nameLength >= 1 && nameLength <= LIMITS.nameChars && secondary === 1 + ceilDiv(nameLength, 15)
    const path = folderPath ? `${folderPath}/${name}` : name
    const checksumOk = sum === u16(buf, o + 2)
    if (!checksumOk) findings.add('entry-checksum', path || where)
    if (!structureOk) findings.add('entry-structure', path || where)
    records.push({
      path,
      name,
      isFolder: (u16(buf, o + 4) & 0x10) !== 0,
      first: u32(buf, stream + 20),
      dataLength: u64(buf, stream + 24),
      validLength: u64(buf, stream + 8),
      noFatChain: (u8(buf, stream + 1) & 0x02) !== 0,
      storedHash: u16(buf, stream + 4),
      checksumOk,
      structureOk,
      modifiedRaw: u32(buf, o + 12),
      modifiedTen: u8(buf, o + 22),
      modifiedOffset: u8(buf, o + 23)
    })
    if (records.length > LIMITS.files + LIMITS.folders) throw new Stopped('limit', `This card has more than ${LIMITS.files.toLocaleString('en-GB')} files.`)
    i = last + 1
  }
  return { records, bitmap, upcase }
}

// ---- The check ----

export async function checkExfat(source: ByteSource, options: CheckOptions = {}): Promise<ExfatCheck> {
  const now = options.now ?? (() => Date.now())
  const started = now()
  const findings = new Collector()
  const state = { files: 0, folders: 0, clustersUsed: 0, clusterCount: 0, dirty: false }
  const finish = (stop: Stop | null, stopReason: string | null): ExfatCheck => buildResult(findings.list(), stop, stopReason, { ...state, elapsedMs: now() - started })

  try {
    const boot = await readBoot(source)
    if (!boot.ok) {
      if (boot.damaged) {
        findings.add('boot-damaged', null)
        return finish('unreadable', capital(boot.reason))
      }
      return finish('not-exfat', capital(boot.reason))
    }
    const geo = boot.geo
    state.clusterCount = geo.clusterCount
    if (boot.copy === 'backup') findings.add('boot-copy', null)
    if (geo.volumeBytes > source.size) throw new Stopped('unreadable', 'The card holds less data than its file system says.')
    state.dirty = (geo.volumeFlags & 0x02) !== 0
    if (state.dirty) findings.add('dirty', null)
    if ((geo.volumeFlags & 0x04) !== 0) findings.add('media-failure', null)

    const volume = new Volume(source, geo)
    const bitmapBytes = ceilDiv(geo.clusterCount, 8)
    const claimed = new Uint8Array(bitmapBytes)
    const reportProgress = (done: number) => {
      try {
        options.progress?.(Math.min(done, geo.clusterCount), geo.clusterCount)
      } catch {
        // A broken progress callback must not stop the check.
      }
    }

    // 1. The root folder: find the bitmap and up-case table. Nothing is claimed yet.
    const rootChain = await volume.chain(geo.rootCluster, options.signal)
    if (rootChain.problem) throw new Stopped('unreadable', 'The root folder of the card is damaged, so the check cannot go on.')
    const rootBytes = rootChain.clusters.length * geo.clusterBytes
    const root = await readFolder(volume, '', geo.rootCluster, rootBytes, false, true, findings, options.signal)
    if (!root.bitmap) throw new Stopped('unreadable', 'The card has no record of which space is free, so the check cannot go on.')
    if (root.bitmap.dataLength < bitmapBytes) findings.add('bitmap-damaged', null)
    const bitmapRun = await readRun(volume, root.bitmap.first, Math.min(root.bitmap.dataLength, bitmapBytes), false, options.signal)
    if (bitmapRun.problem || bitmapRun.bytes.length < bitmapBytes) {
      throw new Stopped('unreadable', "The card's record of which space is free could not be read in full.")
    }
    const bitmap = bitmapRun.bytes

    let upcase = decodeUpcase(new Uint8Array(0))
    if (!root.upcase || root.upcase.dataLength === 0 || root.upcase.dataLength > LIMITS.upcaseBytes) {
      findings.add('upcase-damaged', null)
    } else {
      const table = await readRun(volume, root.upcase.first, root.upcase.dataLength, false, options.signal)
      if (table.problem) findings.add('upcase-damaged', null)
      else {
        if (checksumOfBytes(table.bytes) !== root.upcase.checksum) findings.add('upcase-damaged', null)
        upcase = decodeUpcase(table.bytes)
      }
    }

    // 2. Claims. Every cluster a chain uses is marked here, and checked against the bitmap.
    const ownerFlag = new Set<number>() // owner index for each free-marked cluster
    const dupClusters = new Set<number>()
    let dupEvents = 0
    let claimsSeen = 0
    let freeMarked = 0

    const claim = (c: number, owner: number): void => {
      if (bitGet(claimed, c - 2)) {
        dupEvents++
        if (dupClusters.size < 100_000) dupClusters.add(c)
      } else {
        bitSet(claimed, c - 2)
        state.clustersUsed++
      }
      if (!bitGet(bitmap, c - 2)) {
        freeMarked++
        ownerFlag.add(owner)
      }
      if ((++claimsSeen & 0xffff) === 0) reportProgress(state.clustersUsed)
    }

    const claimRecord = async (record: FileRecord, owner: number): Promise<void> => {
      if (record.dataLength === 0) return
      if (record.first === 0) {
        findings.add('leaves-partition', record.path)
        return
      }
      if (record.dataLength > geo.volumeBytes) {
        findings.add('leaves-partition', record.path)
        return
      }
      if (record.validLength > record.dataLength) findings.add('valid-length', record.path)
      const needed = clustersFor(record.dataLength, geo.clusterBytes)
      if (record.noFatChain) {
        if (!volume.inRange(record.first) || record.first + needed - 1 > geo.clusterCount + 1) {
          findings.add('leaves-partition', record.path)
          return
        }
        for (let k = 0; k < needed; k++) claim(record.first + k, owner)
        return
      }
      const chain = await volume.chain(record.first, options.signal)
      const kind: Partial<Record<'loop' | 'short' | 'leaves' | 'bad' | 'free', FindingKind>> = {
        loop: 'loop',
        leaves: 'leaves-partition',
        bad: 'bad-cluster',
        short: 'chain-short',
        free: 'chain-short'
      }
      if (chain.problem === 'loop' || chain.problem === 'leaves') {
        findings.add(kind[chain.problem] as FindingKind, record.path)
        return
      }
      for (const c of chain.clusters) claim(c, owner)
      if (chain.problem) findings.add(kind[chain.problem] as FindingKind, record.path)
      else if (chain.clusters.length < needed) findings.add('chain-short', record.path)
    }

    const folderQueue: FileRecord[] = []
    const seenFolders = new Set<number>([geo.rootCluster])
    const allRecords: FileRecord[] = []
    const rootRecord: FileRecord = {
      path: '[root folder]',
      name: '',
      isFolder: true,
      first: geo.rootCluster,
      dataLength: rootBytes,
      validLength: rootBytes,
      noFatChain: false,
      storedHash: 0,
      checksumOk: true,
      structureOk: true,
      modifiedRaw: 0,
      modifiedTen: 0,
      modifiedOffset: 0
    }
    const system: FileRecord[] = [rootRecord, sysRecord('[allocation bitmap]', root.bitmap), ...(root.upcase ? [sysRecord('[up-case table]', root.upcase)] : [])]
    for (const r of system) {
      allRecords.push(r)
      await claimRecord(r, allRecords.length - 1)
    }

    // 3. Each folder, breadth first. Names are compared with the table, after it is known.
    const processFolderRecords = async (records: FileRecord[]): Promise<void> => {
      const names = new Set<string>()
      for (const r of records) {
        if (options.signal?.aborted) throw new Stopped('cancelled', 'Stopped.')
        if (r.isFolder) state.folders++
        else state.files++
        if (state.files > LIMITS.files) throw new Stopped('limit', `This card has more than ${LIMITS.files.toLocaleString('en-GB')} files.`)
        if (state.folders > LIMITS.folders) throw new Stopped('limit', `This card has more than ${LIMITS.folders.toLocaleString('en-GB')} folders.`)
        if (r.structureOk && r.checksumOk && nameHashOf(r.name, upcase) !== r.storedHash) findings.add('entry-checksum', r.path)
        const key = upcaseName(r.name, upcase)
        if (key.length > 0 && names.has(key)) findings.add('duplicate-name', r.path)
        else names.add(key)
        allRecords.push(r)
        await claimRecord(r, allRecords.length - 1)
        if (r.isFolder) {
          // A folder that is listed twice would be read twice, so only the first is read.
          if (r.first !== 0 && seenFolders.has(r.first)) continue
          if (r.first !== 0) seenFolders.add(r.first)
          folderQueue.push(r)
        }
      }
    }

    await processFolderRecords(root.records)
    for (let q = 0; q < folderQueue.length; q++) {
      const folder = folderQueue[q] as FileRecord
      if (options.signal?.aborted) throw new Stopped('cancelled', 'Stopped.')
      if (folder.dataLength === 0 || folder.first === 0) continue
      const sub = await readFolder(volume, folder.path, folder.first, folder.dataLength, folder.noFatChain, false, findings, options.signal)
      await processFolderRecords(sub.records)
    }

    // 4. Cross-linked clusters: a second pass names the files that use them. Only when there are any.
    if (dupEvents > 0) {
      findings.add('cross-linked', null, dupEvents)
      for (const r of allRecords) {
        if (r.dataLength === 0 || r.first === 0) continue
        const needed = clustersFor(r.dataLength, geo.clusterBytes)
        const chain = r.noFatChain
          ? Array.from({ length: needed }, (_, k) => r.first + k)
          : (await volume.chain(r.first, options.signal)).clusters
        if (chain.some((c) => dupClusters.has(c))) findings.add('cross-linked', r.path, 0)
      }
    }
    // Free-marked clusters: the files that use them are named.
    if (freeMarked > 0) {
      findings.add('free-but-used', null, freeMarked)
      for (const idx of ownerFlag) findings.add('free-but-used', (allRecords[idx] as FileRecord).path, 0)
    }

    // 5. Used in the bitmap but owned by nobody: a note only.
    let unowned = 0
    for (let c = 2; c <= geo.clusterCount + 1; c++) if (bitGet(bitmap, c - 2) && !bitGet(claimed, c - 2)) unowned++
    if (unowned > 0) findings.add('unowned-used', null, unowned)

    reportProgress(geo.clusterCount)
    return finish(null, null)
  } catch (error) {
    if (error instanceof Stopped) return finish(error.stop, error.reason)
    return finish('unreadable', "The card couldn't be read in full.")
  }
}

function sysRecord(path: string, entry: SystemEntry): FileRecord {
  return {
    path,
    name: '',
    isFolder: false,
    first: entry.first,
    dataLength: entry.dataLength,
    validLength: entry.dataLength,
    noFatChain: false,
    storedHash: 0,
    checksumOk: true,
    structureOk: true,
    modifiedRaw: 0,
    modifiedTen: 0,
    modifiedOffset: 0
  }
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * Turns the findings into a verdict. Runs once, after all reading. A stop never makes "fine": it makes "couldn't check",
 * unless a serious finding was already seen, which is a fact about the card.
 */
function buildResult(
  findings: Finding[],
  stop: Stop | null,
  stopReason: string | null,
  state: { files: number; folders: number; clustersUsed: number; clusterCount: number; dirty: boolean; elapsedMs: number }
): ExfatCheck {
  const serious = findings.some((f) => SERIOUS.has(f.kind))
  const verdict: Verdict = serious ? 'dont-write' : stop !== null ? 'could-not-check' : 'fine'
  const lines: string[] = []
  for (const f of findings) {
    const affected =
      f.paths.length > 0 ? ` Affected: ${f.paths.join(', ')}${f.pathCount > f.paths.length ? ` and ${f.pathCount - f.paths.length} more` : ''}.` : ''
    lines.push(`${f.sentence}${affected}`)
  }
  if (stopReason !== null && stop !== null) lines.push(`Couldn't check everything. ${stopReason}`)
  let headline: string
  if (verdict === 'dont-write') {
    headline = "Don't write to this card: back up first."
    lines.push('Your handheld may refuse to save on this card. Don\'t repair it yet.')
  } else if (verdict === 'could-not-check') {
    headline = "Couldn't check this card."
  } else {
    headline = 'No problems found in how this card keeps its files.'
  }
  return {
    verdict,
    headline,
    lines,
    findings,
    stop,
    stopReason,
    files: state.files,
    folders: state.folders,
    clustersUsed: state.clustersUsed,
    clusterCount: state.clusterCount,
    dirty: state.dirty,
    elapsedMs: state.elapsedMs
  }
}
