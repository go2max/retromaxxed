/**
 * Where the files for a fill come from: a folder on this computer, or one exFAT partition copied into a file (the
 * "card copy"). Both give the same kind of listing and the same bytes, so the fill can use either.
 *
 * Paths are relative, with "/" between folders, for both sources. Links and computer leftovers are the caller's
 * business (fill-card.ts keeps those rules); this module only lists what is there.
 *
 * A card copy is identified by its content, never by its name: a file is an exFAT partition if its first sector says
 * EXFAT, or a whole-card image if its first sector is a partition table that lists partitions.
 */
import { createReadStream } from 'node:fs'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ExfatDamagedError, ExfatReader, openExfatPartition, parseMbr, readImagePartitions, type ReadFile } from './exfat-read'
import { openReadOnly } from './exfat-source'

export interface SourceFile {
  kind: 'file'
  rel: string
  size: number
  /** Last change in ms since 1970, or null when unknown. */
  mtimeMs: number | null
}

export interface SourceDamaged {
  kind: 'damaged'
  rel: string
  /** Plain words: why this file can't be read whole. */
  reason: string
}

export type SourceItem = SourceFile | SourceDamaged

/** One file opened for random reads. Ranges past the end are an error. */
export interface RandomFile {
  readonly size: number
  read(offset: number, length: number): Promise<Uint8Array>
  close(): Promise<void>
}

export interface FillSource {
  readonly kind: 'folder' | 'card-copy'
  /** Every file, in a fixed order (sorted by path). Folder-level problems come back as damaged items. */
  list(): Promise<SourceItem[]>
  /** The bytes of one file, in order. Throws ExfatDamagedError when the copy's space is damaged. */
  open(rel: string): AsyncIterable<Uint8Array>
  /** One file for random reads, or null when it isn't in the source. */
  openAt(rel: string): Promise<RandomFile | null>
  /** Where this partition starts inside the copy file, in bytes (0 for a partition file). Set by openGamesPartition. */
  readonly startOffset?: number
  close(): Promise<void>
}

const byRel = (a: SourceItem, b: SourceItem): number => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)

/** A folder on this computer. Reads only; links are not followed and are not listed. */
export async function folderSource(root: string): Promise<FillSource> {
  return {
    kind: 'folder',
    async list() {
      const out: SourceItem[] = []
      const walk = async (rel: string[], depth: number): Promise<void> => {
        if (depth > 64) {
          out.push({ kind: 'damaged', rel: rel.join('/'), reason: 'This folder is nested too deeply, so it was left out.' })
          return
        }
        const names = await readdir(join(root, ...rel), { withFileTypes: true }).catch(() => null)
        if (names === null) {
          out.push({ kind: 'damaged', rel: rel.join('/'), reason: "This folder couldn't be read, so it was left out." })
          return
        }
        for (const e of names) {
          if (e.isSymbolicLink()) continue
          const childRel = [...rel, e.name]
          if (e.isDirectory()) {
            await walk(childRel, depth + 1)
          } else if (e.isFile()) {
            const st = await lstat(join(root, ...childRel)).catch(() => null)
            if (!st) out.push({ kind: 'damaged', rel: childRel.join('/'), reason: "This file couldn't be read, so it was left out." })
            else out.push({ kind: 'file', rel: childRel.join('/'), size: st.size, mtimeMs: st.mtimeMs })
          }
        }
      }
      await walk([], 0)
      return out.sort(byRel)
    },
    open(rel) {
      const abs = join(root, ...rel.split('/'))
      return (async function* () {
        for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) yield new Uint8Array(chunk as Buffer)
      })()
    },
    async openAt(rel) {
      const handle = await open(join(root, ...rel.split('/')), 'r').catch(() => null)
      if (!handle) return null
      const size = (await handle.stat()).size
      return {
        size,
        async read(offset, length) {
          const buf = Buffer.alloc(length)
          const { bytesRead } = await handle.read(buf, 0, length, offset)
          return new Uint8Array(buf.subarray(0, bytesRead))
        },
        close: () => handle.close().catch(() => undefined)
      }
    },
    async close() {}
  }
}

/** An exFAT partition copied into a file. Reads only; the file itself is never changed. */
export async function cardCopySource(reader: ExfatReader, close: () => Promise<void> = async () => {}): Promise<FillSource> {
  const files = new Map<string, ReadFile>()
  return {
    kind: 'card-copy',
    async list() {
      const out: SourceItem[] = []
      files.clear()
      for await (const e of reader.walk()) {
        if (e.kind === 'stop') {
          out.push({ kind: 'damaged', rel: '', reason: `${e.sentence} The copy is not complete.` })
        } else if (e.kind === 'damaged') {
          out.push({ kind: 'damaged', rel: e.path, reason: e.sentence })
        } else if (e.kind === 'file') {
          files.set(e.path, e)
          out.push({ kind: 'file', rel: e.path, size: e.size, mtimeMs: e.modifiedMs })
        }
      }
      return out.sort(byRel)
    },
    open(rel) {
      const file = files.get(rel)
      if (!file) throw new ExfatDamagedError(rel, 'folder-unreadable')
      return reader.stream(file)
    },
    async openAt(rel) {
      const file = files.get(rel)
      if (!file) return null
      const range = await reader.openRange(file)
      return { size: range.size, read: range.read, close: range.close }
    },
    close
  }
}

export type ImageIdentity =
  | { kind: 'exfat-partition' }
  | { kind: 'whole-card'; partitions: number[] }
  | { kind: 'not-a-card-copy'; reason: string }

/** Says what a file is by its first sector. Never by its name. Reads at most 512 bytes. */
export async function identifyCardCopy(file: string): Promise<ImageIdentity> {
  const stat = await lstat(file).catch(() => null)
  if (!stat || !stat.isFile()) return { kind: 'not-a-card-copy', reason: 'It is not a file.' }
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(512)
    const { bytesRead } = await handle.read(head, 0, 512, 0)
    if (bytesRead < 512) return { kind: 'not-a-card-copy', reason: 'It is too small to be a card copy.' }
    if (head.subarray(3, 11).toString('latin1') === 'EXFAT   ') return { kind: 'exfat-partition' }
    const table = parseMbr(new Uint8Array(head), stat.size)
    if (table.ok && table.partitions.length > 0) return { kind: 'whole-card', partitions: table.partitions.map((p) => p.index) }
    return { kind: 'not-a-card-copy', reason: 'It is neither an exFAT partition nor a whole-card image.' }
  } finally {
    await handle.close()
  }
}

/** Opens an exFAT partition inside a file, read-only: the whole file, or one partition from its table. */
export async function openCardCopyFile(file: string, partition: { offset: number; size: number } | null): Promise<FillSource | { refusal: string }> {
  const stat = await lstat(file).catch(() => null)
  if (!stat) return { refusal: "The file couldn't be read." }
  const start = partition?.offset ?? 0
  const size = partition?.size ?? stat.size
  const { source, close } = await openReadOnly(file, start, size)
  const opened = await openExfatPartition(source)
  if (!opened.ok) {
    await close()
    return { refusal: opened.message }
  }
  return cardCopySource(opened.reader, close)
}

export const COPY_RECORD_FORMAT = 'rk3326-card-copy'

/**
 * A card copy counts as finished only when the record next to it (the same name with .json) exists, is ours, and
 * says the same size as the file. Anything else is "not finished": the copy is refused with the reason.
 */
export async function checkCopyRecord(file: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const size = (await lstat(file).catch(() => null))?.size ?? -1
  let text: string
  try {
    text = await readFile(`${file}.json`, 'utf8')
  } catch {
    return { ok: false, reason: 'There is no record next to this copy, so it may be unfinished. Make the copy again.' }
  }
  let record: unknown
  try {
    record = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'The record next to this copy is damaged, so the copy may be unfinished.' }
  }
  const r = record as { format?: unknown; bytes?: unknown }
  if (r.format !== COPY_RECORD_FORMAT) return { ok: false, reason: 'The record next to this copy is not from a card copy.' }
  if (r.bytes !== size) return { ok: false, reason: "The copy's size is not the size in its record, so the copy may be unfinished." }
  return { ok: true }
}

/**
 * The games partition of a copy file, opened for reads. A whole-card copy has several partitions: the one that holds
 * console folders at its top is the games partition. Anything other than exactly one is refused, never guessed.
 */
export async function openGamesPartition(file: string, isGamesRoot: (names: string[]) => boolean): Promise<FillSource | { refusal: string }> {
  const id = await identifyCardCopy(file)
  if (id.kind === 'not-a-card-copy') return { refusal: id.reason }
  if (id.kind === 'exfat-partition') {
    const opened = await openCardCopyFile(file, null)
    if ('refusal' in opened) return opened
    const names = (await opened.list()).map((i) => i.rel.split('/')[0] ?? '')
    if (!isGamesRoot(names)) {
      await opened.close()
      return { refusal: 'This copy does not hold console folders, so it is not a games card.' }
    }
    return { ...opened, startOffset: 0 }
  }
  const table = await readImagePartitions(file, (await lstat(file)).size)
  if (!table.ok) return { refusal: 'The partition table of this copy could not be read.' }
  const found: { source: FillSource; close: () => Promise<void>; offset: number }[] = []
  for (const part of table.partitions.filter((p) => p.type === 0x07)) {
    const opened = await openCardCopyFile(file, { offset: part.offset, size: part.size })
    if ('refusal' in opened) continue
    const names = (await opened.list()).map((i) => i.rel.split('/')[0] ?? '')
    if (isGamesRoot(names)) found.push({ source: opened, close: () => opened.close(), offset: part.offset })
    else await opened.close()
  }
  if (found.length === 0) return { refusal: 'No games partition with console folders was found in this copy.' }
  if (found.length > 1) {
    for (const f of found) await f.close()
    return { refusal: 'More than one partition in this copy has console folders, so it is not clear which one to use.' }
  }
  return { ...found[0]!.source, startOffset: found[0]!.offset }
}
