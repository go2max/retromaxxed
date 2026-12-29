/**
 * Makes an empty exFAT volume as a list of byte pieces, for a partition of a known size at a known start sector.
 * Pure: no disk, no device, no paths. The helper writes the pieces; this file only says what they are.
 *
 * Layout and field offsets follow Microsoft's "exFAT file system specification" (Microsoft Learn, Win32 apps,
 * file I/O): section 3 (boot sector and its checksum), 4 (FAT), 6 (directory entries), 7 (allocation bitmap and
 * up-case table). exfat-check.ts reads the same sections, and the tests check our output with it and with
 * fsck.exfat -n.
 *
 * Choices, all written down so they can be checked:
 * - 512-byte sectors. Cluster size from clusterBytesFor(): 4 KB up to 256 MB, 32 KB up to 32 GB, 128 KB above.
 * - FAT and cluster heap start on a 4 MB boundary of the card (absolute sector, not relative to the volume).
 * - The volume fills the whole partition. The last few sectors that don't make a whole cluster are left unused.
 * - The up-case table is made here from the Unicode upper-case mapping of each 16-bit code unit (JavaScript's
 * toUpperCase), then stored in the compressed form from the specification. It is therefore not byte-for-byte
 * the table mkfs.exfat writes; both are valid, and the tests say which fields match.
 *
 * Pieces: the two boot regions, the whole FAT (its unused tail is written as zeros, so no old data is seen as
 * used), and the used clusters of the heap (bitmap, up-case table, root folder), each padded to a full cluster
 * with zeros. Nothing else is listed, so the rest of the heap is left alone by the writer, as the free-cluster
 * bitmap says it should be.
 */

export const SECTOR = 512
const ALIGN_BYTES = 4 * 1024 * 1024
const ALIGN_SECTORS = ALIGN_BYTES / SECTOR
/** First sector of the FAT in the volume: the boot regions take 24 sectors (main and backup). */
const FAT_MIN_SECTOR = 24
const FAT_ENTRY = 4
const UPCASE_UNITS = 0x10000
const MAX_CLUSTERS = 2 ** 32 - 11
export const MIN_VOLUME_BYTES = 16 * 1024 * 1024
export const MAX_VOLUME_BYTES = 2 * 1024 ** 4
export const DEFAULT_LABEL = 'EASYROMS'

export type ExfatMakeReason = 'bad-size' | 'bad-start' | 'too-small' | 'too-large' | 'bad-label' | 'bad-serial'

export class ExfatMakeError extends Error {
  constructor(readonly reason: ExfatMakeReason, message: string) {
    super(message)
    this.name = 'ExfatMakeError'
  }
}

export interface ExfatMakeOptions {
  /** Size of the partition in bytes. A multiple of 512, from 16 MB to 2 TB. */
  sizeBytes: number
  /** First sector of the partition on its card. Used only to place the FAT and heap on 4 MB boundaries. */
  startSector: number
  /** Volume label: 1 to 11 characters, none of \ / : * ? " < > | or control characters. Default EASYROMS. */
  label?: string
  /** Volume serial, 0 to 2^32-1. Random when not given. Inject it in tests. */
  serial?: number
  /** Random source for the serial. Default crypto.getRandomValues. */
  random?: () => number
}

/** One piece of bytes to write, at an offset counted from the start of the partition. */
export interface ExfatPiece {
  offset: number
  bytes: Uint8Array
}

/** Every number the volume was made with. The job digest covers these, so the helper can check them again. */
export interface ExfatGeometry {
  sizeBytes: number
  startSector: number
  volumeSectors: number
  clusterBytes: number
  sectorsPerCluster: number
  fatOffsetSectors: number
  fatLengthSectors: number
  heapOffsetSectors: number
  clusterCount: number
  rootCluster: number
  bitmapCluster: number
  bitmapBytes: number
  upcaseCluster: number
  upcaseBytes: number
  upcaseChecksum: number
  label: string
  serial: number
  percentInUse: number
}

export interface ExfatVolume {
  geometry: ExfatGeometry
  pieces: ExfatPiece[]
  /** Total bytes in the pieces. Everything else on the partition is left alone. */
  writtenBytes: number
}

/**
 * Cluster size from the Windows formatting guidance: up to 256 MB 4 KB, up to 32 GB 32 KB, above 32 GB 128 KB.
 * The brief's rule is "128 KB above 32 GB". Small volumes use 4 KB so that they still have enough clusters.
 */
export function clusterBytesFor(sizeBytes: number): number {
  if (sizeBytes <= 256 * 1024 * 1024) return 4 * 1024
  if (sizeBytes <= 32 * 1024 ** 3) return 32 * 1024
  return 128 * 1024
}

const roundUp = (value: number, step: number): number => Math.ceil(value / step) * step

/** Boot-sector checksum (section 3.4) of a run of bytes. Rotate right by one, then add each byte. */
export function exfatChecksum(bytes: Uint8Array, skip: ReadonlySet<number> = new Set()): number {
  let sum = 0
  for (let i = 0; i < bytes.length; i++) {
    if (skip.has(i)) continue
    sum = ((sum >>> 1) | ((sum & 1) << 31)) >>> 0
    sum = (sum + (bytes[i] ?? 0)) >>> 0
  }
  return sum
}

/**
 * The up-case table as 65,536 code units, built from JavaScript's upper-case mapping of each code unit. A unit
 * whose upper case is not one unit maps to itself, as the specification's rule for such characters allows.
 */
export function buildUpcaseUnits(): Uint16Array {
  const table = new Uint16Array(UPCASE_UNITS)
  for (let c = 0; c < UPCASE_UNITS; c++) {
    const upper = String.fromCharCode(c).toUpperCase()
    table[c] = upper.length === 1 ? upper.charCodeAt(0) : c
  }
  return table
}

/**
 * Compressed form (section 7.2.3): a run of identity mappings is written as 0xFFFF followed by the run length.
 * Every identity run uses the marker, even one unit long, so a real 0xFFFF value can never be read as a marker.
 */
export function compressUpcase(units: Uint16Array): Uint16Array {
  const out: number[] = []
  let i = 0
  while (i < units.length) {
    if (units[i] === i) {
      let j = i
      while (j < units.length && units[j] === j && j - i < 0xffff) j++
      out.push(0xffff, j - i)
      i = j
    } else {
      out.push(units[i] ?? 0)
      i++
    }
  }
  return Uint16Array.from(out)
}

function bytesOfUnits(units: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(units.length * 2)
  for (let i = 0; i < units.length; i++) {
    const v = units[i] ?? 0
    bytes[i * 2] = v & 0xff
    bytes[i * 2 + 1] = v >>> 8
  }
  return bytes
}

function validateOptions(o: ExfatMakeOptions): { label: string; serial: number } {
  if (!Number.isSafeInteger(o.sizeBytes) || o.sizeBytes <= 0 || o.sizeBytes % SECTOR !== 0) {
    throw new ExfatMakeError('bad-size', 'The size must be a whole number of 512-byte sectors.')
  }
  if (o.sizeBytes < MIN_VOLUME_BYTES) throw new ExfatMakeError('too-small', 'The volume is smaller than 16 MB.')
  if (o.sizeBytes > MAX_VOLUME_BYTES) throw new ExfatMakeError('too-large', 'The volume is larger than 2 TB.')
  if (!Number.isSafeInteger(o.startSector) || o.startSector < 0) {
    throw new ExfatMakeError('bad-start', 'The start sector must be a whole number, 0 or more.')
  }
  const label = o.label ?? DEFAULT_LABEL
  // The forbidden set is the one the specification gives for file names and labels.
  if (label.length < 1 || label.length > 11 || /[\\/:*?"<>|\u0000-\u001f]/.test(label)) {
    throw new ExfatMakeError('bad-label', 'The label must be 1 to 11 characters, without \\ / : * ? " < > | or control characters.')
  }
  const serial = o.serial ?? randomSerial(o.random)
  if (!Number.isSafeInteger(serial) || serial < 0 || serial > 0xffffffff) {
    throw new ExfatMakeError('bad-serial', 'The serial must fit in 32 bits.')
  }
  return { label, serial }
}

function randomSerial(random?: () => number): number {
  if (random) return Math.floor(random()) >>> 0
  const buf = new Uint32Array(1)
  globalThis.crypto.getRandomValues(buf)
  return buf[0] ?? 0
}

/** Works out where everything goes. Same inputs always give the same geometry. */
export function planExfat(o: ExfatMakeOptions): ExfatGeometry {
  const { label, serial } = validateOptions(o)
  const volumeSectors = o.sizeBytes / SECTOR
  const clusterBytes = clusterBytesFor(o.sizeBytes)
  const spc = clusterBytes / SECTOR

  // The FAT starts at the first 4 MB boundary after the boot regions. It is one sector-run long enough for
  // every cluster. The heap then starts at the next 4 MB boundary. The cluster count depends on the heap start
  // and the heap start depends on the FAT length, so the sizes are worked out again until they stop changing.
  const fatOffset = roundUp(o.startSector + FAT_MIN_SECTOR, ALIGN_SECTORS) - o.startSector
  let clusterCount = Math.floor((volumeSectors - fatOffset) / spc)
  let fatLength = 0
  let heapOffset = 0
  for (let round = 0; round < 20; round++) {
    fatLength = Math.ceil(((clusterCount + 2) * FAT_ENTRY) / SECTOR)
    heapOffset = roundUp(o.startSector + fatOffset + fatLength, ALIGN_SECTORS) - o.startSector
    const next = Math.floor((volumeSectors - heapOffset) / spc)
    if (next === clusterCount) break
    clusterCount = next
  }
  if (clusterCount > MAX_CLUSTERS) throw new ExfatMakeError('too-large', 'Too many clusters for exFAT.')

  const bitmapBytes = Math.ceil(clusterCount / 8)
  const upcaseCompressed = compressUpcase(buildUpcaseUnits())
  const upcaseBytesLen = upcaseCompressed.length * 2
  const bitmapClusters = Math.ceil(bitmapBytes / clusterBytes)
  const upcaseClusters = Math.ceil(upcaseBytesLen / clusterBytes)
  const needed = bitmapClusters + upcaseClusters + 1
  if (clusterCount < needed + 1) throw new ExfatMakeError('too-small', 'The volume is too small for the exFAT structures.')

  const bitmapCluster = 2
  const upcaseCluster = bitmapCluster + bitmapClusters
  const rootCluster = upcaseCluster + upcaseClusters
  const used = rootCluster - 2 + 1
  const percentInUse = Math.floor((used * 100) / clusterCount)

  const upcaseChecksum = exfatChecksum(bytesOfUnits(upcaseCompressed))

  return {
    sizeBytes: o.sizeBytes,
    startSector: o.startSector,
    volumeSectors,
    clusterBytes,
    sectorsPerCluster: spc,
    fatOffsetSectors: fatOffset,
    fatLengthSectors: fatLength,
    heapOffsetSectors: heapOffset,
    clusterCount,
    rootCluster,
    bitmapCluster,
    bitmapBytes,
    upcaseCluster,
    upcaseBytes: upcaseBytesLen,
    upcaseChecksum,
    label,
    serial,
    percentInUse: Math.min(percentInUse, 100)
  }
}

function putU(b: Uint8Array, at: number, value: number | bigint, bytes: number): void {
  let v = BigInt(value)
  for (let i = 0; i < bytes; i++) {
    b[at + i] = Number(v & 0xffn)
    v >>= 8n
  }
}

/** The 12 sectors of one boot region (sectors 0 to 11), with the checksum sector last. */
function bootRegion(g: ExfatGeometry): Uint8Array {
  const region = new Uint8Array(12 * SECTOR)
  const s = region.subarray(0, SECTOR)
  s.set([0xeb, 0x76, 0x90], 0)
  s.set(Array.from('EXFAT   ', (c) => c.charCodeAt(0)), 3)
  putU(s, 64, g.startSector, 8)
  putU(s, 72, g.volumeSectors, 8)
  putU(s, 80, g.fatOffsetSectors, 4)
  putU(s, 84, g.fatLengthSectors, 4)
  putU(s, 88, g.heapOffsetSectors, 4)
  putU(s, 92, g.clusterCount, 4)
  putU(s, 96, g.rootCluster, 4)
  putU(s, 100, g.serial, 4)
  s[104] = 0x00 // minor version 0
  s[105] = 0x01 // major version 1 (FileSystemRevision 1.00)
  s[106] = 0 // VolumeFlags: clean, first FAT active
  s[107] = 0
  s[108] = 9 // 2^9 = 512 bytes per sector
  s[109] = Math.log2(g.sectorsPerCluster)
  s[110] = 1 // one FAT
  s[111] = 0x80 // drive select
  s[112] = g.percentInUse
  s[510] = 0x55
  s[511] = 0xaa
  // Extended boot sectors 1 to 8: nothing but the signature, which must end each one.
  for (let n = 1; n <= 8; n++) {
    const e = region.subarray(n * SECTOR, (n + 1) * SECTOR)
    e[510] = 0x55
    e[511] = 0xaa
  }
  // Sector 9 (OEM parameters) and 10 (reserved) stay zero.
  // Sector 11: the boot checksum, repeated to fill the sector. Bytes 106, 107 and 112 are left out of it.
  const sum = exfatChecksum(region.subarray(0, 11 * SECTOR), new Set([106, 107, 112]))
  const cs = region.subarray(11 * SECTOR, 12 * SECTOR)
  for (let i = 0; i < SECTOR; i += 4) putU(cs, i, sum, 4)
  return region
}

function fatBytes(g: ExfatGeometry, chains: Array<{ first: number; length: number }>): Uint8Array {
  const fat = new Uint8Array(g.fatLengthSectors * SECTOR)
  putU(fat, 0, 0xfffffff8, 4) // media descriptor entry
  putU(fat, 4, 0xffffffff, 4)
  for (const chain of chains) {
    for (let i = 0; i < chain.length; i++) {
      const cluster = chain.first + i
      putU(fat, cluster * FAT_ENTRY, i === chain.length - 1 ? 0xffffffff : cluster + 1, 4)
    }
  }
  return fat
}

function bitmapBytesOf(g: ExfatGeometry, usedClusters: number[]): Uint8Array {
  const bits = new Uint8Array(g.bitmapBytes)
  for (const cluster of usedClusters) {
    const i = cluster - 2
    bits[i >> 3] = (bits[i >> 3] ?? 0) | (1 << (i & 7))
  }
  return bits
}

function rootFolderCluster(g: ExfatGeometry): Uint8Array {
  const dir = new Uint8Array(g.clusterBytes)
  // Volume label entry (0x83): label length in characters, then the label as UTF-16LE.
  dir[0] = 0x83
  dir[1] = g.label.length
  for (let i = 0; i < g.label.length; i++) putU(dir, 2 + i * 2, g.label.charCodeAt(i), 2)
  // Allocation bitmap entry (0x81): first cluster and length in bytes.
  dir[32] = 0x81
  dir[33] = 0 // first bitmap
  putU(dir, 32 + 20, g.bitmapCluster, 4)
  putU(dir, 32 + 24, g.bitmapBytes, 8)
  // Up-case table entry (0x82): checksum, first cluster and length in bytes.
  dir[64] = 0x82
  putU(dir, 64 + 4, g.upcaseChecksum, 4)
  putU(dir, 64 + 20, g.upcaseCluster, 4)
  putU(dir, 64 + 24, g.upcaseBytes, 8)
  return dir
}

/** Makes the volume: the pieces to write, in order, plus the geometry they were made from. */
export function makeExfatVolume(o: ExfatMakeOptions): ExfatVolume {
  const g = planExfat(o)
  const upcase = compressUpcase(buildUpcaseUnits())
  const upcaseBytes = bytesOfUnits(upcase)
  const bitmapClusters = Math.ceil(g.bitmapBytes / g.clusterBytes)
  const upcaseClusters = Math.ceil(g.upcaseBytes / g.clusterBytes)

  const chains = [
    { first: g.bitmapCluster, length: bitmapClusters },
    { first: g.upcaseCluster, length: upcaseClusters },
    { first: g.rootCluster, length: 1 }
  ]
  const usedClusters: number[] = []
  for (const c of chains) for (let i = 0; i < c.length; i++) usedClusters.push(c.first + i)

  const region = bootRegion(g)
  const pieces: ExfatPiece[] = []
  const heapPiece = (cluster: number, data: Uint8Array): ExfatPiece => {
    const padded = new Uint8Array(Math.ceil(data.length / g.clusterBytes) * g.clusterBytes)
    padded.set(data, 0)
    return { offset: g.heapOffsetSectors * SECTOR + (cluster - 2) * g.clusterBytes, bytes: padded }
  }

  pieces.push({ offset: 0, bytes: region })
  pieces.push({ offset: 12 * SECTOR, bytes: region })
  pieces.push({ offset: g.fatOffsetSectors * SECTOR, bytes: fatBytes(g, chains) })
  pieces.push(heapPiece(g.bitmapCluster, bitmapBytesOf(g, usedClusters)))
  pieces.push(heapPiece(g.upcaseCluster, upcaseBytes))
  pieces.push(heapPiece(g.rootCluster, rootFolderCluster(g)))

  const writtenBytes = pieces.reduce((sum, p) => sum + p.bytes.length, 0)
  return { geometry: g, pieces, writtenBytes }
}
