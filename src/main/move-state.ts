/**
 * Pure rules for the "Move to a new system" flow: what is saved between runs, which steps are done, and which
 * reasons are shown for a card the app won't write. No Electron imports, so the tests can load it on their own.
 */
import { checkFlash, isDifferentCard } from '../core/flash/check'
import { checkDrive } from '../core/safety'
import type { CardIdentity } from '../core/bring-over'
import { matchesGamesCard, type CardShape } from '../core/games-card'
import type { FlashRefusal, FlashTarget, PartitionInImage } from '../core/move-types'
import type { HashOutcome } from '../core/os-image'
import type { CardReport, Chip, Drive, Partition } from '../core/types'

export const MOVE_STEP_COUNT = 7
/** The flow's version on disk. A file with another version is ignored, so an old file can't break a newer app. */
export const MOVE_STATE_VERSION = 1

/** A card as the flow remembers it: enough to recognise it again, and never a path on the computer. */
export interface CardRef {
  id: string
  name: string
  size: number | null
  partitions: Partition[]
}

/** The old card, as it was when the flow started. Kept so the old card can still be recognised later. */
export interface OldCardRecord extends CardRef {
  identity: CardIdentity
  /** Screen keys the old card uses in the files it starts with. Used to find the matching handheld folder. */
  screenKeys: string[]
  /** The board name the card's files give, or null when they don't give one. */
  board: string | null
  /** The old card's report at the start. Used to suggest systems, so suggestions don't need the card plugged in. */
  report: CardReport
}

export interface ImageRecord {
  /** The image to write: the file itself, or the .img unpacked from an archive. */
  path: string
  /** The file the person chose. Used for a hash check of the download. */
  original: string
  name: string
  size: number
  sha256: string
  sha1: string
  partitions: PartitionInImage[]
  /** True when the image is a practice image made by this app. */
  practice: boolean
  /** The image's last-modified time when it was checked. Written again only if it is still the same. */
  mtimeMs?: number
}

export interface CopyRecord {
  /** Folder on this computer the games are copied to. Chosen in a dialog. Null until then. */
  folder: string | null
  skipped: boolean
  done: boolean
  copied: number
  problems: string[]
  /**
   * The exact size of what this copy will take, from the last planning with the chosen set (all, saves, or some
   * consoles). Null until planned. Cleared when the folder changes or the set changes.
   */
  plannedBytes?: number | null
  /** Which part of the card is copied: everything, only the saves, or only the consoles picked. Default: everything. */
  choice?: CopyChoice
}

/** What the copy takes from the old card. "consoles" lists console folder names as the card has them. */
export type CopyChoice = { mode: 'all' } | { mode: 'saves' } | { mode: 'consoles'; consoles: string[] }

/**
 * Where the games go, chosen in step 7. Null until the person chooses. "same": the new system card. "separate": a
 * second card for games only, which is `card` (null until one is picked). The card is kept as its size and layout,
 * never a path, and is checked again every time it is used.
 */
export type GamesCardChoice = { choice: 'same' } | { choice: 'separate'; card: CardRef | null }

export interface MoveState {
  version: number
  practice: boolean
  oldCard: OldCardRecord
  /** The step the person last had open. */
  step: number
  copy: CopyRecord
  systemId: string | null
  /** The board the system was filled in from by the app ("Do it for me"). Null when the person chose it, or nothing. */
  systemFrom?: string | null
  image: ImageRecord | null
  /** The practice run that passed for this card and image. A write needs one for the same card, size and image. */
  practiceOk: { cardId: string; cardSize: number | null; imageSha256: string } | null
  /** The last hash comparison for the image, kept for the write gate. Cleared when another image is checked. */
  hashCheck?: { imageSha256: string; status: 'matches' | 'does-not-match'; outcome: HashOutcome } | null
  /** The SHA-256 of the image the person ticked to go on without a check. */
  uncheckedOk?: string | null
  /** The new card. "app": written by this app. "rufus": the person wrote it with Rufus, so the app can't check the image. */
  written: { card: CardRef; imageSha256: string; by: 'app' | 'rufus' } | null
  /** The handheld folder that was applied to the new card last. */
  model: { folder: string; board: string } | null
  /** Every handheld folder applied to the new card, oldest first. Shown as "tried" when the screen stayed black. */
  tried: { folder: string; board: string }[]
  /** The person said the handheld started and reached its menu. */
  started: boolean
  bring: { copied: number; skipped: number; bytes: number; problems: string[] } | null
  /** Where the games go. Null when not chosen yet, which includes files saved before this choice existed. */
  gamesCard: GamesCardChoice | null
  /**
   * The chip the old card was last read as, kept so the answer still stands when the old card is out (one card reader:
   * the old card is usually out when the new one is written). Null when it was never read or the saved value was damaged.
   */
  handheldChip: ChipMemory | null
  updatedAt: string
}

/** What the old card said the last time it was in this computer. */
export interface ChipMemory {
  chip: Chip
  found: string | null
  evidence: string[]
  /** The local date it was read, as YYYY-MM-DD. */
  readOn: string
}

/** The games choice as the window may see it: no path, no layout, only the name and size. */
export type GamesCardView = { choice: 'same' } | { choice: 'separate'; card: { name: string; size: number | null } | null }

/** What the window gets back. It never includes the report, the identity or the card's paths. */
export interface MoveView {
  practice: boolean
  step: number
  furthest: number
  oldCard: { name: string; size: number | null; partitions: Partition[]; present: boolean }
  copy: CopyRecord
  systemId: string | null
  /** The board the system was filled in from by the app. Null when the person chose it, or nothing. */
  systemFrom: string | null
  image: { name: string; size: number; sha256: string; practice: boolean } | null
  practiceOk: MoveState['practiceOk']
  /** The last hash comparison for this image, for the download step. Null when none was made. */
  hash: { status: HashOutcome['status'] | 'not-checked'; algorithm: string | null; note: string | null; warning: string | null; computed: HashOutcome['computed'] } | null
  /** True when the person ticked that they understand the image is not checked. */
  uncheckedOk: boolean
  written: { cardName: string; cardSize: number | null; imageSha256: string; by: 'app' | 'rufus' } | null
  model: MoveState['model']
  tried: MoveState['tried']
  started: boolean
  bring: MoveState['bring']
  gamesCard: GamesCardView | null
  allowCardWriting: boolean
  flashingEnabled: boolean
  /** The chip the handheld's own (old) card is for. Read from the old card only, never the new one. */
  handheld: HandheldChipView
}

/** The old card's chip as the window may see it: words only. */
export interface HandheldChipView {
  chip: Chip
  /** "RK3326 or PX30" or the other chip's name, when known. */
  found: string | null
  evidence: string[]
  /** Set when the answer comes from the memory, because the old card is out now. The date it was read, as YYYY-MM-DD. */
  readOn: string | null
}

/** Used only when the old card was never read in this computer. */
export const UNKNOWN_HANDHELD: HandheldChipView = {
  chip: 'unknown',
  found: null,
  evidence: ['Put your old card in this computer, so its chip can be read.'],
  readOn: null
}

// ---- Telling the cards apart ----

/** True unless the card is certainly another card. Never decided by drive id: with one reader, both cards share it. */
export function isOldCard(state: Pick<MoveState, 'oldCard'>, drive: Pick<Drive, 'size' | 'partitions'>): boolean {
  return !isDifferentCard(state.oldCard, drive)
}

/** The old card among the drives now plugged in. Null when it isn't there, or when two could be it. */
export function findOldCard(state: Pick<MoveState, 'oldCard'>, drives: Drive[]): Drive | null {
  // An empty card of the same size is kept from being written, but it isn't taken for the old card either.
  const found = drives.filter((d) => isOldCard(state, d) && d.partitions.length === state.oldCard.partitions.length)
  if (found.length > 1) return found.find((d) => d.id === state.oldCard.id) ?? null
  return found[0] ?? null
}

/**
 * The card this flow wrote, among the drives now plugged in. Its partitions change at the first start and its drive id
 * can change too, so it is found by its size in bytes. Never the old card. Null when more than one could be it.
 */
export function findNewCard(state: Pick<MoveState, 'oldCard' | 'written'>, drives: Drive[]): Drive | null {
  const written = state.written?.card
  if (!written || written.size === null) return null
  // A card with one partition and no start-up part can't be the written card (which has a start-up part), so a games
  // card of the same size is never taken for it.
  const found = drives.filter((d) => d.size === written.size && !isOldCard(state, d) && !isOnePartitionCard(d))
  if (found.length > 1) return found.find((d) => d.id === written.id) ?? null
  return found[0] ?? null
}

function isOnePartitionCard(drive: Pick<Drive, 'partitions'>): boolean {
  return drive.partitions.length === 1 && (drive.partitions[0]!.label ?? '').toUpperCase() !== 'BOOT'
}

/**
 * The games card among the drives now plugged in: the one saved in step 7, matched by size, layout and labels, and
 * never the old card. Null with 'none' when it isn't there, and 'ambiguous' when more than one could be it.
 */
export function findGamesCard(state: Pick<MoveState, 'oldCard' | 'gamesCard'>, drives: Drive[]): { status: 'one'; drive: Drive } | { status: 'none' } | { status: 'ambiguous' } {
  const saved = state.gamesCard?.choice === 'separate' ? state.gamesCard.card : null
  if (!saved) return { status: 'none' }
  const shape: CardShape = saved
  const found = drives.filter((d) => matchesGamesCard(shape, d) && !isOldCard(state, d))
  if (found.length === 0) return { status: 'none' }
  if (found.length > 1) return { status: 'ambiguous' }
  return { status: 'one', drive: found[0]! }
}


/** Forgets the new card and everything done to it, so no later step is shown as done for a card that was written again. */
export function forgetNewCard(state: MoveState): void {
  state.written = null
  state.model = null
  state.tried = []
  state.started = false
  state.bring = null
  state.gamesCard = null
}

// ---- Reading the saved file ----

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string'
const isNumberOrNull = (v: unknown): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v))

function isPartitionList(v: unknown): v is Partition[] {
  return Array.isArray(v) && v.every((p) => isObject(p) && (isText(p.label) || p.label === null) && (isText(p.filesystem) || p.filesystem === null) && isNumberOrNull(p.size) && (isText(p.mountPath) || p.mountPath === null))
}

/** Returns the saved flow, or null when the file is missing, of another version, or doesn't have the expected shape. */
export function readMoveState(raw: unknown): MoveState | null {
  if (!isObject(raw) || raw.version !== MOVE_STATE_VERSION) return null
  if (typeof raw.practice !== 'boolean' || !isText(raw.updatedAt)) return null
  if (typeof raw.step !== 'number' || !Number.isInteger(raw.step) || raw.step < 1 || raw.step > MOVE_STEP_COUNT) return null
  const old = raw.oldCard
  if (!isObject(old) || !isText(old.id) || !isText(old.name) || !isNumberOrNull(old.size) || !isPartitionList(old.partitions)) return null
  if (!isObject(old.identity) || !Array.isArray(old.screenKeys) || !isObject(old.report)) return null
  if (!isObject(raw.copy) || (!isObject(raw.image) && raw.image !== null)) return null
  if (raw.tried === undefined) raw.tried = []
  if (!Array.isArray(raw.tried)) return null
  if (raw.systemId !== null && !isText(raw.systemId)) return null
  // A file from before the fill-in has no field: that means the person chose it. A bad value counts as chosen by the person.
  if (raw.systemFrom === undefined || !isText(raw.systemFrom)) raw.systemFrom = null
  // A file from before the games choice has no field: that means not chosen yet. A bad field fails the whole file.
  if (raw.gamesCard === undefined) raw.gamesCard = null
  if (raw.gamesCard !== null && !isGamesChoice(raw.gamesCard)) return null
  // A damaged chip memory counts as never read. It does not fail the whole flow.
  raw.handheldChip = readChipMemory(raw.handheldChip)
  return raw as unknown as MoveState
}

const CHIPS: readonly Chip[] = ['rk3326', 'other', 'unknown']
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/

/** The saved chip memory, or null when it is missing or not in the right shape. */
export function readChipMemory(v: unknown): ChipMemory | null {
  if (!isObject(v)) return null
  if (!CHIPS.includes(v.chip as Chip)) return null
  if (v.found !== null && !isText(v.found)) return null
  if (!Array.isArray(v.evidence) || v.evidence.length > 10 || !v.evidence.every(isText)) return null
  if (!isText(v.readOn) || !DATE_TEXT.test(v.readOn)) return null
  return { chip: v.chip as Chip, found: v.found, evidence: v.evidence as string[], readOn: v.readOn }
}

/** Today's local date as YYYY-MM-DD. */
export function localDateText(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function isGamesChoice(v: unknown): v is GamesCardChoice {
  if (!isObject(v)) return false
  if (v.choice === 'same') return true
  if (v.choice !== 'separate') return false
  if (v.card === null) return true
  return isObject(v.card) && isText(v.card.id) && isText(v.card.name) && isNumberOrNull(v.card.size) && isPartitionList(v.card.partitions)
}

// ---- Steps ----

/** True when the step is finished, so the next one may be opened. */
export function isStepDone(state: MoveState, step: number): boolean {
  switch (step) {
    case 1:
      return state.copy.done || state.copy.skipped
    case 2:
      return state.systemId !== null
    case 3:
      return state.image !== null
    case 4:
      return state.written !== null
    case 5:
      return state.model !== null
    case 6:
      return state.started
    case 7:
      return state.bring !== null
    default:
      return false
  }
}

/** The furthest step the person may open: every step before it is finished. */
export function furthestStep(state: MoveState): number {
  let step = 1
  while (step < MOVE_STEP_COUNT && isStepDone(state, step)) step++
  return step
}

/** Going back is always allowed. Going forward needs every earlier step to be finished. */
export function canGoTo(state: MoveState, step: number): boolean {
  return Number.isInteger(step) && step >= 1 && step <= furthestStep(state)
}

/** The step word for the list: "Done", "Skipped", "Open" or "Not yet". */
export function stepWord(state: MoveState, step: number): 'done' | 'skipped' | 'open' | 'not-yet' {
  if (step === 1 && state.copy.skipped && !state.copy.done) return 'skipped'
  if (isStepDone(state, step)) return 'done'
  return step <= furthestStep(state) ? 'open' : 'not-yet'
}

/** A new flow, started from the old card as it is now. */
export function newMoveState(practice: boolean, oldCard: OldCardRecord, now: Date): MoveState {
  return {
    version: MOVE_STATE_VERSION,
    practice,
    oldCard,
    step: 1,
    copy: { folder: null, skipped: false, done: false, copied: 0, problems: [] },
    systemId: null,
    systemFrom: null,
    image: null,
    practiceOk: null,
    written: null,
    model: null,
    tried: [],
    started: false,
    bring: null,
    gamesCard: null,
    handheldChip: null,
    updatedAt: now.toISOString()
  }
}

/** The part of the state that the window may see. */
export function viewOf(
  state: MoveState,
  allowCardWriting: boolean,
  flashingEnabled: boolean,
  oldPresent: boolean,
  handheld: HandheldChipView = UNKNOWN_HANDHELD
): MoveView {
  return {
    practice: state.practice,
    step: state.step,
    furthest: furthestStep(state),
    oldCard: { name: state.oldCard.name, size: state.oldCard.size, partitions: state.oldCard.partitions, present: oldPresent },
    copy: state.copy,
    systemId: state.systemId,
    systemFrom: state.systemFrom ?? null,
    image: state.image ? { name: state.image.name, size: state.image.size, sha256: state.image.sha256, practice: state.image.practice } : null,
    practiceOk: state.practiceOk,
    hash: hashViewOf(state),
    uncheckedOk: !!state.image && state.uncheckedOk === state.image.sha256,
    written: state.written
      ? { cardName: state.written.card.name, cardSize: state.written.card.size, imageSha256: state.written.imageSha256, by: state.written.by }
      : null,
    model: state.model,
    tried: state.tried ?? [],
    started: state.started,
    bring: state.bring,
    gamesCard: viewOfGames(state.gamesCard),
    allowCardWriting,
    flashingEnabled,
    handheld
  }
}

/** The hash result the window shows. A match is shown only for a real match; a file never compared shows as not checked. */
function hashViewOf(state: MoveState): MoveView['hash'] {
  const record = state.hashCheck
  if (!state.image || !record || record.imageSha256 !== state.image.sha256) return null
  const o = record.outcome
  if (o.status === 'nothing-to-compare') return null
  return { status: o.status, algorithm: o.algorithm, note: o.note, warning: o.warning, computed: o.computed }
}

function viewOfGames(games: GamesCardChoice | null): GamesCardView | null {
  if (!games) return null
  if (games.choice === 'same') return { choice: 'same' }
  return { choice: 'separate', card: games.card ? { name: games.card.name, size: games.card.size } : null }
}

// ---- Cards that can take the image ----

export type CardVerdict = { ok: true } | { ok: false; reason: string }

/** Plain words for each refusal from checkFlash. */
export function refusalText(reason: FlashRefusal, minCardBytes: number, drive?: Drive): string {
  switch (reason) {
    case 'is-source-card':
      if (drive && drive.partitions.length === 0) {
        return "This card is empty and exactly the same size as your old card, so the app can't be sure which one it is. Format it on your computer first, then look again."
      }
      return 'This is your old card. It stays exactly as it is.'
    case 'too-small':
      return `Too small for this system. It needs a card of at least ${gigabytes(minCardBytes)}.`
    case 'image-on-card':
      return 'The system image file is on this card. Choose a different card, or move the image file off it.'
    case 'changed':
      return 'This card changed while it was being checked. Look at the list again.'
    case 'not-allowed':
    default: {
      const safety = drive ? checkDrive(drive) : { ok: true as const }
      if (drive?.system) return "This is your computer's own drive. It is never written."
      if (!safety.ok) return safety.reason
      return "This app won't write to this card. It may be too large, or it holds a folder this app keeps."
    }
  }
}

function gigabytes(bytes: number): string {
  return `${Math.round(bytes / 1e8) / 10} GB`
}

/**
 * Whether a card may take the image, with the reason in plain words. Uses the same checks as the write itself.
 * `protectedPaths` is passed explicitly, so practice cards under the temporary folder aren't refused for it.
 */
export function verdictFor(
  drive: Drive,
  drives: Drive[],
  image: ImageRecord,
  source: CardRef | null,
  minCardBytes: number,
  protectedPaths: string[],
  platform: NodeJS.Platform
): CardVerdict {
  const target: FlashTarget = { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions }
  const result = checkFlash(
    target,
    drives,
    { ok: true, path: image.path, size: image.size, sha256: image.sha256, sha1: image.sha1, partitions: image.partitions },
    source ? { id: source.id, size: source.size ?? 0, partitions: source.partitions } : null,
    { platform, minCardBytes, protectedPaths }
  )
  return result.ok ? { ok: true } : { ok: false, reason: refusalText(result.reason, minCardBytes, drive) }
}
