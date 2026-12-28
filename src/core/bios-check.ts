/**
 * Checks the BIOS files (each console's own start-up software) on a games partition. Read-only: it lists folders,
 * reads small files to add up their checksums, and never changes, moves or links to anything.
 * The table lives in data/bios-details.json. Names and checksums only; no BIOS file is stored here.
 */
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import rawDetails from '../../data/bios-details.json'

/** Files bigger than this are not read for a checksum. Real BIOS files are much smaller. */
export const MAX_BIOS_BYTES = 8 * 1024 * 1024
/** Names from the card are cut to this length before they are shown. */
const MAX_NAME_CHARS = 120
const BIOS_FOLDER = 'bios'

export interface BiosVersion {
  md5: string
  version: string
  source: string
}

export interface BiosFile {
  name?: string
  prefix?: string
  exts?: string[]
  requirement: 'required' | 'optional'
  /** Files with the same group are one slot: any one of them meets it. */
  group?: string
  versions: BiosVersion[]
}

export interface BiosConsole {
  name: string
  /** Card folders the emulators read. The first one is where the files belong. */
  folders: string[]
  cores: string[]
  affects: string
  files: BiosFile[]
}

export interface BiosTable {
  consoles: Record<string, BiosConsole>
}

export const BIOS_TABLE = rawDetails as unknown as BiosTable

export type BiosStatus = 'correct' | 'unrecognised' | 'present' | 'unreadable' | 'wrong-name' | 'wrong-folder' | 'missing' | 'not-there'
export type BiosLevel = 'ok' | 'note' | 'problem'

export interface BiosSlotResult {
  /** The names the slot accepts, such as "bios_CD_U.bin, bios_CD_E.bin or bios_CD_J.bin". */
  expected: string
  /** The card folder it belongs in, such as "bios". */
  folder: string
  requirement: 'required' | 'optional'
  status: BiosStatus
  level: BiosLevel
  /** The file's name on the card, when one was found. */
  found: string | null
  /** The card folder it was found in. "" means the top of the games partition. */
  foundIn: string | null
  message: string
}

export interface BiosConsoleResult {
  folder: string
  name: string
  cores: string[]
  affects: string
  level: BiosLevel
  slots: BiosSlotResult[]
}

export interface BiosReport {
  hasBiosFolder: boolean
  /** Only consoles that have a folder on the card or a BIOS file found for them. */
  consoles: BiosConsoleResult[]
  /** Plain sentences about anything that couldn't be read. */
  notes: string[]
}

export interface CheckOptions {
  table?: BiosTable
  signal?: AbortSignal
}

/** One regular file in a card folder. Only names and sizes are kept; nothing is read until a checksum is needed. */
interface Present {
  name: string
  lower: string
  /** Card folder name, "" for the top of the games partition. */
  folder: string
  /** Lower-case card folder name. */
  folderKey: string
  path: string
}

/** Which result wins when a slot has more than one file on the card. Higher is better. */
const RANK: Record<BiosStatus, number> = {
  correct: 6,
  present: 5,
  unrecognised: 4,
  unreadable: 3,
  'wrong-name': 2,
  'wrong-folder': 1,
  missing: 0,
  'not-there': 0
}

/** Shown when the card has no games partition at all. */
export function noPartitionReport(): BiosReport {
  return { hasBiosFolder: false, consoles: [], notes: ['No games partition was found on this card, so the BIOS folder could not be checked.'] }
}

/** Checks one games partition folder. Only reads. Throws only if the partition folder itself can't be listed. */
export async function checkBiosFiles(root: string, options: CheckOptions = {}): Promise<BiosReport> {
  const table = options.table ?? BIOS_TABLE
  const notes: string[] = []
  const dirs = await subfolders(root)
  const hasBiosFolder = dirs.has(BIOS_FOLDER)
  if (!hasBiosFolder) notes.push('This card has no bios folder, so no BIOS files were found on it.')

  const hashes = new Map<string, string | null>()
  const allFiles = Object.values(table.consoles).flatMap((c) => c.files)
  let elsewhere: Present[] | null = null
  const consoles: BiosConsoleResult[] = []

  for (const [key, rule] of Object.entries(table.consoles)) {
    if (options.signal?.aborted) throw new Error('stopped')
    const folders = rule.folders.map((f) => f.toLowerCase())
    const expected = folders[0] ?? BIOS_FOLDER
    const present: Present[] = []
    for (const folderKey of folders) {
      const actual = dirs.get(folderKey)
      if (actual) present.push(...(await regularFiles(join(root, actual), actual, folderKey, notes)))
    }
    // Files in the bios folder that no rule names: candidates for "wrong name".
    const unnamed = present.filter((p) => p.folderKey === BIOS_FOLDER && !allFiles.some((f) => fileMatches(f, p.lower)))

    const slots: BiosSlotResult[] = []
    for (const files of slotsOf(rule.files)) {
      const ctx: SlotContext = { files, present, unnamed, expected, folders, hashes }
      let slot = await checkSlot(ctx)
      if (slot.status === 'missing' || slot.status === 'not-there') {
        elsewhere ??= await listElsewhere(root, dirs)
        const moved = findElsewhere(elsewhere, ctx)
        if (moved) slot = moved
      }
      slots.push(slot)
    }
    const consoleHere = dirs.has(key)
    if (!consoleHere && !slots.some((s) => s.found !== null)) continue
    consoles.push({ folder: key, name: rule.name, cores: rule.cores, affects: rule.affects, level: consoleLevel(slots), slots })
  }
  return { hasBiosFolder, consoles, notes }
}

interface SlotContext {
  files: BiosFile[]
  present: Present[]
  unnamed: Present[]
  expected: string
  folders: string[]
  hashes: Map<string, string | null>
}

async function checkSlot(ctx: SlotContext): Promise<BiosSlotResult> {
  const { files, expected, hashes } = ctx
  const names = joinNames(files.map(displayName))
  const requirement = files[0]!.requirement
  const base = { expected: names, folder: expected, requirement }

  const matches = ctx.present.filter((p) => files.some((f) => fileMatches(f, p.lower)))
  if (matches.length > 0) {
    matches.sort((a, b) => Number(a.folderKey !== expected) - Number(b.folderKey !== expected))
    let best: BiosSlotResult | undefined
    for (const m of matches) {
      const rule = files.find((f) => fileMatches(f, m.lower))!
      const result = await judge(m, rule, base, expected, hashes)
      if (!best || RANK[result.status] > RANK[best.status]) best = result
      if (result.status === 'correct') break
    }
    return best!
  }

  // Not where it belongs. A file with the right checksum under another name is a wrong name.
  const versions = files.flatMap((f) => f.versions)
  if (versions.length > 0) {
    for (const p of ctx.unnamed) {
      const md5 = await sizedHash(p.path, hashes)
      if (md5 && versions.some((v) => v.md5 === md5)) {
        const shown = safeName(p.name)
        const right = displayName(files.find((f) => f.versions.some((v) => v.md5 === md5))!)
        return {
          ...base, status: 'wrong-name', level: levelFor(requirement, 'wrong'), found: shown, foundIn: p.folder,
          message: `Found as ${shown} in the ${p.folder} folder. Its contents match ${right}, so the name is wrong. Rename it to ${right}.`
        }
      }
    }
  }
  if (requirement === 'required') {
    return {
      ...base, status: 'missing', level: 'problem', found: null, foundIn: null,
      message: `Missing. It needs ${names} in the ${expected} folder.`
    }
  }
  return { ...base, status: 'not-there', level: 'ok', found: null, foundIn: null, message: 'Not there. This file is optional.' }
}

/** Compares one found file with its rule. Only the checksum of a small file is read. */
async function judge(
  p: Present,
  rule: BiosFile,
  base: { expected: string; folder: string; requirement: 'required' | 'optional' },
  expected: string,
  hashes: Map<string, string | null>
): Promise<BiosSlotResult> {
  const where = p.folderKey === expected ? '' : ` It is in the ${p.folder} folder. The usual place is ${expected}.`
  const shown = { ...base, found: safeName(p.name), foundIn: p.folder }
  const unreadable = { ...shown, status: 'unreadable' as const, level: 'note' as const, message: `Found, but it could not be read.${where}` }
  if (rule.versions.length === 0) {
    return { ...shown, status: 'present', level: 'ok', message: `Present. Its version is not checked.${where}` }
  }
  const size = await sizeOf(p.path)
  if (size === null) return unreadable
  if (size > MAX_BIOS_BYTES) {
    return { ...shown, status: 'present', level: 'ok', message: `Present. It is too large to check, so its version is not checked.${where}` }
  }
  const md5 = await hashOf(p.path, hashes)
  if (md5 === null) return unreadable
  const match = rule.versions.find((v) => v.md5 === md5)
  if (match) return { ...shown, status: 'correct', level: 'ok', message: `Correct: ${match.version}.${where}` }
  return {
    ...shown, status: 'unrecognised', level: 'note',
    message: `Found, but its version is not on the list. It may still work, or it may be a different or damaged file.${where}`
  }
}

/** A slot whose file sits in the wrong place: a problem for a required file, a note for an optional one. */
function findElsewhere(list: Present[], ctx: SlotContext): BiosSlotResult | null {
  const found = list.find((p) => !ctx.folders.includes(p.folderKey) && ctx.files.some((f) => fileMatches(f, p.lower)))
  if (!found) return null
  const requirement = ctx.files[0]!.requirement
  const place = found.folder === '' ? 'the top of the games partition' : `the ${found.folder} folder`
  const shown = safeName(found.name)
  return {
    expected: joinNames(ctx.files.map(displayName)), folder: ctx.expected, requirement,
    status: 'wrong-folder', level: levelFor(requirement, 'wrong'), found: shown, foundIn: found.folder,
    message: `Found ${shown} in ${place}. It belongs in the ${ctx.expected} folder.`
  }
}

/** The names at the top of the games partition and at the top of every other folder. Only names are read. */
async function listElsewhere(root: string, dirs: Map<string, string>): Promise<Present[]> {
  const list = await regularFiles(root, '', '', [])
  for (const [key, actual] of dirs) list.push(...(await regularFiles(join(root, actual), actual, key, [])))
  return list
}

function levelFor(requirement: 'required' | 'optional', kind: 'wrong'): BiosLevel {
  return kind === 'wrong' && requirement === 'required' ? 'problem' : 'note'
}

// ---- Helpers ----

function slotsOf(files: BiosFile[]): BiosFile[][] {
  const slots: BiosFile[][] = []
  const byGroup = new Map<string, BiosFile[]>()
  for (const file of files) {
    if (!file.group) {
      slots.push([file])
      continue
    }
    let slot = byGroup.get(file.group)
    if (!slot) {
      slot = []
      byGroup.set(file.group, slot)
      slots.push(slot)
    }
    slot.push(file)
  }
  return slots
}

function fileMatches(file: BiosFile, lower: string): boolean {
  if (file.name && lower === file.name.toLowerCase()) return true
  if (file.prefix) {
    return lower.startsWith(file.prefix.toLowerCase()) && (!file.exts || file.exts.some((e) => lower.endsWith(e.toLowerCase())))
  }
  return false
}

function displayName(file: BiosFile): string {
  return file.name ?? `${file.prefix}*`
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
}

function consoleLevel(slots: BiosSlotResult[]): BiosLevel {
  if (slots.some((s) => s.level === 'problem')) return 'problem'
  if (slots.some((s) => s.level === 'note')) return 'note'
  return 'ok'
}

/** A card name as plain text: control characters removed, and cut short. */
export function safeName(name: string): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '?')
  return clean.length > MAX_NAME_CHARS ? `${clean.slice(0, MAX_NAME_CHARS)}...` : clean
}

/** Folders directly inside the games partition, keyed by lower-case name. Symbolic links are left out. */
async function subfolders(root: string): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) map.set(entry.name.toLowerCase(), entry.name)
  }
  return map
}

/** Regular files directly inside one folder. Symbolic links and folders are skipped, never followed. */
async function regularFiles(dir: string, folder: string, folderKey: string, notes: string[]): Promise<Present[]> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    if (folder !== '') notes.push(`The ${safeName(folder)} folder could not be read.`)
    return []
  }
  const out: Present[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    out.push({ name: entry.name, lower: entry.name.toLowerCase(), folder, folderKey, path: join(dir, entry.name) })
  }
  return out
}

async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch {
    return null
  }
}

async function sizedHash(path: string, cache: Map<string, string | null>): Promise<string | null> {
  const size = await sizeOf(path)
  if (size === null || size > MAX_BIOS_BYTES) return null
  return hashOf(path, cache)
}

async function hashOf(path: string, cache: Map<string, string | null>): Promise<string | null> {
  if (cache.has(path)) return cache.get(path) ?? null
  let md5: string | null
  try {
    md5 = createHash('md5').update(await readFile(path)).digest('hex')
  } catch {
    md5 = null
  }
  cache.set(path, md5)
  return md5
}
