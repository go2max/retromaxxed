import { contextBridge, ipcRenderer, webFrame, webUtils, type IpcRendererEvent } from 'electron'
import type { DroppedFile } from '../core/picture-drop'
import type { DownloadEvent } from '../main/download-ipc'
import type { KeptReport } from '../core/kept-backups'

/** Must match DOWNLOAD_EVENT in src/main/download-ipc.ts. */
const DOWNLOAD_EVENT = 'download:event'
import type { CleanChoice } from '../core/card-sweep'
import type { ToolResult } from '../core/tool-types'
import type { CodeCheck } from '../core/cheats'
import type { HashOutcome } from '../core/os-image'
import type { SameContentResult } from '../core/duplicate-content'
import type { ReadyState } from '../core/bring-over'
import type { PickedPicture, PictureChangePreview, ArtPictureOutcome } from '../core/picture-change'
import type { FlashPlan } from '../core/flash'
import type { FlashOutcome } from '../core/move-types'
import type { EjectOutcome as MoveEjectOutcome } from '../core/types'
import type { MoveView } from '../main/move-state'
import type { ThemeChoice } from '../core/theme'
import type { LanguageId } from '../core/i18n'
import type { LanguageInitial } from '../main/language'
import { findLook, lookProperties } from '../core/looks'
import type { HelpLevel } from '../core/help-level'
import type { SafeFilesStatus } from '../main/safe-files-ipc'
import type { UpdateView } from '../main/app-update'
import { handheldApi } from './handheld-api'
import { savesApi } from './saves-api'
import { indieApi, libraryApi } from './library-api'
import type { NewCardsView, PairCardInfo, PairReply, PairViews } from '../main/new-cards'

/** What each card is doing (see tools.ts jobStatus). */
export interface JobStatusView {
  running: Array<{ driveId: string; toolId: string; done: number; total: number; startedAt: number; changed: boolean }>
  outcomes: Array<{ driveId: string; outcome: 'done' | 'needs-look' }>
}
import type {
  ApplyOutcome,
  ArtImage,
  CheatCode,
  CheatSaveOutcome,
  GameCheats,
  ArtReport,
  BackupCheck,
  BackupCheckRecord,
  PlaceChoice,
  PlaceMove,
  PlaceRemoval,
  PlaceStatus,
  BackupOutcome,
  BackupPlan,
  BackupProgress,
  BackupSummary,
  CardLayout,
  CardReport,
  ChangePlan,
  AfterEject,
  ChangeCheck,
  ChangeRecord,
  Drive,
  EjectOutcome,
  Library,
  LogFile,
  LogReport,
  UndoOutcome,
  FreeOutcome,
  FreePreviewOutcome
} from '../core/types'

/** One public cheat list as read: its codes, and how many codes use a type this app can't add. */
export interface CheatListResult {
  codes: CheatCode[]
  unsupported: number
}

/** What "Open a log file" gives back: the log, null when cancelled, or a problem when the file can't be read as text. */
export type OpenLogResult = LogFile | { problem: 'unreadable' } | null

/** Progress for the move flow: a copy, a backup, an image check, a write or a bring-over. */
export type MoveProgressEvent =
  | { kind: 'copy' | 'bring' | 'backup' | 'image' | 'write'; stage?: string; done: number; total: number }

// The saved look is put on the page before anything is drawn (#371). The page's own colours are set by a style rule
// that is removed once the page has taken the same colours inline (settleFirstPaint), so a later change of look is not
// held back by it.
const initialTheme = ipcRenderer.sendSync('theme:initial') as ThemeChoice
// The chosen language and every language's words, read before the page is drawn (#86).
const initialLanguage = ipcRenderer.sendSync('language:initial') as LanguageInitial
const firstPaintLook = findLook(initialTheme)
const firstPaintKey: string | null = firstPaintLook
  ? webFrame.insertCSS(`:root{${lookProperties(firstPaintLook).map(([name, value]) => `${name}:${value};`).join('')}color-scheme:${firstPaintLook.base};}`)
  : null

const moveApi = {
  view: (driveId: string): Promise<MoveView | null> => ipcRenderer.invoke('move:view', driveId),
  begin: (driveId: string): Promise<{ status: 'ok'; view: MoveView } | { status: 'not-arkos' } | { status: 'gone' }> =>
    ipcRenderer.invoke('move:begin', driveId),
  startOver: (driveId: string): Promise<boolean> => ipcRenderer.invoke('move:start-over', driveId),
  go: (driveId: string, step: number): Promise<MoveView | null> => ipcRenderer.invoke('move:go', driveId, step),
  copyChoose: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:copy-choose', driveId),
  copyPlan: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:copy-plan', driveId),
  copyStart: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:copy-start', driveId),
  copySkip: (driveId: string): Promise<MoveView | null> => ipcRenderer.invoke('move:copy-skip', driveId),
  backup: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:backup', driveId),
  pause: (): Promise<boolean> => ipcRenderer.invoke('move:job-pause'),
  systems: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:systems', driveId),
  chooseSystem: (driveId: string, systemId: string): Promise<MoveView | null> => ipcRenderer.invoke('move:choose-system', driveId, systemId),
  fillSystem: (driveId: string): Promise<MoveView | null> => ipcRenderer.invoke('move:fill-system', driveId),
  openLink: (systemId: string, which: 'releases' | 'guide'): Promise<boolean> => ipcRenderer.invoke('move:open-link', systemId, which),
  openRufus: (): Promise<void> => ipcRenderer.invoke('move:open-rufus'),
  pickImage: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:pick-image', driveId),
  practiceImage: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:practice-image', driveId),
  cancelCheck: (): Promise<boolean> => ipcRenderer.invoke('move:cancel-job'),
  hashCheck: (driveId: string, typed: string): Promise<HashOutcome | null> => ipcRenderer.invoke('move:hash-check', driveId, typed),
  acknowledgeUnchecked: (driveId: string, on: boolean): Promise<MoveView | null> => ipcRenderer.invoke('move:acknowledge-unchecked', driveId, on),
  allowWriting: (on: boolean): Promise<boolean> => ipcRenderer.invoke('move:allow-writing', on),
  cards: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:cards', driveId),
  practiceRun: (driveId: string, cardId: string): Promise<FlashPlan | { status: 'failed'; why: string } | null> =>
    ipcRenderer.invoke('move:practice-run', driveId, cardId),
  write: (
    driveId: string,
    cardId: string,
    typed: string,
    anyway = false,
    acceptUnknown = false,
    skipCheck = false
  ): Promise<{ status: 'blocked'; why: string; found?: string | null } | { status: 'outcome'; outcome: FlashOutcome }> =>
    ipcRenderer.invoke('move:write', driveId, cardId, typed, anyway === true, acceptUnknown === true, skipCheck === true),
  computerCheck: (driveId: string, fresh = false): Promise<unknown> => ipcRenderer.invoke('move:computer-check', driveId, fresh),
  copyConsoles: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:copy-consoles', driveId),
  copyChoice: (driveId: string, choice: unknown): Promise<unknown> => ipcRenderer.invoke('move:copy-choice', driveId, choice),
  cancelWrite: (): Promise<boolean> => ipcRenderer.invoke('move:write-cancel'),
  rufusCard: (driveId: string, cardId: string): Promise<unknown> => ipcRenderer.invoke('move:rufus-card', driveId, cardId),
  models: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:models', driveId),
  modelPlan: (driveId: string, folder: string): Promise<unknown> => ipcRenderer.invoke('move:model-plan', driveId, folder),
  modelApply: (driveId: string, folder: string): Promise<unknown> => ipcRenderer.invoke('move:model-apply', driveId, folder),
  backups: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:backups', driveId),
  backupPlan: (driveId: string, name: string): Promise<unknown> => ipcRenderer.invoke('move:backup-plan', driveId, name),
  backupApply: (driveId: string, planId: string, secondConfirm: boolean): Promise<unknown> =>
    ipcRenderer.invoke('move:backup-apply', driveId, planId, secondConfirm),
  started: (driveId: string, value: boolean): Promise<MoveView | null> => ipcRenderer.invoke('move:started', driveId, value),
  ejectNew: (driveId: string): Promise<MoveEjectOutcome> => ipcRenderer.invoke('move:eject-new', driveId),
  ready: (driveId: string): Promise<ReadyState | null> => ipcRenderer.invoke('move:ready', driveId),
  bringPlan: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:bring-plan', driveId),
  bringStart: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:bring-start', driveId),
  gamesCards: (driveId: string): Promise<unknown> => ipcRenderer.invoke('move:games-cards', driveId),
  gamesChoice: (driveId: string, choice: string, cardId?: string): Promise<unknown> => ipcRenderer.invoke('move:games-choice', driveId, choice, cardId),
  /** Progress for every move job. Returns a function that stops listening. */
  onProgress: (callback: (progress: MoveProgressEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: MoveProgressEvent) => callback(progress)
    ipcRenderer.on('move:progress', listener)
    return () => {
      ipcRenderer.removeListener('move:progress', listener)
    }
  }
}

/** The games-card formatter. Ids and the typed name only. */
const downloadApi = {
  look: (systemId: string): Promise<unknown> => ipcRenderer.invoke('download:look', systemId),
  status: (systemId: string): Promise<unknown> => ipcRenderer.invoke('download:status', systemId),
  newer: (systemId: string): Promise<string | null> => ipcRenderer.invoke('download:newer', systemId),
  plan: (driveId: string, systemId: string, itemId: string): Promise<unknown> => ipcRenderer.invoke('download:plan', driveId, systemId, itemId),
  start: (driveId: string, systemId: string, press: { totalBytes: number; folderName: string }): Promise<unknown> =>
    ipcRenderer.invoke('download:start', driveId, systemId, press),
  pause: (systemId: string): Promise<boolean> => ipcRenderer.invoke('download:pause', systemId),
  stop: (systemId: string): Promise<boolean> => ipcRenderer.invoke('download:stop', systemId),
  removeKept: (systemId: string): Promise<{ ok: boolean; removed: number }> => ipcRenderer.invoke('download:remove-kept', systemId),
  onEvent: (callback: (event: DownloadEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: DownloadEvent): void => callback(payload)
    ipcRenderer.on(DOWNLOAD_EVENT, listener)
    return () => {
      ipcRenderer.removeListener(DOWNLOAD_EVENT, listener)
    }
  }
}

const formatApi = {
  view: (systemDriveId: string): Promise<unknown> => ipcRenderer.invoke('format:view', systemDriveId),
  run: (systemDriveId: string, cardId: string, options: { label: string; typedName: string | null; backupMade?: boolean }): Promise<unknown> =>
    ipcRenderer.invoke('format:run', systemDriveId, cardId, options)
}

/** The answer to "How much should the app do for you?". Null until the person has answered. */
const helpLevelApi = {
  get: (): Promise<HelpLevel | null> => ipcRenderer.invoke('help-level:get'),
  set: (level: HelpLevel): Promise<HelpLevel> => ipcRenderer.invoke('help-level:set', level)
}

// Set up my new cards: the window sends a card id or a choice, and gets the page (no paths).
const newCardsApi = {
  view: (practice: boolean): Promise<NewCardsView> => ipcRenderer.invoke('newcards:view', { practice }),
  event: (event: Record<string, unknown>): Promise<NewCardsView> => ipcRenderer.invoke('newcards:event', event),
  /** Read only: were the real steps started and not finished? The start page asks before it shows its choices. */
  status: (): Promise<{ halfway: boolean }> => ipcRenderer.invoke('newcards:status'),
  // Two cards at once. The look gives two proven, empty cards or null; the start takes the two ids (the system card first).
  pairLook: (): Promise<PairCardInfo[] | null> => ipcRenderer.invoke('newcards:pair-look'),
  pairStart: (choice: { systemId: string; gamesId: string }): Promise<{ ok: true; views: PairViews } | { ok: false; notice: string }> =>
    ipcRenderer.invoke('newcards:pair-start', choice),
  /** One side's event: type-erase (with the text), start, or stop. */
  pairEvent: (event: { side: 'system' | 'games'; type: 'type-erase' | 'start' | 'stop'; text?: string }): Promise<PairReply> =>
    ipcRenderer.invoke('newcards:pair-event', event),
  pairView: (): Promise<PairViews | null> => ipcRenderer.invoke('newcards:pair-view')
}

const api = {
  ...handheldApi,
  ...savesApi,
  ...libraryApi,
  ...indieApi,
  move: moveApi,
  newCards: newCardsApi,
  format: formatApi,
  download: downloadApi,
  helpLevel: helpLevelApi,
  computerRegion: { get: (): Promise<{ country: string | null; region: string | null }> => ipcRenderer.invoke('region:computer') },
  listCards: (): Promise<Drive[]> => ipcRenderer.invoke('cards:list'),
  scanCard: (id: string): Promise<CardReport | null> => ipcRenderer.invoke('cards:scan', id),
  cardFileList: (id: string): Promise<import('../core/write-gate').FileListStatus | null> => ipcRenderer.invoke('cards:file-list', id),
  cardRepaired: (id: string): Promise<import('../core/write-gate').RepairReply | null> => ipcRenderer.invoke('cards:repaired', id),
  /** A quick first look at a card: names and layout now, sizes follow through onSizesReady. */
  scanCardQuick: (id: string): Promise<CardReport | null> => ipcRenderer.invoke('cards:scan-quick', id),
  onSizesReady: (callback: (report: CardReport) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, report: CardReport) => callback(report)
    ipcRenderer.on('cards:sizes-ready', listener)
    return () => {
      ipcRenderer.removeListener('cards:sizes-ready', listener)
    }
  },
  cardKinds: (): Promise<{ id: string; name: string; kind: CardLayout; empty: boolean | null }[]> => ipcRenderer.invoke('cards:kinds'),
  backupRoom: (id: string): Promise<{ neededBytes: number } | null> => ipcRenderer.invoke('backup:room', id),
  setCardKind: (id: string, kind: CardLayout): Promise<boolean> => ipcRenderer.invoke('cards:set-kind', id, kind),
  openSample: (): Promise<CardReport> => ipcRenderer.invoke('cards:sample'),
  planBackup: (id: string): Promise<BackupPlan | null> => ipcRenderer.invoke('backup:plan', id),
  createBackup: (id: string): Promise<BackupOutcome | null> => ipcRenderer.invoke('backup:create', id),
  listBackups: (id: string): Promise<BackupSummary[] | null> => ipcRenderer.invoke('backup:list', id),
  readLibrary: (id: string): Promise<Library | null> => ipcRenderer.invoke('library:read', id),
  openBackupFolder: (id: string): Promise<void> => ipcRenderer.invoke('backup:open-folder', id),
  /** Re-reads an earlier backup against its own list. Null when the card has gone. Rejects while another job is moving files. */
  checkBackup: (id: string, name: string): Promise<BackupCheck | null> => ipcRenderer.invoke('backup:check', id, name),
  /** Asks the running check to stop. It finishes its current chunk and reports "stopped". */
  stopBackupCheck: (): Promise<void> => ipcRenderer.invoke('backup:check-stop'),
  /** The last finished check of each backup in this folder. Null when the card has gone. */
  lastBackupChecks: (id: string): Promise<BackupCheckRecord[] | null> => ipcRenderer.invoke('backup:checks', id),
  /** "Backups on this computer": every remembered card with backups or kept saves. Only reads. */
  keptBackups: (): Promise<KeptReport> => ipcRenderer.invoke('kept:list'),
  /** Checks one backup of a remembered card: its record id and its number in that card's list. Progress and Stop are the backup check's. */
  checkKeptBackup: (id: string, ref: number): Promise<BackupCheck | null> => ipcRenderer.invoke('kept:check', id, ref),
  /** Opens the card's backup folder, when it exists. False when the card or the folder is gone. */
  openKeptFolder: (id: string): Promise<boolean> => ipcRenderer.invoke('kept:open', id),
  /** Where backups and save copies are kept now: a short name and the free space only. */
  backupPlaceStatus: (): Promise<PlaceStatus> => ipcRenderer.invoke('backup-place:status'),
  /** Opens the system's folder window. Refused folders say why in plain words. */
  backupPlaceChoose: (): Promise<PlaceChoice> => ipcRenderer.invoke('backup-place:choose'),
  backupPlaceCancelChoice: (): Promise<PlaceStatus> => ipcRenderer.invoke('backup-place:cancel-choice'),
  /** Moves to the picked folder. Refused unless the privacy warning was accepted (true). */
  backupPlaceConfirm: (accept: boolean): Promise<PlaceMove> => ipcRenderer.invoke('backup-place:confirm', accept),
  backupPlaceStop: (): Promise<void> => ipcRenderer.invoke('backup-place:stop'),
  backupPlaceRemoveOld: (): Promise<PlaceRemoval> => ipcRenderer.invoke('backup-place:remove-old'),
  backupPlaceUsePrevious: (): Promise<PlaceStatus> => ipcRenderer.invoke('backup-place:use-previous'),
  backupPlaceLookAgain: (): Promise<PlaceStatus> => ipcRenderer.invoke('backup-place:look-again'),
  onBackupPlaceProgress: (callback: (progress: { done: number; total: number }) => void): (() => void) => {
    const listener = (_event: unknown, progress: { done: number; total: number }) => callback(progress)
    ipcRenderer.on('backup-place:progress', listener)
    return () => {
      ipcRenderer.removeListener('backup-place:progress', listener)
    }
  },
  /** Returns a function that stops listening. */
  onBackupCheckProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('backup:check-progress', listener)
    return () => {
      ipcRenderer.removeListener('backup:check-progress', listener)
    }
  },
  /** Finishes writing and lets go of the card. */
  ejectCard: (id: string): Promise<EjectOutcome> => ipcRenderer.invoke('cards:eject', id),
  cleanupChoice: (): Promise<CleanChoice> => ipcRenderer.invoke('cards:cleanup-choice'),
  setCleanupChoice: (choice: CleanChoice): Promise<boolean> => ipcRenderer.invoke('cards:cleanup-choice-set', choice),
  cleanupLook: (id: string): Promise<{ found: number } | null> => ipcRenderer.invoke('cards:cleanup-look', id),
  cleanupNow: (id: string): Promise<{ status: string; removed: number }> => ipcRenderer.invoke('cards:cleanup-now', id),
  /** Builds the help report in the main process and puts it on the clipboard. Returns false if that failed. */
  copyReport: (id: string): Promise<boolean> => ipcRenderer.invoke('cards:copy-report', id),
  /** Returns a function that stops listening. */
  onBackupProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('backup:progress', listener)
    return () => {
      ipcRenderer.removeListener('backup:progress', listener)
    }
  },
  /** Works out what would be set aside. Only reads. Returns null when the card has gone. */
  planArchive: (id: string, gameIds: string[]): Promise<ChangePlan | null> => ipcRenderer.invoke('changes:plan', id, gameIds),
  /** Carries out the newest preview for this card. The window can't send a plan of its own. */
  applyPlan: (id: string, planId: string): Promise<ApplyOutcome | null> => ipcRenderer.invoke('changes:apply', id, planId),
  listChanges: (id: string): Promise<ChangeRecord[] | null> => ipcRenderer.invoke('changes:list', id),
  /** Changes that stopped partway, and how many records can't be read. Null while a change runs or the card can't be read. */
  checkChanges: (id: string): Promise<ChangeCheck | null> => ipcRenderer.invoke('changes:check', id),
  afterEject: (id: string): Promise<AfterEject | null> => ipcRenderer.invoke('changes:after-eject', id),
  /** Compares the contents of copies, byte for byte, for files of equal size. Only reads. Null while another run or the card is missing. */
  compareCopies: (id: string, gameIds: string[]): Promise<SameContentResult | null> =>
    ipcRenderer.invoke('duplicates:compare', id, gameIds),
  /** Stops a running comparison. Results so far are kept by the window. */
  stopCompare: (): Promise<void> => ipcRenderer.invoke('duplicates:stop'),
  /** Progress for a comparison. Returns a function that stops listening. */
  onCompareProgress: (callback: (progress: { done: number; total: number }) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: { done: number; total: number }) => callback(progress)
    ipcRenderer.on('duplicates:progress', listener)
    return () => {
      ipcRenderer.removeListener('duplicates:progress', listener)
    }
  },
  undoChange: (id: string, changeId: string, anyway?: boolean): Promise<UndoOutcome | null> =>
    ipcRenderer.invoke('changes:undo', id, changeId, anyway === true),
  undoGroup: (id: string, groupId: string, title: string, anyway?: boolean): Promise<UndoOutcome | null> =>
    ipcRenderer.invoke('changes:undoGroup', id, groupId, title, anyway === true),
  /** Freeing space: what would be deleted and what stays. Only reads. */
  freePreview: (id: string, changeId: string): Promise<FreePreviewOutcome | null> => ipcRenderer.invoke('changes:freePreview', id, changeId),
  /** Deletes the archive copies of one set-aside change. `typed` must be DELETE. */
  freeChange: (id: string, changeId: string, typed: unknown): Promise<FreeOutcome | null> =>
    ipcRenderer.invoke('changes:free', id, changeId, typed),
  /** Progress for applying and undoing. Returns a function that stops listening. */
  onChangeProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('changes:progress', listener)
    return () => {
      ipcRenderer.removeListener('changes:progress', listener)
    }
  },
  /** Checks every game's picture on the card. Only one check runs at a time. Null when the card has gone. */
  checkArtwork: (id: string): Promise<ArtReport | null> => ipcRenderer.invoke('art:check', id),
  /** The picture the card shows for a game, or null. */
  artImage: (id: string, gameId: string): Promise<ArtImage | null> => ipcRenderer.invoke('art:image', id, gameId),
  /** A gameplay picture from the Libretro list, looked up from the last check. Only fetched when asked. Null on any failure. */
  referenceImage: (id: string, gameId: string): Promise<ArtImage | null> => ipcRenderer.invoke('art:reference', id, gameId),
  /**
   * A picture dropped on a game. The path was read here from the dropped File, and is sent with the card and game ids in
   * one call. The window never gets or sends a path. Null when nothing was dropped on it.
   */
  /**
   * Sends the paths of the last drop to the main process, which keeps them for the Add games tool. The window gets
   * no paths back: only whether the drop was taken, and how many files it holds.
   */
  dropGames: (id: string): Promise<{ ok: true; files: number; leftOut: { reason: string; count: number }[] } | { ok: false; reason: string }> => {
    const dropped = droppedFile
    return ipcRenderer.invoke('games:drop', id, dropped ? dropped.paths : null)
  },
  dropArtPicture: (id: string, gameId: string): Promise<PickedPicture | null> => {
    const dropped = droppedFile
    droppedFile = null
    return ipcRenderer.invoke('art:drop-picture', id, gameId, dropped)
  },
  /** Chooses a picture file in a dialog. Null when cancelled. The window gets a token and sizes, never a path. */
  pickArtPicture: (id: string, gameId: string): Promise<PickedPicture | null> => ipcRenderer.invoke('art:pick-picture', id, gameId),
  /** What changing the game's picture would do, with the old and new pictures. */
  /** Makes a screenshot from the last scan into a picture, whole or filled. The screenshot is only read. */
  shotPicture: (id: string, shotId: number, mode: 'whole' | 'fill'): Promise<PickedPicture | { problem: string }> =>
    ipcRenderer.invoke('art:shot-picture', id, shotId, mode),
  /** Crops the game's own picture to a box (numbers only). A missing or unreadable picture is refused. Same token as a new picture. */
  cropArtPicture: (id: string, gameId: string, box: { x: number; y: number; width: number; height: number }): Promise<PickedPicture | { problem: string }> =>
    ipcRenderer.invoke('art:crop-picture', id, gameId, box),
  /** The box a crop preset gives for the game's picture, or null. */
  cardScreenSize: (id: string): Promise<{ width: number; height: number } | null> => ipcRenderer.invoke('art:screen-size', id),
  cropPresetBox: (id: string, gameId: string, preset: 'whole' | 'square' | 'screen'): Promise<{ x: number; y: number; width: number; height: number } | null> =>
    ipcRenderer.invoke('art:crop-preset', id, gameId, preset),
  artPicturePreview: (id: string, gameId: string, token: string): Promise<PictureChangePreview> =>
    ipcRenderer.invoke('art:picture-preview', id, gameId, token),
  /** Applies the previewed picture change. One Undo in History reverses it. */
  artPictureApply: (id: string, gameId: string, version: string, token: string): Promise<ArtPictureOutcome> =>
    ipcRenderer.invoke('art:picture-apply', id, gameId, version, token),
  /** Opens the gameplay picture's address in the person's browser. */
  openReference: (id: string, gameId: string): Promise<void> => ipcRenderer.invoke('art:open-reference', id, gameId),
  /** Progress for the artwork check. Returns a function that stops listening. */
  onArtProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('art:progress', listener)
    return () => {
      ipcRenderer.removeListener('art:progress', listener)
    }
  },
  /** Reads the logs on a card again. Null when the card has gone. Only reads. */
  readLogs: (id: string): Promise<LogReport | null> => ipcRenderer.invoke('logs:read', id),
  /** Lets the person pick a .log or .txt file on their computer. */
  openLog: (): Promise<OpenLogResult> => ipcRenderer.invoke('logs:open'),
  /** Copies the logs with these ids, with names and personal details removed where they can be spotted. */
  copyLogs: (id: string, logIds: string[]): Promise<boolean> => ipcRenderer.invoke('logs:copy', id, logIds),
  /** A game's cheat file on the card, and the public lists for the game. Null when the game isn't on the card or can't use cheats. */
  readCheats: (id: string, gameId: string): Promise<GameCheats | null> => ipcRenderer.invoke('cheats:read', id, gameId),
  /** Reads one public list from the Libretro collection, by its place in the game's lists. Only when asked. Null on any failure. */
  cheatList: (id: string, gameId: string, index: number): Promise<CheatListResult | null> =>
    ipcRenderer.invoke('cheats:list', id, gameId, index),
  /** Tidies a typed code for a console, or gives the plain problem with it. */
  checkCheat: (consoleFolder: string, typed: string): Promise<CodeCheck> => ipcRenderer.invoke('cheats:check', consoleFolder, typed),
  /** Writes the game's cheat file with these codes. `version` is the one from the last read. Nothing is written until this is called. */
  saveCheats: (id: string, gameId: string, codes: CheatCode[], version: string | null): Promise<CheatSaveOutcome> =>
    ipcRenderer.invoke('cheats:save', id, gameId, codes, version),
  /** The console folders that have cheat lists. */
  cheatFolders: (): Promise<string[]> => ipcRenderer.invoke('cheats:folders'),
  /** Runs one action of a tool in the Tools tab. */
  runTool: (id: string, tool: string, action: string, args?: unknown): Promise<ToolResult> =>
    ipcRenderer.invoke('tools:run', id, tool, action, args),
  /** What each card is doing: running jobs with progress, and the last changed run per card. Ids only. */
  jobStatus: (): Promise<JobStatusView> => ipcRenderer.invoke('jobs:status'),
  /** The person opened this card: its "Done" or "Needs a look" is no longer shown as news. */
  markCardSeen: (driveId: string): Promise<void> => ipcRenderer.invoke('jobs:seen', driveId),
  /** Stops one tool on one card. Another card's run of the same tool is not touched. */
  cancelTool: (driveId: string, tool: string): Promise<void> => ipcRenderer.invoke('tools:cancel', driveId, tool),
  /** My cards (#139): the start screen's list and search. Ids only, never paths. */
  myCards: (action: string, args?: unknown): Promise<unknown> => ipcRenderer.invoke('my-cards:run', action, args),
  /** Progress of a running tool. Returns a function that stops listening. */
  /** The card id comes with each progress message, so a window shows only the card it is on. */
  onToolProgress: (callback: (tool: string, progress: { done: number; total: number; files?: { done: number; total: number } }, driveId: string) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, tool: string, driveId: string, progress: { done: number; total: number }) => callback(tool, progress, driveId)
    ipcRenderer.on('tools:progress', listener)
    return () => {
      ipcRenderer.removeListener('tools:progress', listener)
    }
  },
  /** Safe Files (#362): the yes, the key (typed once, saved encrypted, never sent back) and the key page. No paths. */
  safeFiles: {
    status: (): Promise<SafeFilesStatus> => ipcRenderer.invoke('safe-files:status'),
    consent: (yes: true): Promise<SafeFilesStatus> => ipcRenderer.invoke('safe-files:consent', yes),
    saveKey: (key: string): Promise<{ ok: boolean; reason?: string; status: SafeFilesStatus }> => ipcRenderer.invoke('safe-files:save-key', key),
    removeKey: (): Promise<SafeFilesStatus> => ipcRenderer.invoke('safe-files:remove-key'),
    openKeyPage: (): Promise<void> => ipcRenderer.invoke('safe-files:open-key-page')
  },
  /** The language of the words. English until the person chooses. Saved on this computer. */
  language: {
    initial: initialLanguage,
    set: (lang: LanguageId): Promise<LanguageId> => ipcRenderer.invoke('language:set', lang)
  },
  /** The colour theme: System, Light or Dark. Saved on this computer. */
  theme: {
    /** The saved choice, read before the page was drawn. */
    initial: initialTheme,
    get: (): Promise<ThemeChoice> => ipcRenderer.invoke('theme:get'),
    set: (choice: ThemeChoice): Promise<ThemeChoice> => ipcRenderer.invoke('theme:set', choice),
    /** Called by the page once it sets the same colours itself. Removes the first-paint rule. */
    settleFirstPaint: (): void => {
      if (firstPaintKey) webFrame.removeInsertedCSS(firstPaintKey)
    }
  },
  /** The app's own update check. Only states, versions and fixed words come back: never a path. */
  update: {
    get: (): Promise<UpdateView> => ipcRenderer.invoke('update:get'),
    check: (): Promise<UpdateView> => ipcRenderer.invoke('update:check'),
    setEnabled: (on: boolean): Promise<UpdateView> => ipcRenderer.invoke('update:set-enabled', on),
    skip: (version: string): Promise<UpdateView> => ipcRenderer.invoke('update:skip', version),
    restart: (): Promise<UpdateView> => ipcRenderer.invoke('update:restart'),
    installOnClose: (): Promise<UpdateView> => ipcRenderer.invoke('update:install-on-close'),
    openPage: (): Promise<void> => ipcRenderer.invoke('update:open-page'),
    macMove: (): Promise<UpdateView> => ipcRenderer.invoke('update:mac-move'),
    macNotNow: (): Promise<UpdateView> => ipcRenderer.invoke('update:mac-not-now'),
    macChip: (): Promise<UpdateView> => ipcRenderer.invoke('update:mac-chip'),
    macChipRestart: (): Promise<void> => ipcRenderer.invoke('update:mac-chip-restart'),
    /** The main process says when the state changes. Returns a function that removes this listener. */
    onChanged: (listener: (next: UpdateView) => void): (() => void) => {
      const handler = (_event: unknown, next: UpdateView) => listener(next)
      ipcRenderer.on('update:changed', handler)
      return () => {
        ipcRenderer.removeListener('update:changed', handler)
      }
    }
  },
  /** One sentence about where settings are kept, or null. Fixed words only, never a folder. */
  settingsPlace: {
    note: (): Promise<string | null> => ipcRenderer.invoke('settings-place:note')
  },
  openProject: (): Promise<void> => ipcRenderer.invoke('links:project'),
  /** Opens the page where people can support the project. The address is fixed in the main process. */
  openSupport: (): Promise<void> => ipcRenderer.invoke('links:support'),
  /** Opens an outside link from the Help tab. The main process checks it against the allow list. */
  openHelpLink: (url: string): Promise<boolean> => ipcRenderer.invoke('help:outside', url),
  /** Opens the handheld app's code on GitHub. The address is fixed in the main process. */
  openHandheldSource: (): Promise<void> => ipcRenderer.invoke('links:handheld-app'),
  /** macOS: opens System Settings at Removable Volumes. The address is fixed in the main process. */
  openRemovableSettings: (): Promise<void> => ipcRenderer.invoke('links:removable-settings'),
  /** Opens the report form with these answers filled in. The address is built in the main process. */
  reportDevice: (fields: Record<string, string>): Promise<{ status: 'opened' | 'refused' | 'failed' }> =>
    ipcRenderer.invoke('links:report-device', fields),
  /** Crash notes (#337): the start-up banner, hiding it, the test-only switch, and reports from the window. No paths come back. */
  crash: {
    banner: (): Promise<{ show: boolean; lines: string[] }> => ipcRenderer.invoke('crash:banner'),
    dismiss: (): Promise<boolean> => ipcRenderer.invoke('crash:dismiss'),
    forced: (): Promise<string | null> => ipcRenderer.invoke('crash:forced'),
    report: (message: string, stack?: string): Promise<boolean> => ipcRenderer.invoke('crash:report', { message, stack }),
    /** Called when the main process has kept a new note. Returns a function that stops listening. */
    onNotice: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('crash:notice', listener)
      return () => {
        ipcRenderer.removeListener('crash:notice', listener)
      }
    }
  },
  /** Names of this computer (kept out of the report text) and the app version. */
  deviceContext: (): Promise<{ privateWords: string[]; appVersion: string }> => ipcRenderer.invoke('links:device-context')
}

export type StudioApi = typeof api

// The last drop, read here so the window never sees a path. A drop never opens or navigates to a file, wherever it lands.
let droppedFile: DroppedFile | null = null
window.addEventListener(
  'drop',
  (event) => {
    event.preventDefault()
    const files = Array.from(event.dataTransfer?.files ?? [])
    // Each path is read here and sent only to the main process. A file the system won't give a path for is ''.
    const paths = files.map((file) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    })
    const path = files.length === 1 ? (paths[0] ?? '') : ''
    droppedFile = { path, count: files.length, paths }
    // Cleared once this drop's own event has finished, so a later call can't use a stale file.
    setTimeout(() => {
      droppedFile = null
    }, 0)
  },
  true
)

contextBridge.exposeInMainWorld('studio', api)
