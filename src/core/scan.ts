import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readDtb } from './dtb'
import { listGamesIn } from './listing'
import { dtbsNamedInBootIni, findCloneHint, identifyChip, identifySystem } from './identify'
import type { CardReport, ConsoleSummary, Drive, DtbFile, Partition } from './types'

const BOOT_LABELS = new Set(['BOOT', 'EMUELEC'])
const GAMES_LABELS = new Set(['EASYROMS', 'EEROMS'])
/** Real DTB files are well under 1 MB. This stops a strange file from filling memory. */
const MAX_DTB_BYTES = 4 * 1024 * 1024

/** Looks at a card and describes it. Only ever reads. */
export async function scanCard(drive: Drive, isSample = false): Promise<CardReport> {
  const notes: string[] = []
  const boot = await findBootPartition(drive)
  const games = gamesPartitions(drive)[0]

  let dtbs: DtbFile[] = []
  let hasBootIni = false
  if (boot?.mountPath) {
    try {
      ;({ dtbs, hasBootIni } = await scanBoot(boot.mountPath))
    } catch {
      notes.push("The start-up partition couldn't be read.")
    }
  } else {
    notes.push('No readable start-up (BOOT) partition was found.')
  }

  let consoles: ConsoleSummary[] = []
  if (games?.mountPath) {
    try {
      consoles = await scanGames(games.mountPath)
    } catch {
      notes.push("The games partition couldn't be read.")
    }
  } else {
    notes.push('No readable games partition was found. On a two-card handheld, games may be on the other card.')
  }

  return {
    driveId: drive.id,
    title: drive.name,
    partitions: drive.partitions,
    chip: identifyChip(dtbs),
    system: identifySystem(drive.partitions, hasBootIni),
    cloneHint: findCloneHint(dtbs),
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

/** Mounted partitions labelled EASYROMS or EEROMS. Shared with backup. */
export function gamesPartitions(drive: Drive): Partition[] {
  return drive.partitions.filter((p) => p.mountPath && GAMES_LABELS.has((p.label ?? '').toUpperCase()))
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

export async function scanBoot(folder: string): Promise<{ dtbs: DtbFile[]; hasBootIni: boolean }> {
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
      name, size: info.size, sha256: '', compatible: [], model: null,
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
  return { dtbs, hasBootIni: iniName !== undefined }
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
