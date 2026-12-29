/**
 * "Set up my new cards": main-process side. Holds the state (in the app's own data folder, never sent to the
 * window), checks each card when it is used, takes the one busy slot and the write gate, and runs the writes
 * through the engines. The window sends only a card id (one the app listed) and a choice; it never sends or gets a path.
 *
 * The pure steps are in src/core/new-cards.ts. The writes are behind NewCardsWork, so the flow can be tested with fakes.
 */
import { ipcMain } from 'electron'
import { mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import type { Drive, Partition } from '../core/types'
import {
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
}

export function printOf(drive: Drive): CardPrint {
  return { id: drive.id, size: drive.size ?? 0, partitions: drive.partitions }
}

/** True when the card is the one printed: same size and the same partitions (labels, file systems, sizes). Ids are not compared. */
export function sameCard(print: CardPrint, drive: { size: number | null; partitions: Partition[] }): boolean {
  return drive.size === print.size && partitionsMatch(print.partitions, drive.partitions)
}

export type WorkOutcome =
  | { status: 'done'; checked: boolean; head: string | null; file?: string; remountFailed?: string[] }
  | { status: 'stopped'; remountFailed?: string[] }
  | { status: 'pulled'; remountFailed?: string[] }
  | { status: 'declined' }
  | { status: 'no-room'; needed: number; free: number; remountFailed?: string[] }
  | { status: 'failed'; reason: 'read-error' | 'write-error' | 'check-mismatch' | 'source-card' | 'other'; remountFailed?: string[] }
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
export interface NewCardsWork {
  /** The card's layout from the app's own scan (layoutFromScan). Reads only what the OS mounts, never the raw card. */
  layoutOf(drive: Drive): Promise<CardSeen['layout']>
  /** True when the saved copy is still there, has the card's size, and starts with the same MB. */
  copyIsGood(copy: CopyRef): Promise<boolean>
  copyOld(drive: Drive, folder: string, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  writeSystem(drive: Drive, copy: CopyRef, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  writeGames(drive: Drive, copy: CopyRef, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  /**
   * Copies the look of the menu (tools, BIOS, themes, the studio) from the old card's copy onto the new system card.
   * 'missing-themes' when the old card had themes and the new one doesn't: the card is not called ready then.
   */
  copyLook(drive: Drive, copy: CopyRef, progress: WorkProgress, signal: AbortSignal): Promise<LookOutcome>
  eject(drive: Drive): Promise<boolean>
}

export interface NewCardsHost {
  /** True for the practice cards (files in the app's temporary folder). Real cards: false. */
  practice?: boolean
  /** Practice only: a card taken out of or put back into the pretend reader. */
  togglePulled?: (driveId: string) => void
  /** A card by its id, looked up now. Null when it is no longer in the reader. */
  findCard(id: string): Promise<Drive | null>
  /** True when the card's file-list check says don't write. */
  writeBlocked(drive: Drive): Promise<boolean>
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
}

export type WindowEvent =
  | { type: 'check-card'; driveId: string }
  | { type: 'use-copy' }
  | { type: 'type-erase'; text: string }
  | { type: 'start' }
  | { type: 'stop' }
  | { type: 'skip' }
  | { type: 'next' }
  | { type: 'eject-again' }
  | { type: 'practice-pull'; driveId: string }

const SAVED_FILE = 'new-cards.json'

const emptySaved = (): SavedNewCards => ({ state: initialState(), copy: null, systemPrint: null, lookPending: false })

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
    return { saved: { state, copy, systemPrint, lookPending: raw.lookPending === true && systemPrint !== null }, damaged: false }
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
  ctx: { work: NewCardsWork; savedCopy: CopyRef | null; systemPrint: CardPrint | null; acceptedId: string | null; acceptedSize: number | null }
): Promise<CardSeen> {
  // Recognised by the OS's view (size, partitions), never by reading the raw card: that needs permission the app does not have.
  const layout: CardSeen['layout'] = drive.size && drive.size > 0 ? await ctx.work.layoutOf(drive) : 'unknown'
  const readable = layout !== 'unknown'
  const isOldCard: CardSeen['isOldCard'] = ctx.savedCopy === null ? false : !readable ? 'unknown' : sameCard(ctx.savedCopy.source, drive)
  const isSystemCardOfThisRun: CardSeen['isSystemCardOfThisRun'] = ctx.systemPrint === null ? false : !readable ? 'unknown' : sameCard(ctx.systemPrint, drive)
  const isAcceptedCard = ctx.acceptedId === drive.id && ctx.acceptedSize === drive.size
  return {
    sizeBytes: drive.size ?? 0,
    layout,
    isOldCard,
    isSystemCardOfThisRun,
    readable,
    isAcceptedCard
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
  let acceptedDrive: { id: string; size: number } | null = null
  let runningAbort: AbortController | null = null
  let notice: string | null = null
  const file = (): string => join(host.dataFolder(), SAVED_FILE)

  const setState = async (next: NewCardsState): Promise<void> => {
    saved_ = { ...saved_, state: next }
    if (next.phase !== 'working') await writeSaved(file(), saved_)
  }

  // Applies one event to the state. Pure step, then save.
  const apply = async (event: NewCardsEvent): Promise<void> => {
    await setState(nextState(saved_.state, event, { ...host.context(), lookPending: saved_.lookPending }))
  }

  // Restarted app: a step that was running is stopped, and its card and consent are forgotten.
  let queue: Promise<unknown> = apply({ type: 'app-restarted' })

  const view = (): NewCardsView => ({
    page: pageFor(saved_.state),
    progress: saved_.state.phase === 'working' ? saved_.state.progress : null,
    // The speed results are not measured from this flow yet (see the work log): null until they are.
    compare: null,
    damaged,
    notice,
    busy: runningAbort !== null
  })

  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job)
    queue = next.catch(() => undefined)
    return next
  }

  const seen = async (drive: Drive): Promise<CardSeen> =>
    seenFor(drive, { work: host.work, savedCopy: saved_.copy, systemPrint: saved_.systemPrint, acceptedId: acceptedDrive?.id ?? null, acceptedSize: acceptedDrive?.size ?? null })

  const claimed = async <T>(job: () => Promise<T>): Promise<T | 'busy'> => {
    if (!host.claimBusy()) return 'busy'
    try {
      return await job()
    } finally {
      runningAbort = null
      host.releaseBusy()
    }
  }

  // Looks at the card the window named and sets its state. The id is used for this call only.
  const checkCard = async (driveId: string): Promise<void> => {
    const drive = await host.findCard(driveId)
    if (!drive) {
      await apply({ type: 'card-seen', card: { sizeBytes: 0, layout: 'unknown', isOldCard: false, isSystemCardOfThisRun: false, readable: false } })
      return
    }
    const card = await seen(drive)
    acceptedDrive = card.readable ? { id: drive.id, size: drive.size ?? 0 } : null
    await apply({ type: 'card-seen', card })
  }

  // The accepted card, found again without judging it: same id and size, or it is taken as removed.
  const findAccepted = async (): Promise<Drive | null> => {
    if (!acceptedDrive) return null
    const drive = await host.findCard(acceptedDrive.id)
    if (!drive || drive.size !== acceptedDrive.size) {
      await apply({ type: 'card-removed' })
      return null
    }
    return drive
  }

  // Re-finds the accepted card before any write: size and head must still match what was accepted.
  const resolveAccepted = async (): Promise<Drive | null> => {
    if (!acceptedDrive) return null
    const drive = await host.findCard(acceptedDrive.id)
    if (!drive || drive.size !== acceptedDrive.size) {
      await apply({ type: 'card-removed' })
      return null
    }
    await apply({ type: 'card-seen', card: await seen(drive) })
    return saved_.state.card === null ? null : drive
  }

  const runWork = async (drive: Drive, kind: 'old' | 'system' | 'games'): Promise<void> => {
    const controller = new AbortController()
    runningAbort = controller
    const progress: WorkProgress = (p) => {
      // In memory only: progress is not saved, so a restart shows the step as stopped instead.
      saved_ = { ...saved_, state: { ...saved_.state, progress: p } }
    }
    let outcome: WorkOutcome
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
      else outcome = await host.work.writeGames(drive, saved_.copy, progress, controller.signal)
    }
    await finish(drive, kind, outcome)
  }

  const finish = async (drive: Drive, kind: 'old' | 'system' | 'games', outcome: WorkOutcome): Promise<void> => {
    // A partition the copy could not mount again is named, whatever the outcome.
    const remountFailed = 'remountFailed' in outcome ? outcome.remountFailed : undefined
    if (remountFailed?.length) notice = `The card could not be mounted again: ${remountFailed.join(', ')}. Take it out and put it in again.`
    if (outcome.status === 'done') {
      if (kind === 'old') {
        if (outcome.file && outcome.head) saved_ = { ...saved_, copy: { file: outcome.file, cardBytes: drive.size ?? 0, head: outcome.head, source: printOf(drive) } }
        await apply({ type: 'finished', checked: outcome.checked })
        return
      }
      if (kind === 'system' && outcome.checked) {
        // The written card, as the OS now lists it (mounted again): the games step refuses it by this print, and
        // the look is copied onto it before it is called ready. The look is the last part of the system step.
        const fresh = await host.findCard(drive.id)
        if (!fresh) {
          notice = 'The new card was taken out before its look was copied. Put it in again and press Go on.'
          return apply({ type: 'failed', reason: 'other' })
        }
        saved_ = { ...saved_, systemPrint: printOf(fresh), lookPending: true }
        return runLook(fresh)
      }
      await apply({ type: 'finished', checked: outcome.checked })
      // Ejected after the write. Only the eject result moves the step on.
      await runEject(drive)
      return
    }
    if (outcome.status === 'stopped') return apply({ type: 'stop' })
    if (outcome.status === 'pulled') return apply({ type: 'card-removed' })
    if (outcome.status === 'declined') return apply({ type: 'password-declined' })
    if (outcome.status === 'no-room') return apply({ type: 'failed', reason: 'no-room' })
    if (outcome.status === 'not-available') return apply({ type: 'failed', reason: 'not-available' })
    return apply({ type: 'failed', reason: outcome.reason })
  }

  /** The look of the menu, copied onto the system card. Ends the step only when it is done; otherwise the look stays pending. */
  const runLook = async (drive: Drive): Promise<void> => {
    const controller = new AbortController()
    runningAbort = controller
    const progress: WorkProgress = (p) => {
      saved_ = { ...saved_, state: { ...saved_.state, progress: p } }
    }
    const look: LookOutcome = saved_.copy ? await host.work.copyLook(drive, saved_.copy, progress, controller.signal) : { status: 'not-available' }
    if (look.status === 'done') {
      saved_ = { ...saved_, lookPending: false }
      notice = look.notCopied.length > 0 ? `Not copied from the old card: ${look.notCopied.join('; ')}.` : null
      await apply({ type: 'finished', checked: true })
      // Ejected after the look. Only the eject result moves the step on.
      return runEject(drive)
    }
    // The look stays pending: going on later copies the look only, and the system card is not written again.
    if (look.status === 'stopped') return apply({ type: 'stop' })
    if (look.status === 'missing-themes') {
      await host.work.eject(drive).catch(() => false)
      return apply({ type: 'failed', reason: 'look-missing' })
    }
    notice = look.status === 'failed' ? look.reason : null
    await host.work.eject(drive).catch(() => false)
    return apply({ type: 'failed', reason: look.status === 'not-available' ? 'not-available' : 'other' })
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
        if (!good) notice = "The copy of the old card is missing or changed, so it can't be used. Copy the old card again."
        return apply({ type: 'use-copy', recordOk: good })
      }
      case 'type-erase':
        return apply({ type: 'type-erase', text: event.text })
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
        if (!NEW_CARDS_WRITES_ENABLED && !host.practice) {
          notice = 'The guided set-up is not switched on in this version. Try it with practice cards.'
          return
        }
        const step = saved_.state.step
        if (step === 'old-card') {
          const folder = host.copiesFolder()
          if (!folder) {
            notice = 'Choose a backup folder first (Settings, Backup). The copy of the old card goes there.'
            return
          }
          const drive = await resolveAccepted()
          if (!drive) return
          // Room in the copies folder, checked before the copy starts.
          const needed = (drive.size ?? 0) + ROOM_MARGIN_BYTES
          const free = await host.freeBytes(folder)
          if (free < needed) return apply({ type: 'room', ok: false, needed, free })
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
      const drive = await host.findCard(acceptedDrive.id)
      return drive && drive.size === acceptedDrive.size ? drive : null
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
        runningAbort?.abort()
        return apply({ type: 'stop' }).then(() => view())
      }
      return serial(async () => {
        notice = null
        await handle(event)
        return view()
      })
    },
    /** Waits for the event queue to empty, and returns the view. Used by tests. */
    idle: () => queue.then(() => view())
  }
}

export type NewCardsController = ReturnType<typeof createNewCards>

const WINDOW_TYPES = new Set(['check-card', 'use-copy', 'type-erase', 'start', 'stop', 'skip', 'next', 'eject-again', 'practice-pull'])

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
  ipcMain.handle('newcards:event', async (_e, raw: unknown): Promise<NewCardsView> => {
    const host = hostFor(raw)
    if (host.practice) await ensurePracticeCards(host.dataFolder())
    const event = parseWindowEvent(raw)
    const controller = await startNewCards(host)
    if (!event) return { ...controller.view(), notice: 'That choice is not known. Nothing was changed.' }
    // The write gate, before anything is dispatched: a card the file-list check blocks is never written.
    if (event.type === 'start') {
      const target = await controller.writeTarget()
      if (target && (await host.writeBlocked(target))) return controller.refuse(BLOCK_SENTENCE)
    }
    return controller.event(event)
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
   * The write switch. Left out by the app (so NEW_CARDS_WRITES_ENABLED, false, decides). Tests pass true to reach the
   * real work with a fake helper; nothing in the app passes it.
   */
  writesEnabled?: boolean
}

/** The copy helper's result, as its job writes it (src/core/flash/copy-helper.ts). */
type CopyHelperResult =
  | { status: 'done'; path: string; remountFailed: Array<{ mountPath: string; reason: string }> }
  | { status: 'refused' | 'incomplete'; reason: string; position?: number | null; remountFailed: Array<{ mountPath: string; reason: string }> }

/**
 * Whether the old card's print refuses the write to `drive`, using the flash rules (is-source-card, changed, too-small).
 * Same ids are not compared: with one reader every card has the same id. Checked before any helper is started.
 */
/** The old card's own refusal: the card in the reader is the old card (same layout), or cannot be told apart from it. */
export function isOldCardRefused(source: CardPrint, drive: Drive): boolean {
  return sameCard(source, drive) || !isDifferentCard(source, drive)
}

export function systemWriteRefusal(drive: Drive, copy: { file: string; cardBytes: number; source: CardPrint }, platform: NodeJS.Platform, minCardBytes: number): FlashRefusal | null {
  if (isOldCardRefused(copy.source, drive)) return 'is-source-card'
  const target = { id: drive.id, name: drive.name, size: drive.size ?? 0, partitions: drive.partitions }
  const verdict = checkFlash(target, [drive], { ok: true, path: copy.file, size: copy.cardBytes, sha256: '', sha1: '', partitions: [] }, copy.source, { platform, minCardBytes })
  return verdict.ok ? null : verdict.reason
}

/**
 * The real work. Nothing here reads the raw card: the copy and the system write go through the privileged helper
 * (the copy job and the composed job), and the app only reads the copy file and the OS's listing of the card.
 * The games card needs the format and fill engines, which are not wired to this page yet: 'not-available'.
 */
export function makeRealWork(deps: RealDeps): NewCardsWork {
  // Off while NEW_CARDS_WRITES_ENABLED is false: nothing is copied from or written to a card.
  const enabled = (deps.writesEnabled ?? NEW_CARDS_WRITES_ENABLED) && (deps.flashingEnabled ?? FLASHING_ENABLED)
  return {
    async layoutOf(drive) {
      const report = await scanCard(drive, false, { quick: true }).catch(() => null)
      if (!report) return 'unknown'
      return layoutFromScan({ layout: report.layout, empty: report.empty, family: report.system.family })
    },
    async copyIsGood(copy) {
      try {
        const info = await stat(copy.file)
        if (!info.isFile() || info.size !== copy.cardBytes) return false
      } catch {
        return false
      }
      const head = await headHash(() => open(copy.file, 'r'))
      return head === copy.head
    },
    async copyOld(drive, folder, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      const free = await freeBytesOf(folder)
      const needed = (drive.size ?? 0) + ROOM_MARGIN_BYTES
      if (free < needed) return { status: 'no-room', needed, free }
      const baseName = `old-card-${dateStamp(new Date())}`
      const token = randomBytes(32).toString('hex')
      const outcome = await runHelperJob({
        deps: deps.helper,
        token,
        writeJob: (job) =>
          writeCopyJob(job, { targetId: drive.id, targetName: drive.name, expectedSize: drive.size ?? 0, partitions: drive.partitions, destFolder: folder, baseName, gapsAllowed: false, token }, deps.platform),
        onProgress: (p) => progress({ stage: p.stage === 'checking' ? 'checking' : 'reading', done: p.done, total: p.total }),
        signal
      })
      if (outcome.kind === 'declined') return { status: 'declined' }
      if (outcome.kind === 'cancelled') return { status: 'stopped' }
      if (outcome.kind !== 'result') return { status: 'failed', reason: 'other' }
      const r = outcome.result as unknown as CopyHelperResult
      const remountFailed = r.remountFailed.map((f) => f.mountPath)
      if (r.status === 'done') {
        const head = await headHash(() => open(r.path, 'r'))
        if (!head) return { status: 'failed', reason: 'other', remountFailed }
        return { status: 'done', checked: true, head, file: r.path, remountFailed }
      }
      if (r.status === 'refused') {
        if (r.reason === 'changed') return { status: 'pulled', remountFailed }
        if (r.reason === 'too-little-room') return { status: 'no-room', needed, free, remountFailed }
        if (r.reason === 'not-allowed') return { status: 'not-available', remountFailed }
        return { status: 'failed', reason: 'other', remountFailed }
      }
      if (r.reason === 'cancelled') return { status: 'stopped', remountFailed }
      if (r.reason === 'read-error') return { status: 'failed', reason: 'read-error', remountFailed }
      if (r.reason === 'check-mismatch') return { status: 'failed', reason: 'check-mismatch', remountFailed }
      return { status: 'failed', reason: 'other', remountFailed }
    },
    async writeSystem(drive, copy, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      // The old card, as it was seen when copied, must never be written over: refused here, before anything starts.
      const refusal = systemWriteRefusal(drive, copy, deps.platform, deps.minCardBytes)
      if (refusal === 'is-source-card') return { status: 'failed', reason: 'source-card' }
      if (refusal === 'changed') return { status: 'pulled' }
      if (refusal) return { status: 'failed', reason: 'other' }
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
        token,
        onProgress: (done, total) => progress({ stage: 'writing', done, total })
      })
      const outcome = await runHelperJob({
        deps: deps.helper,
        token,
        writeJob: (folder) => writeComposedJob(folder, fields, deps.platform),
        onProgress: (p) => progress({ stage: stageOf(p.stage), done: p.done, total: p.total }),
        signal
      })
      return mapJob(outcome)
    },
    async writeGames() {
      return { status: 'not-available' }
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
      const r = await ejectDrive(drive, deps.platform)
      return r.status === 'done'
    }
  }
}

const STAGES: ReadonlyArray<CopyProgress['stage']> = ['reading', 'checking', 'writing', 'erasing', 'reading-back', 'ejecting']
/** A stage the helper reports that this page doesn't name is shown as writing, never as a blank line. */
function stageOf(stage: string): CopyProgress['stage'] {
  if (stage === 'waiting-for-permission') return 'writing'
  return (STAGES as readonly string[]).includes(stage) ? (stage as CopyProgress['stage']) : 'writing'
}

function mapJob(outcome: Awaited<ReturnType<typeof runHelperJob>>): WorkOutcome {
  if (outcome.kind === 'declined') return { status: 'declined' }
  if (outcome.kind === 'cancelled') return { status: 'stopped' }
  if (outcome.kind === 'busy') return { status: 'failed', reason: 'other' }
  if (outcome.kind === 'no-result') return { status: 'failed', reason: 'other' }
  const r: HelperJobResult = outcome.result
  if (r.status === 'done') return { status: 'done', checked: r.checked === true, head: null }
  if (r.status === 'refused' && r.reason === 'not-allowed') return { status: 'not-available' }
  if (r.status === 'refused') return { status: 'failed', reason: 'other' }
  return { status: 'failed', reason: 'write-error' }
}

