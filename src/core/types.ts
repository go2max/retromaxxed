/** Shared shapes. Nothing in src/core may import Electron, so it can be tested on its own. */

export interface Partition {
  label: string | null
  filesystem: string | null
  size: number | null
  /** Folder or drive letter where the computer has opened it, if it has. */
  mountPath: string | null
}

export interface Drive {
  /** The computer's own name for the drive, such as /dev/disk4 or \\.\PHYSICALDRIVE2. */
  id: string
  name: string
  size: number | null
  bus: string | null
  /** null means the computer didn't say. Treat that as "not safe". */
  removable: boolean | null
  system: boolean
  partitions: Partition[]
}

export interface DtbFile {
  name: string
  size: number
  sha256: string
  /** Hardware names the file declares, such as "rockchip,rk3326". */
  compatible: string[]
  model: string | null
  /** True when boot.ini names this file. */
  active: boolean
  readable: boolean
}

export type Chip = 'rk3326' | 'other' | 'unknown'

export interface ChipResult {
  chip: Chip
  /** Name of the other chip, when known. */
  found: string | null
  evidence: string[]
}

export type SystemFamily = 'arkos-family' | 'emuelec-family' | 'unknown'

export interface SystemResult {
  family: SystemFamily
  evidence: string[]
}

export interface ConsoleSummary {
  folder: string
  name: string
  games: number
  bytes: number
}

export interface CardReport {
  driveId: string
  title: string
  partitions: Partition[]
  chip: ChipResult
  system: SystemResult
  cloneHint: string | null
  dtbs: DtbFile[]
  consoles: ConsoleSummary[]
  /** Plain sentences about anything we couldn't read. */
  notes: string[]
  isSample: boolean
}

export interface BackupPlan {
  /** Start-up and hardware files from the BOOT partition. */
  boot: { files: number; bytes: number }
  saves: { files: number; bytes: number; byConsole: { folder: string; name: string; files: number }[] }
  notes: string[]
}

export interface BackupProgress {
  done: number
  total: number
}

export type BackupOutcome =
  | { status: 'complete'; name: string; files: number; bytes: number }
  /** Some files could not be read. What could be read is kept, and the file name says "incomplete". */
  | { status: 'incomplete'; name: string; files: number; bytes: number; missed: string[] }
  | { status: 'nothing' }
  | { status: 'failed'; reason: 'card-removed' | 'disk-full' | 'unsafe-folder' | 'other' }

export interface BackupSummary {
  name: string
  bytes: number
  /** ISO 8601. */
  created: string
  complete: boolean
}
