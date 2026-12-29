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
import type { Drive } from '../core/types'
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
import { copyCard, dateStamp, freeBytesOf, ROOM_MARGIN_BYTES, type CopyOutcome } from '../core/flash/copy-card'
import { openCard } from '../core/flash/platform'
import { prepareComposedFields, writeComposedJob } from '../core/flash/compose'
import { FLASHING_ENABLED } from '../core/flash/switch'
import { ejectDrive } from '../core/eject'
import { scanCard } from '../core/scan'
import { BLOCK_SENTENCE } from '../core/write-gate'
import type { CompareView } from '../core/new-cards-compare'
import { runHelperJob, type HelperJobDeps, type HelperJobResult } from './helper-job'
import { ensurePracticeCards } from './new-cards-practice'

/** The first MB of a card or a copy: the same bytes for the same card, used to tell cards apart. */
export const HEAD_BYTES = 1024 * 1024

export type WorkOutcome =
  | { status: 'done'; checked: boolean; head: string | null; file?: string }
  | { status: 'stopped' }
  | { status: 'pulled' }
  | { status: 'declined' }
  | { status: 'no-room'; needed: number; free: number }
  | { status: 'failed'; reason: 'read-error' | 'write-error' | 'check-mismatch' | 'other' }
  | { status: 'not-available' }

export type LookOutcome = { status: 'done' } | { status: 'missing-themes' } | { status: 'stopped' } | { status: 'not-available' }

export interface WorkProgress {
  (p: CopyProgress): void
}

/** The engines, behind an interface. The real one is made by makeRealWork below. */
export interface NewCardsWork {
  /** SHA-256 of the first MB of the card, or null when it can't be read. */
  headOf(drive: Drive): Promise<string | null>
  /** The card's layout from the app's own scan (layoutFromScan). */
  layoutOf(drive: Drive): Promise<CardSeen['layout']>
  /** True when the saved copy is still there, has the card's size, and starts with the same MB. */
  copyIsGood(copy: { file: string; cardBytes: number; head: string }): Promise<boolean>
  copyOld(drive: Drive, folder: string, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  writeSystem(drive: Drive, copyFile: string, copySize: number, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  writeGames(drive: Drive, copyFile: string, progress: WorkProgress, signal: AbortSignal): Promise<WorkOutcome>
  /**
   * Copies the look of the menu (tools, BIOS, themes, the studio) from the old card's copy onto the new system card.
   * 'missing-themes' when the old card had themes and the new one doesn't: the card is not called ready then.
   */
  copyLook(drive: Drive, copyFile: string, progress: WorkProgress, signal: AbortSignal): Promise<LookOutcome>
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
  /** The copy of the old card and its first MB, once it is made and checked. */
  copy: { file: string; cardBytes: number; head: string } | null
  /** The first MB of the system card, once it is written. Used to recognise it for the games card. */
  systemHead: string | null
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

const emptySaved = (): SavedNewCards => ({ state: initialState(), copy: null, systemHead: null })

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
    const copy = raw.copy && typeof raw.copy.file === 'string' && typeof raw.copy.head === 'string' && typeof raw.copy.cardBytes === 'number' ? raw.copy : null
    const systemHead = typeof raw.systemHead === 'string' ? raw.systemHead : null
    return { saved: { state, copy, systemHead }, damaged: false }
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
  ctx: { work: NewCardsWork; savedCopy: SavedNewCards['copy']; systemHead: string | null; acceptedId: string | null; acceptedSize: number | null }
): Promise<CardSeen> {
  const head = await ctx.work.headOf(drive)
  const readable = head !== null && drive.size !== null && drive.size > 0
  const layout: CardSeen['layout'] = readable ? await ctx.work.layoutOf(drive) : 'unknown'
  const isOldCard: CardSeen['isOldCard'] = ctx.savedCopy === null ? false : head === null ? 'unknown' : head === ctx.savedCopy.head
  const isSystemCardOfThisRun: CardSeen['isSystemCardOfThisRun'] = ctx.systemHead === null ? false : head === null ? 'unknown' : head === ctx.systemHead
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
    await setState(nextState(saved_.state, event, host.context()))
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
    seenFor(drive, { work: host.work, savedCopy: saved_.copy, systemHead: saved_.systemHead, acceptedId: acceptedDrive?.id ?? null, acceptedSize: acceptedDrive?.size ?? null })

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
        outcome = await host.work.writeSystem(drive, saved_.copy.file, saved_.copy.cardBytes, progress, controller.signal)
      }
    } else {
      if (!saved_.copy) outcome = { status: 'not-available' }
      else outcome = await host.work.writeGames(drive, saved_.copy.file, progress, controller.signal)
    }
    await finish(drive, kind, outcome)
  }

  const finish = async (drive: Drive, kind: 'old' | 'system' | 'games', outcome: WorkOutcome): Promise<void> => {
    if (outcome.status === 'done') {
      if (kind === 'old') {
        if (outcome.file && outcome.head) saved_ = { ...saved_, copy: { file: outcome.file, cardBytes: drive.size ?? 0, head: outcome.head } }
        await apply({ type: 'finished', checked: outcome.checked })
        return
      }
      if (kind === 'system') {
        // The look of the menu is copied before the card is called ready.
        const look = outcome.checked && saved_.copy ? await host.work.copyLook(drive, saved_.copy.file, progress => { saved_ = { ...saved_, state: { ...saved_.state, progress } } }, new AbortController().signal) : { status: 'not-available' as const }
        if (look.status !== 'done') {
          await host.work.eject(drive).catch(() => false)
          return apply({ type: 'failed', reason: look.status === 'missing-themes' ? 'look-missing' : 'not-available' })
        }
      }
      await apply({ type: 'finished', checked: outcome.checked })
      if (outcome.checked && kind === 'system' && outcome.head) saved_ = { ...saved_, systemHead: outcome.head }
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
        const drive = await resolveAccepted()
        if (!drive) return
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
}

/**
 * The real work. Copy is done here in the app: read-only on the card. The system card is written by the helper,
 * through the composed job (one password window). The games card needs the format and fill engines, which are not
 * wired to this page yet: it reports 'not-available' so nothing is claimed.
 */
export function makeRealWork(deps: RealDeps): NewCardsWork {
  // Off while NEW_CARDS_WRITES_ENABLED is false: nothing is copied from or written to a card.
  const enabled = NEW_CARDS_WRITES_ENABLED && (deps.flashingEnabled ?? FLASHING_ENABLED)
  const readerOf = (drive: Drive) => () => openCard(deps.platform, drive.id, 'read')
  return {
    async headOf(drive) {
      return headHash(readerOf(drive))
    },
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
      const outcome: CopyOutcome = await copyCard({
        openCard: readerOf(drive),
        cardBytes: drive.size ?? 0,
        partitions: drive.partitions,
        destFolder: folder,
        baseName,
        signal,
        onProgress: (done, total, stage) => progress({ stage: stage === 'checking' ? 'checking' : 'reading', done, total })
      })
      if (outcome.status === 'done') {
        const head = await headHash(() => open(outcome.path, 'r'))
        return { status: 'done', checked: true, head, file: outcome.path }
      }
      if (outcome.reason === 'too-little-room') return { status: 'no-room', needed: outcome.needed ?? needed, free: outcome.free ?? free }
      if (outcome.reason === 'cancelled') return { status: 'stopped' }
      if (outcome.reason === 'read-error') return { status: 'failed', reason: 'read-error' }
      if (outcome.reason === 'check-mismatch') return { status: 'failed', reason: 'check-mismatch' }
      return { status: 'failed', reason: 'other' }
    },
    async writeSystem(drive, copyFile, copySize, progress, signal) {
      if (!enabled) return { status: 'not-available' }
      const token = randomBytes(12).toString('hex')
      const fields = await prepareComposedFields({
        copyPath: copyFile,
        copySize,
        targetId: drive.id,
        targetName: drive.name,
        expectedSize: drive.size ?? 0,
        partitions: drive.partitions,
        sourceCard: { id: drive.id, size: drive.size ?? 0, partitions: drive.partitions },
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
      const mapped = mapJob(outcome)
      if (mapped.status === 'done') return { ...mapped, head: await headHash(readerOf(drive)) }
      return mapped
    },
    async writeGames() {
      return { status: 'not-available' }
    },
    async copyLook() {
      // Not wired to the real card yet: the tools, BIOS, themes and studio are not copied here.
      return { status: 'not-available' }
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

