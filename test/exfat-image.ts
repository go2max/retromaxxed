/**
 * Builds small exFAT volumes in memory for tests, laid out as Microsoft's exFAT specification describes (see
 * src/core/exfat-check.ts for the sections). The result is valid unless a test damages it, with the helpers at the end.
 *
 * 512-byte sectors, 4 KB clusters, one FAT, an up-case table written in compressed form (identity runs), both boot
 * regions. Names are written as given: the builder doesn't reject duplicates, so tests can make broken shapes.
 */
import type { ByteSource } from '../src/core/exfat-check'

export interface FileSpec {
  /** Path with "/" between folders. Folders are created as needed. */
  path: string
  /** Size in bytes. 0 makes an empty file with no clusters. */
  bytes: number
  /** Writes the NoFatChain flag, so the file's clusters are one run and the FAT is not read for them. */
  noFatChain?: boolean
}

export interface VolumeSpec {
  files?: FileSpec[]
  /** Folders to create even when they are empty. */
  folders?: string[]
  /** Clusters in the volume. Defaults to what is needed plus 64 free ones. */
  clusterCount?: number
}

export interface Built {
  bytes: Uint8Array
  clusterBytes: number
  fatOffset: number
  heapOffset: number
  bitmapOffset: number
  /** Absolute byte offset of the primary (0x85) entry of a file or folder. Undefined for an unknown path. */
  entryOf(path: string): number
  /** Clusters a file or folder uses, in chain order. */
  clustersOf(path: string): number[]
  offsetOfCluster(cluster: number): number
  /** Root folder's first cluster. */
  rootCluster: number
}

const SECTOR = 512
const SPC = 8
export const CLUSTER = SECTOR * SPC
const EOC = 0xffffffff

/** The case mapping the builder writes: ASCII a to z only. */
const upcaseChar = (code: number): number => (code >= 0x61 && code <= 0x7a ? code - 32 : code)

/** Up-case table, compressed: identity runs are written as FFFF followed by the run length. */
export function encodeUpcase(): Uint8Array {
  const values: number[] = []
  let c = 0
  while (c < 0x10000) {
    if (upcaseChar(c) === c) {
      let run = 0
      while (c < 0x10000 && upcaseChar(c) === c) {
        c++
        run++
      }
      values.push(0xffff, run)
    } else {
      values.push(upcaseChar(c))
      c++
    }
  }
  const out = new Uint8Array(values.length * 2)
  values.forEach((v, i) => {
    out[i * 2] = v & 0xff
    out[i * 2 + 1] = v >> 8
  })
  return out
}

const rotr32 = (x: number): number => ((x >>> 1) | ((x & 1) << 31)) >>> 0
const rotr16 = (x: number): number => ((x >>> 1) | ((x & 1) << 15)) & 0xffff

export function checksum32(bytes: Uint8Array): number {
  let sum = 0
  for (const b of bytes) sum = (rotr32(sum) + b) >>> 0
  return sum
}

export function nameHash(name: string): number {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    const c = upcaseChar(name.charCodeAt(i))
    hash = (rotr16(hash) + (c & 0xff)) & 0xffff
    hash = (rotr16(hash) + (c >> 8)) & 0xffff
  }
  return hash
}

interface Node {
  path: string
  name: string
  isFolder: boolean
  bytes: number
  children: Node[]
  clusters: number[]
  noFatChain?: boolean
}

function buildTree(spec: VolumeSpec): Node[] {
  const top: Node[] = []
  const folderAt = (siblings: Node[], parentPath: string, name: string): Node => {
    const path = parentPath ? `${parentPath}/${name}` : name
    let node = siblings.find((n) => n.isFolder && n.name === name)
    if (!node) {
      node = { path, name, isFolder: true, bytes: 0, children: [], clusters: [] }
      siblings.push(node)
    }
    return node
  }
  for (const folder of spec.folders ?? []) {
    let siblings = top
    let parent = ''
    for (const part of folder.split('/')) {
      const node = folderAt(siblings, parent, part)
      parent = node.path
      siblings = node.children
    }
  }
  for (const file of spec.files ?? []) {
    const parts = file.path.split('/')
    let siblings = top
    let parent = ''
    for (const part of parts.slice(0, -1)) {
      const node = folderAt(siblings, parent, part)
      parent = node.path
      siblings = node.children
    }
    const name = parts[parts.length - 1] as string
    siblings.push({ path: parent ? `${parent}/${name}` : name, name, isFolder: false, bytes: file.bytes, children: [], clusters: [], noFatChain: file.noFatChain })
  }
  return top
}

/** Entries a folder holds: a file set is primary, stream and one name entry per 15 characters. */
const entriesOf = (nodes: Node[]): number => nodes.reduce((n, c) => n + 2 + Math.max(1, Math.ceil(c.name.length / 15)), 0)
const clustersForEntries = (count: number): number => Math.max(1, Math.ceil((count * 32) / CLUSTER))
const dataClustersOf = (nodes: Node[]): number =>
  nodes.reduce((n, c) => n + (c.isFolder ? clustersForEntries(entriesOf(c.children)) + dataClustersOf(c.children) : Math.ceil(c.bytes / CLUSTER)), 0)

/** Builds the volume. Clusters go: bitmap, up-case table, root, then folders and files in tree order. */
export function buildVolume(spec: VolumeSpec = {}): Built {
  const tree = buildTree(spec)
  const upcase = encodeUpcase()
  const upcaseClusters = Math.ceil(upcase.length / CLUSTER)
  const rootCount = clustersForEntries(entriesOf(tree) + 2)
  const needed = 1 + upcaseClusters + rootCount + dataClustersOf(tree)
  const clusterCount = spec.clusterCount ?? needed + 64
  if (needed > clusterCount) throw new Error(`need ${needed} clusters, volume has ${clusterCount}`)

  const fatOffsetSectors = 24
  const fatLengthSectors = Math.ceil(((clusterCount + 2) * 4) / SECTOR)
  const heapSectors = Math.ceil((fatOffsetSectors + fatLengthSectors) / SPC) * SPC
  const volumeSectors = heapSectors + clusterCount * SPC
  const bytes = new Uint8Array(volumeSectors * SECTOR)
  const dv = new DataView(bytes.buffer)
  const fat = new Uint32Array(clusterCount + 2)
  fat[0] = 0xfffffff8
  fat[1] = EOC
  const offsetOf = (cluster: number) => heapSectors * SECTOR + (cluster - 2) * CLUSTER

  let next = 2
  const chain = (count: number): number[] => {
    const out: number[] = []
    for (let i = 0; i < count; i++) out.push(next++)
    out.forEach((c, i) => {
      fat[c] = i + 1 < out.length ? (out[i + 1] as number) : EOC
    })
    return out
  }

  // Clusters: bitmap, up-case table, root, then the tree.
  const bitmapBytes = Math.ceil(clusterCount / 8)
  const bitmapClusters = chain(Math.ceil(bitmapBytes / CLUSTER))
  const upcaseClusterList = chain(upcaseClusters)
  const rootClusters = chain(rootCount)
  const pathClusters = new Map<string, number[]>()
  const allocate = (nodes: Node[]): void => {
    for (const node of nodes) {
      if (node.isFolder) {
        node.clusters = chain(clustersForEntries(entriesOf(node.children)))
        pathClusters.set(node.path, node.clusters)
        allocate(node.children)
      } else {
        node.clusters = node.bytes > 0 ? chain(Math.ceil(node.bytes / CLUSTER)) : []
        pathClusters.set(node.path, node.clusters)
      }
    }
  }
  allocate(tree)

  for (let i = 0; i < upcase.length; i++) {
    const c = upcaseClusterList[Math.floor(i / CLUSTER)] as number
    bytes[offsetOf(c) + (i % CLUSTER)] = upcase[i] as number
  }

  // File data: a repeatable pattern per file.
  const writeData = (nodes: Node[]): void => {
    for (const node of nodes) {
      if (node.isFolder) writeData(node.children)
      else
        node.clusters.forEach((c, i) => {
          const len = Math.min(CLUSTER, node.bytes - i * CLUSTER)
          for (let k = 0; k < len; k++) bytes[offsetOf(c) + k] = (i * 7 + k * 13 + node.name.length) & 0xff
        })
    }
  }
  writeData(tree)

  // Entry sets. Each folder's entries go in its clusters; the root's go in rootClusters.
  const entryOfPath = new Map<string, number>()
  const writeEntries = (entries: Uint8Array[], clusters: number[]): void => {
    clusters.forEach((c, ci) => {
      const block = entries.slice(ci * (CLUSTER / 32), (ci + 1) * (CLUSTER / 32))
      block.forEach((e, k) => bytes.set(e, offsetOf(c) + k * 32))
    })
  }
  const setFor = (node: Node): Uint8Array[] => {
    const nameChars = Array.from({ length: node.name.length }, (_, k) => node.name.charCodeAt(k)) // UTF-16 units, emoji included
    const nameEntries = Math.max(1, Math.ceil(nameChars.length / 15))
    const contiguous = node.clusters.every((c, i) => c === (node.clusters[0] ?? 0) + i)
    const dataLength = node.isFolder ? CLUSTER * node.clusters.length : node.bytes
    const primary = new Uint8Array(32)
    primary[0] = 0x85
    primary[1] = 1 + nameEntries
    primary[4] = node.isFolder ? 0x10 : 0x20
    const stream = new Uint8Array(32)
    stream[0] = 0xc0
    stream[1] = 0x01 | (node.noFatChain && contiguous && node.clusters.length > 0 ? 0x02 : 0)
    stream[3] = nameChars.length
    dv32(stream, 4, nameHash(node.name), 2)
    dv64(stream, 8, dataLength)
    dv32(stream, 20, node.clusters[0] ?? 0, 4)
    dv64(stream, 24, dataLength)
    const out = [primary, stream]
    for (let k = 0; k < nameEntries; k++) {
      const e = new Uint8Array(32)
      e[0] = 0xc1
      for (let j = 0; j < 15; j++) {
        const ch = nameChars[k * 15 + j] ?? 0
        e[2 + j * 2] = ch & 0xff
        e[3 + j * 2] = ch >> 8
      }
      out.push(e)
    }
    const set = new Uint8Array(out.length * 32)
    out.forEach((e, i) => set.set(e, i * 32))
    setChecksum(set)
    return out.map((_, i) => set.subarray(i * 32, i * 32 + 32))
  }
  const folderEntries = (nodes: Node[], clusters: number[], extra: Uint8Array[] = []): void => {
    const all: Uint8Array[] = [...extra]
    for (const node of nodes) {
      const set = setFor(node)
      entryOfPath.set(node.path, 0)
      // Position is known once the folder's entries are laid out: record the index of its primary entry.
      ;(node as Node & { index?: number }).index = all.length
      all.push(...set)
      void set
    }
    // Offsets: each folder cluster holds CLUSTER/32 entries, starting at the first cluster.
    writeEntries(all, clusters)
    for (const node of nodes) {
      const index = (node as Node & { index?: number }).index as number
      const at = clusters[Math.floor(index / (CLUSTER / 32))] as number
      entryOfPath.set(node.path, offsetOf(at) + (index % (CLUSTER / 32)) * 32)
      if (node.isFolder) folderEntries(node.children, node.clusters)
    }
  }
  const rootExtra: Uint8Array[] = [new Uint8Array(32), new Uint8Array(32)]
  rootExtra[0]?.set([0x81], 0)
  dv32(rootExtra[0] as Uint8Array, 20, bitmapClusters[0] ?? 0, 4)
  dv64(rootExtra[0] as Uint8Array, 24, bitmapBytes)
  rootExtra[1]?.set([0x82], 0)
  dv32(rootExtra[1] as Uint8Array, 4, checksum32(upcase), 4)
  dv32(rootExtra[1] as Uint8Array, 20, upcaseClusterList[0] ?? 0, 4)
  dv64(rootExtra[1] as Uint8Array, 24, upcase.length)
  folderEntries(tree, rootClusters, rootExtra)

  // Boot sector and its checksum, written twice.
  const boot = new Uint8Array(SECTOR * 12)
  boot.set(new TextEncoder().encode('EXFAT   '), 3)
  const bdv = new DataView(boot.buffer)
  bdv.setBigUint64(72, BigInt(volumeSectors), true)
  bdv.setUint32(80, fatOffsetSectors, true)
  bdv.setUint32(84, fatLengthSectors, true)
  bdv.setUint32(88, heapSectors, true)
  bdv.setUint32(92, clusterCount, true)
  bdv.setUint32(96, rootClusters[0] ?? 0, true)
  bdv.setUint32(100, 0x12345678, true)
  bdv.setUint16(104, 0x0100, true)
  boot[108] = 9
  boot[109] = 3
  boot[110] = 1
  boot[111] = 0x80
  bdv.setUint16(510, 0xaa55, true)
  const sum = bootChecksum(boot)
  for (let i = 0; i < SECTOR; i += 4) bdv.setUint32(SECTOR * 11 + i, sum, true)
  bytes.set(boot, 0)
  bytes.set(boot, SECTOR * 12)

  // FAT, then the bitmap (bit 0 is cluster 2).
  fat.forEach((v, i) => dv.setUint32(fatOffsetSectors * SECTOR + i * 4, v, true))
  const bitmapOffset = offsetOf(bitmapClusters[0] ?? 2)
  for (let c = 2; c < next; c++) bytes[bitmapOffset + ((c - 2) >> 3)] = (bytes[bitmapOffset + ((c - 2) >> 3)] ?? 0) | (1 << ((c - 2) & 7))

  return {
    bytes,
    clusterBytes: CLUSTER,
    fatOffset: fatOffsetSectors * SECTOR,
    heapOffset: heapSectors * SECTOR,
    bitmapOffset,
    entryOf: (path) => entryOfPath.get(path) ?? -1,
    clustersOf: (path) => pathClusters.get(path) ?? [],
    offsetOfCluster: offsetOf,
    rootCluster: rootClusters[0] ?? 0
  }
}

function dv32(e: Uint8Array, o: number, v: number, n: number): void {
  for (let i = 0; i < n; i++) e[o + i] = Math.floor(v / 2 ** (8 * i)) & 0xff
}
function dv64(e: Uint8Array, o: number, v: number): void {
  dv32(e, o, v % 2 ** 32, 4)
  dv32(e, o + 4, Math.floor(v / 2 ** 32), 4)
}

function setChecksum(set: Uint8Array): void {
  let sum = 0
  for (let k = 0; k < set.length; k++) {
    if (k === 2 || k === 3) continue
    sum = (rotr16(sum) + (set[k] ?? 0)) & 0xffff
  }
  set[2] = sum & 0xff
  set[3] = sum >> 8
}

function bootChecksum(boot: Uint8Array): number {
  let sum = 0
  for (let i = 0; i < SECTOR * 11; i++) {
    if (i === 106 || i === 107 || i === 112) continue
    sum = (rotr32(sum) + (boot[i] ?? 0)) >>> 0
  }
  return sum
}

/** A source over bytes in memory. Reads past the end throw, as a real device would. */
export function bytesSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      if (offset < 0 || length < 0 || offset + length > bytes.length) throw new Error('read past the end')
      return bytes.slice(offset, offset + length)
    }
  }
}

/** Recomputes the checksum of the entry set whose primary entry is at `primary`, after a test changed a field. */
export function refreshSetChecksum(bytes: Uint8Array, primary: number): void {
  const count = (bytes[primary + 1] ?? 0) + 1
  setChecksum(bytes.subarray(primary, primary + count * 32))
}

/** Recomputes the boot checksum in both copies, after a test changed a field that the checksum covers. */
export function refreshBootChecksum(bytes: Uint8Array): void {
  const sum = bootChecksum(bytes.subarray(0, SECTOR * 12))
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const base of [0, SECTOR * 12]) {
    for (let i = 0; i < SECTOR; i += 4) dv.setUint32(base + SECTOR * 11 + i, sum, true)
  }
}
