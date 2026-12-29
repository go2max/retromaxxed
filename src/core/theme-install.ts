/**
 * "Add a theme from this computer". Takes one theme the person already has (a zip or a folder), checks it, and copies
 * it into themes/<name>/ on the card, through changes.ts (applyThemeFiles), so one Undo removes exactly what was added.
 *
 * Nothing is downloaded, linked or recommended here. Nothing is overwritten: a theme with the same name on the card is
 * refused, and the person is asked for another name. The computer's paths stay in the tool; the window never gets them.
 *
 * Reading the source happens first, in full. Only then is anything decided, so no problem is reported before all of it
 * has been read. A file that can't be read refuses the whole theme. It is never reported as fine, missing or empty.
 */
import { createReadStream } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { crc32 } from 'node:zlib'
import { XMLParser } from 'fast-xml-parser'
import { openPromise, type Entry, type ZipFile } from 'yauzl'
import { freeBytesOf, isMacExtra, nameProblem } from './archives'
import { applyThemeFiles, type StreamedFile } from './changes'
import { isThemeName } from './theme-name'
import { isReadyForGames, type ReadyState } from './bring-over'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import type { ApplyOutcome, Drive, Partition } from './types'

/** Most entries a source may hold before it is refused without reading further. */
export const THEME_LISTED_MAX = 10_000
/** Most files one theme may add, in one change (one Undo removes all of them). */
export const THEME_MAX_FILES = 10_000
/** Most bytes a theme may unpack to. */
export const THEME_MAX_BYTES = 1024 ** 3
/** Free space kept on top of the theme's own size. */
const SPARE_BYTES = 16 * 1024 * 1024
/** theme.xml is read in full up to this size. Larger ones are not read, and that is said. */
const THEME_XML_MAX = 512 * 1024
const MAX_DEPTH = 12

/** Extensions that are programs or scripts. A theme never holds one. */
const PROGRAM_EXTENSIONS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.vbs', '.msi', '.scr', '.lnk', '.dll', '.so', '.elf', '.bin', '.run',
  '.appimage', '.jar', '.sh', '.bash', '.py', '.pl', '.rb', '.js', '.app', '.dmg', '.desktop'
])

/** One entry of a source, as the checks see it. `head` is the first bytes; `text` is theme.xml's text when read. */
export interface SourceEntry {
  name: string
  isDir: boolean
  isLink: boolean
  encrypted: boolean
  bytes: number
  crc32: number | null
  head: Buffer | null
  text: string | null
}

export interface ThemeFile {
  /** Path inside the theme folder, "/" between parts. */
  rel: string
  /** Name as the source stores it (for a zip, the entry name; for a folder, the path inside the chosen folder). */
  entry: string
  bytes: number
  crc32: number
}

export type Inspection =
  | { ok: true; suggested: string; files: ThemeFile[]; bytes: number; macSkipped: number; warnings: string[]; notes: string[] }
  | { ok: false; reason: string }

/** A source that was read in full. `abs` is the computer's path and never leaves the tool. */
export type ThemeSource =
  | { ok: true; kind: 'zip' | 'folder'; abs: string; baseName: string; signature: { size: number; mtimeMs: number }; entries: SourceEntry[] }
  | { ok: false; reason: string }

/* ---------- Reading a source ---------- */

class TooMany extends Error {}

/** Reads a zip file in full. Refuses without reading on once it lists more than THEME_LISTED_MAX entries. */
export async function readThemeZip(abs: string): Promise<ThemeSource> {
  const baseName = baseOf(abs).replace(/\.zip$/i, '')
  const info = await lstat(abs).catch(() => null)
  if (info === null || !info.isFile() || info.isSymbolicLink()) return { ok: false, reason: "The zip couldn't be read, so nothing was copied." }
  let zip: ZipFile
  try {
    zip = await openPromise(abs, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, autoClose: false })
  } catch {
    return { ok: false, reason: "The zip couldn't be read. It may be damaged or split, so nothing was copied." }
  }
  const raw: Entry[] = []
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('entry', (entry: Entry) => {
        raw.push(entry)
        if (raw.length > THEME_LISTED_MAX) return reject(new TooMany())
        zip.readEntry()
      })
      zip.on('end', () => resolve())
      zip.on('error', reject)
      zip.readEntry()
    })
    const entries: SourceEntry[] = []
    for (const entry of raw) {
      const isDir = entry.fileName.endsWith('/')
      const name = isDir ? entry.fileName.slice(0, -1) : entry.fileName
      const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000
      const isLink = entry.versionMadeBy >> 8 === 3 && unixMode === 0o120000
      const base: SourceEntry = {
        name,
        isDir,
        isLink,
        encrypted: entry.isEncrypted(),
        bytes: entry.uncompressedSize,
        crc32: isDir ? null : entry.crc32,
        head: null,
        text: null
      }
      if (!isDir && !isLink && !base.encrypted && !isMacExtra(name)) {
        const wantText = posix.basename(name) === 'theme.xml' && entry.uncompressedSize <= THEME_XML_MAX
        const peeked = await peekZipEntry(zip, entry, wantText).catch(() => null)
        if (peeked === null) {
          zip.close()
          return { ok: false, reason: `${name} is damaged, or its data is not the size its listing says, so the theme was not copied.` }
        }
        base.head = peeked.head
        base.text = peeked.text
      }
      entries.push(base)
    }
    return { ok: true, kind: 'zip', abs, baseName, signature: { size: info.size, mtimeMs: info.mtimeMs }, entries }
  } catch (error) {
    if (error instanceof TooMany) return { ok: false, reason: `The zip has more than ${THEME_LISTED_MAX.toLocaleString()} entries, so nothing was copied.` }
    return { ok: false, reason: "The zip couldn't be read. It may be damaged or split, so nothing was copied." }
  } finally {
    zip.close()
  }
}

/** The first bytes of one zip entry, and its text when wanted. Read to the end of what is needed, then stopped. */
async function peekZipEntry(zip: ZipFile, entry: Entry, wantText: boolean): Promise<{ head: Buffer; text: string | null }> {
  const stream = await zip.openReadStreamPromise(entry)
  const chunks: Buffer[] = []
  let got = 0
  try {
    for await (const chunk of stream) {
      const buf = chunk as Buffer
      chunks.push(buf)
      got += buf.length
      if (!wantText && got >= 4) break
    }
  } finally {
    stream.destroy()
  }
  const all = Buffer.concat(chunks)
  if (wantText) {
    // The whole file is needed for theme.xml. A short read here is a damaged entry, caught by the copy's own check.
    return { head: all.subarray(0, 4), text: all.length <= THEME_XML_MAX ? all.toString('utf8') : null }
  }
  return { head: all.subarray(0, 4), text: null }
}

/** Reads a folder in full. Links are listed and never followed. Nothing is written. */
export async function readThemeFolder(abs: string): Promise<ThemeSource> {
  const baseName = baseOf(abs)
  const info = await lstat(abs).catch(() => null)
  if (info === null || !info.isDirectory() || info.isSymbolicLink()) {
    return { ok: false, reason: "The folder couldn't be read, or it is a link, so nothing was copied." }
  }
  const entries: SourceEntry[] = []
  const stack: { abs: string; rel: string; depth: number }[] = [{ abs, rel: '', depth: 0 }]
  while (stack.length > 0) {
    const next = stack.pop()!
    let listed
    try {
      listed = await readdir(next.abs, { withFileTypes: true })
    } catch {
      return { ok: false, reason: `${next.rel || baseName} couldn't be read, so the theme was not checked.` }
    }
    for (const dirent of listed) {
      const rel = next.rel ? `${next.rel}/${dirent.name}` : dirent.name
      if (entries.length > THEME_LISTED_MAX) return { ok: false, reason: `The folder has more than ${THEME_LISTED_MAX.toLocaleString()} entries, so nothing was copied.` }
      const child = join(next.abs, dirent.name)
      if (dirent.isSymbolicLink()) {
        entries.push(bare(rel, { isLink: true }))
        continue
      }
      if (dirent.isDirectory()) {
        if (next.depth + 1 > MAX_DEPTH) return { ok: false, reason: `${rel} is nested too deeply, so nothing was copied.` }
        entries.push(bare(rel, { isDir: true }))
        stack.push({ abs: child, rel, depth: next.depth + 1 })
        continue
      }
      if (!dirent.isFile()) {
        entries.push(bare(rel, { isLink: true }))
        continue
      }
      const measured = await measureFile(child, rel).catch(() => null)
      if (measured === null) return { ok: false, reason: `${rel} couldn't be read, so the theme was not copied.` }
      entries.push({ name: rel, isDir: false, isLink: false, encrypted: false, ...measured })
    }
  }
  const size = info.size
  return { ok: true, kind: 'folder', abs, baseName, signature: { size, mtimeMs: info.mtimeMs }, entries }
}

function bare(name: string, flags: { isDir?: boolean; isLink?: boolean }): SourceEntry {
  return { name, isDir: flags.isDir ?? false, isLink: flags.isLink ?? false, encrypted: false, bytes: 0, crc32: null, head: null, text: null }
}

/** Size, CRC-32, first bytes and (for theme.xml) text of one file, read once in full. */
async function measureFile(abs: string, rel: string): Promise<{ bytes: number; crc32: number; head: Buffer; text: string | null }> {
  const wantText = posix.basename(rel) === 'theme.xml'
  let crc = 0
  let bytes = 0
  const head: Buffer[] = []
  const text: Buffer[] = []
  let textBytes = 0
  for await (const chunk of createReadStream(abs, { highWaterMark: 1024 * 1024 })) {
    const buf = chunk as Buffer
    crc = crc32(buf, crc)
    if (bytes < 4) head.push(buf.subarray(0, 4 - bytes))
    bytes += buf.length
    if (wantText && textBytes <= THEME_XML_MAX) {
      text.push(buf)
      textBytes += buf.length
    }
  }
  const textValue = wantText && textBytes <= THEME_XML_MAX ? Buffer.concat(text).toString('utf8') : null
  return { bytes, crc32: crc >>> 0, head: Buffer.concat(head), text: textValue }
}

/* ---------- Deciding ---------- */

/** Says what a theme holds, or why it can't be used. Pure: works on the entries a source was read into. */
export function inspectEntries(source: { baseName: string; entries: SourceEntry[] }): Inspection {
  const macSkipped = source.entries.filter((e) => isMacExtra(e.name)).length
  const kept = source.entries.filter((e) => !isMacExtra(e.name))
  const refuse = (reason: string): Inspection => ({ ok: false, reason })

  if (kept.length > THEME_LISTED_MAX) return refuse(`has more than ${THEME_LISTED_MAX.toLocaleString()} entries, so nothing was copied.`)
  if (kept.some((e) => e.encrypted)) return refuse('is password-protected, so nothing was copied.')
  for (const e of kept) {
    if (e.isLink) return refuse(`${JSON.stringify(e.name)} is a link or special file. Links are not followed, so the theme was refused.`)
    const problem = nameProblem(e.name)
    if (problem !== null) return refuse(`${JSON.stringify(e.name)} ${problem}, so the theme was refused.`)
  }
  const lowerNames = new Map<string, string>()
  for (const e of kept) {
    const key = e.name.toLowerCase()
    const before = lowerNames.get(key)
    if (before !== undefined && before !== e.name) return refuse(`has two names that differ only in letter case (${JSON.stringify(before)} and ${JSON.stringify(e.name)}).`)
    lowerNames.set(key, e.name)
  }

  // Left out, not refused: version-control folders, and programs or scripts (a GitHub theme often has a build script).
  const left: string[] = []
  let leftFiles = 0
  const leftOut = new Map<SourceEntry, true>()
  for (const e of kept) {
    if (e.isDir) continue
    const inGit = e.name.split('/').some((part) => part === '.git' || part === '.github')
    if (inGit || programWhy(e) !== null) {
      leftFiles++
      left.push(e.name)
      leftOut.set(e, true)
    }
  }
  const main = kept.filter((e) => !leftOut.has(e) && !(e.isDir && (e.name.split('/').some((p) => p === '.git' || p === '.github'))))

  const all = main.filter((e) => !e.isDir)
  if (all.length > THEME_MAX_FILES) {
    return refuse(`has ${all.length.toLocaleString()} files. The most one theme can add at once is ${THEME_MAX_FILES.toLocaleString()}, so nothing was copied.`)
  }
  if (all.length === 0) return refuse('has no theme files in it, so nothing was copied.')

  let bytes = 0
  for (const e of all) {
    if (e.crc32 === null) return refuse(`has no checksum for ${JSON.stringify(e.name)}, so it can't be checked.`)
    if (!Number.isSafeInteger(e.bytes) || e.bytes < 0) return refuse(`lists a size for ${JSON.stringify(e.name)} that makes no sense.`)
    bytes += e.bytes
  }
  if (bytes > THEME_MAX_BYTES) return refuse('unpacks to more than 1 GB, so nothing was copied.')

  // Where the theme starts: at the top of the source, or one folder down (what GitHub zips hold).
  const topFiles = main.filter((e) => !e.isDir && !e.name.includes('/'))
  const rootXml = topFiles.find((e) => e.name === 'theme.xml')
  let prefix = ''
  if (rootXml === undefined) {
    const tops = new Set(main.filter((e) => e.name.includes('/')).map((e) => e.name.split('/')[0]!))
    if (topFiles.length > 0 || tops.size !== 1) {
      return refuse('has no theme.xml at its top, and it is not one theme folder. A theme needs theme.xml at its top, or one folder down.')
    }
    prefix = [...tops][0]!
    if (!all.some((e) => e.name === `${prefix}/theme.xml`)) {
      return refuse(`has no theme.xml in ${JSON.stringify(prefix)}, so it is not a theme.`)
    }
  }
  const xmlFiles = all.filter((e) => e.name === 'theme.xml' || e.name.endsWith('/theme.xml'))
  if (xmlFiles.length > 1) return refuse('holds more than one theme.xml, so it may hold more than one theme. Only one theme can be added at a time.')

  const under = prefix ? `${prefix}/` : ''
  const files: ThemeFile[] = all
    .filter((e) => e.name.startsWith(under))
    .map((e) => ({ rel: e.name.slice(under.length), entry: e.name, bytes: e.bytes, crc32: e.crc32 as number }))
  if (files.length === 0) return refuse('has no files in the theme folder.')

  const warnings: string[] = []
  const themeXml = all.find((e) => e.name === `${under}theme.xml`)!
  if (themeXml.text === null) {
    warnings.push("theme.xml couldn't be read in full, so it is not known whether the menu can use this theme.")
  } else {
    const parsed = parseThemeXml(themeXml.text)
    if (parsed === null) {
      warnings.push("theme.xml is not well-formed XML, so the menu most likely can't use this theme.")
    } else if (parsed.theme === undefined) {
      warnings.push("theme.xml has no <theme> part, so the menu most likely can't use this theme.")
    } else {
      const have = new Set(files.map((f) => f.rel))
      for (const target of includeTargets(parsed.theme)) {
        const rel = posix.normalize(target.replace(/^\/+/, ''))
        if (!have.has(rel)) warnings.push(`theme.xml includes ${JSON.stringify(target)}, which is not in this theme, so it most likely looks wrong.`)
      }
    }
  }

  const notes: string[] = []
  if (macSkipped > 0) notes.push(`${macSkipped} Mac leftover file${macSkipped === 1 ? '' : 's'} left out.`)
  if (leftFiles > 0) {
    const shown = left.slice(0, 3).join(', ') + (left.length > 3 ? ', …' : '')
    notes.push(
      leftFiles === 1
        ? `1 file that isn't part of a theme was left out: ${shown}.`
        : `${leftFiles} files that aren't part of a theme were left out: ${shown}.`
    )
  }
  const suggested = sanitizeName(prefix || source.baseName)
  return { ok: true, suggested, files, bytes, macSkipped, warnings, notes }
}

/** A program or a script by its name or its first bytes. Null when it is neither. */
function programWhy(e: SourceEntry): string | null {
  const ext = posix.extname(posix.basename(e.name)).toLowerCase()
  if (PROGRAM_EXTENSIONS.has(ext)) return ext === '.sh' || ext === '.bash' || ext === '.py' || ext === '.pl' || ext === '.rb' || ext === '.js' ? 'a script' : 'a program'
  const head = e.head
  if (head !== null && head.length >= 4 && head.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return 'a program'
  if (head !== null && head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) return 'a program'
  if (head !== null && head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) return 'a script'
  return null
}

const XML = new XMLParser({
  ignoreAttributes: true,
  processEntities: false,
  htmlEntities: false,
  parseTagValue: false,
  trimValues: true,
  isArray: (name) => name === 'include'
})

function parseThemeXml(text: string): { theme?: unknown } | null {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return null
  try {
    return XML.parse(text) as { theme?: unknown }
  } catch {
    return null
  }
}

function includeTargets(theme: unknown): string[] {
  if (typeof theme !== 'object' || theme === null) return []
  const raw = (theme as { include?: unknown }).include
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]
  return list.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim())
}

/** A folder name from a file name: letters, digits, _ . - and spaces, the rest changed to "-". */
export function sanitizeName(raw: string): string {
  const base = raw.replace(/\.zip$/i, '')
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]+/g, '-')
    .replace(/^[-._ ]+/, '')
    .slice(0, 80)
    .replace(/[-._ ]+$/, '')
  return cleaned === '' ? 'theme' : cleaned
}

function baseOf(abs: string): string {
  return abs.split(/[\\/]/).filter((p) => p !== '').pop() ?? ''
}

/* ---------- The card ---------- */

export interface InstallPlan {
  /** Why nothing can be copied, or null. */
  blocked: string | null
  name: string
  files: ThemeFile[]
  bytes: number
  freeBytes: number | null
  neededBytes: number
  /** True when a theme of this name is already on the card. Nothing is overwritten. */
  sameName: boolean
  partition: Partition | null
  /** Changes when the choices or the card change. Apply compares it with the preview. */
  signature: string
}

export interface PlanDeps {
  /** Free bytes on the games partition, or null when they can't be measured. Tests replace it. */
  freeBytes?: (root: string) => Promise<number | null>
  /** Whether the card has finished its first start. Tests replace it. */
  ready?: (drive: Drive) => Promise<ReadyState>
}

/** Reads the card and decides for one name. Writes nothing. */
export async function planThemeInstall(drive: Drive, inspection: Extract<Inspection, { ok: true }>, name: string, deps: PlanDeps = {}): Promise<InstallPlan> {
  const empty = (blocked: string, partition: Partition | null = null): InstallPlan => ({
    blocked,
    name,
    files: [],
    bytes: 0,
    freeBytes: null,
    neededBytes: 0,
    sameName: false,
    partition,
    signature: ''
  })
  if (!checkDrive(drive).ok) return empty('This card can not be used for this.')
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.mountPath) return empty('Needs exactly one games partition on this card. Nothing was copied.')
  const partition = partitions[0]!
  const root = partition.mountPath!

  const ready = await (deps.ready ?? isReadyForGames)(drive).catch((): ReadyState => 'not-started-yet')
  if (ready !== 'ready' && ready !== 'is-old-card') {
    return empty("This card hasn't finished its first start yet. Start the handheld once, then add the theme. Nothing was copied.", partition)
  }
  if (!isThemeName(name)) {
    return empty('Use letters, numbers, spaces, _ . or - for the name, up to 80 characters. Nothing was copied.', partition)
  }

  let existing: string[]
  try {
    existing = await readdir(`${root}/themes`).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[]
      throw error
    })
  } catch {
    return empty("The themes folder on the card couldn't be read. Nothing was copied.", partition)
  }
  const sameName = existing.some((e) => e.toLowerCase() === name.toLowerCase())
  if (sameName) {
    return { ...empty(`A theme called ${name} is already on the card. Nothing was overwritten. Choose another name.`, partition), name, sameName: true }
  }

  const bytes = inspection.bytes
  const free = await (deps.freeBytes ?? freeBytesOf)(root)
  const needed = bytes + SPARE_BYTES
  if (free === null) return { ...empty("The free space on the card couldn't be measured. Nothing was copied.", partition), name }
  if (free < needed) {
    return {
      ...empty(`This theme needs about ${mb(needed)} free, and the card has ${mb(free)}. Nothing was copied.`, partition),
      name,
      freeBytes: free,
      neededBytes: needed
    }
  }

  const files = inspection.files.map((f) => ({ ...f }))
  const signature = JSON.stringify({ name, files: files.map((f) => [f.rel, f.bytes, f.crc32]) })
  return { blocked: null, name, files, bytes, freeBytes: free, neededBytes: needed, sameName: false, partition, signature }
}

function mb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

/**
 * Copies the theme as one change. The source is checked again first: a zip by its size and time, a folder file by
 * file. Returns the change's outcome and the first plain reason a source turned out wrong, if any.
 */
export async function copyTheme(
  drive: Drive,
  source: Extract<ThemeSource, { ok: true }>,
  plan: InstallPlan,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ outcome: ApplyOutcome; fault: string | null }> {
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1) return { outcome: { status: 'failed', reason: 'other' }, fault: null }
  const single: Drive = { ...drive, partitions: [partitions[0]!] }
  const title = `Added theme ${plan.name}`
  const target = `themes/${plan.name}`

  if (source.kind === 'zip') {
    const zipped = zipFiles(source, plan.files, target)
    try {
      const outcome = await applyThemeFiles(single, zipped.files, title, (p) => onProgress(p.done, p.total), signal)
      return { outcome, fault: zipped.fault() }
    } finally {
      await zipped.close()
    }
  }

  const files: StreamedFile[] = plan.files.map((f) => {
    const abs = join(source.abs, ...f.entry.split('/'))
    return {
      path: `${target}/${f.rel}`,
      bytes: f.bytes,
      crc32: f.crc32,
      open: async () => {
        // Same size and time as when it was read. The CRC on the card copy catches anything else.
        const info = await lstat(abs)
        if (!info.isFile() || info.isSymbolicLink() || info.size !== f.bytes) throw new Error('changed')
        return createReadStream(abs, { highWaterMark: 1024 * 1024 })
      }
    }
  })
  const outcome = await applyThemeFiles(single, files, title, (p) => onProgress(p.done, p.total), signal)
  return { outcome, fault: null }
}

/**
 * The files of a checked zip, for the copy. The zip is opened once and read in the order the copy asks for them. Each
 * file's size and CRC-32 are checked as it is read: more or less data than listed stops the copy. A zip that has
 * changed since it was checked is not read at all.
 */
function zipFiles(
  source: Extract<ThemeSource, { ok: true }>,
  files: ThemeFile[],
  target: string
): { files: StreamedFile[]; close: () => Promise<void>; fault: () => string | null } {
  let zip: ZipFile | null = null
  const byName = new Map<string, Entry>()
  let fault: string | null = null
  const fail = (message: string): Error => {
    fault ??= message
    return new Error(message)
  }
  const open = async (): Promise<void> => {
    if (zip !== null) return
    const info = await lstat(source.abs).catch(() => null)
    if (info === null || info.size !== source.signature.size || info.mtimeMs !== source.signature.mtimeMs) {
      throw fail(`${source.baseName}.zip has changed since it was checked, so it was not copied.`)
    }
    const opened = await openPromise(source.abs, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true, autoClose: false })
    zip = opened
    await new Promise<void>((resolve, reject) => {
      opened.on('entry', (entry: Entry) => {
        byName.set(entry.fileName, entry)
        opened.readEntry()
      })
      opened.on('end', () => resolve())
      opened.on('error', reject)
      opened.readEntry()
    }).catch(() => {
      throw fail(`${source.baseName}.zip couldn't be read again, so it was not copied.`)
    })
  }
  return {
    files: files.map((f) => ({
      path: `${target}/${f.rel}`,
      bytes: f.bytes,
      crc32: f.crc32,
      open: async () => {
        await open()
        const entry = byName.get(f.entry)
        if (!entry || entry.uncompressedSize !== f.bytes || entry.crc32 !== f.crc32) {
          throw fail(`${f.entry} has changed since it was checked, so it was not copied.`)
        }
        return zipStream(zip!, entry, f, fail)
      }
    })),
    close: async () => {
      zip?.close()
    },
    fault: () => fault
  }
}

async function* zipStream(zip: ZipFile, entry: Entry, f: ThemeFile, fail: (message: string) => Error): AsyncGenerator<Uint8Array> {
  if (f.bytes === 0) return
  let total = 0
  let sum = 0
  const stream = await zip.openReadStreamPromise(entry)
  try {
    for await (const chunk of stream) {
      total += chunk.length
      if (total > f.bytes) throw fail(`${f.entry} is damaged (more data than listed), so it was not copied.`)
      sum = crc32(chunk, sum)
      yield chunk
    }
    if (total !== f.bytes) throw fail(`${f.entry} is damaged (shorter than listed), so it was not copied.`)
    if ((sum >>> 0) !== f.crc32) throw fail(`${f.entry} is damaged (checksum does not match), so it was not copied.`)
  } finally {
    stream.destroy()
  }
}

/** Looks at the card after a copy: which of the planned files are there with their size. Names only. */
export async function checkWritten(drive: Drive, plan: InstallPlan): Promise<{ written: number; missing: string[] }> {
  const root = gamesPartitions(drive)[0]?.mountPath
  if (!root) return { written: 0, missing: plan.files.map((f) => f.rel) }
  let written = 0
  const missing: string[] = []
  for (const f of plan.files) {
    const info = await lstat(`${root}/themes/${plan.name}/${f.rel}`).catch(() => null)
    if (info !== null && info.isFile() && info.size === f.bytes) written++
    else missing.push(f.rel)
  }
  return { written, missing }
}
