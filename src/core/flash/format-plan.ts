/**
 * The pure part of making a games card: the name rules, the folder rules, and the exact commands for each system.
 * Nothing here runs a program or touches a drive. Every value that goes into a command is checked first, and a
 * value that doesn't pass is refused with an error, so no command is built from it.
 *
 * Commands use fixed programs and fixed arguments. There is no shell. The disk is named only by its id, which
 * must match the strict pattern in guard.ts. The label and folder names are checked by the rules below.
 */
import { isValidDriveId, windowsDiskNumber } from './guard'
import { encodePowerShell } from './platform'

/** The name a new games card gets unless the person types another. Not EASYROMS, which is the system card's name. */
export const DEFAULT_GAMES_LABEL = 'ROMS2'

/** Smallest card the app will format as a games card. Real handheld cards are far bigger; this only stops nonsense. */
export const MIN_FORMAT_BYTES = 1_000_000_000

/** exFAT allows 15 characters. The app allows 11, the FAT32 limit, so a card can always be used either way. */
const LABEL = /^[A-Z0-9_-]{1,11}$/
const RESERVED_LABEL = 'EASYROMS'

/** Folder names the app creates on the card: lower case, plain characters, no reserved Windows names. */
const FOLDER = /^[a-z0-9_-][a-z0-9_.-]{0,39}$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

/** Mount-independent sizes and names only. The partition the card will have after formatting is always partition 1. */
export const FORMAT_PARTITION_TYPE = '7'

/** The label the person typed, in the form the card will hold, or null when it can't be used. */
export function normalizeLabel(typed: string): string | null {
  const label = typed.trim().toUpperCase()
  if (!LABEL.test(label)) return null
  if (label === RESERVED_LABEL) return null
  return label
}

/** Why a folder name can't be used on the new card, or null. Folder names are lower case here, as the app knows them. */
export function folderProblem(name: string): string | null {
  if (!FOLDER.test(name)) return 'a name with characters or length the card cannot use'
  if (WINDOWS_RESERVED.test(name)) return 'a name Windows reserves'
  if (/[. ]$/.test(name)) return 'a name ending in a dot or a space'
  return null
}

/**
 * The top-level folders to create. Only names that pass folderProblem. Duplicates are removed and the list is sorted,
 * so the same input always gives the same folders.
 */
export function topLevelFolders(names: string[]): { folders: string[]; left: string[] } {
  const folders = new Set<string>()
  const left: string[] = []
  for (const raw of names) {
    const top = raw.split('/')[0] ?? ''
    if (folderProblem(top)) {
      left.push(raw)
      continue
    }
    folders.add(top)
  }
  return { folders: [...folders].sort(), left }
}

/** Linux: the partition sfdisk creates, found by the naming rule of each disk kind. */
export function linuxPartitionDevice(id: string): string | null {
  if (!isValidDriveId(id, 'linux')) return null
  return /\d$/.test(id) ? `${id}p1` : `${id}1`
}

/** The fixed program, its arguments, and text for its standard input, where a program needs one. */
export interface FormatStep {
  file: string
  args: string[]
  input?: string
  /** How long the step may run. Formatting a large card can take minutes. */
  timeout: number
}

export interface FormatSpec {
  id: string
  /** Already normalised by normalizeLabel. */
  label: string
  /** The card's size in bytes, checked again by the Windows script. */
  size: number
}

const LINUX_SFDISK = '/usr/sbin/sfdisk'
/** Where mkfs.exfat is looked for, in order. The first one that exists is used. */
export const MKFS_EXFAT_PATHS = ['/usr/sbin/mkfs.exfat', '/sbin/mkfs.exfat', '/usr/bin/mkfs.exfat']

function checkSpec(spec: FormatSpec, platform: NodeJS.Platform): void {
  if (!isValidDriveId(spec.id, platform)) throw new RangeError('bad disk id')
  if (!LABEL.test(spec.label) || spec.label === RESERVED_LABEL) throw new RangeError('bad label')
  if (!Number.isSafeInteger(spec.size) || spec.size <= 0) throw new RangeError('bad size')
}

/**
 * Linux: one step writes an MBR table with one exFAT-typed (7) partition that fills the card. The second step makes the
 * exFAT file system on that partition. mkfsPath is the program found on this computer, checked by the caller.
 */
export function linuxSteps(spec: FormatSpec, mkfsPath: string): { partition: FormatStep; mkfs: (partDevice: string) => FormatStep } {
  checkSpec(spec, 'linux')
  return {
    partition: {
      file: LINUX_SFDISK,
      args: ['--wipe', 'always', spec.id],
      input: `label: dos\n,,${FORMAT_PARTITION_TYPE}\n`,
      timeout: 5 * 60_000
    },
    mkfs: (partDevice: string) => {
      if (linuxPartitionDevice(spec.id) !== partDevice) throw new RangeError('partition does not belong to this disk')
      return { file: mkfsPath, args: ['-n', spec.label, partDevice], timeout: 20 * 60_000 }
    }
  }
}

/**
 * macOS: diskutil makes an MBR table with one ExFAT partition that fills the disk, and gives it the label. The disk is
 * named without "/dev/", as diskutil expects. It unmounts the disk by itself.
 */
export function macStep(spec: FormatSpec): FormatStep {
  checkSpec(spec, 'darwin')
  const disk = spec.id.replace(/^\/dev\//, '')
  return {
    file: '/usr/sbin/diskutil',
    args: ['partitionDisk', disk, '1', 'MBRFormat', 'ExFAT', spec.label, 'R'],
    timeout: 20 * 60_000
  }
}

/**
 * The one line of the Windows script that says which bus types may be formatted. Kept as a constant so the test can
 * widen it for a virtual disk (a VHDX), and assert that it was there exactly once. Real cards are USB, SD or MMC.
 */
export const WINDOWS_BUS_LINE = "if (@('USB','SD','MMC') -notcontains ([string]$d.BusType)) { Write-Output 'REFUSED-BUS'; exit 3 }"

/**
 * Windows: one PowerShell script (passed as base64, like the other Windows steps). It checks the disk number, size, bus,
 * system flags, and offline or read-only state again, then clears the disk (diskpart if Clear-Disk refuses), initialises
 * it as MBR only if it is still RAW, makes one partition that fills the disk, formats it exFAT with the label, and gives
 * it a drive letter last. The letter comes last so Explorer does not offer to format a new, unformatted partition.
 * Each refusal prints REFUSED-* and exits 3 before anything changes. Markers printed after a change let the caller say
 * how far the card got.
 */
export function windowsScript(spec: FormatSpec): string {
  checkSpec(spec, 'win32')
  const disk = windowsDiskNumber(spec.id)
  if (disk === null || !Number.isSafeInteger(disk) || disk > 999) throw new RangeError('bad disk number')
  return [
    "$ErrorActionPreference = 'Stop'",
    `$d = Get-Disk -Number ${disk}`,
    `if ([uint64]$d.Size -ne ${spec.size}) { Write-Output 'REFUSED-SIZE'; exit 3 }`,
    WINDOWS_BUS_LINE,
    "if ($d.IsSystem -or $d.IsBoot) { Write-Output 'REFUSED-SYSTEM'; exit 3 }",
    // An offline or read-only disk is refused, not changed: the app does not switch those flags itself.
    "if ($d.IsOffline -or $d.IsReadOnly) { Write-Output 'REFUSED-STATE'; exit 3 }",
    "if ([string]$d.PartitionStyle -ne 'RAW') {",
    // Clear-Disk can refuse some readers. diskpart 'clean' is the second choice, for the same checked disk number.
    `  try { Clear-Disk -Number ${disk} -RemoveData -RemoveOEM -Confirm:$false }`,
    '  catch {',
    `    "select disk ${disk}\`nclean\`nexit" | & "$env:SystemRoot\\System32\\diskpart.exe" | Out-Null`,
    "    if ($LASTEXITCODE -ne 0) { throw 'not cleared' }",
    '  }',
    '}',
    "Write-Output 'CLEARED'",
    // Clear-Disk can leave the disk already initialised. Initialise only a RAW disk, and check the table after.
    `if ([string](Get-Disk -Number ${disk}).PartitionStyle -eq 'RAW') {`,
    `  Initialize-Disk -Number ${disk} -PartitionStyle MBR`,
    '}',
    `if ([string](Get-Disk -Number ${disk}).PartitionStyle -ne 'MBR') { Write-Output 'FAILED-STYLE'; exit 4 }`,
    "Write-Output 'PARTITIONED'",
    // Without -AssignDriveLetter Windows gives no letter here, so it doesn't offer to format the empty partition.
    `$p = New-Partition -DiskNumber ${disk} -UseMaximumSize`,
    `Format-Volume -Partition $p -FileSystem exFAT -NewFileSystemLabel '${spec.label}' -Confirm:$false | Out-Null`,
    "Write-Output 'FORMATTED'",
    // No free drive letter is not a failure of the format: the check afterwards reports the card as not mounted.
    // Windows may have given one by itself already: a second one would be an error.
    `try { if ([int](Get-Partition -DiskNumber ${disk} -PartitionNumber $p.PartitionNumber).DriveLetter -eq 0) { Add-PartitionAccessPath -DiskNumber ${disk} -PartitionNumber $p.PartitionNumber -AssignDriveLetter }; Write-Output 'LETTERED' }`,
    "catch { Write-Output 'NO-LETTER' }"
  ].join('\n')
}

/** The Windows script as the fixed program and arguments that run it. */
export function windowsStep(spec: FormatSpec): FormatStep {
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(windowsScript(spec))],
    timeout: 30 * 60_000
  }
}
