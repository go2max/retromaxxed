import { lstat, open, readdir, readFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { allConsoles, consoleName } from './consoles'
import { emulatorChoices } from './game-check'
import { scanGameList } from './gamelist-edit'
import { isRequired, type SetEntry, type SetList, type SetRom } from './set-list'

/*
 * Explains why an arcade or Neo Geo set won't start: a missing parent or BIOS file, files that differ from the
 * list for the emulator's version, or no list entry at all. Reads each zip's file list (names, sizes and CRCs)
 * and never unpacks anything. Changes nothing on the card.
 */

/** A zip's file list above this size is not read. */
const MAX_CENTRAL_DIR_BYTES = 8 * 1024 * 1024
const MAX_ZIP_FILES = 20_000
const MAX_GAMELIST_BYTES = 20 * 1024 * 1024
const CONCURRENCY = 8
/** Rows sent to the window. Counts always cover every set. */
export const MAX_ROWS = 2000

export type SetStatus = 'complete' | 'needs-file' | 'wrong-version' | 'not-on-list' | 'unreadable' | 'unjudged'

export const STATUS_ORDER: SetStatus[] = ['needs-file', 'wrong-version', 'not-on-list', 'unreadable', 'unjudged', 'complete']

// ---- Reading a zip's file list ----

export interface ZipFile {
  name: string
  size: number
  crc: number
  dir: boolean
}

export type ZipRead = { ok: true; files: ZipFile[] } | { ok: false; reason: string }

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50

/** Reads the file list from a zip's end record and central directory. Never reads or unpacks file contents. */
export async function readZipFiles(path: string): Promise<ZipRead> {
  let handle: FileHandle
  try {
    handle = await open(path, 'r')
  } catch {
    return { ok: false, reason: "The file couldn't be opened." }
  }
  try {
    const { size } = await handle.stat()
    if (size === 0) return { ok: false, reason: 'The zip is empty (0 bytes).' }
    if (size < 22) return { ok: false, reason: 'The file is too small to be a zip.' }
    const tailLength = Math.min(size, 22 + 0xffff)
    const tail = Buffer.alloc(tailLength)
    await readAt(handle, tail, size - tailLength)

    let eocd = -1
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) !== EOCD_SIGNATURE) continue
      if (i + 22 + tail.readUInt16LE(i + 20) <= tailLength) {
        eocd = i
        break
      }
    }
    if (eocd < 0) return { ok: false, reason: 'The zip has no end record, so it was probably cut short while copying.' }

    const diskNumber = tail.readUInt16LE(eocd + 4)
    const centralDisk = tail.readUInt16LE(eocd + 6)
    const total = tail.readUInt16LE(eocd + 10)
    const centralSize = tail.readUInt32LE(eocd + 12)
    const centralOffset = tail.readUInt32LE(eocd + 16)
    if (diskNumber !== 0 || centralDisk !== 0) return { ok: false, reason: 'This is a split zip, which this check does not read.' }
    if (total === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      return { ok: false, reason: 'This zip is too large for this check to read.' }
    }
    if (total === 0) return { ok: false, reason: 'The zip is empty.' }
    if (total > MAX_ZIP_FILES || centralSize > MAX_CENTRAL_DIR_BYTES) {
      return { ok: false, reason: 'This zip holds more files than this check reads.' }
    }
    if (centralOffset + centralSize > size) return { ok: false, reason: "The zip's file list runs past the end of the file." }

    const central = Buffer.alloc(centralSize)
    await readAt(handle, central, centralOffset)
    const files: ZipFile[] = []
    let p = 0
    for (let k = 0; k < total; k++) {
      if (p + 46 > central.length || central.readUInt32LE(p) !== CENTRAL_SIGNATURE) {
        return { ok: false, reason: "The zip's file list is damaged." }
      }
      const crc = central.readUInt32LE(p + 16)
      const fileSize = central.readUInt32LE(p + 24)
      const nameLength = central.readUInt16LE(p + 28)
      const extraLength = central.readUInt16LE(p + 30)
      const commentLength = central.readUInt16LE(p + 32)
      const nameEnd = p + 46 + nameLength
      if (nameEnd > central.length) return { ok: false, reason: "The zip's file list is damaged." }
      const name = central.toString('utf8', p + 46, nameEnd)
      files.push({ name, size: fileSize, crc, dir: name.endsWith('/') })
      p = nameEnd + extraLength + commentLength
    }
    return { ok: true, files }
  } catch {
    return { ok: false, reason: "The zip couldn't be read." }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

async function readAt(handle: FileHandle, buffer: Buffer, position: number): Promise<void> {
  let done = 0
  while (done < buffer.length) {
    const { bytesRead } = await handle.read(buffer, done, buffer.length - done, position + done)
    if (bytesRead === 0) throw new Error('short read')
    done += bytesRead
  }
}

// ---- Judging one set ----

export interface Judgement {
  status: SetStatus
  /** Plain sentences. The first says what the status means for this set. */
  lines: string[]
}

const HEADLINE: Record<SetStatus, string> = {
  complete: 'Complete for this list. That does not mean it runs well.',
  'needs-file': 'Needs another file before it can run.',
  'wrong-version': "Doesn't match this list. It may be a different version of the emulator.",
  'not-on-list': 'Not on this list. It may be a different version, or the list may not cover it.',
  unreadable: "Couldn't be read. Nothing on the card was changed.",
  unjudged: "Can't be judged without a list. The zip itself reads fine."
}

const hex = (crc: number) => (crc >>> 0).toString(16).padStart(8, '0')

function fileMatches(rom: SetRom, file: ZipFile): boolean {
  if (rom.crc) return hex(file.crc) === rom.crc
  if (rom.size !== null) return file.size === rom.size
  return true
}

/** A zip's files by lower-case name. Folders are left out. */
function indexFiles(files: ZipFile[]): Map<string, ZipFile> {
  const out = new Map<string, ZipFile>()
  for (const f of files) if (!f.dir) out.set(f.name.toLowerCase(), f)
  return out
}

function listNames(names: string[]): string {
  const shown = names.slice(0, 5).join(', ')
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown
}

/** How far up the parent and BIOS chain a set may look for its files. */
export const MAX_CHAIN = 8

/**
 * The sets a set may take files from, nearest first: its parent (cloneOf) and its BIOS (romOf), then their own
 * parents and BIOS sets, and so on. Lower-case names. Stops on repeats and after MAX_CHAIN steps.
 */
export function chainOf(list: SetList, stem: string): string[] {
  const start = stem.toLowerCase()
  const seen = new Set([start])
  const out: string[] = []
  const queue = [start]
  for (let i = 0; i < queue.length && out.length < MAX_CHAIN; i++) {
    const entry = list.entries.get(queue[i]!)
    if (!entry) continue
    for (const next of [entry.cloneOf, entry.romOf]) {
      if (!next || out.length >= MAX_CHAIN) continue
      const key = next.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(key)
      queue.push(key)
    }
  }
  return out
}

/** Looks for a required file in a set's own zip, then along its chain. */
type Locate = { kind: 'ok' } | { kind: 'differ' } | { kind: 'absent'; zips: string[] } | { kind: 'missing' }

function findRom(rom: SetRom, own: Map<string, ZipFile>, ownFiles: ZipFile[], chain: string[], zips: Map<string, ZipFile[] | null>): Locate {
  const byName = own.get(rom.name.toLowerCase())
  if (byName) return fileMatches(rom, byName) ? { kind: 'ok' } : { kind: 'differ' }
  if (rom.crc && ownFiles.some((f) => !f.dir && hex(f.crc) === rom.crc)) return { kind: 'ok' }

  const absent: string[] = []
  let differ = false
  const target = (rom.merge ?? rom.name).toLowerCase()
  for (const name of chain) {
    const files = zips.get(`${name}.zip`)
    if (files === null || files === undefined) {
      absent.push(`${name}.zip`)
      continue
    }
    const found = indexFiles(files).get(target)
    if (found) {
      if (fileMatches(rom, found)) return { kind: 'ok' }
      differ = true
      continue
    }
    if (rom.crc && files.some((f) => !f.dir && hex(f.crc) === rom.crc)) return { kind: 'ok' }
  }
  if (absent.length > 0) return { kind: 'absent', zips: absent }
  return differ ? { kind: 'differ' } : { kind: 'missing' }
}

/**
 * Judges one set against the list. `others` holds the zips along the set's chain (see chainOf), keyed by their
 * lower-case file name; null means that zip isn't on the card. Pure: reads nothing.
 */
export function judgeSet(stem: string, own: ZipFile[], list: SetList, others: Map<string, ZipFile[] | null>): Judgement {
  const entry: SetEntry | undefined = list.entries.get(stem.toLowerCase())
  if (!entry) return { status: 'not-on-list', lines: [HEADLINE['not-on-list']] }

  const chain = chainOf(list, stem)
  const ownIndex = indexFiles(own)
  const differ: string[] = []
  const missing: string[] = []
  const needs = new Set<string>()

  for (const rom of entry.roms) {
    if (!isRequired(rom)) continue
    const found = findRom(rom, ownIndex, own, chain, others)
    if (found.kind === 'differ') differ.push(rom.name)
    else if (found.kind === 'missing') missing.push(rom.name)
    else if (found.kind === 'absent') for (const zip of found.zips) needs.add(zip)
  }

  // A BIOS set that is named but not on the card is needed, even when this set's own list names none of its files.
  if (entry.romOf) {
    const bios = entry.romOf.toLowerCase()
    const biosEntry = list.entries.get(bios)
    if (biosEntry?.isBios && others.get(`${bios}.zip`) === null) needs.add(`${bios}.zip`)
  }

  const expected = new Set(entry.roms.map((r) => r.name.toLowerCase()))
  const extras = own.filter((f) => !f.dir && !expected.has(f.name.toLowerCase()))
  let status: SetStatus
  if (differ.length > 0 || (missing.length > 0 && extras.length > 0)) status = 'wrong-version'
  else if (needs.size > 0 || missing.length > 0) status = 'needs-file'
  else status = 'complete'

  const lines = [HEADLINE[status]]
  for (const zip of needs) lines.push(`Needs ${setLabel(list, entry, zip)}, which isn't on the card.`)
  if (missing.length > 0) lines.push(`Missing from this set: ${listNames(missing)}.`)
  if (differ.length > 0) lines.push(`Different from the file this list expects: ${listNames(differ)}.`)
  if (extras.length > 0) lines.push(`Has files this list doesn't expect: ${listNames(extras.map((f) => f.name))}.`)
  return { status, lines }
}

/** "the parent set gone.zip" or "the BIOS file neogeo.zip", from what the list says about that set. */
function setLabel(list: SetList, entry: SetEntry, zip: string): string {
  const key = zip.replace(/\.zip$/i, '').toLowerCase()
  const known = list.entries.get(key)
  const kind = known?.isBios || (!known && entry.romOf?.toLowerCase() === key) ? 'the BIOS file' : 'the parent set'
  return `${kind} ${known?.name ?? key}.zip`
}

// ---- The folder scan ----

export interface SetRow {
  folder: string
  consoleName: string
  /** The zip's file name on the card. */
  file: string
  /** The emulator core this set will use, from its gamelist.xml or the folder's default. Null when unknown. */
  core: string | null
  status: SetStatus
  lines: string[]
}

export interface SetReport {
  /** The list used, or null when the scan ran without one. */
  list: { name: string | null; version: string | null; format: SetList['format']; entries: number } | null
  /** Folders that hold zips, with how many each holds. */
  folders: { folder: string; name: string; zips: number }[]
  /** Counts cover every set. */
  counts: Record<SetStatus, number>
  total: number
  /** Up to MAX_ROWS sets. Problems come first; folder order is kept within each group. */
  rows: SetRow[]
  /** Set when most sets don't match the list. Said once, at the top of the report. */
  notice: string | null
  /** Files that aren't zips (such as .7z or .chd). They are not checked. */
  unchecked: number
  /** Plain sentences about what couldn't be done. */
  notes: string[]
}

export interface ScanOptions {
  signal: AbortSignal
  progress?: (done: number, total: number) => void
  /** How many rows to keep. Problems are kept first. Defaults to MAX_ROWS. */
  rowLimit?: number
}

/** Said once at the top when most of the sets don't match the list. */
export const MOSTLY_WRONG = "Most of these don't match this list, so it's probably for another version of the emulator."

interface ZipSite {
  folder: string
  folderPath: string
  file: string
}

/**
 * Scans every arcade folder on a games partition. Only reads. `list` may be null, in which case only damaged
 * zips are reported. Parent and BIOS zips are looked for in every arcade folder.
 */
export async function checkArcadeSets(root: string, list: SetList | null, options: ScanOptions): Promise<SetReport> {
  const notes: string[] = []
  const rootEntries = await readdir(root, { withFileTypes: true })
  const folderNames = new Map(rootEntries.filter((e) => e.isDirectory()).map((e) => [e.name.toLowerCase(), e.name]))
  const arcadeFolders = allConsoles().filter((c) => c.arcade || c.folder === 'neogeo')

  const sites: ZipSite[] = []
  const folders: SetReport['folders'] = []
  const siteByName = new Map<string, ZipSite>()
  let unchecked = 0
  for (const info of arcadeFolders) {
    const actual = folderNames.get(info.folder)
    if (!actual) continue
    const folderPath = join(root, actual)
    const entries = await readdir(folderPath, { withFileTypes: true }).catch(() => null)
    if (!entries) {
      notes.push(`${info.name} couldn't be read.`)
      continue
    }
    let zips = 0
    for (const e of entries) {
      if (!e.isFile()) continue
      const lower = e.name.toLowerCase()
      if (lower.endsWith('.zip')) {
        zips++
        const site: ZipSite = { folder: info.folder, folderPath, file: e.name }
        sites.push(site)
        if (!siteByName.has(lower)) siteByName.set(lower, site)
      } else if (/\.(7z|chd)$/.test(lower)) {
        unchecked++
      }
    }
    if (zips > 0) folders.push({ folder: info.folder, name: info.name, zips })
  }
  if (unchecked > 0) notes.push(`${unchecked} files that aren't zips (such as .7z or .chd) were not checked.`)

  const reads = new Map<string, Promise<ZipRead>>()
  const readSite = (site: ZipSite): Promise<ZipRead> => {
    const path = join(site.folderPath, site.file)
    let found = reads.get(path)
    if (!found) {
      found = readZipFiles(path)
      reads.set(path, found)
    }
    return found
  }

  const cores = new Map<string, Promise<Map<string, string>>>()
  const coreFor = (site: ZipSite): Promise<string | null> => {
    let perGame = cores.get(site.folder)
    if (!perGame) {
      perGame = readGameListCores(site.folderPath)
      cores.set(site.folder, perGame)
    }
    return perGame.then((map) => map.get(site.file.toLowerCase()) ?? emulatorChoices(site.folder)[0]?.core ?? null)
  }

  const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, 0])) as Record<SetStatus, number>
  const rows: SetRow[] = []
  const total = sites.length
  let done = 0
  options.progress?.(0, total)

  for (let i = 0; i < sites.length; i += CONCURRENCY) {
    options.signal.throwIfAborted()
    const batch = sites.slice(i, i + CONCURRENCY)
    const judged = await Promise.all(
      batch.map(async (site): Promise<SetRow> => {
        const stem = site.file.slice(0, -4)
        const base = { folder: site.folder, consoleName: consoleName(site.folder), file: site.file, core: await coreFor(site) }
        const own = await readSite(site)
        if (!own.ok) return { ...base, status: 'unreadable', lines: [HEADLINE.unreadable, own.reason] }
        if (!list) return { ...base, status: 'unjudged', lines: [HEADLINE.unjudged] }

        const others = new Map<string, ZipFile[] | null>()
        for (const name of chainOf(list, stem)) {
          const other = siteByName.get(`${name}.zip`)
          if (!other) {
            others.set(`${name}.zip`, null)
            continue
          }
          const read = await readSite(other)
          others.set(`${name}.zip`, read.ok ? read.files : null)
          if (!read.ok) notes.push(`${name}.zip is on the card but couldn't be read, so it was not used.`)
        }
        return { ...base, ...judgeSet(stem, own.files, list, others) }
      })
    )
    for (const row of judged) {
      counts[row.status]++
      rows.push(row)
    }
    done += batch.length
    options.progress?.(done, total)
  }

  // Problems first, so a cap never hides them behind complete sets. Folder order is kept within each group.
  rows.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status))
  const limit = options.rowLimit ?? MAX_ROWS
  const mismatched = counts['wrong-version'] + counts['not-on-list']
  const judgedSets = total - counts.unreadable
  const notice = list && judgedSets > 0 && mismatched * 2 > judgedSets ? MOSTLY_WRONG : null

  return {
    notice,
    list: list ? { name: list.name, version: list.version, format: list.format, entries: list.entryCount } : null,
    folders,
    counts,
    total,
    rows: rows.slice(0, limit),
    unchecked,
    notes: [...new Set(notes)]
  }
}

/** The per-game core named in a folder's gamelist.xml, keyed by lower-case zip name. Empty when there is none. */
async function readGameListCores(folderPath: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  const path = join(folderPath, 'gamelist.xml')
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > MAX_GAMELIST_BYTES) return out
    for (const entry of scanGameList(await readFile(path, 'utf8'))) {
      const file = (entry.path ?? '').replace(/^\.?\//, '').toLowerCase()
      const core = entry.core?.value?.trim()
      if (file && core) out.set(file, core)
    }
  } catch {
    // No readable game list: the folder's default core is used.
  }
  return out
}
