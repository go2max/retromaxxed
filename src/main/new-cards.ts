/**
 * "Set up my new cards": main-process side. Holds the state (in the app's own data folder, never sent to the
 * window), checks each card when it is used, takes the one busy slot and the write gate, and runs the writes
 * through the engines. The window sends only a card id (one the app listed) and a choice; it never sends or gets a path.
 *
 * The pure steps are in src/core/new-cards.ts. The writes are behind NewCardsWork, so the flow can be tested with fakes.
 */
import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import { mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { provenSeparate } from '../core/two-readers'
import type { createPair, NewCardsPair, PairHost, PairResult, PairSide, SideEnd } from './new-cards-pair'
import type { Drive, Partition } from '../core/types'
import {
  sizeText,
  startedBefore,
  NEW_CARDS_WRITES_ENABLED,
  initialState,
  nextState,
  pageFor,
  type CardSeen,
  type CopyProgress,
  layoutFromScan,
  type NewCardsContext,
  type NewCardsEvent,
  type NewCardsState,
  type PageView
} from '../core/new-cards'
import { dateStamp, freeBytesOf, ROOM_MARGIN_BYTES } from '../core/flash/copy-card'
import { writeCopyJob } from '../core/flash/copy-helper'
import { checkFlash, isDifferentCard, partitionsMatch, type SourceCard } from '../core/flash/check'
import { sameCardAsConfirmed, watchCardListings, type ConfirmedCard } from '../core/confirmed-card'
import { touchedFromHelper, type Touched } from '../core/touched'
import { cardMark } from '../core/card-mark'
import type { FlashRefusal } from '../core/move-types'
import { prepareComposedFields, writeComposedJob } from '../core/flash/compose'
import { FLASHING_ENABLED } from '../core/flash/switch'
import { ejectDrive } from '../core/eject'
import { scanCard } from '../core/scan'
import { BLOCK_SENTENCE } from '../core/write-gate'
import type { CompareView } from '../core/new-cards-compare'
import { runHelperJob, type HelperJobDeps, type HelperJobResult } from './helper-job'
import { ensurePracticeCards } from './new-cards-practice'
import { copyLookFromCopy } from '../core/look-copy'
import { checkFilled, planFillFromCopy, runFill, setAsideRows } from '../core/fill-card'
import { formatGamesCard } from '../core/flash/format'
import { DEFAULT_GAMES_LABEL, topLevelFolders } from '../core/flash/format-plan'
import { allConsoles } from '../core/consoles'
import { listDrives } from '../core/drives'
import { markNeverIndex } from '../core/never-index'
import { measureNewCard, type NewCardSpeed } from '../core/new-cards-speed'
import { checkOwnCopy } from '../core/own-copy'
import type { CommandRunner } from '../core/flash/platform'

/** The first MB of a card or a copy: the same bytes for the same card, used to tell cards apart. */
export const HEAD_BYTES = 1024 * 1024

/** A card as the app saw it: its id, size and partition table. Used to recognise the old card and the system card again. */
export type CardPrint = SourceCard

/** The checked copy of the old card, and the old card as it was seen when it was copied (the source the write must never touch). */
export interface CopyRef {
  file: string
  cardBytes: number
  /** SHA-256 of the copy's first MB, read from the copy file (not from a card). */
  head: string
  source: CardPrint
  /** The date the app made this copy (yyyy-mm-dd). Not set for a copy the person already had. */
  madeOn?: string
  /**
   * A copy the person already had (issue #365), chosen with the file dialog. It has no record and no check against its
   * card; copyIsGood also compares the file's modified time, so a change anywhere in it is noticed.
   */
  own?: boolean
  /** The file's modified time when it was chosen. Only for an own copy. */
  mtimeMs?: number
}

/** When the app made its own copy, for the page. Copies from before `madeOn` was kept have the day in their file name. */
export function copyDate(copy: CopyRef | null): string | null {
  if (!copy || copy.own === true) return null
  return copy.madeOn ?? /old-card-(\d{4}-\d{2}-\d{2})/.exec(copy.file)?.[1] ?? 'earlier'
}

export function printOf(drive: Drive): CardPrint {
  return { id: drive.id, size: drive.size ?? 0, partitions: drive.partitions }
}

/** True when the card is the one printed: same size and the same partitions (labels, file systems, sizes). Ids are not compared. */
export function sameCard(print: CardPrint, drive: { size: number | null; partitions: Partition[] }): boolean {
  return drive.size === print.size && partitionsMatch(print.partitions, drive.partitions)
}

/** What the games step did: the card as printed after the format, and what was copied. Kept, so going on never formats again. */
export interface GamesReport {
  print: CardPrint | null
  copied: number
  skipped: number
  /** Every file that was not copied, with the reason. Saves that were not copied come first, in their own list. */
  notCopied: string[]
  saveNotCopied: string[]
}

export type WorkOutcome =
  | { status: 'done'; checked: boolean; head: string | null; file?: string; remountFailed?: string[]; games?: GamesReport }
  | { status: 'stopped'; touched: Touched; remountFailed?: string[]; games?: GamesReport }
  | { status: 'pulled'; touched: Touched; remountFailed?: string[]; games?: GamesReport }
  | { status: 'declined' }
  | { status: 'no-room'; needed: number; free: number; remountFailed?: string[]; touched: Touched }
  /** Refused before anything changed, with the plain sentence to show. */
  | { status: 'refused'; text: string }
  | { status: 'failed'; reason: 'read-error' | 'write-error' | 'check-mismatch' | 'source-card' | 'not-permitted' | 'other'; touched: Touched; remountFailed?: string[]; text?: string; games?: GamesReport }
  | { status: 'not-available' }

export type LookOutcome =
  | { status: 'done'; notCopied: string[] }
  | { status: 'missing-themes' }
  | { status: 'stopped' }
  | { status: 'not-available' }
  /** Not copied, with the reason in plain words (for example the games part is not mounted). */
  | { status: 'failed'; reason: string }

export interface WorkProgress {
  (p: CopyProgress): void
}

/** The engines, behind an interface. The real one is made by makeRealWork below. */
export interface GamesOptions {
  /** The system card as written, so the games format refuses it. Null when none. */
  systemPrint: CardPrint | null
  /** True when the card was formatted by an earlier run and only the games remain. */
  formatted: boolean
  /** The card as printed after its format (set when formatted). */
  gamesPrint: CardPrint | null
}

export interface NewCardsWork {
  /** The card's layout from the app's own scan (layoutFromScan). Reads only what the OS mounts, never the raw card. */
  layoutOf(drive: Drive): Promise<CardSeen['layout']>
  /** True when the saved copy is still there, has the card's size, and starts with the same MB. */
  copyIsGood(copy: CopyRef): Promise<boolean>
  copyOld(drive: Drive, folder: string, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  writeSystem(drive: Drive, copy: CopyRef, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  /**
   * Formats the second card as a games card (unless `formatted`: it was formatted before and the games go on), fills it
   * from the copy (saves first, then the rest), reads it back, marks it for Spotlight, and reports what was copied.
   */
  writeGames(drive: Drive, copy: CopyRef, opts: GamesOptions, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  /**
   * Copies the look of the menu (tools, BIOS, themes, the studio) from the old card's copy onto the new system card.
   * 'missing-themes' when the old card had themes and the new one doesn't: the card is not called ready then.
   */
  copyLook(drive: Drive, copy: CopyRef, progress: WorkProgress, signal: AbortSignal): Promise<LookOutcome>
  eject(drive: Drive): Promise<boolean>
  /** The speed of a new card, measured after its check (src/core/new-cards-speed.ts). Never the old card. */
  measureCard(drive: Drive, label: string, progress: WorkProgress, signal: AbortSignal): Promise<NewCardSpeed>
}

export interface NewCardsHost {
  /** True for the practice cards (files in the app's temporary folder). Real cards: false. */
  practice?: boolean
  /** The write switch for this host. Left out by the app (NEW_CARDS_WRITES_ENABLED decides). The whole-chain test sets it. */
  writesEnabled?: boolean
  /** Practice only: a card taken out of or put back into the pretend reader. */
  togglePulled?: (driveId: string) => void
  /** A card by its id, looked up now. Null when it is no longer in the reader. */
  findCard(id: string): Promise<Drive | null>
  /** True when the card's file-list check says don't write. */
  writeBlocked(drive: Drive): Promise<boolean>
  /** After a finished write: the card's new mark is linked to its copies' folder (see linkAfterWrite). Optional; never fails the step. */
  afterWrite?: (before: Drive, after: Drive) => Promise<void>
  claimBusy(): boolean
  releaseBusy(): void
  /** The app's data folder for the state file. */
  dataFolder(): string
  /** Where the copy of the old card is written: the backup folder the person chose. Null while it is not set or not usable. */
  copiesFolder(): string | null
  freeBytes(folder: string): Promise<number>
  context(): NewCardsContext
  work: NewCardsWork
}

/** What is kept on disk. The card id is never kept: a card is found again each time it is used. */
export interface SavedNewCards {
  state: NewCardsState
  /** The copy of the old card, once it is made and checked. */
  copy: CopyRef | null
  /** The system card as written (its partitions), once it is written. Used to recognise it for the games card. */
  systemPrint: CardPrint | null
  /** The system card is written but its look is not copied yet. Going on copies the look only, never writes again. */
  lookPending: boolean
  /** The games card as printed after its format. Null until formatted. */
  gamesPrint: CardPrint | null
  /** The games card is formatted but its games are not all copied. Going on fills it, never formats it again. */
  gamesPending: boolean
}

export interface NewCardsView {
  page: PageView
  /** Progress of the running step, for the bar. Null when nothing runs. */
  progress: CopyProgress | null
  /** The old and new cards' speed compared. Null until both cards have a measured result. */
  compare: CompareView | null
  /** True when the saved progress could not be read: the steps start again, and nothing on a card was changed. */
  damaged: boolean
  /** Shown above the page, for example when the write is refused by the file-list check. */
  notice: string | null
  busy: boolean
  /** The room the copy of the old card needs and the backup place has free, once it has been checked. Null otherwise. */
  room: { neededBytes: number; freeBytes: number } | null
}

export type WindowEvent =
  | { type: 'check-card'; driveId: string }
  | { type: 'use-copy' }
  /** Opens the system's file dialog (main process) for a copy the person already has. Never sent with a path. */
  | { type: 'choose-copy' }
  | { type: 'type-erase'; text: string }
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'skip' }
  | { type: 'next' }
  | { type: 'eject-again' }
  | { type: 'finish' }
  | { type: 'start-over' }
  | { type: 'recheck-room' }
  | { type: 'practice-pull'; driveId: string }
  /** Made in the main process from the dialog's answer (null: cancelled). Never sent by the window (not in WINDOW_TYPES). */
  | { type: 'copy-picked'; file: string | null }

/**
 * The system's file dialog for a copy the person already has: .img only, read by the app and never written.
 * The window never gets the path: this returns it to the main process only. Cancelled: null.
 */
export async function pickCopyFile(owner: BrowserWindow | null): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: 'Choose a copy of the old card',
    properties: ['openFile'],
    filters: [{ name: 'Card image', extensions: ['img'] }]
  }
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  const path = picked.filePaths[0]
  if (picked.canceled || !path) return null
  return path
}

const SAVED_FILE = 'new-cards.json'

const emptySaved = (): SavedNewCards => ({ state: initialState(), copy: null, systemPrint: null, lookPending: false, gamesPrint: null, gamesPending: false })

const isPrint = (p: unknown): p is CardPrint =>
  !!p && typeof p === 'object' && typeof (p as CardPrint).id === 'string' && typeof (p as CardPrint).size === 'number' && Array.isArray((p as CardPrint).partitions)
const isCopyRef = (c: unknown): c is CopyRef =>
  !!c && typeof c === 'object' && typeof (c as CopyRef).file === 'string' && typeof (c as CopyRef).head === 'string' && typeof (c as CopyRef).cardBytes === 'number' && isPrint((c as CopyRef).source)

/** Reads the saved steps. A file that is not what we wrote is reported as damaged, never as empty. */
export async function readSaved(path: string): Promise<{ saved: SavedNewCards; damaged: boolean }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { saved: emptySaved(), damaged: false }
    return { saved: emptySaved(), damaged: true }
  }
  try {
    const raw = JSON.parse(text) as Partial<SavedNewCards>
    if (!raw || typeof raw !== 'object' || !raw.state || typeof raw.state !== 'object') return { saved: emptySaved(), damaged: true }
    const base = initialState()
    const state: NewCardsState = { ...base, ...raw.state, card: null, eraseTyped: false, progress: null }
    // A copy record without the old card's print is not usable for the write: it is dropped, and the copy is made again.
    const copy = isCopyRef(raw.copy) ? raw.copy : null
    const systemPrint = isPrint(raw.systemPrint) ? raw.systemPrint : null
    const gamesPrint = isPrint(raw.gamesPrint) ? raw.gamesPrint : null
    return { saved: { state, copy, systemPrint, lookPending: raw.lookPending === true && systemPrint !== null, gamesPrint, gamesPending: raw.gamesPending === true && gamesPrint !== null }, damaged: false }
  } catch {
    return { saved: emptySaved(), damaged: true }
  }
}

let savesInOrder: Promise<unknown> = Promise.resolve()

/**
 * Saves the steps. Saves are one after another (a stop and the running step can both save), and each temp file has
 * its own name, so two saves never trip over one file.
 */
export function writeSaved(path: string, saved: SavedNewCards): Promise<void> {
  const next = savesInOrder.then(async () => {
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`
    // The card and its consent are never saved: they are the app's memory of this run only.
    const out: SavedNewCards = { ...saved, state: { ...saved.state, card: null, eraseTyped: false, progress: null } }
    await writeFile(temp, JSON.stringify(out, null, 2), 'utf8')
    await rename(temp, path)
  })
  savesInOrder = next.catch(() => undefined)
  return next
}

/** Builds the facts the pure steps judge from. Nothing here is a remembered disk number. */
export async function seenFor(
  drive: Drive,
  ctx: { work: NewCardsWork; savedCopy: CopyRef | null; systemPrint: CardPrint | null; gamesPrint: CardPrint | null; confirmed: ConfirmedCard | null }
): Promise<CardSeen> {
  // Recognised by the OS's view (size, partitions), never by reading the raw card: that needs permission the app does not have.
  const layout: CardSeen['layout'] = drive.size && drive.size > 0 ? await ctx.work.layoutOf(drive) : 'unknown'
  const readable = layout !== 'unknown'
  const isOldCard: CardSeen['isOldCard'] = ctx.savedCopy === null ? false : !readable ? 'unknown' : sameCard(ctx.savedCopy.source, drive)
  const isSystemCardOfThisRun: CardSeen['isSystemCardOfThisRun'] = ctx.systemPrint === null ? false : !readable ? 'unknown' : sameCard(ctx.systemPrint, drive)
  const isGamesCardOfThisRun: CardSeen['isGamesCardOfThisRun'] = ctx.gamesPrint === null ? false : !readable ? 'unknown' : sameCard(ctx.gamesPrint, drive)
  // Tied to the card the ERASE was typed for: its mark, its slot, and never seen gone since (confirmed-card.ts).
  const isAcceptedCard = sameCardAsConfirmed(ctx.confirmed, drive)
  return {
    sizeBytes: drive.size ?? 0,
    layout,
    isOldCard,
    isSystemCardOfThisRun,
    isGamesCardOfThisRun,
    readable,
    isAcceptedCard,
    noPartitions: drive.partitions.length === 0
  }
}

/** SHA-256 of the first MB of a file or of a card, read from the start. */
export async function headHash(open_: () => Promise<{ read(b: Buffer, o: number, l: number, p: number): Promise<{ bytesRead: number }>; close(): Promise<void> }>): Promise<string | null> {
  const handle = await open_().catch(() => null)
  if (!handle) return null
  try {
    const buffer = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0)
    if (bytesRead < HEAD_BYTES) return null
    return createHash('sha256').update(buffer).digest('hex')
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * The live controller: one instance per app run. Events are handled one at a time, except stop, which is applied
 * at once so it can end a running step.
 */
export function createNewCards(host: NewCardsHost, saved: SavedNewCards, damaged: boolean) {
  let saved_: SavedNewCards = saved
  // The card the page showed last (its slot, size and mark), and the confirmation the typed ERASE gave it.
  let acceptedDrive: { id: string; size: number; mark: string } | null = null
  let confirmed: ConfirmedCard | null = null
  // While the app's own step runs, its listings are not judged: the card changes under its own work.
  let ownWork = false
  let runningAbort: AbortController | null = null
  // Each Start gets its own stop switch the moment it is pressed, before anything is looked up, and keeps it for the
  // whole run. A Stop reaches all of them: a run in its first moment, one between two parts, and one still waiting for
  // its turn. So the page never says "Stopped" while a card is still written.
  let startAbort = new AbortController()
  const starts = new Set<AbortController>()
  let notice: string | null = null
  const file = (): string => join(host.dataFolder(), SAVED_FILE)

  const setState = async (next: NewCardsState): Promise<void> => {
    saved_ = { ...saved_, state: next }
    if (next.phase !== 'working') await writeSaved(file(), saved_)
  }

  // Applies one event to the state. Pure step, then save.
  const apply = async (event: NewCardsEvent): Promise<void> => {
    await setState(nextState(saved_.state, event, { ...host.context(), lookPending: saved_.lookPending, gamesPending: saved_.gamesPending }))
  }

  // Restarted app: a step that was running is stopped, and its card and consent are forgotten.
  let queue: Promise<unknown> = apply({ type: 'app-restarted' })

  const view = (): NewCardsView => ({
    page: pageFor(saved_.state, copyDate(saved_.copy)),
    progress: saved_.state.phase === 'working' ? saved_.state.progress : null,
    // The speed results are not measured from this flow yet (see the work log): null until they are.
    compare: null,
    damaged,
    notice,
    busy: runningAbort !== null,
    room:
      saved_.state.step === 'old-card' && saved_.state.roomNeeded !== null && saved_.state.roomFree !== null
        ? { neededBytes: saved_.state.roomNeeded, freeBytes: saved_.state.roomFree }
        : null
  })

  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job)
    queue = next.catch(() => undefined)
    return next
  }

  // The one way the controller looks at the card in a slot: a missing card or a failed listing ends the confirmation.
  const observeListing = (listing: Drive[] | null): void => {
    if (!confirmed || ownWork) return
    const now = listing === null ? null : (listing.find((d) => d.id === confirmed!.id) ?? null)
    if (!sameCardAsConfirmed(confirmed, now)) confirmed = { ...confirmed, goneSince: true }
  }
  watchCardListings(observeListing)
  const look = async (id: string): Promise<Drive | null> => {
    let drive: Drive | null
    try {
      drive = await host.findCard(id)
    } catch (error) {
      observeListing(null)
      throw error
    }
    observeListing(drive ? [drive] : [])
    return drive
  }

  const seen = async (drive: Drive): Promise<CardSeen> =>
    seenFor(drive, { work: host.work, savedCopy: saved_.copy, systemPrint: saved_.systemPrint, gamesPrint: saved_.gamesPrint, confirmed })

  const claimed = async <T>(job: () => Promise<T>): Promise<T | 'busy'> => {
    if (!host.claimBusy()) return 'busy'
    try {
      return await job()
    } finally {
      runningAbort = null
      host.releaseBusy()
    }
  }

  // The room in the backup place for the copy of this card, checked before the copy starts. Returns whether it is enough.
  // The result is kept with the state (for the page) while the step is ready or out of room.
  const roomFor = async (drive: Drive): Promise<boolean> => {
    const folder = host.copiesFolder()
    if (!folder) {
      notice = "The backup place isn't ready. Choose another place, then check again."
      return false
    }
    const needed = (drive.size ?? 0) + ROOM_MARGIN_BYTES
    const free = await host.freeBytes(folder)
    const ok = free >= needed
    if (saved_.state.phase === 'ready' || saved_.state.phase === 'no-room') await apply({ type: 'room', ok, needed, free })
    else if (!ok) notice = `There is not enough room in the backup place for the copy. It needs ${sizeText(needed)}, ${sizeText(free)} is free.`
    return ok
  }

  // Looks at the card the window named and sets its state. The id is used for this call only.
  const checkCard = async (driveId: string): Promise<void> => {
    const drive = await look(driveId)
    if (!drive) {
      await apply({ type: 'card-seen', card: { sizeBytes: 0, layout: 'unknown', isOldCard: false, isSystemCardOfThisRun: false, readable: false } })
      return
    }
    const card = await seen(drive)
    acceptedDrive = card.readable ? { id: drive.id, size: drive.size ?? 0, mark: cardMark(drive) } : null
    await apply({ type: 'card-seen', card })
    // The old card is ready: its room is said now, before the copy starts.
    if (saved_.state.step === 'old-card' && saved_.state.phase === 'ready') await roomFor(drive)
  }

  // The accepted card, found again without judging it: same id and size, or it is taken as removed.
  const findAccepted = async (): Promise<Drive | null> => {
    if (!acceptedDrive) return null
    const drive = await look(acceptedDrive.id)
    if (!drive || drive.size !== acceptedDrive.size) {
      await apply({ type: 'card-removed' })
      return null
    }
    return drive
  }

  // Re-finds the accepted card before any write: size and head must still match what was accepted.
  const resolveAccepted = async (): Promise<Drive | null> => {
    if (!acceptedDrive) return null
    const drive = await look(acceptedDrive.id)
    if (!drive || drive.size !== acceptedDrive.size) {
      await apply({ type: 'card-removed' })
      return null
    }
    await apply({ type: 'card-seen', card: await seen(drive) })
    return saved_.state.card === null ? null : drive
  }

  const runWork = async (drive: Drive, kind: 'old' | 'system' | 'games'): Promise<void> => {
    const controller = startAbort
    runningAbort = controller
    if (controller.signal.aborted) return apply({ type: 'stop', touched: 'no' })
    const progress: WorkProgress = (p) => {
      // In memory only: progress is not saved, so a restart shows the step as stopped instead.
      saved_ = { ...saved_, state: { ...saved_.state, progress: p } }
    }
    let outcome: WorkOutcome
    ownWork = true
    try {
      if (kind === 'old') {
        outcome = await host.work.copyOld(drive, host.copiesFolder() ?? '', progress, controller.signal)
      } else if (kind === 'system') {
        if (!saved_.copy) {
          outcome = { status: 'not-available' }
        } else {
          outcome = await host.work.writeSystem(drive, saved_.copy, progress, controller.signal)
        }
      } else {
        if (!saved_.copy) outcome = { status: 'not-available' }
        else outcome = await host.work.writeGames(drive, saved_.copy, { systemPrint: saved_.systemPrint, formatted: saved_.gamesPending, gamesPrint: saved_.gamesPrint }, progress, controller.signal)
      }
    } finally {
      ownWork = false
    }
    // The app's own checked write changed the card's mark (a format, a system): the confirmation moves to the card as it
    // reads back now. A write that did not check, or that stopped or failed, leaves the old mark, so the ERASE is asked again.
    if (confirmed && outcome.status === 'done' && outcome.checked && kind !== 'old') {
      const now = await host.findCard(drive.id)
      if (now && now.id === confirmed.id) confirmed = { ...confirmed, mark: cardMark(now) }
    }
    await finish(drive, kind, outcome)
  }

  const finish = async (drive: Drive, kind: 'old' | 'system' | 'games', outcome: WorkOutcome): Promise<void> => {
    // A partition the copy could not mount again is named, whatever the outcome.
    const remountFailed = 'remountFailed' in outcome ? outcome.remountFailed : undefined
    if (remountFailed?.length) notice = `The card could not be mounted again: ${remountFailed.join(', ')}. Take it out and put it in again.`
    // The games report: what was copied and what was not, saves first. A stop or a pulled card keeps the games pending.
    if ('games' in outcome && outcome.games) {
      const g = outcome.games
      if (g.print) saved_ = { ...saved_, gamesPrint: g.print, gamesPending: outcome.status !== 'done' }
      const left = [...g.saveNotCopied.map((n) => `SAVE NOT COPIED: ${n}`), ...g.notCopied.filter((n) => !g.saveNotCopied.includes(n))]
      if (outcome.status === 'done' && left.length > 0) notice = `Not copied from the old card: ${left.join('; ')}.`
    }
    if (outcome.status === 'refused' || (outcome.status === 'failed' && outcome.text)) notice = outcome.status === 'refused' ? outcome.text : outcome.text ?? null
    if (outcome.status === 'done') {
      if (kind === 'games') {
        await measureAfterCheck(drive, 'New games card')
        const fresh = await host.findCard(drive.id).catch(() => null)
        if (fresh) await host.afterWrite?.(drive, fresh).catch(() => undefined)
      }
      if (kind === 'old') {
        if (outcome.file && outcome.head) saved_ = { ...saved_, copy: { file: outcome.file, cardBytes: drive.size ?? 0, head: outcome.head, source: printOf(drive), madeOn: dateStamp(new Date()) } }
        await apply({ type: 'finished', checked: outcome.checked })
        return
      }
      if (kind === 'system' && outcome.checked) {
        // The written card, as the OS now lists it (mounted again): the games step refuses it by this print, and
        // the look is copied onto it before it is called ready. The look is the last part of the system step.
        const fresh = await look(drive.id)
        if (!fresh) {
          notice = 'The new card was taken out before its look was copied. Put it in again and press Go on.'
          return apply({ type: 'failed', reason: 'other', touched: 'partly' })
        }
        await host.afterWrite?.(drive, fresh).catch(() => undefined)
        saved_ = { ...saved_, systemPrint: printOf(fresh), lookPending: true }
        return runLook(fresh)
      }
      await apply({ type: 'finished', checked: outcome.checked })
      // Ejected after the write. Only the eject result moves the step on.
      await runEject(drive)
      return
    }
    if (outcome.status === 'stopped') return apply({ type: 'stop', touched: outcome.touched })
    if (outcome.status === 'pulled') return apply({ type: 'card-removed', touched: outcome.touched })
    if (outcome.status === 'declined') return apply({ type: 'password-declined' })
    if (outcome.status === 'no-room') return apply({ type: 'failed', reason: 'no-room', touched: outcome.touched })
    if (outcome.status === 'not-available') return apply({ type: 'failed', reason: 'not-available', touched: 'no' })
    if (outcome.status === 'refused') return apply({ type: 'failed', reason: 'other', touched: 'no' })
    return apply({ type: 'failed', reason: outcome.reason, touched: outcome.touched })
  }

  /** Measures a new card's speed after its check. A card that can't be measured fairly shows a sentence, never a number. */
  const measureAfterCheck = async (drive: Drive, label: string): Promise<void> => {
    const fresh = (await look(drive.id)) ?? drive
    // Its result goes to the card's history. A test that didn't run is no fault of the card, so the page doesn't mention it.
    await host.work.measureCard(fresh, label, (p) => {
      saved_ = { ...saved_, state: { ...saved_.state, progress: p } }
    }, startAbort.signal).catch(() => undefined)
  }

  /** The look of the menu, copied onto the system card. Ends the step only when it is done; otherwise the look stays pending. */
  const runLook = async (drive: Drive): Promise<void> => {
    const controller = startAbort
    runningAbort = controller
    if (controller.signal.aborted) return apply({ type: 'stop', touched: 'partly' })
    const progress: WorkProgress = (p) => {
      saved_ = { ...saved_, state: { ...saved_.state, progress: p } }
    }
    const look: LookOutcome = saved_.copy ? await host.work.copyLook(drive, saved_.copy, progress, controller.signal) : { status: 'not-available' }
    if (look.status === 'done') {
      saved_ = { ...saved_, lookPending: false }
      notice = look.notCopied.length > 0 ? `Not copied from the old card: ${look.notCopied.join('; ')}.` : null
      await measureAfterCheck(drive, 'New system card')
      await apply({ type: 'finished', checked: true })
      // Ejected after the look. Only the eject result moves the step on.
      return runEject(drive)
    }
    // The look stays pending: going on later copies the look only, and the system card is not written again.
    // The system card is already written when its look is copied: a look that did not finish leaves it partly done.
    if (look.status === 'stopped') return apply({ type: 'stop', touched: 'partly' })
    if (look.status === 'missing-themes') {
      await host.work.eject(drive).catch(() => false)
      return apply({ type: 'failed', reason: 'look-missing', touched: 'partly' })
    }
    notice = look.status === 'failed' ? look.reason : null
    await host.work.eject(drive).catch(() => false)
    return apply({ type: 'failed', reason: look.status === 'not-available' ? 'not-available' : 'other', touched: 'partly' })
  }

  const handle = async (event: WindowEvent): Promise<void> => {
    switch (event.type) {
      case 'check-card':
        return checkCard(event.driveId)
      case 'use-copy': {
        const copy = saved_.copy
        if (!copy) {
          notice = 'There is no copy of the old card yet. Copy the old card first.'
          return
        }
        const good = await host.work.copyIsGood(copy)
        if (!good) notice = copy.own === true ? "The copy you chose is missing or changed, so it can't be used. Choose it again." : "The copy of the old card is missing or changed, so it can't be used. Copy the old card again."
        return apply({ type: 'use-copy', recordOk: good, own: copy.own === true })
      }
      case 'choose-copy':
        // Answered by the dialog in newcards:event, which sends 'copy-picked' with the answer. Nothing to do here.
        return
      case 'copy-picked': {
        // The dialog's answer. Cancelled: nothing changes. Chosen: the file is checked (read only) before it counts.
        if (event.file === null) return
        const verdict = await checkOwnCopy(event.file)
        if (!verdict.ok) {
          notice = verdict.reason
          return
        }
        const f = verdict.facts
        saved_ = { ...saved_, copy: { file: f.file, cardBytes: f.cardBytes, head: f.head, source: { id: '', size: f.print.size, partitions: f.print.partitions }, own: true, mtimeMs: f.mtimeMs } }
        return apply({ type: 'use-copy', recordOk: true, own: true })
      }
      case 'type-erase':
        await apply({ type: 'type-erase', text: event.text })
        // The typed ERASE is for the card the page showed last. It holds only while that card stays in the slot.
        if (saved_.state.eraseTyped) confirmed = acceptedDrive ? { id: acceptedDrive.id, mark: acceptedDrive.mark, goneSince: false } : null
        return
      case 'finish':
        // The end of the steps: the next pair of cards starts at the first step. The copy of the old card stays known, so
        // it can be used again and the old card is still recognised. Only from the last page, never in the middle.
        if (saved_.state.step !== 'compare') return
        acceptedDrive = null
        saved_ = { ...emptySaved(), copy: saved_.copy }
        return setState(saved_.state)
      case 'recheck-room': {
        // The person chose another backup place (or checks again): the room is looked at again for the card in the reader.
        if (saved_.state.step !== 'old-card' || (saved_.state.phase !== 'ready' && saved_.state.phase !== 'no-room')) return
        const drive = await findAccepted()
        if (drive) await roomFor(drive)
        return
      }
      case 'start-over': {
        // The steps are forgotten and the page starts at the first one. The copy of the old card is kept; no card is touched.
        if (runningAbort !== null || saved_.state.phase === 'working') {
          notice = 'Wait until the step has stopped, then start over.'
          return
        }
        acceptedDrive = null
        saved_ = { ...emptySaved(), copy: saved_.copy }
        return setState(saved_.state)
      }
      case 'skip':
        return apply({ type: 'skip' })
      case 'next':
        return apply({ type: 'next' })
      case 'eject-again': {
        // Only the eject is retried: the card was judged when it was used, and after its write it holds a system,
        // which the step would refuse as a new card. So the accepted card is found again, not judged again.
        const drive = await findAccepted()
        if (!drive) return
        if (saved_.state.step === 'system-card' && !(saved_.systemPrint && sameCard(saved_.systemPrint, drive))) {
          notice = 'This is not the system card we wrote. Put that card in again.'
          return
        }
        await apply({ type: 'start' })
        if (saved_.state.progress?.stage === 'ejecting') await runEject(drive)
        return
      }
      case 'start': {
        if (!(host.writesEnabled ?? NEW_CARDS_WRITES_ENABLED) && !host.practice) {
          notice = 'The guided set-up is not switched on in this version. Try it with practice cards.'
          return
        }
        const step = saved_.state.step
        if (step === 'old-card') {
          const drive = await resolveAccepted()
          if (!drive) return
          // Room in the backup place, checked before the copy starts. Not enough room: the step stops and says how much.
          if (!(await roomFor(drive))) return
          return runStart(drive, 'old')
        }
        if (step === 'system-card' && saved_.lookPending) {
          // Our own written card: only its look is copied. Nothing is written to the card again.
          const drive = await resolveAccepted()
          if (!drive) return
          if (!saved_.systemPrint || !sameCard(saved_.systemPrint, drive)) {
            notice = 'This is not the system card we wrote. Put that card in again.'
            return
          }
          notice = null
          return runStartLook(drive)
        }
        if (step === 'games-card' && saved_.gamesPending) {
          // Our own formatted games card: the games go on. Not formatted again, and the file-list check is not asked
          // again (our own copies are on it now).
          const drive = await resolveAccepted()
          if (!drive) return
          if (!saved_.gamesPrint || !sameCard(saved_.gamesPrint, drive)) {
            notice = 'This is not the games card we made. Put that card in again.'
            return
          }
          notice = null
          return runStart(drive, 'games')
        }
        if (step === 'system-card' || step === 'games-card') {
          const drive = await resolveAccepted()
          if (!drive) return
          if (await host.writeBlocked(drive)) {
            notice = 'The file-list check says this card should not be written. Nothing was changed.'
            return
          }
          notice = null
          return runStart(drive, step === 'system-card' ? 'system' : 'games')
        }
        return
      }
      case 'stop':
        return
      case 'practice-pull':
        if (host.practice && host.togglePulled) host.togglePulled(event.driveId)
        return
    }
  }

  const runEject = async (drive: Drive): Promise<void> => {
    const ok = await host.work.eject(drive)
    await apply({ type: 'eject', ok })
  }

  const runStartLook = async (drive: Drive): Promise<void> => {
    await apply({ type: 'start' })
    if (saved_.state.phase !== 'working') return
    const result = await claimed(async () => {
      await runLook(drive)
      return 'ran' as const
    })
    if (result === 'busy') {
      notice = 'Another job is running. Wait for it to finish, then press Go on.'
      await apply({ type: 'stop' })
    }
  }

  const runStart = async (drive: Drive, kind: 'old' | 'system' | 'games'): Promise<void> => {
    await apply({ type: 'start' })
    if (saved_.state.phase !== 'working') return
    const result = await claimed(async () => {
      await runWork(drive, kind)
      return 'ran' as const
    })
    if (result === 'busy') {
      notice = 'Another job is running. Wait for it to finish, then press Go on.'
      await apply({ type: 'stop' })
    }
  }

  return {
    view,
    /** The card a write would go to, when the step writes a card and the card is still the accepted one. */
    async writeTarget(): Promise<Drive | null> {
      const step = saved_.state.step
      if (!acceptedDrive || (step !== 'system-card' && step !== 'games-card')) return null
      const drive = await look(acceptedDrive.id)
      return drive && drive.size === acceptedDrive.size ? drive : null
    },
    /** Whether the steps were started and are not at their beginning. Read by the start page. */
    status(): { halfway: boolean } {
      return { halfway: startedBefore(saved_.state) }
    },
    refuse(text: string): NewCardsView {
      notice = text
      return view()
    },
    event(event: WindowEvent): Promise<NewCardsView> {
      if (event.type === 'practice-pull') {
        // Not queued: a card taken out while a step runs must reach that step now, as a stop does.
        if (host.practice && host.togglePulled) host.togglePulled(event.driveId)
        return Promise.resolve(view())
      }
      if (event.type === 'stop') {
        // Not queued: a stop has to reach the running step now.
        for (const run of starts) run.abort()
        return apply({ type: 'stop' }).then(() => view())
      }
      if (event.type !== 'start' && event.type !== 'eject-again') {
        return serial(async () => {
          notice = null
          await handle(event)
          return view()
        })
      }
      const mine = new AbortController()
      starts.add(mine)
      return serial(async () => {
        try {
          if (mine.signal.aborted) return view()
          startAbort = mine
          notice = null
          await handle(event)
          return view()
        } finally {
          starts.delete(mine)
        }
      })
    },
    /** Waits for the event queue to empty, and returns the view. Used by tests. */
    idle: () => queue.then(() => view())
  }
}

export type NewCardsController = ReturnType<typeof createNewCards>

const WINDOW_TYPES = new Set(['check-card', 'use-copy', 'choose-copy', 'type-erase', 'start', 'stop', 'skip', 'next', 'eject-again', 'finish', 'start-over', 'recheck-room', 'practice-pull'])

/** Checks what the window sent. Unknown types and bad ids are refused. */
export function parseWindowEvent(raw: unknown): WindowEvent | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as { type?: unknown; driveId?: unknown; text?: unknown }
  if (typeof r.type !== 'string' || !WINDOW_TYPES.has(r.type)) return null
  if (r.type === 'check-card') return typeof r.driveId === 'string' && r.driveId.length > 0 && r.driveId.length <= 200 ? { type: 'check-card', driveId: r.driveId } : null
  if (r.type === 'practice-pull') return typeof r.driveId === 'string' && r.driveId.length <= 200 ? { type: 'practice-pull', driveId: r.driveId } : null
  if (r.type === 'type-erase') return typeof r.text === 'string' && r.text.length <= 20 ? { type: 'type-erase', text: r.text } : null
  return { type: r.type } as WindowEvent
}

/** One controller per mode: the real cards and the practice cards keep separate steps. */
const lives = new Map<boolean, NewCardsController>()

/** Starts the controller for the mode once, loading its saved steps. */
export async function startNewCards(host: NewCardsHost): Promise<NewCardsController> {
  const mode = host.practice === true
  const existing = lives.get(mode)
  if (existing) return existing
  const { saved, damaged } = await readSaved(join(host.dataFolder(), SAVED_FILE))
  const made = createNewCards(host, saved, damaged)
  lives.set(mode, made)
  return made
}

/**
 * Registers the channels. The window says which mode it is in (practice or real). The help gate (installHelpGate)
 * wraps ipcMain.handle as for every other channel.
 */
export function registerNewCardsHandlers(real: NewCardsHost, practice: NewCardsHost): void {
  const hostFor = (raw: unknown): NewCardsHost => (typeof raw === 'object' && raw !== null && (raw as { practice?: unknown }).practice === true ? practice : real)
  ipcMain.handle('newcards:view', async (_e, raw: unknown): Promise<NewCardsView> => {
    const host = hostFor(raw)
    if (host.practice) await ensurePracticeCards(host.dataFolder())
    return (await startNewCards(host)).view()
  })
  // The start page asks, before anything is shown: were the steps started and not finished? Read only, real cards only.
  ipcMain.handle('newcards:status', async (): Promise<{ halfway: boolean }> => (await startNewCards(real)).status())
  ipcMain.handle('newcards:event', async (e, raw: unknown): Promise<NewCardsView> => {
    const host = hostFor(raw)
    if (host.practice) await ensurePracticeCards(host.dataFolder())
    const event = parseWindowEvent(raw)
    const controller = await startNewCards(host)
    if (!event) return { ...controller.view(), notice: 'That choice is not known. Nothing was changed.' }
    // The dialog runs here, in the main process. Only its answer (a path, or null) goes on, never to the window.
    if (event.type === 'choose-copy') return controller.event({ type: 'copy-picked', file: await pickCopyFile(BrowserWindow.fromWebContents(e.sender)) })
    // The write gate, before anything is dispatched: a card the file-list check blocks is never written.
    if (event.type === 'start') {
      const target = await controller.writeTarget()
      if (target && (await host.writeBlocked(target))) return controller.refuse(BLOCK_SENTENCE)
    }
    return controller.event(event)
  })
}

// ---- Two cards at once (src/main/new-cards-pair.ts) -------------------------------------------------------

export interface PairCardInfo {
  id: string
  name: string
  size: number
  reader: string | null
  /** What the computer's own file window shows for this card: its name, and the drive letter on Windows. Empty when it has none. */
  label: string
}
export interface PairViews { system: NewCardsView; games: NewCardsView; cards: { system: PairCardInfo; games: PairCardInfo } }
/** What the pair page gets back from an event: the two pages, the ends once both sides ended, and a notice. */
export interface PairReply { views: PairViews | null; finished: { system: SideEnd; games: SideEnd } | null; notice: string | null }

const PAIR_SIDES = new Set(['system', 'games'])
const PAIR_EVENTS = new Set(['type-erase', 'start', 'stop'])

/** Checks the pair's event from the window: a known side, and one of three events (the same checks as parseWindowEvent). */
export function parsePairEvent(raw: unknown): { side: PairSide; event: WindowEvent } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as { side?: unknown; type?: unknown; text?: unknown }
  if (typeof r.side !== 'string' || !PAIR_SIDES.has(r.side)) return null
  if (typeof r.type !== 'string' || !PAIR_EVENTS.has(r.type)) return null
  const event = parseWindowEvent({ type: r.type, text: r.text })
  return event ? { side: r.side as PairSide, event } : null
}

/** Checks the two card ids the window picked: short text, two different ids. */
function parsePairIds(raw: unknown): { systemId: string; gamesId: string } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as { systemId?: unknown; gamesId?: unknown }
  const ok = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200
  if (!ok(r.systemId) || !ok(r.gamesId) || r.systemId === r.gamesId) return null
  return { systemId: r.systemId, gamesId: r.gamesId }
}

/** The copy of the old card, when the single flow is at its system-card step with a copy that is still good. Else null. */
async function pairCopy(host: PairHost): Promise<CopyRef | null> {
  const { saved } = await readSaved(join(host.dataFolder(), SAVED_FILE))
  const copy = saved.copy
  if (!copy || !saved.state.oldCopyReady || saved.state.step !== 'system-card' || saved.state.systemDone) return null
  return (await host.work.copyIsGood(copy)) ? copy : null
}

function labelOf(d: Drive): string {
  const p = d.partitions[0]
  const letter = /^([A-Z]:)/i.exec(p?.mountPath ?? '')?.[1] ?? ''
  return [p?.label ?? '', letter].filter((x) => x !== '').join(' ').slice(0, 60)
}

const infoOf = (d: Drive): PairCardInfo => ({ id: d.id, name: d.name, size: d.size ?? 0, reader: d.bus ?? null, label: labelOf(d) })

/** The live pair (one at a time), and which side has ended its latest run. */
let livePair: { pair: NewCardsPair; cards: Record<PairSide, Drive>; ended: Record<PairSide, boolean>; started: boolean } | null = null

async function pairViews(): Promise<PairViews | null> {
  if (!livePair) return null
  const { pair, cards } = livePair
  return { system: pair.view('system'), games: pair.view('games'), cards: { system: infoOf(cards.system), games: infoOf(cards.games) } }
}

/**
 * Registers the pair's channels. `make` is createPair (passed in, so this file does not load the pair module at run time).
 * A pair writes nothing until a side is started. When both sides have ended, the pair's result is saved as the single
 * flow's state and the single flow is read again, so the page goes on from there.
 */
export function registerPairHandlers(host: PairHost, make: typeof createPair): void {
  ipcMain.handle('newcards:pair-look', async (): Promise<PairCardInfo[] | null> => {
    const copy = await pairCopy(host)
    if (!copy) return null
    const list = await host.listDrives()
    const empties: Drive[] = []
    for (const d of list) {
      // Only removable drives of a known size; the layout is read the same way as the single flow's look.
      if (d.removable !== true || !d.size || d.size <= 0) continue
      if ((await host.work.layoutOf(d)) === 'empty' && !isOldCardRefused(copy.source, d)) empties.push(d)
    }
    if (empties.length !== 2) return null
    const [a, b] = empties as [Drive, Drive]
    if (!provenSeparate(a, b, list).ok) return null
    return [infoOf(a), infoOf(b)]
  })

  ipcMain.handle('newcards:pair-start', async (_e, raw: unknown): Promise<{ ok: true; views: PairViews } | { ok: false; notice: string }> => {
    const ids = parsePairIds(raw)
    if (!ids) return { ok: false, notice: 'That choice is not known. Nothing was changed.' }
    // A pair that has been started is not replaced. One that was only chosen is (its choice is made again).
    if (livePair?.started) return { ok: false, notice: 'The two cards are already being set up. Nothing was changed.' }
    const copy = await pairCopy(host)
    if (!copy) return { ok: false, notice: 'The copy of your old card is not ready. Nothing was changed.' }
    const list = await host.listDrives()
    const system = list.find((d) => d.id === ids.systemId)
    const games = list.find((d) => d.id === ids.gamesId)
    if (!system || !games) return { ok: false, notice: 'One of the cards is no longer in the reader. Nothing was changed.' }
    const made = await make(host, copy, { system, games })
    if (!made.ok) return { ok: false, notice: made.sentence }
    livePair = { pair: made.pair, cards: { system, games }, ended: { system: false, games: false }, started: false }
    // The person's choice of the system card is the check of each side's card: each side then waits for its own ERASE.
    await made.pair.event('system', { type: 'check-card', driveId: system.id })
    await made.pair.event('games', { type: 'check-card', driveId: games.id })
    return { ok: true, views: (await pairViews())! }
  })

  ipcMain.handle('newcards:pair-view', async (): Promise<PairViews | null> => pairViews())

  ipcMain.handle('newcards:pair-event', async (_e, raw: unknown): Promise<PairReply> => {
    const none = (notice: string | null): PairReply => ({ views: null, finished: null, notice })
    const parsed = parsePairEvent(raw)
    if (!parsed) return none('That choice is not known. Nothing was changed.')
    const live = livePair
    if (!live) return none('The two cards are not set up. Nothing was changed.')
    const { side, event } = parsed
    if (event.type === 'start') {
      // The write gate, as in newcards:event: the card is looked up now, and a blocked card is never written.
      const now = await host.findCard(live.cards[side].id)
      if (!now) return { views: await pairViews(), finished: null, notice: 'That card is no longer in the reader. Nothing was written.' }
      if (await host.writeBlocked(now)) return { views: await pairViews(), finished: null, notice: BLOCK_SENTENCE }

    }
    // A side has ended when its latest start has returned, or when it was stopped. Typing an ERASE changes nothing here.
    if (event.type === 'start') {
      live.ended[side] = false
      live.started = true
    }
    await live.pair.event(side, event)
    if (event.type === 'start' || event.type === 'stop') live.ended[side] = true
    if (!(live.ended.system && live.ended.games)) return { views: await pairViews(), finished: null, notice: null }
    // A start that was stopped returns after the stop: its result is taken once only.
    if (livePair !== live) return { views: await pairViews(), finished: null, notice: null }
    livePair = null
    // Both sides have ended: their result becomes the single flow's saved state, which is read again.
    const result: PairResult = await live.pair.result()
    await writeSaved(join(host.dataFolder(), SAVED_FILE), result.carry)
    lives.delete(false)
    return { views: null, finished: { system: result.system, games: result.games }, notice: null }
  })
}

// ---- The real engines --------------------------------------------------------------------------------

/** The helper's own deps, filled in by index.ts (the packaged helper file and the Electron binary). */
export interface RealDeps {
  platform: NodeJS.Platform
  helper: HelperJobDeps
  /** The smallest card the system image fits on (data/systems.json, for the system being set up). */
  minCardBytes: number
  /** The composed-job writer is on when the flashing switch is on. */
  flashingEnabled?: boolean
  /**
   * The write switch. Left out by the app (so NEW_CARDS_WRITES_ENABLED decides). Tests pass true to reach the
   * real work with a fake helper; nothing in the app passes it.
   */
  writesEnabled?: boolean
  /** Called with the formatted games card (the app's write-gate memory of the card is forgotten here). */
  afterFormat?: (drive: Drive) => Promise<void>
  /** Called when one step of the set-up ends, for the card's history. Its failure never changes the set-up. */
  afterStep?: (step: SetUpStep) => Promise<void>
  /** The folders of this computer (a card is never one of them), and the app's data folder for the speed results. */
  computerFolders: string[]
  dataFolder: string
  /**
   * The drive listing and the commands the app runs itself (the eject, and the games lookup after a format). Left out by
   * the app, so the computer's own are used. The whole-chain test replaces them with stand-ins for the card and its commands.
   */
  listDrives?: (platform: NodeJS.Platform) => Promise<Drive[]>
  runner?: CommandRunner
  /** Free room in a folder. Left out by the app; the tests don't depend on how full their computer is. */
  freeBytes?: (folder: string) => Promise<number>
}

/** The copy helper's result, as its job writes it (src/core/flash/copy-helper.ts). */
type CopyHelperResult =
  | { status: 'done'; path: string; remountFailed: Array<{ mountPath: string; reason: string }> }
  | { status: 'refused' | 'incomplete'; reason: string; position?: number | null; remountFailed: Array<{ mountPath: string; reason: string }> }

/** The old card's own refusal: the card in the reader is the old card (same layout), or cannot be told apart from it. */
export function isOldCardRefused(source: CardPrint, drive: Drive): boolean {
  return sameCard(source, drive) || !isDifferentCard(source, drive)
}

/**
 * Whether the card in the reader is the games card this run made. Going on: the same card as printed then. Right after
 * the format: the same size, one exFAT partition with the games label, and not the old card.
 */
export function isOurGamesCard(card: Drive, known: { gamesPrint: CardPrint | null; size: number | null; oldCard: CardPrint }): boolean {
  if (sameCard(known.oldCard, card)) return false
  if (known.gamesPrint) return sameCard(known.gamesPrint, card)
  const only = card.partitions.length === 1 ? card.partitions[0]! : null
  return known.size !== null && card.size === known.size && only !== null && only.label === DEFAULT_GAMES_LABEL && /exfat/i.test(only.filesystem ?? '')
}

/**
 * Whether the old card's print refuses the write to `drive`, using the flash rules (is-source-card, changed, too-small).
 * Same ids are not compared: with one reader every card has the same id. Checked before any helper is started.
 */
export function systemWriteRefusal(drive: Drive, copy: { file: string; cardBytes: number; source: CardPrint }, platform: NodeJS.Platform, minCardBytes: number): FlashRefusal | null {
  if (isOldCardRefused(copy.source, drive)) return 'is-source-card'
  const target = { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions }
  const verdict = checkFlash(target, [drive], { ok: true, path: copy.file, size: copy.cardBytes, sha256: '', sha1: '', partitions: [] }, copy.source, { platform, minCardBytes })
  return verdict.ok ? null : verdict.reason
}

/**
 * The real work. Nothing here reads the raw card: the copy and the system write go through the privileged helper
 * (the copy job and the composed job), and the app only reads the copy file and the OS's listing of the card.
 * The games card is formatted by the app's own format path and filled from the copy file.
 */
/** One step of the guided set-up, as the history hears of it: which card, which step, what came of it, when it began. */
export interface SetUpStep {
  drive: Drive
  step: 'copy-old' | 'write-system' | 'write-games' | 'look' | 'measure'
  /** The step's own status word, as the set-up reports it (done, failed, refused, stopped, ...). */
  status: string
  /** Plain sentences about problems the step found: files left out, a failed read-back. */
  problems: string[]
  startedMs: number
}

/**
 * Is the copy still the file that was checked: the same size, and for a copy the person had, the same modified time, and
 * the same first MB. Read only. A file that is gone or changed is not good.
 */
export async function copyFileIsGood(copy: CopyRef): Promise<boolean> {
  try {
    const info = await stat(copy.file)
    if (!info.isFile() || info.size !== copy.cardBytes) return false
    if (copy.own === true && info.mtimeMs !== copy.mtimeMs) return false
  } catch {
    return false
  }
  const head = await headHash(() => open(copy.file, 'r'))
  return head === copy.head
}

/** Adds the afterStep hook to each step of the set-up. The steps' own answers are passed on unchanged. */
export function withStepHistory(work: NewCardsWork, afterStep?: (step: SetUpStep) => Promise<void>): NewCardsWork {
  if (!afterStep) return work
  const tell = async (step: SetUpStep['step'], drive: Drive, startedMs: number, outcome: { status: string } & Partial<Record<'games' | 'reason', unknown>>) => {
    const problems: string[] = []
    if (outcome.status === 'failed' && outcome.reason === 'check-mismatch') problems.push('The read-back did not match what was written.')
    if (outcome.status === 'failed' && outcome.reason === 'read-error') problems.push('Some data on the card could not be read.')
    const games = outcome.games as GamesReport | undefined
    if (games && games.notCopied.length > 0) {
      const n = games.notCopied.length
      problems.push(`${n === 1 ? '1 file' : `${n} files`} on the card ${n === 1 ? 'was' : 'were'} not copied.`)
    }
    await afterStep({ drive, step, status: outcome.status, problems, startedMs }).catch(() => undefined)
  }
  return {
    ...work,
    async copyOld(drive, folder, progress, signal) {
      const began = Date.now()
      const out = await work.copyOld(drive, folder, progress, signal)
      await tell('copy-old', drive, began, out)
      return out
    },
    async writeSystem(drive, copy, progress, signal) {
      const began = Date.now()
      const out = await work.writeSystem(drive, copy, progress, signal)
      await tell('write-system', drive, began, out)
      return out
    },
    async writeGames(drive, copy, opts, progress, signal) {
      const began = Date.now()
      const out = await work.writeGames(drive, copy, opts, progress, signal)
      await tell('write-games', drive, began, out)
      return out
    },
    async copyLook(drive, copy, progress, signal) {
      const began = Date.now()
      const out = await work.copyLook(drive, copy, progress, signal)
      await tell('look', drive, began, out)
      return out
    },
    async measureCard(drive, label, progress, signal) {
      const began = Date.now()
      const out = await work.measureCard(drive, label, progress, signal)
      await tell('measure', drive, began, { status: out.status })
      return out
    }
  }
}

export function makeRealWork(deps: RealDeps): NewCardsWork {
  // Off while NEW_CARDS_WRITES_ENABLED is false: nothing is copied from or written to a card.
  const enabled = (deps.writesEnabled ?? NEW_CARDS_WRITES_ENABLED) && (deps.flashingEnabled ?? FLASHING_ENABLED)
  const work: NewCardsWork = {
    async layoutOf(drive) {
      const report = await scanCard(drive, false, { quick: true }).catch(() => null)
      if (!report) return 'unknown'
      return layoutFromScan({ layout: report.layout, empty: report.empty, family: report.system.family })
    },
    copyIsGood: copyFileIsGood,
    async copyOld(drive, folder, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      const free = await (deps.freeBytes ?? freeBytesOf)(folder)
      const needed = (drive.size ?? 0) + ROOM_MARGIN_BYTES
      if (free < needed) return { status: 'no-room', touched: 'no', needed, free }
      const baseName = `old-card-${dateStamp(new Date())}`
      const token = randomBytes(32).toString('hex')
      const outcome = await runHelperJob({
        deps: deps.helper,
        token,
        cardId: drive.id,
        writeJob: (job) =>
          writeCopyJob(job, { targetId: drive.id, targetName: drive.name, expectedSize: drive.size ?? 0, partitions: drive.partitions, destFolder: folder, baseName, gapsAllowed: false, token }, deps.platform),
        onProgress: (p) => progress({ stage: p.stage === 'checking' ? 'checking' : 'reading', done: p.done, total: p.total }),
        signal
      })
      if (outcome.kind === 'declined') return { status: 'declined' }
      if (outcome.kind === 'cancelled') return { status: 'stopped', touched: 'no' }
      if (outcome.kind === 'not-permitted') return { status: 'failed', reason: 'not-permitted', touched: 'no' }
      if (outcome.kind !== 'result') return { status: 'failed', reason: 'other', touched: 'no' }
      const r = outcome.result as unknown as CopyHelperResult
      const remountFailed = r.remountFailed.map((f) => f.mountPath)
      if (r.status === 'done') {
        const head = await headHash(() => open(r.path, 'r'))
        if (!head) return { status: 'failed', reason: 'other', touched: 'no', remountFailed }
        return { status: 'done', checked: true, head, file: r.path, remountFailed }
      }
      if (r.status === 'refused') {
        if (r.reason === 'changed') return { status: 'pulled', touched: 'no', remountFailed }
        if (r.reason === 'too-little-room') return { status: 'no-room', touched: 'no', needed, free, remountFailed }
        if (r.reason === 'not-allowed') return { status: 'not-available', remountFailed }
        return { status: 'failed', reason: 'other', touched: 'no', remountFailed }
      }
      if (r.reason === 'cancelled') return { status: 'stopped', touched: 'no', remountFailed }
      if (r.reason === 'read-error') return { status: 'failed', reason: 'read-error', touched: 'no', remountFailed }
      if (r.reason === 'not-permitted') return { status: 'failed', reason: 'not-permitted', touched: 'no', remountFailed }
      if (r.reason === 'check-mismatch') return { status: 'failed', reason: 'check-mismatch', touched: 'no', remountFailed }
      return { status: 'failed', reason: 'other', touched: 'no', remountFailed }
    },
    async writeSystem(drive, copy, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      // The old card, as it was seen when copied, must never be written over: refused here, before anything starts.
      const refusal = systemWriteRefusal(drive, copy, deps.platform, deps.minCardBytes)
      if (refusal === 'is-source-card') return { status: 'failed', reason: 'source-card', touched: 'no' }
      if (refusal === 'changed') return { status: 'pulled', touched: 'no' }
      if (refusal) return { status: 'failed', reason: 'other', touched: 'no' }
      const token = randomBytes(32).toString('hex')
      const fields = await prepareComposedFields({
        copyPath: copy.file,
        copySize: copy.cardBytes,
        targetId: drive.id,
        targetName: drive.name,
        expectedSize: drive.size ?? 0,
        partitions: drive.partitions,
        sourceCard: copy.source,
        minCardBytes: deps.minCardBytes,
        verify: true,
        ownCopy: copy.own === true,
        token,
        onProgress: (done, total) => progress({ stage: 'writing', done, total })
      })
      const outcome = await runHelperJob({
        deps: deps.helper,
        token,
        cardId: drive.id,
        writeJob: (folder) => writeComposedJob(folder, fields, deps.platform),
        onProgress: (p) => progress({ stage: stageOf(p.stage), done: p.done, total: p.total }),
        signal
      })
      return mapJob(outcome)
    },
    async writeGames(drive, copy, opts, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      // The old card is never formatted, whatever the page thought it saw: refused here too, before anything starts.
      if (isOldCardRefused(copy.source, drive)) return { status: 'failed', reason: 'source-card', touched: 'no' }
      let print: CardPrint | null = opts.gamesPrint
      let mount: string | null = null
      // Once this call has formatted the card, any later failure leaves it partly changed.
      const changedNow: Touched = opts.formatted ? 'no' : 'partly'
      if (!opts.formatted) {
        // The app's own format path (formatGamesCard): the same checks, the same helper job and the same check after.
        const folders = topLevelFolders(allConsoles().map((c) => c.folder)).folders
        const formatted = await formatGamesCard(
          {
            target: { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions },
            label: DEFAULT_GAMES_LABEL,
            folders,
            typedName: null,
            rememberedFingerprints: [],
            systemCards: opts.systemPrint ? [{ size: opts.systemPrint.size, partitions: opts.systemPrint.partitions }] : []
          },
          { enabled: true, platform: deps.platform, execPath: deps.helper.execPath, helperPath: deps.helper.helperPath, runner: deps.helper.runner, jobRoot: deps.helper.jobRoot, listDrives: deps.listDrives }
        )
        if (formatted.status === 'declined') return { status: 'declined' }
        if (formatted.status === 'refused') return { status: 'refused', text: formatted.text }
        if (formatted.status === 'failed') return { status: 'failed', reason: formatted.reason === 'not-permitted' ? 'not-permitted' : 'other', text: formatted.text, touched: touchedFromHelper(formatted.cardTouched) }
        // The format finished but the card is not ready: it was changed.
        if (formatted.status === 'not-ready') return { status: 'failed', reason: 'other', text: formatted.text, touched: 'partly' }
      }
      // Looked up again after the format (or for the resumed games): the card's games part and its printed layout.
      const after = (await (deps.listDrives ?? listDrives)(deps.platform).catch(() => [] as Drive[])).find((d) => d.id === drive.id)
      if (!after) return { status: 'failed', reason: 'other', touched: changedNow, text: 'The games card is not listed, so its games could not be copied. Put it in again and press Go on.' }
      // With one reader every card has the same id, so the card may have been swapped: games go only onto the card we made.
      if (!isOurGamesCard(after, { gamesPrint: opts.formatted ? opts.gamesPrint : null, size: drive.size, oldCard: copy.source })) return { status: 'pulled', touched: changedNow }
      mount = after.partitions[0]?.mountPath ?? null
      if (!mount) return { status: 'failed', reason: 'other', touched: changedNow, text: "The games card isn't mounted on this computer, so its games couldn't be copied. Put it in again and press Go on." }
      if (!opts.formatted) {
        print = printOf(after)
        // Before any games are copied: no Spotlight indexing of the card (macOS only). A failure does not stop the copy.
        await markNeverIndex(mount, deps.platform).catch(() => 'failed' as const)
        await deps.afterFormat?.(after).catch(() => undefined)
      }
      return copyGamesTo(copy.file, mount, print, progress, signal, changedNow, copy.own === true)
    },
    async copyLook(drive, copy, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      // The games part is the card's last partition. It must be mounted again by now (the caller looked it up after the write).
      const games = drive.partitions[drive.partitions.length - 1]
      if (!games?.mountPath) {
        return { status: 'failed', reason: "The new card's games part is not mounted, so its look can't be copied yet. Put the card in again and press Go on." }
      }
      const r = await copyLookFromCopy(copy.file, games.mountPath, {
        includeTools: true,
        ownCopy: copy.own === true,
        signal,
        onProgress: (p) => progress({ stage: 'look', done: p.files, total: p.totalFiles })
      })
      if (r.status === 'done') return { status: 'done', notCopied: r.notCopied }
      if (r.status === 'missing-themes') return { status: 'missing-themes' }
      if (r.status === 'stopped') return { status: 'stopped' }
      if (r.status === 'refused') return { status: 'failed', reason: r.reason }
      return { status: 'failed', reason: `${r.reason}${r.names.length ? ` Not right: ${r.names.join(', ')}.` : ''}` }
    },
    async eject(drive) {
      const r = await ejectDrive(drive, deps.platform, deps.runner)
      return r.status === 'done'
    },
    async measureCard(drive, label, progress, signal) {
      if (!enabled) return { status: 'not-measured', reason: 'Writing is switched off in this version of the app.' }
      return measureNewCard({ drive, computerFolders: deps.computerFolders, dataFolder: deps.dataFolder, label, signal, progress: (done, total) => progress({ stage: 'writing', done, total }) })
    }
  }
  return withStepHistory(work, deps.afterStep)
}

/**
 * Fills a games card from the copy, with the fill engine: saves first, then the rest. Each run is counted; the read back
 * compares every planned file with its stored SHA-256. A file that does not read back is forgotten, so going on copies it again.
 */
export async function copyGamesTo(copyFile: string, mount: string, print: CardPrint | null, progress: WorkProgress, signal: AbortSignal, before: Touched = 'no', ownCopy = false): Promise<WorkOutcome> {
  const plan = await planFillFromCopy(copyFile, mount, { ownCopy })
  // Games are written from the first file on. A stop or failure with nothing copied yet may still have begun one: can't tell.
  const touchedAfter = (copied: number): Touched => (before === 'partly' || copied > 0 ? 'partly' : 'unknown')
  try {
    if (plan.refusal) return { status: 'failed', reason: 'other', touched: before, text: plan.refusal, games: gamesReport(print, 0, 0, plan) }
    const selected = plan.sections.map((sec) => sec.key)
    let copied = 0
    let skipped = 0
    for (const part of ['saves', 'rest'] as const) {
      const run = await runFill(plan, { selected, part, signal, onProgress: (p) => progress({ stage: 'writing', done: p.files, total: p.totalFiles }) })
      skipped += run.doneEarlier
      if (run.outcome.status === 'done') {
        copied += run.outcome.copied
        skipped += run.outcome.skipped
        continue
      }
      copied += run.outcome.copied
      const games = gamesReport(print, copied, skipped, plan)
      const touched = touchedAfter(copied)
      if (run.outcome.reason === 'cancelled') return { status: 'stopped', touched, games }
      if (run.outcome.reason === 'removed') return { status: 'pulled', touched, games }
      if (run.outcome.reason === 'full') return { status: 'failed', reason: 'write-error', touched, text: 'The games card ran out of room. The games copied so far are kept; put in a bigger card or free some room.', games }
      return { status: 'failed', reason: 'write-error', touched, text: 'The games could not be copied. The copied ones are kept.', games }
    }
    const check = await checkFilled(mount, { expected: plan.jobs.map((j) => j.rel), signal })
    if (check.stopped) return { status: 'stopped', touched: 'partly', games: gamesReport(print, copied, skipped, plan) }
    const planned = new Set(plan.jobs.map((j) => j.rel))
    const bad = check.rows.filter((r) => planned.has(r.rel) && r.status !== 'fine')
    const missing = [...planned].filter((rel) => !check.rows.some((r) => r.rel === rel))
    if (bad.length > 0 || missing.length > 0) {
      // A game that differs is moved aside on this card (never overwritten), so going on copies it again. A save that
      // differs is not moved by the app: the page says so, and it stays for the person to decide.
      const set = await setAsideRows(mount, bad, `check-${Date.now()}`)
      const names = [...set.movedRels, ...set.asks, ...set.failed, ...missing].slice(0, 20)
      const text = set.asks.length > 0
        ? `These saves did not read back the same. They are not replaced by the app; the card keeps them as they are: ${set.asks.join(', ')}.`
        : `Some games did not read back the same. They are moved aside on the card and copied again when you press Go on: ${names.join(', ')}.`
      return { status: 'failed', reason: 'check-mismatch', touched: 'partly', text, games: gamesReport(print, copied, skipped, plan) }
    }
    return { status: 'done', checked: true, head: null, games: gamesReport(print, copied, skipped, plan) }
  } finally {
    await plan.closeSource?.()
  }
}

function gamesReport(print: CardPrint | null, copied: number, skipped: number, plan: { leftOut: Array<{ rel: string; reason: string }>; damagedEntries?: Array<{ path: string; reason: string }> }): GamesReport {
  const notCopied = [...plan.leftOut.map((l) => `${l.rel} (${l.reason})`), ...(plan.damagedEntries ?? []).map((d) => `${d.path} (${d.reason})`)]
  return { print, copied, skipped, notCopied, saveNotCopied: notCopied.filter((n) => /NOT copied/.test(n)) }
}

const STAGES: ReadonlyArray<CopyProgress['stage']> = ['reading', 'checking', 'writing', 'erasing', 'reading-back', 'ejecting']
/** A stage the helper reports that this page doesn't name is shown as writing, never as a blank line. */
function stageOf(stage: string): CopyProgress['stage'] {
  if (stage === 'waiting-for-permission') return 'writing'
  return (STAGES as readonly string[]).includes(stage) ? (stage as CopyProgress['stage']) : 'writing'
}

/**
 * The helper's answer as a step outcome. `touched` says how far the card was changed: 'no' only when the helper
 * reported that nothing changed, 'unknown' when there is no answer (the helper died or never reported).
 */
export function mapJob(outcome: Awaited<ReturnType<typeof runHelperJob>>): WorkOutcome {
  if (outcome.kind === 'declined') return { status: 'declined' }
  if (outcome.kind === 'cancelled') return { status: 'stopped', touched: 'no' }
  if (outcome.kind === 'busy') return { status: 'failed', reason: 'other', touched: 'no' }
  if (outcome.kind === 'no-result') return { status: 'failed', reason: 'other', touched: 'unknown' }
  if (outcome.kind === 'not-permitted') return { status: 'failed', reason: 'not-permitted', touched: 'no' }
  const r: HelperJobResult = outcome.result
  if (r.status === 'done') return { status: 'done', checked: r.checked === true, head: null }
  if (r.status === 'refused' && r.reason === 'not-allowed') return { status: 'not-available' }
  // The card is not the one confirmed any more, or is no longer in the reader: it was taken out, before anything changed.
  if (r.status === 'refused' && r.reason === 'changed') return { status: 'pulled', touched: 'no' }
  if (r.status === 'refused') return { status: 'failed', reason: 'other', touched: 'no' }
  // The helper's own account of the card: a FlashOutcome with cardTouched. Anything else is "can't tell".
  const flash = r.outcome as { reason?: unknown; cardTouched?: unknown } | undefined
  const touched = touchedFromHelper(typeof flash?.cardTouched === 'boolean' ? flash.cardTouched : null)
  if (flash?.reason === 'not-permitted') return { status: 'failed', reason: 'not-permitted', touched: 'no' }
  if (flash?.reason === 'card-removed') return { status: 'pulled', touched }
  if (flash?.reason === 'cancelled') return { status: 'stopped', touched }
  if (flash?.reason === 'did-not-match') return { status: 'failed', reason: 'check-mismatch', touched }
  return { status: 'failed', reason: 'write-error', touched }
}

