import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readDtb } from './dtb'
import { whyNotDtb } from './dtb-inspect'
import { allConsoles, consoleInfo, isNonGameFolder } from './consoles'
import { cardFolderFor, listGamesIn } from './listing'
import { identifyKnownSystem } from './system-name'
import {
  dtbsNamedInBootIni,
  findCloneHint,
  identifyChip,
  identifyLayout,
  identifyScreen,
  identifySystem,
  screenCloneHint
} from './identify'
import { identifyBoard } from './board'
import { readHelperSystem } from './helper-system'
import { SECOND_CARD_NAME } from './card-kind'
import { emptyFact } from './card-roles'
import type { BootOtherFile, CardLayout, CardReport, ConsoleSummary, Drive, DtbFile, DtbProblem, Partition } from './types'

const BOOT_LABELS = new Set(['BOOT', 'EMUELEC'])
const GAMES_LABELS = new Set(['EASYROMS', 'EEROMS'])
const KNOWN_LABELS = new Set([...BOOT_LABELS, ...GAMES_LABELS])
/** A partition with this many known console folders at its root is taken to be a games partition, whatever its label. */
const MIN_CONSOLE_FOLDERS = 3
/** Real DTB files are well under 1 MB. This stops a strange file from filling memory. */
const MAX_DTB_BYTES = 4 * 1024 * 1024

/** Looks at a card and describes it. Only ever reads. */
export async function scanCard(drive: Drive, isSample = false, options: { quick?: boolean } = {}): Promise<CardReport> {
  const notes: string[] = []
  const boot = await findBootPartition(drive)
  const games = await findGamesPartition(drive)
  // Set when a folder that should hold something can't be read. Such a card is "unknown", never "empty" or "fine".
  let unreadable: string | null = null

  let dtbs: DtbFile[] = []
  let otherFiles: BootOtherFile[] = []
  let hasBootIni = false
  let startUpFiles: string[] | null = null
  let unlisted: string[] = []
  if (boot?.mountPath) {
    try {
      ;({ dtbs, hasBootIni, otherFiles, files: startUpFiles, unlisted } = await scanBoot(boot.mountPath))
    } catch {
      unreadable = "The start-up partition couldn't be read, so this card's kind is unknown."
    }
    if (unlisted.length > 0) {
      notes.push(
        `Some folders on the start-up partition couldn't be listed, so their files are not shown: ${unlisted.map((f) => `"${f}"`).join(', ')}.`
      )
    }
  } else if (games === undefined) {
    notes.push('No readable start-up (BOOT) partition was found.')
  }

  let consoles: ConsoleSummary[] = []
  if (games?.mountPath) {
    try {
      consoles = await scanGames(games.mountPath, options.quick === true)
    } catch {
      unreadable = "The games partition couldn't be read, so this card's kind is unknown."
    }
    if (!unreadable && consoles.length === 0 && (games.label ?? '').toUpperCase() === SECOND_CARD_NAME) {
      notes.push('This is a new games card, still empty.')
    }
  } else if (games === undefined) {
    notes.push('No readable games partition was found. On a two-card handheld, games may be on the other card.')
  }

  // A mounted partition whose top folder can't be listed is unreadable, even when it isn't the games or start-up one.
  // The names in each partition's top folder. They give the "empty" fact: a partition not listed is never "empty".
  const listings: (string[] | null)[] = []
  for (const partition of drive.partitions) {
    if (!partition.mountPath || unreadable) {
      listings.push(null)
      continue
    }
    const names = await readdir(partition.mountPath).then((list) => list.map(String), () => null)
    if (names === null) unreadable = "A part of this card couldn't be listed, so this card's kind is unknown."
    listings.push(names)
  }
  const empty = unreadable ? null : emptyFact(listings)
  const layout: CardLayout = unreadable
    ? 'unknown'
    : identifyLayout(boot !== undefined, games !== undefined)
  if (unreadable) notes.push(unreadable)
  else if (layout === 'games-only') notes.push('This looks like a second card that holds only games.')

  const screen = identifyScreen(dtbs)
  const helper = await readHelperSystem(games?.mountPath ?? null, boot?.mountPath ?? null)
  const board = identifyBoard({
    dtbs,
    partitions: drive.partitions,
    hasBootIni,
    // A part that can't be read is a read failure, so the card is never called blank.
    readFailed: unreadable !== null
  })
  return {
    driveId: drive.id,
    title: drive.name,
    partitions: drive.partitions,
    chip: identifyChip(dtbs),
    system: identifySystem(drive.partitions, hasBootIni),
    systemName: identifyKnownSystem({
      labels: drive.partitions.map((p) => p.label),
      startUpFiles,
      hasStartUpPartition: boot !== undefined,
      helper: { state: helper.state, name: helper.name }
    }),
    cloneHint: findCloneHint(dtbs) ?? screenCloneHint(screen),
    board,
    screen,
    layout,
    empty,
    dtbs,
    otherFiles,
    consoles,
    notes,
    isSample,
    sizesPending: options.quick === true
  }
}

/** The start-up partition: one labelled BOOT or EMUELEC, else the first mounted partition holding a .dtb file. Shared with backup. */
export async function findBootPartition(drive: Drive): Promise<Partition | undefined> {
  const labelled = drive.partitions.find(
    (p) => p.mountPath && BOOT_LABELS.has((p.label ?? '').toUpperCase())
  )
  return labelled ?? (await findMountedWith(drive, (names) => names.some(isDtb)))
}

/** Mounted partitions labelled EASYROMS or EEROMS. Shared with backup. Synchronous: call withGamesPartition first for a second card. */
export function gamesPartitions(drive: Drive): Partition[] {
  return drive.partitions.filter((p) => p.mountPath && GAMES_LABELS.has((p.label ?? '').toUpperCase()))
}

/**
 * With exactly two games partitions, each one's mount folder maps to the other's. A handheld record that names the other
 * games folder ("root") is a game on that partition. With one partition, or three, nothing maps: such records are
 * for a card that is not in this computer, and are never matched to a file here.
 */
export function otherGamesRoots(partitions: Partition[]): Map<string, string> {
  const out = new Map<string, string>()
  if (partitions.length !== 2) return out
  const [a, b] = partitions
  if (a?.mountPath && b?.mountPath) {
    out.set(a.mountPath, b.mountPath)
    out.set(b.mountPath, a.mountPath)
  }
  return out
}

/**
 * The games partition for a scan: the labelled one, else a mounted partition with no known label that holds
 * at least three known console folders. A second card for games may have any label.
 */
export async function findGamesPartition(drive: Drive): Promise<Partition | undefined> {
  return gamesPartitions(drive)[0] ?? secondCardPartition(drive) ?? (await findConsolePartition(drive))
}

/** A mounted partition named ROMS2 (the name the app suggests for a second card). Empty or not. */
function secondCardPartition(drive: Drive): Partition | undefined {
  return drive.partitions.find((p) => p.mountPath && (p.label ?? '').toUpperCase() === SECOND_CARD_NAME)
}

/**
 * Returns a copy of the drive in which a games partition found by its console folders is labelled EASYROMS,
 * so that gamesPartitions (listing, backup, changes) sees it. A drive that already has a games label is returned as it is.
 * The main process calls this once per lookup.
 */
export async function withGamesPartition(drive: Drive): Promise<Drive> {
  if (gamesPartitions(drive).length > 0) return drive
  const found = secondCardPartition(drive) ?? (await findConsolePartition(drive))
  if (!found) return drive
  // realLabel keeps the card's own name (ROMS2) so the app can show it wherever a person looks.
  return {
    ...drive,
    partitions: drive.partitions.map((p) => (p === found ? { ...p, label: 'EASYROMS', realLabel: p.label } : p))
  }
}

/** A mounted partition with none of the known labels, no hardware files, and at least three known console folders at its root. */
async function findConsolePartition(drive: Drive): Promise<Partition | undefined> {
  for (const partition of drive.partitions) {
    if (!partition.mountPath || KNOWN_LABELS.has((partition.label ?? '').toUpperCase())) continue
    const entries = await readdir(partition.mountPath, { withFileTypes: true }).catch(() => [])
    if (entries.some((e) => isDtb(e.name))) continue
    const folders = entries.filter((e) => e.isDirectory() && consoleInfo(e.name) !== undefined).length
    if (folders >= MIN_CONSOLE_FOLDERS) return partition
  }
  return undefined
}

async function findMountedWith(drive: Drive, test: (names: string[]) => boolean) {
  for (const partition of drive.partitions) {
    if (!partition.mountPath) continue
    const names = await readdir(partition.mountPath).catch(() => [])
    if (test(names)) return partition
  }
  return undefined
}

function isDtb(name: string): boolean {
  // "._" files are leftovers that Macs create, not real ones.
  return name.toLowerCase().endsWith('.dtb') && !name.startsWith('._')
}

/** Local date as YYYY-MM-DD, or null when there is no date. */
function dateOf(time: Date | undefined): string | null {
  if (!time || Number.isNaN(time.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`
}

/** How deep sub-folders are looked into on BOOT. Real cards have none, or one. */
const MAX_BOOT_DEPTH = 4
/** Most files listed from BOOT in one go, so a strange card can't fill memory or the screen. */
const MAX_OTHER_FILES = 500

/**
 * Lists the .orig, .tony and boot.ini files and the sub-folder .dtb files on BOOT. They are listed only:
 * they are not read, and they do not count towards what the handheld uses. Links are not followed.
 */
async function otherBootFiles(
  folder: string,
  depth = 0,
  prefix = ''
): Promise<{ files: BootOtherFile[]; unlisted: string[] }> {
  const found: BootOtherFile[] = []
  const unlisted: string[] = []
  const entries = await readdir(join(folder, prefix), { withFileTypes: true }).catch(() => null)
  if (!entries) return { files: [], unlisted: [prefix] }
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (found.length >= MAX_OTHER_FILES) break
    if (entry.name.startsWith('._')) continue
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    const lower = entry.name.toLowerCase()
    if (entry.isDirectory()) {
      if (isSystemFolder(entry.name)) continue
      if (depth < MAX_BOOT_DEPTH) {
        const inside = await otherBootFiles(folder, depth + 1, path)
        found.push(...inside.files)
        unlisted.push(...inside.unlisted)
      } else unlisted.push(path)
      continue
    }
    if (!entry.isFile()) continue
    let kind: BootOtherFile['kind'] | null = null
    if (lower.endsWith('.orig')) kind = 'orig'
    else if (lower.endsWith('.tony')) kind = 'tony'
    else if (lower === 'boot.ini' && prefix === '') kind = 'boot.ini'
    else if (lower.endsWith('.dtb') && prefix !== '') kind = 'dtb'
    if (!kind) continue
    const info = await stat(join(folder, path)).catch(() => null)
    if (!info?.isFile()) continue
    found.push({ path, size: info.size, modified: dateOf(info.mtime), kind })
  }
  return { files: found.slice(0, MAX_OTHER_FILES), unlisted }
}

/**
 * Folders that macOS and Windows put on every card they touch (".Trashes", "System Volume Information"). They often
 * can't be opened, and never hold the card's own files, so they are passed over and never count as "couldn't be read".
 */
function isSystemFolder(name: string): boolean {
  return name.startsWith('.') || name === 'System Volume Information' || name.toUpperCase() === '$RECYCLE.BIN'
}

/** Works out why a hardware file can't be used, or null when it reads fine. */
function problemOf(size: number, bytes: Buffer | null, parsed: boolean): DtbProblem | null {
  if (size === 0) return 'empty'
  if (size > MAX_DTB_BYTES) return 'too-large'
  if (!bytes) return 'unreadable'
  if (parsed) return null
  return whyNotDtb(bytes)
}

/**
 * The hardware files boot.ini loads that are not on the card. A boot.ini with "if" names files for several handhelds and
 * loads the one that fits, so there a missing one is normal as long as another is there. A name with a folder in front
 * is not judged: only the top folder was listed.
 */
export function missingFromBootIni(ini: string, active: Iterable<string>, present: ReadonlySet<string>): string[] {
  const lines = ini.split(/\r?\n/).filter((l) => !/^\s*#/.test(l))
  const inFolder = (name: string) => lines.some((l) => l.toLowerCase().includes(`/${name}`))
  const missing = [...active].filter((n) => !present.has(n) && !inFolder(n))
  const chooses = lines.some((l) => /(^|[;\s])if\s/.test(l))
  return chooses && [...active].some((n) => present.has(n) || inFolder(n)) ? [] : missing
}

export async function scanBoot(
  folder: string
): Promise<{ dtbs: DtbFile[]; hasBootIni: boolean; otherFiles: BootOtherFile[]; files: string[]; unlisted: string[]; missingInUse: string[] }> {
  const names = await readdir(folder)
  const iniName = names.find((n) => n.toLowerCase() === 'boot.ini')
  const ini = iniName ? await readFile(join(folder, iniName), 'utf8').catch(() => '') : ''
  const active = dtbsNamedInBootIni(ini)

  const dtbs: DtbFile[] = []
  for (const name of names.filter(isDtb).sort()) {
    const path = join(folder, name)
    const info = await stat(path).catch(() => null)
    if (!info?.isFile()) continue
    const file: DtbFile = {
      name, size: info.size, sha256: '', compatible: [], model: null, screenKey: null,
      active: active.has(name.toLowerCase()), readable: false,
      modified: dateOf(info.mtime), problem: null
    }
    let bytes: Buffer | null = null
    if (info.size <= MAX_DTB_BYTES) bytes = await readFile(path).catch(() => null)
    const parsed = bytes ? readDtb(bytes) : null
    file.problem = problemOf(info.size, bytes, parsed !== null)
    if (bytes) file.sha256 = createHash('sha256').update(bytes).digest('hex')
    if (parsed) Object.assign(file, parsed, { readable: true })
    dtbs.push(file)
  }
  const { files: otherFiles, unlisted } = await otherBootFiles(folder)
  // Hardware files that boot.ini loads but that are not on the card: the card can't start with them.
  const present = new Set(names.filter(isDtb).map((n) => n.toLowerCase()))
  const missingInUse = missingFromBootIni(ini, active, present)
  return { dtbs, hasBootIni: iniName !== undefined, otherFiles, files: names, unlisted, missingInUse }
}

/** One row of the card's folder list. Unknown folders have no games and are never read. */
export interface CardFolderRow {
  /** The folder as the card spells it, with "/" between parts, such as "PICO-8/carts". */
  folder: string
  /** The console's name, or "Unknown" for a folder the data file doesn't list. */
  name: string
  known: boolean
  games: number
  bytes: number
}

export interface CardFolderScan {
  /** Known folders first, by number of games; unknown folders last, by name. */
  rows: CardFolderRow[]
  /** One plain sentence when there is nothing to list or the games folder couldn't be read. Otherwise null. */
  message: string | null
}

/**
 * Lists the console folders on a games partition: each known folder with its name and game count, and each folder
 * the data file doesn't know as "Unknown". Only reads: unknown folders are not opened. Never throws; a games
 * folder that can't be read is said so, not shown as empty.
 */
export async function scanCardFolders(root: string): Promise<CardFolderScan> {
  let top
  try {
    top = await readdir(root, { withFileTypes: true })
  } catch {
    return { rows: [], message: "The card's games folder couldn't be read, so its folders can't be listed." }
  }
  const topNames = new Map<string, string>()
  for (const entry of top) if (entry.isDirectory()) topNames.set(entry.name.toLowerCase(), entry.name)

  let listing
  try {
    listing = await listGamesIn(root, { titles: false })
  } catch {
    return { rows: [], message: "The card's games folder couldn't be read, so its folders can't be listed." }
  }
  const counts = new Map<string, { games: number; bytes: number }>()
  for (const game of listing.games) {
    const c = counts.get(game.consoleFolder) ?? { games: 0, bytes: 0 }
    c.games++
    c.bytes += game.bytes
    counts.set(game.consoleFolder, c)
  }

  const rows: CardFolderRow[] = []
  const claimed = new Set<string>()
  for (const info of allConsoles()) {
    const folder = await cardFolderFor(root, info, topNames)
    if (folder === null) continue
    claimed.add((folder.split('/')[0] ?? folder).toLowerCase())
    const c = counts.get(folder) ?? { games: 0, bytes: 0 }
    rows.push({ folder, name: info.name, known: true, games: c.games, bytes: c.bytes })
  }
  // A top-level folder that holds a known nested folder (such as pico-8 for pico-8/carts) is not unknown.
  const parents = new Set(allConsoles().filter((c) => c.folder.includes('/')).map((c) => c.folder.split('/')[0] ?? ''))
  for (const [lower, name] of [...topNames].sort((a, b) => a[1].localeCompare(b[1]))) {
    if (claimed.has(lower) || parents.has(lower) || consoleInfo(name) || isNonGameFolder(name)) continue
    rows.push({ folder: name, name: 'Unknown', known: false, games: 0, bytes: 0 })
  }

  const known = rows.filter((r) => r.known).sort((a, b) => b.games - a.games || a.name.localeCompare(b.name))
  const unknown = rows.filter((r) => !r.known)
  const message = known.length === 0 ? 'No known games folder was found on this card.' : null
  return { rows: [...known, ...unknown], message }
}

/** Counts games per known console in a games partition. Same rules as readLibrary, without reading titles. */
export async function scanGames(folder: string, quick = false): Promise<ConsoleSummary[]> {
  const { games } = await listGamesIn(folder, { titles: false, quick })
  const byFolder = new Map<string, ConsoleSummary>()
  for (const game of games) {
    const summary = byFolder.get(game.consoleFolder) ?? {
      folder: game.consoleFolder,
      name: game.consoleName,
      games: 0,
      bytes: 0
    }
    summary.games++
    summary.bytes += game.bytes
    byFolder.set(game.consoleFolder, summary)
  }
  return [...byFolder.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name))
}
