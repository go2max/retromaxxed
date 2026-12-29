/** Shared by the parts that move someone from an old system to a maintained one. */
import type { Partition } from './types'

export type SupportStatus = 'tested' | 'beta' | 'untested'
export type BoardGroup = 'original' | 'clone' | 'soy-sauce'

export interface BoardSupport {
  /** As printed on the circuit board, such as "R36S-V12 2023-08-18 Panel 4". */
  board: string
  group: BoardGroup
  status: SupportStatus
}

/** One maintained system, from data/systems.json. */
export interface SystemInfo {
  id: string
  name: string
  summary: string
  /** Release page, opened in the person's browser. */
  releases: string
  guide: string
  /** Hash the project publishes and what it covers, or null when it publishes none. */
  publishedHash: { kind: 'sha1' | 'sha256' | 'md5'; of: 'image' | 'download' } | null
  minCardBytes: number
  /** Set when the project only supports cards written with this program. The app then doesn't write the card itself. */
  writeWith?: 'rufus'
  warnings: string[]
  boards: BoardSupport[]
}

export interface PartitionInImage {
  type: number
  start: number
  size: number
}

export type ImageCheck =
  | { ok: true; path: string; size: number; sha256: string; sha1: string; partitions: PartitionInImage[] }
  | { ok: false; reason: 'not-an-image' | 'damaged' | 'missing-part' | 'too-little-space' | 'cancelled' | 'other' }

export interface FlashTarget {
  id: string
  name: string
  size: number
  partitions: Partition[]
}

export type FlashRefusal = 'not-allowed' | 'too-small' | 'image-on-card' | 'is-source-card' | 'changed'

export type FlashStage = 'waiting-for-permission' | 'preparing' | 'writing' | 'checking'
export interface FlashProgress {
  stage: FlashStage
  done: number
  total: number
}

export type FlashOutcome =
  /** checked: false means the user skipped the read-back. The card was written, but nothing proves it matches the image. */
  | { status: 'done'; bytes: number; checked: boolean }
  | { status: 'refused'; reason: FlashRefusal }
  /** Permission wasn't given. The card wasn't touched. */
  | { status: 'declined' }
  /** cardTouched: the card may be part-written and needs writing again. */
  | { status: 'failed'; reason: 'card-removed' | 'did-not-match' | 'cancelled' | 'not-permitted' | 'other'; cardTouched: boolean }

/** A folder of hardware files on the new card's start-up partition, one per handheld model. */
export interface ModelFolder {
  /** Path on the partition, with "/". */
  folder: string
  board: string
  group: BoardGroup | null
  /** The folder's screen matches the screen on the old card. */
  sameScreen: boolean
}

export interface CopyPlan {
  files: number
  bytes: number
  /** Files that already exist where they would go. They are never replaced. */
  existing: number
  freeBytes: number | null
  /** Files the card's format can't hold (4 GB or more on FAT32). */
  tooBig: string[]
}

export type CopyOutcome =
  | { status: 'done'; copied: number; skipped: number; bytes: number; problems: string[] }
  | { status: 'failed'; reason: 'full' | 'removed' | 'cancelled' | 'not-allowed' | 'other'; copied: number }
