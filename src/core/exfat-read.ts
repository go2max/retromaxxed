/**
 * Read-only reader for one exFAT partition: list folders, get file sizes and times, read a file as a stream.
 * It is for copying a card's files out, not for checking the card. The structure code (boot sector, FAT chains,
 * entry sets and their checksums, up-case names) is the same as in exfat-check.ts; this file adds the walk, the
 * streams, typed damage and the MBR lookup for a whole-card image.
 *
 * What it never does: write, repair, follow a link, or take a computer path from a caller other than the image path
 * given to openImagePartition. Names come from the card and are untrusted text.
 *
 * Damage never stops the read. A bad entry set, a chain with a loop, two files on the same space, a chain that ends
 * early or a folder that ends early comes back as a `damaged` entry with its path and a reason. Everything else stays
 * readable. A file whose chain goes bad while it is being read throws `ExfatDamagedError` after the good bytes, so a
 * copy can say "couldn't read it whole" and never write a partial file as if it were whole.
 */
import { Collector, readBoot, readFolder, Stopped, Volume, type ByteSource, type FileRecord, type Geometry } from './exfat-check'
import { openReadOnly } from './exfat-source'

export const READ_LIMITS = {
  /** Folder levels below the root. Deeper folders are listed as damaged, not read. */
  depth: 32,
  /** Entries (files and folders) in one walk. More than this stops the walk with a "limit" stop. */
  entries: 200_000,
  /** Bytes read from the card in one go while streaming a file. */
  chunkBytes: 1024 * 1024
} as const

export type DamageKind =
  | 'entry-checksum'
  | 'entry-structure'
  | 'loop'
  | 'chain-short'
  | 'leaves-partition'
  | 'bad-cluster'
  | 'cross-linked'
  | 'valid-length'
  | 'too-big'
  | 'depth'
  | 'name'
  | 'duplicate-name'
  | 'folder-unreadable'

const DAMAGE_SENTENCE: Record<DamageKind, string> = {
  'entry-checksum': "The card's record of this name and size is damaged (wrong checksum).",
  'entry-structure': "The card's record of this name and size is not laid out the way the format says.",
  loop: "The list of space this item uses loops back on itself.",
  'chain-short': 'The list of space this item uses ends before its size says it should.',
  'leaves-partition': 'The list of space this item uses points outside the card\'s data.',
  'bad-cluster': 'This item uses space the card marks as bad.',
  'cross-linked': 'This item shares some of its space with an item read before it.',
  'valid-length': 'This file says it holds more data than its size. That cannot be right.',
  'too-big': 'This item is bigger than the card or than this reader allows.',
  depth: 'This folder is nested deeper than this reader goes, so its contents were not read.',
  name: 'This name has a character that the format does not allow.',
  'duplicate-name': 'Another item in the same folder has the same name, apart from capital letters.',
  'folder-unreadable': 'This folder could not be read in full, so its contents are not listed.'
}

export interface ReadFile {
  kind: 'file'
  path: string
  name: string
  /** Bytes. Always the size the card records. */
  size: number
  /** Last change, in ms since 1970, or null when the card's time is not valid. */
  modifiedMs: number | null
  /** Internal: the first cluster and whether the file is one contiguous run. */
  first: number
  noFatChain: boolean
  validLength: number
}

export interface ReadFolder {
  kind: 'folder'
  path: string
  name: string
  modifiedMs: number | null
}

export interface ReadDamaged {
  kind: 'damaged'
  path: string
  name: string
  reason: DamageKind
  sentence: string
}

export interface ReadStop {
  kind: 'stop'
  reason: 'limit' | 'cancelled'
  sentence: string
}

export type ReadEntry = ReadFile | ReadFolder | ReadDamaged | ReadStop

/** Thrown by a file's stream when its space goes bad while being read. Bytes before the problem were already given. */
export class ExfatDamagedError extends Error {
  constructor(
    readonly path: string,
    readonly reason: DamageKind
  ) {
    super(`${path}: ${DAMAGE_SENTENCE[reason]}`)
    this.name = 'ExfatDamagedError'
  }
}

export type OpenFailure = 'not-exfat' | 'not-supported' | 'damaged' | 'too-short'

export type OpenResult = { ok: true; reader: ExfatReader; fileSystem: 'exfat' } | { ok: false; failure: OpenFailure; message: string }

/** Plain words for each way opening can fail. */
const FAILURE_WORDS: Record<OpenFailure, string> = {
  'not-exfat': 'This partition is not exFAT, so this reader cannot open it.',
  'not-supported': 'This partition is not supported. This reader reads exFAT only, not FAT16 or FAT32.',
  damaged: 'The start of this partition is damaged, so nothing can be read from it.',
  'too-short': 'This partition is too small to hold a file system.'
}

// ---- Times ----

/**
 * DOS time from an exFAT entry, with its 10 ms part and UTC offset. A valid offset makes it UTC; without one the
 * time is read as the computer's local time. Returns null for an empty or impossible time.
 */
export function dosTimeToMs(raw: number, tenMs: number, offsetByte: number): number | null {
  const seconds = (raw & 0x1f) * 2
  const minute = (raw >>> 5) & 0x3f
  const hour = (raw >>> 11) & 0x1f
  const day = (raw >>> 16) & 0x1f
  const month = (raw >>> 21) & 0x0f
  const year = 1980 + ((raw >>> 25) & 0x7f)
  if (day < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || seconds > 59) return null
  const ms = Math.min(tenMs, 199) * 10
  const fields: [number, number, number, number, number, number, number] = [year, month - 1, day, hour, minute, seconds, ms]
  if ((offsetByte & 0x80) !== 0) {
    const signed = (offsetByte & 0x7f) >= 64 ? (offsetByte & 0x7f) - 128 : offsetByte & 0x7f
    return Date.UTC(...fields) - signed * 15 * 60_000
  }
  return new Date(...fields).getTime()
}

// ---- Names ----

/** A name the format forbids, or that would make a path ambiguous. Returns the plain reason, or null. */
export function nameProblem(name: string): string | null {
  if (name.length === 0) return 'the name is empty'
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return 'the name has a control character'
    if ('/\\:*?"<>|'.includes(name[i] as string)) return 'the name has a character that is not allowed'
  }
  return null
}

const folderKey = (name: string): string => name.toLowerCase()

// ---- The reader ----

interface FolderAt {
  path: string
  first: number
  dataLength: number
  noFatChain: boolean
  depth: number
}

/** One folder's entry sets, read. `folderDamage` is set when the folder itself could not be read. */
interface FolderRead {
  folderDamage: DamageKind | null
  children: Child[]
}

interface Child {
  record: FileRecord
  name: string
}

/** Reads exFAT structures from a byte source. Create with openExfatPartition. */
export class ExfatReader {
  /** Cluster claims made by walk(): one bit per cluster. Null until the first walk. */
  private claims: Uint8Array | null = null
  /** Byte length of the root folder's chain, or -1 when that chain is damaged. */
  private rootBytes: number | null = null

  constructor(
    private readonly volume: Volume,
    readonly geo: Geometry
  ) {}

  /** Bytes of the partition the card's file system covers. */
  get capacity(): number {
    return this.geo.clusterCount * this.geo.clusterBytes
  }

  private async rootFolder(): Promise<FolderAt | null> {
    if (this.rootBytes === null) {
      const chain = await this.volume.chain(this.geo.rootCluster)
      this.rootBytes = chain.problem ? -1 : chain.clusters.length * this.geo.clusterBytes
    }
    if (this.rootBytes < 0) return null
    return { path: '', first: this.geo.rootCluster, dataLength: this.rootBytes, noFatChain: false, depth: 0 }
  }

  /** Reads one folder's entry sets. Claims nothing. Cancellation is the only thing that throws. */
  private async readOne(folder: FolderAt, signal?: AbortSignal): Promise<FolderRead> {
    const where = folder.path || '/'
    const findings = new Collector()
    let records: FileRecord[]
    try {
      records = (await readFolder(this.volume, folder.path, folder.first, folder.dataLength, folder.noFatChain, folder.path === '', findings, signal)).records
    } catch (error) {
      if (error instanceof Stopped && error.stop === 'cancelled') throw error
      return { folderDamage: 'folder-unreadable', children: [] }
    }
    // A problem with the folder's own chain is reported against the folder's path. Entry problems are not.
    for (const f of findings.list()) {
      if (f.paths.includes(where) && (f.kind === 'loop' || f.kind === 'chain-short' || f.kind === 'leaves-partition' || f.kind === 'bad-cluster')) {
        return { folderDamage: f.kind, children: [] }
      }
    }
    return { folderDamage: null, children: records.map((record) => ({ record, name: record.name })) }
  }

  /**
   * Lists one folder by its path ("" is the root, "A/B" is a folder inside A). Entries come in card order, with
   * damaged ones marked as damaged. A folder that can't be found or read gives one damaged entry for it.
   */
  async list(path: string): Promise<ReadEntry[]> {
    const resolved = await this.resolve(path)
    if ('damaged' in resolved) return [resolved.damaged]
    const read = await this.readOne(resolved.at)
    if (read.folderDamage) return [damaged(resolved.at.path, lastName(resolved.at.path), read.folderDamage)]
    const out: ReadEntry[] = []
    const seen = new Set<string>()
    for (const child of read.children) {
      const entry = await this.entryFor(child, resolved.at, seen)
      if (entry.kind !== 'file') {
        out.push(entry)
        continue
      }
      const problem = await this.spaceProblem(entry.first, entry.size, entry.noFatChain, false)
      out.push(problem ? damaged(entry.path, entry.name, problem) : entry)
    }
    return out
  }

  /** Finds the folder at a path by reading down from the root, one name at a time. */
  private async resolve(path: string): Promise<{ at: FolderAt } | { damaged: ReadDamaged }> {
    let at = await this.rootFolder()
    if (!at) return { damaged: damaged('', '', 'folder-unreadable') }
    if (path === '') return { at }
    for (const part of path.split('/')) {
      if (at.depth + 1 > READ_LIMITS.depth) return { damaged: damaged(path, part, 'depth') }
      const read = await this.readOne(at)
      if (read.folderDamage) return { damaged: damaged(at.path, lastName(at.path), read.folderDamage) }
      const hit = read.children.find((c) => c.record.isFolder && folderKey(c.name) === folderKey(part))
      if (!hit) return { damaged: damaged(path, part, 'folder-unreadable') }
      at = {
        path: at.path ? `${at.path}/${hit.name}` : hit.name,
        first: hit.record.first,
        dataLength: hit.record.dataLength,
        noFatChain: hit.record.noFatChain,
        depth: at.depth + 1
      }
    }
    return { at }
  }

  /** Turns one record into an entry. Checks names, the entry checksum, times and the file's size. */
  private async entryFor(child: Child, parent: FolderAt, seen: Set<string>): Promise<ReadEntry> {
    const { record, name } = child
    const path = parent.path ? `${parent.path}/${name}` : name
    const key = folderKey(name)
    if (seen.has(key)) return damaged(path, name, 'duplicate-name')
    seen.add(key)
    if (nameProblem(name)) return damaged(path, name, 'name')
    if (!record.checksumOk) return damaged(path, name, 'entry-checksum')
    if (!record.structureOk) return damaged(path, name, 'entry-structure')
    const modifiedMs = dosTimeToMs(record.modifiedRaw, record.modifiedTen, record.modifiedOffset)
    if (record.isFolder) return { kind: 'folder', path, name, modifiedMs }
    if (record.validLength > record.dataLength) return damaged(path, name, 'valid-length')
    if (record.dataLength > this.capacity) return damaged(path, name, 'too-big')
    return {
      kind: 'file',
      path,
      name,
      size: record.dataLength,
      modifiedMs,
      first: record.first,
      noFatChain: record.noFatChain,
      validLength: record.validLength
    }
  }

  /**
   * Checks a piece of space (a file's, or a folder's): its chain reaches the size, has no loop and no bad or
   * out-of-range cluster. With `claim`, also that no cluster was already claimed by an earlier item in the walk.
   */
  private async spaceProblem(first: number, length: number, noFatChain: boolean, claim: boolean): Promise<DamageKind | null> {
    if (length === 0) return null
    const needed = Math.ceil(length / this.geo.clusterBytes)
    if (noFatChain) {
      if (!this.volume.inRange(first) || first + needed - 1 > this.geo.clusterCount + 1) return 'leaves-partition'
      return claim ? this.claimRun(first, needed) : null
    }
    const chain = await this.volume.chain(first)
    if (chain.problem === 'loop') return 'loop'
    if (chain.clusters.length < needed) {
      if (chain.problem === 'leaves') return 'leaves-partition'
      if (chain.problem === 'bad') return 'bad-cluster'
      return 'chain-short'
    }
    if (claim) {
      for (let i = 0; i < needed; i++) if (this.claimOne(chain.clusters[i] as number)) return 'cross-linked'
    }
    return null
  }

  /** Marks one cluster as used. Returns true when it was already used by an earlier item (cross-linked). */
  private claimOne(cluster: number): boolean {
    if (!this.claims) return false
    const index = cluster - 2
    const byte = this.claims[index >> 3] ?? 0
    if ((byte & (1 << (index & 7))) !== 0) return true
    this.claims[index >> 3] = byte | (1 << (index & 7))
    return false
  }

  private claimRun(first: number, count: number): DamageKind | null {
    for (let i = 0; i < count; i++) if (this.claimOne(first + i)) return 'cross-linked'
    return null
  }

  /**
   * Walks the whole partition, folder by folder, depth first. Each folder and file is checked as the walk reaches
   * it, and the first item to use a piece of space keeps it: a later item that shares it is "cross-linked" damage.
   * The walk ends with a stop entry when a limit is hit or the signal is aborted.
   */
  async *walk(signal?: AbortSignal): AsyncGenerator<ReadEntry> {
    try {
      yield* this.walkInner(signal)
    } catch (error) {
      if (error instanceof Stopped && error.stop === 'cancelled') return yield stopEntry('cancelled')
      throw error
    }
  }

  private async *walkInner(signal?: AbortSignal): AsyncGenerator<ReadEntry> {
    this.claims = new Uint8Array(Math.ceil(this.geo.clusterCount / 8))
    const root = await this.rootFolder()
    if (!root) {
      yield damaged('', '', 'folder-unreadable')
      return
    }
    const rootRead = await this.readOne(root, signal)
    if (rootRead.folderDamage) {
      yield damaged('', '', rootRead.folderDamage)
      return
    }
    const stack: { at: FolderAt; children: Child[] }[] = [{ at: root, children: rootRead.children }]
    let count = 0
    while (stack.length > 0) {
      const frame = stack.pop() as { at: FolderAt; children: Child[] }
      const seen = new Set<string>()
      const descend: { at: FolderAt; children: Child[] }[] = []
      for (const child of frame.children) {
        if (signal?.aborted) return yield stopEntry('cancelled')
        if (++count > READ_LIMITS.entries) return yield stopEntry('limit')
        const entry = await this.entryFor(child, frame.at, seen)
        if (entry.kind === 'folder') {
          const at: FolderAt = {
            path: entry.path,
            first: child.record.first,
            dataLength: child.record.dataLength,
            noFatChain: child.record.noFatChain,
            depth: frame.at.depth + 1
          }
          if (at.depth > READ_LIMITS.depth) {
            yield damaged(entry.path, entry.name, 'depth')
            continue
          }
          const problem = await this.spaceProblem(at.first, at.dataLength, at.noFatChain, true)
          if (problem) {
            yield damaged(entry.path, entry.name, problem)
            continue
          }
          const read = await this.readOne(at, signal)
          if (read.folderDamage) {
            yield damaged(entry.path, entry.name, read.folderDamage)
            continue
          }
          yield entry
          descend.push({ at, children: read.children })
          continue
        }
        if (entry.kind === 'file') {
          const problem = await this.spaceProblem(entry.first, entry.size, entry.noFatChain, true)
          yield problem ? damaged(entry.path, entry.name, problem) : entry
          continue
        }
        yield entry
      }
      for (let i = descend.length - 1; i >= 0; i--) stack.push(descend[i] as { at: FolderAt; children: Child[] })
    }
  }

  /**
   * Reads a file's bytes in order, in chunks of at most READ_LIMITS.chunkBytes. Bytes past the file's valid length
   * come out as zeros, as the format says. If the space goes bad part way, the good chunks are already given and then
   * the stream throws ExfatDamagedError. A file that is not damaged gives exactly `size` bytes.
   */
  async *stream(file: ReadFile): AsyncGenerator<Uint8Array> {
    const problem = await this.spaceProblem(file.first, file.size, file.noFatChain, false)
    if (problem) throw new ExfatDamagedError(file.path, problem)
    const size = file.size
    if (size === 0) return
    const cb = this.geo.clusterBytes
    const zeroPastValidLength = (bytes: Uint8Array, at: number): Uint8Array => {
      for (let i = 0; i < bytes.length; i++) if (at + i >= file.validLength) bytes[i] = 0
      return bytes
    }
    let given = 0
    if (file.noFatChain) {
      while (given < size) {
        const length = Math.min(READ_LIMITS.chunkBytes, size - given)
        const bytes = await this.volume.source.read(this.geo.heapOffset + (file.first - 2) * cb + given, length)
        yield zeroPastValidLength(bytes, given)
        given += length
      }
      return
    }
    const needed = Math.ceil(size / cb)
    const chain = await this.volume.chain(file.first)
    if (chain.clusters.length < needed) throw new ExfatDamagedError(file.path, 'chain-short')
    let i = 0
    while (i < needed) {
      // Clusters that follow each other are read in one go.
      let j = i + 1
      while (j < needed && (chain.clusters[j] as number) === (chain.clusters[j - 1] as number) + 1 && (j - i + 1) * cb <= READ_LIMITS.chunkBytes) j++
      const length = Math.min((j - i) * cb, size - given)
      const bytes = await this.volume.source.read(this.geo.heapOffset + ((chain.clusters[i] as number) - 2) * cb, length)
      yield zeroPastValidLength(bytes, given)
      given += length
      i = j
    }
  }

  /**
   * Random access to one file: read any range of it. The cluster list is read once, when the range is opened, so
   * reads that jump around (the game check reads the start and the end of a file) don't walk the chain each time.
   */
  async openRange(file: ReadFile): Promise<{ size: number; read(offset: number, length: number): Promise<Uint8Array>; close(): Promise<void> }> {
    const problem = await this.spaceProblem(file.first, file.size, file.noFatChain, false)
    if (problem) throw new ExfatDamagedError(file.path, problem)
    const cb = this.geo.clusterBytes
    const clusters = file.noFatChain ? null : ((await this.volume.chain(file.first)).clusters)
    const clusterAt = (index: number): number => (clusters ? (clusters[index] as number) : file.first + index)
    const read = async (offset: number, length: number): Promise<Uint8Array> => {
      if (offset < 0 || length < 0 || offset + length > file.size) throw new RangeError('read outside the file')
      const out = new Uint8Array(length)
      let done = 0
      while (done < length) {
        const at = offset + done
        const index = Math.floor(at / cb)
        const within = at % cb
        const take = Math.min(cb - within, length - done)
        const part = await this.volume.source.read(this.geo.heapOffset + (clusterAt(index) - 2) * cb + within, take)
        for (let i = 0; i < take; i++) if (at + i >= file.validLength) part[i] = 0
        out.set(part, done)
        done += take
      }
      return out
    }
    return { size: file.size, read, close: async () => {} }
  }

  /** The whole file in one buffer. Only for small files (default limit 64 MB). */
  async readAll(file: ReadFile, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array> {
    if (file.size > maxBytes) throw new ExfatDamagedError(file.path, 'too-big')
    const out = new Uint8Array(file.size)
    let at = 0
    for await (const part of this.stream(file)) {
      out.set(part, at)
      at += part.length
    }
    return out
  }
}

function damaged(path: string, name: string, reason: DamageKind): ReadDamaged {
  return { kind: 'damaged', path, name, reason, sentence: DAMAGE_SENTENCE[reason] }
}

function stopEntry(reason: 'limit' | 'cancelled'): ReadStop {
  return {
    kind: 'stop',
    reason,
    sentence: reason === 'limit' ? `The walk stopped after ${READ_LIMITS.entries.toLocaleString('en-GB')} items. The rest were not read.` : 'The walk was stopped. The rest were not read.'
  }
}

function lastName(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? path : path.slice(i + 1)
}

/**
 * Opens an exFAT partition given as a byte source (its first byte is the start of the partition). FAT16 and FAT32
 * partitions get "not-supported" and any other data gets "not-exfat", so callers can say which.
 */
export async function openExfatPartition(source: ByteSource): Promise<OpenResult> {
  if (source.size < 512) return { ok: false, failure: 'too-short', message: FAILURE_WORDS['too-short'] }
  const head = await source.read(0, 512)
  const text = (from: number, to: number): string => String.fromCharCode(...head.subarray(from, to))
  if (text(3, 11) !== 'EXFAT   ') {
    if (text(82, 90).startsWith('FAT32') || text(54, 62).startsWith('FAT')) {
      return { ok: false, failure: 'not-supported', message: FAILURE_WORDS['not-supported'] }
    }
    return { ok: false, failure: 'not-exfat', message: FAILURE_WORDS['not-exfat'] }
  }
  const boot = await readBoot(source)
  if (!boot.ok) {
    return boot.damaged
      ? { ok: false, failure: 'damaged', message: FAILURE_WORDS.damaged }
      : { ok: false, failure: 'not-exfat', message: FAILURE_WORDS['not-exfat'] }
  }
  return { ok: true, reader: new ExfatReader(new Volume(source, boot.geo), boot.geo), fileSystem: 'exfat' }
}

// ---- Whole-card images (MBR) ----

export interface MbrPartition {
  /** 0 to 3, the slot in the partition table. */
  index: number
  /** The partition type byte, for example 0x07 for exFAT or NTFS, 0x0b or 0x0c for FAT32. */
  type: number
  /** Byte offset of the partition in the image. */
  offset: number
  /** Size in bytes. */
  size: number
}

export type MbrResult = { ok: true; partitions: MbrPartition[] } | { ok: false; reason: 'no-mbr' | 'gpt' | 'too-short' }

/** Reads the four-slot partition table of a whole-card image. Only reads 512 bytes. */
export function parseMbr(sector: Uint8Array, imageBytes: number): MbrResult {
  if (sector.length < 512) return { ok: false, reason: 'too-short' }
  if (sector[510] !== 0x55 || sector[511] !== 0xaa) return { ok: false, reason: 'no-mbr' }
  const partitions: MbrPartition[] = []
  for (let i = 0; i < 4; i++) {
    const o = 446 + i * 16
    const type = sector[o + 4] as number
    if (type === 0xee) return { ok: false, reason: 'gpt' }
    if (type === 0) continue
    const lba = (sector[o + 8] as number) | ((sector[o + 9] as number) << 8) | ((sector[o + 10] as number) << 16) | ((sector[o + 11] as number) << 24)
    const count = ((sector[o + 12] as number) | ((sector[o + 13] as number) << 8) | ((sector[o + 14] as number) << 16) | ((sector[o + 15] as number) << 24)) >>> 0
    const offset = lba * 512
    const size = count * 512
    if (size === 0 || offset + size > imageBytes) continue
    partitions.push({ index: i, type, offset, size })
  }
  return { ok: true, partitions }
}

/**
 * Reads the partition table of an image file, read-only. Returns the partitions the table lists. The caller decides
 * which one is the games partition by what it contains, not by its position or label.
 */
export async function readImagePartitions(file: string, imageBytes: number): Promise<MbrResult> {
  const { source, close } = await openReadOnly(file, 0, imageBytes)
  try {
    return parseMbr(await source.read(0, 512), imageBytes)
  } finally {
    await close()
  }
}

/** Opens one partition of an image file, read-only, for ExfatReader. The caller closes it with `close`. */
export async function openImagePartition(file: string, partition: MbrPartition): Promise<{ result: OpenResult; close: () => Promise<void> }> {
  const { source, close } = await openReadOnly(file, partition.offset, partition.size)
  // A read error while opening is "damaged": nothing is claimed about the partition.
  const result = await openExfatPartition(source).catch((): OpenResult => ({ ok: false, failure: 'damaged', message: FAILURE_WORDS.damaged }))
  return { result, close }
}

