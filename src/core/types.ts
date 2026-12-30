/** Shared shapes. Nothing in src/core may import Electron, so it can be tested on its own. */
import type { BoardResult } from './board'
import type { SystemName } from './system-name'

export interface Partition {
  label: string | null
  filesystem: string | null
  size: number | null
  /** Folder or drive letter where the computer has opened it, if it has. */
  mountPath: string | null
  /** The computer's name for this partition, such as /dev/sdb1. Null when the computer doesn't say. */
  device?: string | null
  /** The system's volume id (Linux: lsblk UUID). Null or missing when the system doesn't give one (see card-mark.ts). */
  volumeId?: string | null
  /** Set only when the app shows this partition under another name (EASYROMS inside, ROMS2 on the card). The card's own name. */
  realLabel?: string | null
}

export interface Drive {
  /** The computer's own name for the drive, such as /dev/disk4 or \\.\PHYSICALDRIVE2. */
  id: string
  /** The name shown on screen. A reader's generic name is replaced (see card-name.ts). */
  name: string
  /** The computer's own name for the drive, as the reader reports it. For the details only. */
  deviceName?: string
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
  /** SHA-256 of the screen's start-up sequence, or null when the file has none. Looked up in data/screens.json. */
  screenKey: string | null
  /** True when boot.ini names this file. */
  active: boolean
  readable: boolean
  /** Local date the file was last changed, as YYYY-MM-DD. Null when the system didn't say. */
  modified: string | null
  /** Why the file isn't read as a hardware file. Null when it is one. */
  problem: DtbProblem | null
}

/** Why a start-up file couldn't be used as a hardware file. Each one gets its own plain sentence in the window. */
export type DtbProblem = 'unreadable' | 'too-large' | 'empty' | 'not-a-device-tree' | 'cut-off'

/** A start-up file that is listed but not read as a hardware file: .orig, .tony, boot.ini, or a .dtb in a sub-folder. */
export interface BootOtherFile {
  /** Path inside BOOT, with "/" between folders. */
  path: string
  size: number
  modified: string | null
  kind: 'orig' | 'tony' | 'boot.ini' | 'dtb'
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

export interface ScreenResult {
  /** "known": one screen matched. "conflict": the files in use disagree. "unknown": no match. */
  status: 'known' | 'conflict' | 'unknown'
  /** Such as "Panel 4". Null for a known screen that has no common panel number. */
  panel: string | null
  /** Handhelds known to use this screen. Narrows it down, but doesn't prove which one this is. */
  models: string[]
  /** True when clones are among them. */
  mayBeClone: boolean
  evidence: string[]
}

/** What this card holds. Some handhelds use one card for everything, others keep games on a second card. */
export type CardLayout = 'system-and-games' | 'system-only' | 'games-only' | 'unknown'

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
  /** The named system, when the card matches one of our markers (issue #6). Optional so older reports still work. */
  systemName?: SystemName
  cloneHint: string | null
  /** Which board the card was made for, from data/board-signs.json (issue #5). Optional so older reports still work. */
  board?: BoardResult
  screen: ScreenResult
  layout: CardLayout
  /** True when every part was listed and holds nothing but hidden entries. Null when that can't be told. */
  empty?: boolean | null
  dtbs: DtbFile[]
  /** Other files on BOOT that the hardware tab lists: .orig, .tony, boot.ini and sub-folder .dtb files. */
  otherFiles: BootOtherFile[]
  consoles: ConsoleSummary[]
  /** Plain sentences about anything we couldn't read. */
  notes: string[]
  isSample: boolean
  /** True for the quick first look: game counts come from names, and sizes are still being added up. */
  sizesPending?: boolean
  /** What the scan found, before a person's correction. Only set when the person has corrected the kind. */
  detectedLayout?: CardLayout
}

export interface BackupPlan {
  /** Start-up and hardware files from the BOOT partition. */
  boot: { files: number; bytes: number }
  /** The bios folder on the games partition. */
  bios: { files: number; bytes: number }
  /**
   * ArkOS's own settings backup, if the owner has made one on the handheld. It can hold Wi-Fi passwords.
   * files and bytes count only readable archives. A damaged one is listed in archives and left out of the backup.
   */
  settings: { files: number; bytes: number; archives: SettingsArchive[] }
  saves: { files: number; bytes: number; byConsole: { folder: string; name: string; files: number }[] }
  notes: string[]
}

/** Why a settings backup is old. */
export type OldReason = 'older-than-30-days' | 'older-than-newest-save'

/** What a settings archive holds, in one group. Names and sizes only. Contents are never shown. */
export interface SettingsGroup {
  id: 'wifi' | 'retroarch' | 'menu' | 'emulators' | 'other'
  label: string
  files: number
  bytes: number
  /** The first names in the archive, at most 200. The counts above are exact. */
  names: { name: string; size: number }[]
}

/** One settings archive on a games partition. */
export interface SettingsArchive {
  /** The games partition's label, such as EASYROMS. */
  label: string
  /** ISO 8601 date of the file on the card. Most likely when the handheld made it. */
  madeOn: string
  /** Empty when the archive is not old. */
  oldReasons: OldReason[]
  /** ISO 8601 date of the newest save on the card, or null when there are no saves. */
  newestSave: string | null
  /**
   * ok: listed. unlisted: whole, copied and counted, but its names could not be listed (see listing).
   * damaged: broken, left out of the backup and reported (see damage).
   */
  state: 'ok' | 'unlisted' | 'damaged'
  /** Why it is damaged, as a plain sentence. Null otherwise. */
  damage: string | null
  /** Why its names could not be listed, as a plain sentence after "We couldn't list what's inside: ". Null otherwise. */
  listing: string | null
  /** Empty unless the archive is listed. */
  groups: SettingsGroup[]
  /** How many files and folders the archive lists. Zero when its names could not be listed. */
  entries: number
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
  /** only-damaged-settings: the card's only backup-worthy item was a damaged settings archive. */
  | { status: 'failed'; reason: 'card-removed' | 'disk-full' | 'unsafe-folder' | 'only-damaged-settings' | 'place-missing' | 'place-unusable' | 'other' }

export interface BackupSummary {
  name: string
  bytes: number
  /** ISO 8601. */
  created: string
  complete: boolean
  /** BIOS files in this backup. Filled in only when the list is asked for them; 'unreadable' when the manifest can't be read. */
  bios?: BiosTotals | 'unreadable'
}

export interface BiosTotals {
  files: number
  bytes: number
}

/** One game as a person would count it: a disc game with many files is one entry. */
export interface Game {
  /** Path from the games partition, with "/" on every computer. Unique on the card. */
  id: string
  consoleFolder: string
  consoleName: string
  fileName: string
  /** From gamelist.xml when it has one, otherwise the file name without its extension. */
  title: string
  bytes: number
  hasSave: boolean
}

export interface Library {
  games: Game[]
  notes: string[]
}

export interface ConsoleSection {
  folder: string
  name: string
  games: Game[]
}

export interface SearchResult {
  /** Only consoles with a match, most matches first. */
  sections: ConsoleSection[]
  total: number
  /** Matches per console before the console filter is applied, for showing counts beside each choice. */
  countsByConsole: { folder: string; name: string; games: number }[]
}

export interface DuplicateGroup {
  consoleFolder: string
  consoleName: string
  title: string
  /** Why the suggested copy is kept, in plain words. For a tie, says the app couldn't tell. */
  keepReason: string
  copies: { game: Game; region: string | null; suggestedKeep: boolean }[]
}

/** One file move inside the games partition. Paths are relative to it and use "/". */
export interface MoveStep {
  from: string
  to: string
  bytes: number
  /** From when the preview was made. If the file has changed since, the plan is refused. */
  modifiedMs: number
}

/** What would happen, worked out without changing anything. */
export interface ChangePlan {
  id: string
  title: string
  steps: MoveStep[]
  bytes: number
  /** Plain sentences about anything asked for but left out, and why. */
  skipped: string[]
}

export type ChangeFailure =
  | 'changed-since-preview'
  /** The card in the slot is not the card the preview was made on. Nothing was changed (see card-messages.ts). */
  | 'other-card'
  /** The card's file list is damaged, so nothing was written. Back up the card first (see write-gate.ts). */
  | 'card-file-list'
  | 'read-only'
  /** Freeing space: the typed word was not DELETE. Nothing was removed. */
  | 'not-confirmed'
  /** Freeing space: this change can't be freed (not finished, already undone, or not a set-aside change). */
  | 'not-freeable'
  /** Undo: this change's files were freed, so they can't be put back. */
  | 'freed'
  /** Undo: freeing this change was stopped part way, so it can't be put back. */
  | 'freeing'
  | 'card-removed'
  /** The card doesn't have room for the copies and the new files. Nothing was written. */
  | 'no-room'
  | 'other'

export type ApplyOutcome =
  | { status: 'done'; changeId: string; files: number }
  /** Nothing on the card is different: either nothing was started, or every move was put back. */
  | { status: 'failed'; reason: ChangeFailure }
  /**
   * Some files moved and couldn't be put back yet. The history offers to finish undoing.
   * `moved` of `planned` files are set aside; the rest are in their old place. Only plan applies set these.
   */
  | { status: 'interrupted'; changeId: string; reason: ChangeFailure; moved?: number; planned?: number }

export type UndoOutcome =
  | { status: 'done'; files: number }
  /** Files that couldn't be put back, with the reason in plain words. Nothing was overwritten. */
  | { status: 'partial'; files: number; left: { path: string; reason: string }[]; blockedByDamaged?: true }
  | { status: 'failed'; reason: ChangeFailure }

/** What the Overview needs: changes that stopped partway, and how many history records couldn't be read. */
/**
 * What the check after an eject found. `checked`: the last finished change's files were read (see the lists). `nothing`:
 * no change has finished on this card. `unreadable`: the card's history couldn't be read, so nothing was compared.
 * `skipped`: not run now (a job is running, or the card is not one the check can use); the mark stays for next time.
 */
export type AfterEject =
  | { status: 'nothing' }
  | { status: 'unreadable' }
  | { status: 'skipped'; reason: string }
  | {
      status: 'checked'
      changeId: string
      title: string
      total: number
      /** Files not counted: the record keeps no hash for them (set-aside moves). */
      unhashed: number
      /** Names (card paths) that are no longer on the card. */
      missing: string[]
      /** Names whose size or contents are not what the change wrote. */
      different: string[]
      /** Names changed after the card was ejected: most likely on purpose, so not an error. */
      changedSince: string[]
      /** Names that could not be read, or not read before the time ran out. Never the same as different. */
      couldNotCheck: string[]
      timedOut: boolean
    }

export interface ChangeCheck {
  interrupted: ChangeRecord[]
  unreadable: number
}

export interface ChangeRecord {
  id: string
  title: string
  /** ISO 8601. */
  created: string
  files: number
  bytes: number
  state: 'done' | 'undone' | 'interrupted' | 'freeing' | 'freed'
  /** True when undo removes files this change added (rather than putting moved files back). */
  removes?: boolean
  /** True for set-aside changes, the only kind whose files can be freed. */
  freeable?: boolean
  /** True when an undo stopped part way: the change is not freeable, and undo can be tried again. */
  undoStopped?: boolean
  /**
   * Set only when the whole group is on the card (every part present, checked when read). The parts are shown as one
   * History entry with this title, and one Undo (undoGroup) that puts all parts back.
   */
  group?: { id: string; title: string; index: number; count: number }
}

/** One file that freeing space would delete, or that it keeps, with the reason in plain words. */
export interface FreeKept {
  path: string
  reason: string
}

/** What freeing space would do. Read only: nothing is deleted until the person types DELETE and applies it. */
export interface FreePreview {
  changeId: string
  title: string
  /** Files inside this change's own archive folder that would be deleted. */
  files: { path: string; bytes: number }[]
  bytes: number
  /** Everything else in the folder, or any file that can't be safely deleted. Each stays. */
  kept: FreeKept[]
  /** True when an earlier attempt stopped part way and this one finishes it. */
  resuming: boolean
  /**
   * Archived files whose old place on the card is empty or holds something else. They are deleted only when the
   * person confirms exactly this list ("This is the only copy on the card of: ...").
   */
  onlyCopies: { path: string; bytes: number }[]
}

export type FreePreviewOutcome = { status: 'ok'; preview: FreePreview } | { status: 'failed'; reason: ChangeFailure }

export type FreeOutcome =
  | { status: 'done'; removed: string[]; bytes: number; kept: FreeKept[] }
  /** Stopped part way. Files already removed stay removed; the change shows as "Freeing stopped" until it is finished. */
  | { status: 'interrupted'; removed: string[]; kept: FreeKept[]; reason: ChangeFailure }
  | { status: 'failed'; reason: ChangeFailure }

/** Result of re-reading an earlier backup and comparing it with its own list. */
export type BackupCheck =
  | { status: 'good'; files: number }
  | { status: 'damaged'; problems: string[] }
  | { status: 'missing' }
  /** The backup has no list inside it, so there is nothing to compare its files with. */
  | { status: 'no-record' }
  /** The person pressed Stop. Nothing was decided about the backup. */
  | { status: 'stopped' }

/** The last finished check of one backup. Kept by the app, never in the backup folder. */
export interface BackupCheckRecord {
  name: string
  /** ISO 8601. */
  checkedAt: string
  status: 'good' | 'damaged' | 'no-record'
}

export type EjectOutcome =
  | { status: 'done' }
  /** Something still has a file open on the card. `tool` names the running job (the window shows it, with Stop). */
  | { status: 'in-use'; tool?: { job: string; toolId: string } }
  /** Another change is still writing to the card. Nothing was ejected. */
  | { status: 'busy' }
  | { status: 'failed' }

/**
 * "ok": has its own picture. "missing": none listed or found. "file-missing": listed, but the file isn't there or isn't a picture.
 * "placeholder": the very same picture is used by several different games, such as a drawing of a cartridge.
 * "unchecked": couldn't be read (for example, the game list or the picture file can't be opened). Never counted as missing.
 */
export type ArtStatus = 'ok' | 'missing' | 'file-missing' | 'placeholder' | 'unchecked'

export interface ArtReference {
  /** Name of the matching picture in the Libretro collection. */
  name: string
  /** Address of an in-game picture. Always on raw.githubusercontent.com/libretro-thumbnails. */
  url: string
  /** False when only the title matched, so it may be from another region or version. */
  exact: boolean
}

export interface ArtEntry {
  gameId: string
  status: ArtStatus
  /** For placeholders: how many games on this card use the same picture. */
  sharedBy: number | null
  reference: ArtReference | null
  /** For a picture that is shown: gamelist.xml doesn't name it with an image tag (found by convention or thumbnail). */
  notLinked: boolean
}

export interface ArtReport {
  entries: ArtEntry[]
  /** Consoles on this card that have no gameplay list yet, by name. */
  withoutList: string[]
  notes: string[]
}

export interface ArtImage {
  type: 'image/png' | 'image/jpeg'
  data: Uint8Array
}

/** Where a log was found. "computer" is one the person opened from their own computer. */
export type LogPlace = 'start-up' | 'games' | 'system' | 'computer'
export type LogLevel = 'error' | 'warning'

export interface LogLine {
  /** Line number in the file, from 1. */
  n: number
  text: string
  level: LogLevel | null
}

export interface LogFinding {
  ruleId: string
  /** Short and plain, such as "The card is full". */
  title: string
  meaning: string
  /** Steps the person can try, most useful first. */
  fixes: string[]
  /** A place in this app that helps, if there is one. */
  goTo: 'backup' | 'games' | null
  /** Line numbers that matched, at most 20. */
  lines: number[]
  count: number
}

export interface LogFile {
  id: string
  /** Plain name, such as "Card check" or a port's folder name. */
  name: string
  fileName: string
  place: LogPlace
  /** Milliseconds since 1970, or null when unknown. */
  modified: number | null
  size: number
  /** The newest part of the log. */
  lines: LogLine[]
  /** True when only the newest part is shown. */
  cut: boolean
  errors: number
  warnings: number
  findings: LogFinding[]
}

export interface LogReport {
  /** Newest first. */
  logs: LogFile[]
  notes: string[]
}

export interface CheatCode {
  description: string
  /** As RetroArch stores it: parts joined with "+". */
  code: string
  enabled: boolean
}

export interface CheatListRef {
  /** Name in the public Libretro collection. */
  name: string
  /** The device it was written for, such as "Game Genie", when the name says. */
  device: string | null
  /** Always on raw.githubusercontent.com/libretro/libretro-database. */
  url: string
  /** False when only the title matched. Codes often work with one region only. */
  exact: boolean
}

export interface GameCheats {
  gameId: string
  codes: CheatCode[]
  /** Identifies the file as it was read. Null when there is no file yet. Saving needs the same value. */
  version: string | null
  /** True when a file is there that this app didn't make, or can't read. It is never changed. */
  locked: boolean
  /** True when the file is there but could not be read (for example, the card refused). Never the same as no file. */
  unreadable?: boolean
  /** Path on the games partition to show the person, such as "cheats/snes/Game.cht". */
  file: string
  lists: CheatListRef[]
}

export type CheatSaveOutcome =
  | { status: 'saved'; cheats: GameCheats }
  | { status: 'changed' }
  | { status: 'locked' }
  | { status: 'failed'; reason: 'card-full' | 'card-removed' | 'invalid' | 'card-file-list' | 'other' }

/** Where backups and save copies are kept. The window gets a short name and the free space, never a path. */
export type PlaceStatus = {
  kind: 'ok' | 'missing' | 'unusable' | 'settings-unreadable'
  name: string | null
  reason: string | null
  freeBytes: number | null
  isDefault: boolean
  privacyAccepted: boolean
  canUsePrevious: boolean
  previousName: string
  pending: { name: string; freeBytes: number | null; marked: boolean; copies: number; unreadable: number } | null
  canRemoveOld: boolean
}

/** What choosing a folder found. Only the name and the free space go to the window. */
export type PlaceChoice =
  | { outcome: 'cancelled' }
  | { outcome: 'refused'; reason: string; name: string }
  | { outcome: 'picked'; name: string; freeBytes: number | null; marked: boolean; copies: number; unreadable: number; sameAsNow: boolean; viaLink: boolean }

/** The result of moving to the picked folder. */
export type PlaceMove =
  | { outcome: 'switched'; copied: number; kept: number; checked: number; status: PlaceStatus }
  | { outcome: 'stopped'; reason: string; copied: number; kept: number; problems: { rel: string; why: string }[]; problemCount: number }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'busy' }

export type PlaceRemoval =
  | { outcome: 'done'; removed: number; failed: { rel: string; why: string }[]; failedCount: number }
  | { outcome: 'nothing' }
  | { outcome: 'busy' }
