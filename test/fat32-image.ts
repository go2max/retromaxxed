/**
 * Builds small FAT32 volumes in memory for tests, laid out as Microsoft's FAT specification describes: 512-byte
 * sectors, one sector per cluster, two FAT copies, the root in cluster 2, long names as LFN entries. Tests only.
 *
 * Deletion is done the way Windows does it: the entries' first byte becomes 0xE5, and the caller chooses whether
 * the file's FAT chain is cleared (the usual case) or kept.
 */
export const FAT_BPS = 512

export interface Fat32File {
  first: number
  clusters: number[]
  /** Absolute byte offsets of the entries that describe it: its long-name entries, then the short entry. */
  entryOffsets: number[]
}

export interface Fat32Image {
  bytes: Uint8Array
  dataOffset: number
  clusterCount: number
  clusterOffset(cluster: number): number
  setFat(cluster: number, value: number): void
  fatAt(cluster: number): number
  /** Reserves `count` clusters that follow the last one used, and chains them. */
  allocate(count: number): number[]
  addFile(dirCluster: number, longName: string, data: Uint8Array, options?: { clusters?: number[]; shortOnly?: boolean }): Fat32File
  addDir(parentCluster: number, longName: string): Fat32File
  /** Marks a file deleted the way Windows does. `clearChain` also zeroes its FAT entries. */
  markDeleted(file: Fat32File, clearChain: boolean): void
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0x7f)

/** The 8-bit checksum of an 11-byte short name, which every long-name entry carries (FAT specification). */
export function shortNameChecksum(name11: Uint8Array): number {
  let sum = 0
  for (const b of name11) sum = (((sum & 1) << 7) + (sum >> 1) + b) & 0xff
  return sum
}

/** An 8.3 name written as 11 bytes: base padded to 8, extension padded to 3, upper case. */
export function shortName83(base: string, ext: string): Uint8Array {
  const out = new Uint8Array(11).fill(0x20)
  out.set(ascii(base.toUpperCase().slice(0, 8)), 0)
  out.set(ascii(ext.toUpperCase().slice(0, 3)), 8)
  return out
}

const LFN_SLOTS = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]

function lfnEntries(longName: string, check: number): Uint8Array[] {
  const units = Array.from(longName, (ch) => ch.charCodeAt(0))
  const count = Math.ceil(units.length / 13)
  const out: Uint8Array[] = []
  for (let seq = count; seq >= 1; seq--) {
    const e = new Uint8Array(32)
    e[0] = seq | (seq === count ? 0x40 : 0)
    e[11] = 0x0f
    e[13] = check
    for (let k = 0; k < 13; k++) {
      const idx = (seq - 1) * 13 + k
      const code = idx < units.length ? (units[idx] as number) : idx === units.length ? 0 : 0xffff
      e[LFN_SLOTS[k] as number] = code & 0xff
      e[(LFN_SLOTS[k] as number) + 1] = code >> 8
    }
    out.push(e)
  }
  return out
}

/** Builds a FAT32 volume with `clusterCount` data clusters (at least 65525, the FAT32 minimum). */
export function makeFat32(clusterCount = 66_000): Fat32Image {
  const fatSectors = Math.ceil(((clusterCount + 2) * 4) / FAT_BPS)
  const reserved = 32
  const dataSector = reserved + 2 * fatSectors
  const total = dataSector + clusterCount
  const bytes = new Uint8Array(total * FAT_BPS)
  const dv = new DataView(bytes.buffer)
  bytes.set(ascii('MSWIN4.1'), 3)
  dv.setUint16(11, FAT_BPS, true)
  bytes[13] = 1
  dv.setUint16(14, reserved, true)
  bytes[16] = 2
  bytes[21] = 0xf8
  dv.setUint32(32, total, true)
  dv.setUint32(36, fatSectors, true)
  dv.setUint32(44, 2, true)
  dv.setUint16(48, 1, true)
  bytes.set(ascii('FAT32   '), 82)
  bytes[510] = 0x55
  bytes[511] = 0xaa

  const fatBase = (copy: number) => (reserved + copy * fatSectors) * FAT_BPS
  const setFat = (cluster: number, value: number): void => {
    for (let copy = 0; copy < 2; copy++) dv.setUint32(fatBase(copy) + cluster * 4, value >>> 0, true)
  }
  const fatAt = (cluster: number): number => dv.getUint32(fatBase(0) + cluster * 4, true) & 0x0fffffff
  const EOC = 0x0fffffff
  setFat(0, 0x0ffffff8)
  setFat(1, EOC)
  setFat(2, EOC)
  let nextFree = 3
  const clusterOffset = (c: number): number => (dataSector + (c - 2)) * FAT_BPS

  const chainOf = (clusters: number[]): void => {
    clusters.forEach((c, i) => setFat(c, i + 1 < clusters.length ? (clusters[i + 1] as number) : EOC))
  }
  const allocate = (count: number): number[] => {
    const out = Array.from({ length: count }, (_, k) => nextFree + k)
    nextFree += count
    chainOf(out)
    return out
  }

  /** Writes entries into the first free slot of a one-cluster directory. */
  const putEntries = (dirCluster: number, entries: Uint8Array[]): number[] => {
    const base = clusterOffset(dirCluster)
    let slot = 0
    while (slot < FAT_BPS / 32 && (bytes[base + slot * 32] ?? 0) !== 0) slot++
    if (slot + entries.length > FAT_BPS / 32) throw new Error('directory cluster is full (test builder)')
    return entries.map((e, k) => {
      const at = base + (slot + k) * 32
      bytes.set(e, at)
      return at
    })
  }

  const shortEntry = (name11: Uint8Array, attr: number, first: number, size: number): Uint8Array => {
    const e = new Uint8Array(32)
    e.set(name11, 0)
    e[11] = attr
    const edv = new DataView(e.buffer)
    // 2026-12-20 18:33:00, the same date the sample cards use.
    edv.setUint16(22, (18 << 11) | (33 << 5), true)
    edv.setUint16(24, ((2026 - 1980) << 9) | (12 << 5) | 20, true)
    edv.setUint16(20, (first >>> 16) & 0xffff, true)
    edv.setUint16(26, first & 0xffff, true)
    edv.setUint32(28, size, true)
    return e
  }

  const addFile = (dirCluster: number, longName: string, data: Uint8Array, options: { clusters?: number[]; shortOnly?: boolean } = {}): Fat32File => {
    const count = Math.ceil(data.length / FAT_BPS)
    const clusters = options.clusters ?? (count > 0 ? allocate(count) : [])
    if (options.clusters) chainOf(options.clusters)
    clusters.forEach((c, i) => {
      const part = data.subarray(i * FAT_BPS, (i + 1) * FAT_BPS)
      bytes.set(part, clusterOffset(c))
    })
    const base = (longName.split('.')[0] ?? longName).slice(0, 8)
    const ext = longName.includes('.') ? (longName.split('.').pop() ?? '') : ''
    const name11 = shortName83(base.replace(/[^A-Za-z0-9]/g, '') || 'FILE', ext)
    const lfn = lfnEntries(longName, shortNameChecksum(name11))
    const entries = [...(options.shortOnly ? [] : lfn), shortEntry(name11, 0x20, clusters[0] ?? 0, data.length)]
    return { first: clusters[0] ?? 0, clusters, entryOffsets: putEntries(dirCluster, entries) }
  }

  const addDir = (parentCluster: number, longName: string): Fat32File => {
    const [cluster] = allocate(1)
    const c = cluster as number
    const dirBase = clusterOffset(c)
    const dot = shortName83('.', '')
    const dotdot = shortName83('..', '')
    bytes.set(shortEntry(dot, 0x10, c, 0), dirBase)
    bytes.set(shortEntry(dotdot, 0x10, 0, 0), dirBase + 32)
    const name11 = shortName83(longName.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || 'DIR', '')
    const lfn = lfnEntries(longName, shortNameChecksum(name11))
    const entries = [...lfn, shortEntry(name11, 0x10, c, 0)]
    return { first: c, clusters: [c], entryOffsets: putEntries(parentCluster, entries) }
  }

  const markDeleted = (file: Fat32File, clearChain: boolean): void => {
    for (const at of file.entryOffsets) bytes[at] = 0xe5
    if (clearChain) for (const c of file.clusters) setFat(c, 0)
  }

  return {
    bytes,
    dataOffset: dataSector * FAT_BPS,
    clusterCount,
    clusterOffset,
    setFat,
    fatAt,
    allocate,
    addFile: (dirCluster, longName, data, options) => addFile(dirCluster, longName, data, options),
    addDir,
    markDeleted
  }
}
