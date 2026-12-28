import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readDtb } from './dtb'
import { consoleInfo } from './consoles'
import { listGamesIn } from './listing'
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
import { SECOND_CARD_NAME } from './card-kind'
import type { CardLayout, CardReport, ConsoleSummary, Drive, DtbFile, Partition } from './types'

const BOOT_LABELS = new Set(['BOOT', 'EMUELEC'])
const GAMES_LABELS = new Set(['EASYROMS', 'EEROMS'])
const KNOWN_LABELS = new Set([...BOOT_LABELS, ...GAMES_LABELS])
/** A partition with this many known console folders at its root is taken to be a games partition, whatever its label. */
const MIN_CONSOLE_FOLDERS = 3
/** Real DTB files are well under 1 MB. This stops a strange file from filling memory. */
const MAX_DTB_BYTES = 4 * 1024 * 1024

/** Looks at a card and describes it. Only ever reads. */
export async function scanCard(drive: Drive, isSample = false): Promise<CardReport> {
  const notes: string[] = []
  const boot = await findBootPartition(drive)
  const games = await findGamesPartition(drive)
  // Set when a folder that should hold something can't be read. Such a card is "unknown", never "empty" or "fine".
  let unreadable: string | null = null

  let dtbs: DtbFile[] = []
  let hasBootIni = false
  let startUpFiles: string[] | null = null
  if (boot?.mountPath) {
    try {
      ;({ dtbs, hasBootIni, files: startUpFiles } = await scanBoot(boot.mountPath))
    } catch {
      unreadable = "The start-up partition couldn't be read, so this card's kind is unknown."
    }
  } else if (games === undefined) {
    notes.push('No readable start-up (BOOT) partition was found.')
  }

  let consoles: ConsoleSummary[] = []
  if (games?.mountPath) {
    try {
      consoles = await scanGames(games.mountPath)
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
  for (const partition of drive.partitions) {
    if (!partition.mountPath || unreadable) continue
    const listed = await readdir(partition.mountPath).then(() => true, () => false)
    if (!listed) unreadable = "A part of this card couldn't be listed, so this card's kind is unknown."
  }
  const layout: CardLayout = unreadable
    ? 'unknown'
    : identifyLayout(boot !== undefined, games !== undefined)
  if (unreadable) notes.push(unreadable)
  else if (layout === 'games-only') notes.push('This looks like a second card that holds only games.')

  const screen = identifyScreen(dtbs)
  return {
    driveId: drive.id,
    title: drive.name,
    partitions: drive.partitions,
    chip: identifyChip(dtbs),
    system: identifySystem(drive.partitions, hasBootIni),
    systemName: identifyKnownSystem({
      labels: drive.partitions.map((p) => p.label),
      startUpFiles,
      hasStartUpPartition: boot !== undefined
    }),
    cloneHint: findCloneHint(dtbs) ?? screenCloneHint(screen),
    screen,
    layout,
    dtbs,
    consoles,
    notes,
    isSample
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

export async function scanBoot(
  folder: string
): Promise<{ dtbs: DtbFile[]; hasBootIni: boolean; files: string[] }> {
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
      active: active.has(name.toLowerCase()), readable: false
    }
    if (info.size <= MAX_DTB_BYTES) {
      const bytes = await readFile(path).catch(() => null)
      if (bytes) {
        file.sha256 = createHash('sha256').update(bytes).digest('hex')
        const parsed = readDtb(bytes)
        if (parsed) Object.assign(file, parsed, { readable: true })
      }
    }
    dtbs.push(file)
  }
  return { dtbs, hasBootIni: iniName !== undefined, files: names }
}

/** Counts games per known console in a games partition. Same rules as readLibrary, without reading titles. */
export async function scanGames(folder: string): Promise<ConsoleSummary[]> {
  const { games } = await listGamesIn(folder, { titles: false })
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
