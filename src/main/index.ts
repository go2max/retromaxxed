import { secondStartSteps } from './second-start'
import { openHelpLink } from './help-outside'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, shell, type OpenDialogOptions, type WebContents } from 'electron'
import { handheldSourceUrl } from '../core/source-link'
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { homedir, hostname, release, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { currentVault, placeFailureReason, refreshPlace, registerBackupPlace } from './backup-place'
import { biosTotals, checkBackup, createBackup, listBackups, planBackup } from '../core/backup'
import { keptCheck, keptFolderOf, keptReport } from './kept-backups'
import type { KeptReport } from '../core/kept-backups'
import { DIR as MY_CARDS_DIR } from './my-cards-dir'
import { neededForFilesBackup } from '../core/backup-room'
import { readCheckRecords, saveCheckRecord } from '../core/backup-checks'
import { checkArtwork, openArtReader, type ArtReader } from '../core/artwork'
import {
  applyPictureChange,
  checkSource,
  fitWithin,
  MAX_SOURCE_BYTES,
  parsePictureRequest,
  pictureSize,
  previewPictureChange,
  type ArtPictureOutcome,
  type PickedPicture
} from '../core/picture-change'
import { parseDrop, pictureFileProblem } from '../core/picture-drop'
import { parseDropPaths } from '../core/games-drop'
import { stageDrop } from './tools/game-importer'
import { orientPixels, readPictureHeader } from '../core/personal-photos'
import { artGeometry, parseArtMode, parseShotNumber } from '../core/screenshot-art'
import { checkCropBox, parseCropPreset, presetBox } from '../core/art-crop'
import { cardScreenSize } from '../core/card-screen'
import { MAX_SHOT_BYTES, readShotBytes } from '../core/screenshots'
import { shotForArt } from './tools/screenshots'
import { allConsoles } from '../core/consoles'
import { checkCode, parseCheatsDetailed, readGameCheats } from '../core/cheats'
import { hasCheatIndex } from '../core/cheat-index'
import { checkChanges, listChanges, noteListedCard, planArchive, planFreeSpace } from '../core/changes'
import { changeSentence } from '../core/crash-note'
import { installCrashGuard, rememberCardNames, registerCrashHandlers, runForcedCrash, watchWindow } from './crash-guard'
import { checkAfterEject, clearEjected, ejectedAt, markEjected } from '../core/after-eject'
import { compareCopiesOnCard, type SameContentResult } from '../core/duplicate-content'
import { listDrives } from '../core/drives'
import { testCardDrives } from './test-card'
import { dropBackgroundFor, runInBackground, setUserBusy } from './background'
import { scanShared } from './scan-share'
import { ejectDrive } from '../core/eject'
import { readCleanChoice, writeCleanChoice } from '../core/cleanup-choice'
import { sweepCard, type CleanChoice, type SweepOutcome } from '../core/card-sweep'
import { readLibrary } from '../core/library'
import { logText, readLogFile, readLogs } from '../core/logs'
import { reportText } from '../core/report-text'
import { privateWordsFrom } from '../core/device-report'
import { openDeviceForm } from './device-report'
import { checkDrive } from '../core/safety'
import type { AfterEject } from '../core/types'
import { registerMoveHandlers, type MoveHost } from './move'
import { registerFormatHandlers } from './format'
import { makeRealWork, registerNewCardsHandlers, registerPairHandlers, type NewCardsHost } from './new-cards'
import { createPair } from './new-cards-pair'
import { makePracticeWork, practiceDrive, practiceFolderOf, PRACTICE_CONTEXT } from './new-cards-practice'
import { freeBytesOf } from '../core/flash/copy-card'
import { SYSTEMS } from '../core/systems'
import { registerHandheld } from './handheld'
import { applyAndRecord, cardName, freeAndRecord, recordEntry, saveCheatsAndRecord, undoAndRecord, undoGroupAndRecord } from './record'
import { addSampleHandheld } from './sample-handheld'
import { makeSampleCard } from '../core/sample'
import { findBootPartition, scanCard, withGamesPartition } from '../core/scan'
import { fingerprintOf, linkAfterWrite } from '../core/save-vault'
import type { CardLayout } from '../core/types'
import { loadCorrections, loadCorrectionsChecked, saveCorrection, withKindApplied, withKindNote } from './card-kinds'
import { runSelfCheckIfRequested } from './self-check'
import { onAppQuit, registerUpdateHandlers, startUpdateChecks } from './app-update'
import { applySettingsPlace, registerSettingsPlaceHandlers } from './settings-place'
import { isFlashRunning } from '../core/flash'
import { appBusy, appLocks, claimApp, releaseApp } from './app-busy'
import { moveReading } from './move'
import { handheldChecking } from './handheld'
import { cancelAllTools, toolRunsOn, toolsOnCard, toolsRunning } from './tools'
import { applySavedTheme, registerThemeHandlers, windowBackground } from './theme'
import { installHelpGate, loadHelpLevel, registerHelpLevelHandlers } from './help-level'
import { registerComputerRegion } from './computer-region'
import { registerSafeFilesHandlers } from './safe-files-ipc'
import { registerTools } from './tools'
import { gateCardWrite } from './write-gate'
import { setSystemCheckAllowed } from './system-check-run'
import { BLOCK_SENTENCE, fileListStatusOf, type FileListStatus, type RepairReply } from '../core/write-gate'
import { dropAbsentCards, forgetCardCheck, repairCardCheck } from './write-gate'
import { noteCardListing } from '../core/confirmed-card'
import { REMOVABLE_SETTINGS_URL } from '../core/flash/mac-access-words'
import { registerSaveHandlers } from './saves'
import { recordSetUpStep } from './tools/card-health'
import type {
  ApplyOutcome,
  ArtImage,
  CheatCode,
  CheatSaveOutcome,
  GameCheats,
  ArtReference,
  ArtReport,
  BackupCheck,
  BackupCheckRecord,
  BackupOutcome,
  BackupPlan,
  BackupProgress,
  BackupSummary,
  CardReport,
  ChangePlan,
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

const SITE = 'https://github.com/go2max/retromaxxed'
/** Filled in by electron.vite.config.ts. */
declare const __BUILD_COMMIT__: string
// Gameplay pictures come only from this folder of the Libretro collection.
const ART_HOST = 'raw.githubusercontent.com'
const ART_PATH = '/libretro-thumbnails/'
const ART_MAX_BYTES = 3 * 1024 * 1024
const ART_CACHE_MAX = 200
// Cheat lists come only from the Libretro database folder on the same host. Their size and time limits match the art.
const CHEAT_PATH = '/libretro/libretro-database/'
const CHEAT_MAX_BYTES = 1024 * 1024
const CHEAT_CACHE_MAX = 50
const PUBLIC_FETCH_MS = 15_000
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PROGRESS_GAP_MS = 100
const MAX_GAME_IDS = 5000
let sampleFolder: string | null = null
/** The sample card lives only in memory. Its backups go to a temporary folder that is removed on quit. */
let sampleDrive: Drive | null = null
let sampleBackupFolder: string | null = null
/** One whole-app claim for backup, apply and undo: only one of them may move or copy files at a time (see app-busy.ts). */
// The computer's own card checks (diskutil, chkdsk) run only when no other job uses the card.
setSystemCheckAllowed(() => !appBusy())
/** The newest preview only. An apply runs only this plan, for the same card, and then it is dropped. */
let storedPlan: { driveId: string; plan: ChangePlan } | null = null
/** The newest artwork report per card. Gameplay pictures are looked up here, never taken from the window. */
const artReports = new Map<string, ArtReport>()
/** The newest log report per card. The window asks for it by card, and copying takes log text only from here. */
const logReports = new Map<string, LogReport>()
/** Logs the person opened from their computer, by id. Newest last, and only the last few are kept. */
const openedLogs = new Map<string, LogFile>()
const OPENED_LOGS_MAX = 200
const MAX_LOG_IDS = 500
/** Only one artwork check runs at a time. Checks are chained, so a check for another card waits its turn. */
let runningArtCheck: { driveId: unknown; done: Promise<ArtReport | null> } | null = null
/** Gameplay pictures already fetched, newest last. Keyed by card, game and address. */
const artReferenceCache = new Map<string, ArtImage>()
/** One reader per card, so a card is listed once and not for every picture. Replaced after each artwork check. */
const artReaders = new Map<string, Promise<ArtReader | null>>()
/** The card list found by the last lookup for the artwork handlers, and a lookup that is still running. */
const ART_LOOKUP_MS = 5_000
let artLookup: { at: number; drives: Drive[] } | null = null
let artLookupRunning: Promise<Drive[]> | null = null

async function findCards(): Promise<Drive[]> {
  let listed: Drive[]
  try {
    listed = await listDrives()
  } catch (error) {
    // A listing that could not be read ends any typed confirmation, as a missing card does (confirmed-card.ts).
    noteCardListing(null)
    throw error
  }
  noteCardListing(listed)
  const cards = listed.filter((drive) => checkDrive(drive).ok)
  // A fresh listing: answers for cards that are gone, or whose slot holds another card now, are dropped at once.
  dropAbsentCards(cards)
  for (const card of cards) noteListedCard(card)
  rememberCardNames(cards.map((drive) => drive.name))
  return [...cards, ...testCardDrives(app.isPackaged, process.env.RK3326_STUDIO_TEST_CARD)]
}

/** Looks the drive up again every time, so a swapped or unplugged card gives null. */
async function findRawDrive(id: unknown): Promise<Drive | null> {
  return id === 'sample' ? sampleDrive : ((await findCards()).find((d) => d.id === id) ?? null)
}

async function findDrive(id: unknown): Promise<Drive | null> {
  const found = await findRawDrive(id)
  return found ? withGamesPartition(found) : null
}

/** The gate for handlers that already hold a drive. True means the card may not be written. */
async function cardWriteBlocked(drive: Drive): Promise<boolean> {
  return !(await gateCardWrite(drive, vaultFor(drive))).ok
}

/**
 * True when the card's file-list check says "don't write" (see write-gate.ts). Asked before a change claims the busy
 * flag, so the check's reading doesn't hold it. A card that can't be found is not "blocked": the handler answers that.
 */
async function writeBlocked(id: unknown): Promise<boolean> {
  const drive = await findDrive(id)
  if (!drive) return false
  return !(await gateCardWrite(drive, vaultFor(drive))).ok
}

/**
 * Read-only lookup for the three artwork handlers only (art:image, art:reference, art:open-reference).
 * It reuses the last card list for up to 5 seconds, and simultaneous calls share one running lookup.
 * Backup, changes, undo, eject and everything else keep using findDrive, which looks the card up afresh.
 */
async function findArtCards(): Promise<Drive[]> {
  if (artLookup && Date.now() - artLookup.at < ART_LOOKUP_MS) return artLookup.drives
  if (!artLookupRunning) {
    const running = findCards().then(
      (drives) => {
        artLookup = { at: Date.now(), drives }
        artLookupRunning = null
        return drives
      },
      (error: unknown) => {
        artLookupRunning = null
        throw error
      }
    )
    artLookupRunning = running
  }
  return artLookupRunning
}

/** Like findDrive, but uses the short-lived lookup above. Only the three artwork handlers call it. */
async function findArtDrive(id: unknown): Promise<Drive | null> {
  if (id === 'sample') return sampleDrive ? withGamesPartition(sampleDrive) : null
  const found = (await findArtCards()).find((d) => d.id === id) ?? null
  return found ? withGamesPartition(found) : null
}

/** The reader for a card. Created on first use and shared by simultaneous calls. Dropped if creating it fails. */
function artReaderFor(drive: Drive): Promise<ArtReader | null> {
  let found = artReaders.get(drive.id)
  if (!found) {
    const made: Promise<ArtReader | null> = openArtReader(drive).then(
      (reader) => reader,
      () => null
    ).then((reader) => {
      if (!reader && artReaders.get(drive.id) === made) artReaders.delete(drive.id)
      return reader
    })
    artReaders.set(drive.id, made)
    found = made
  }
  return found
}

/**
 * Forgets what was kept for cards. Reports and readers always go; the gameplay pictures kept for a card
 * are dropped only when the card is no longer in the list, or the card was ejected.
 */
function forgetArt(driveId: string, pictures: boolean): void {
  artReports.delete(driveId)
  artReaders.delete(driveId)
  // Setting games aside doesn't change the logs, so they are dropped only when the card has gone.
  if (!pictures) return
  logReports.delete(driveId)
  for (const key of artReferenceCache.keys()) {
    if (key.startsWith(`${driveId}\n`)) artReferenceCache.delete(key)
  }
}

/** Runs at most `max` tasks at once. The rest wait, in order. */
function limiter(max: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await task()
    } finally {
      // The slot passes straight to the next waiting task.
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

const artImageLimit = limiter(4)
const artReferenceLimit = limiter(4)
const cheatListLimit = limiter(2)
/** Cheat lists already read, newest last, keyed by address. Only the parsed codes are kept. */
const cheatListCache = new Map<string, { codes: CheatCode[]; unsupported: number }>()

/** The address is used only if it is https on the given folder of raw.githubusercontent.com, with no login details. */
function publicAddress(value: string, folder: string): URL | null {
  try {
    const url = new URL(value)
    const ok =
      url.protocol === 'https:' &&
      url.hostname === ART_HOST &&
      url.pathname.startsWith(folder) &&
      url.username === '' &&
      url.password === ''
    return ok ? url : null
  } catch {
    return null
  }
}

function referenceAddress(value: string): URL | null {
  return publicAddress(value, ART_PATH)
}

function cheatAddress(value: string): URL | null {
  return publicAddress(value, CHEAT_PATH)
}

function referenceFor(driveId: string, gameId: string): ArtReference | null {
  return artReports.get(driveId)?.entries.find((entry) => entry.gameId === gameId)?.reference ?? null
}

function pictureType(bytes: Uint8Array): ArtImage['type'] | null {
  if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return null
}

/** Fetches one public file with no cookies or login, and stops at `maxBytes`. Any failure gives null. Shared by art and cheats. */
async function fetchPublic(url: URL, maxBytes: number): Promise<Uint8Array | null> {
  const response = await net.fetch(url.href, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(PUBLIC_FETCH_MS)
  })
  if (!response.ok || !response.body) return null
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body.cancel()
    return null
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const data = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    data.set(chunk, at)
    at += chunk.byteLength
  }
  return data
}

/** Fetches one gameplay picture. Any failure, or a file that isn't a picture, gives null. */
async function fetchReference(url: URL): Promise<ArtImage | null> {
  const data = await fetchPublic(url, ART_MAX_BYTES)
  if (!data) return null
  const type = pictureType(data)
  return type ? { type, data } : null
}

/** Reads one public cheat list. Null when it can't be fetched or isn't a cheat file. Cached by address. */
async function fetchCheatList(url: URL): Promise<{ codes: CheatCode[]; unsupported: number } | null> {
  const key = url.href
  const cached = cheatListCache.get(key)
  if (cached) {
    cheatListCache.delete(key)
    cheatListCache.set(key, cached)
    return cached
  }
  const data = await cheatListLimit(() => fetchPublic(url, CHEAT_MAX_BYTES))
  if (!data) return null
  const parsed = parseCheatsDetailed(new TextDecoder('utf-8').decode(data))
  if (!parsed) return null
  cheatListCache.set(key, parsed)
  if (cheatListCache.size > CHEAT_CACHE_MAX) cheatListCache.delete(cheatListCache.keys().next().value!)
  return parsed
}

function computerName(): string {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  return 'Linux'
}

/** The backup and save-copy folder. Null while the chosen place is missing or not usable: nothing is written elsewhere. */
function vaultFor(drive: Drive): string | null {
  if (drive.id === 'sample') return sampleBackupFolder
  return currentVault()
}

registerBackupPlace({
  claim: () => {
    if (!claimApp()) return false
    return true
  },
  release: () => {
    releaseApp()
  }
})

/** Sends progress at most about ten times a second, and always the last one. */
function progressSender(sender: WebContents, channel: string = 'backup:progress') {
  let last = 0
  let pending: BackupProgress | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    if (!pending) return
    const progress = pending
    pending = null
    last = Date.now()
    if (!sender.isDestroyed()) sender.send(channel, progress)
  }

  return {
    send: (progress: BackupProgress) => {
      pending = progress
      const wait = PROGRESS_GAP_MS - (Date.now() - last)
      if (wait <= 0) flush()
      else timer ??= setTimeout(flush, wait)
    },
    flush
  }
}

// Every card handler below goes through the help gate: nothing on a card is read until the person has answered the first question.
installHelpGate()

// The window can only ask for these things. It never sends a file path, so it can't point us at a computer's own files.
// Background jobs wait while the person's own work holds the computer.
setUserBusy((cardId) => cardBusy(cardId))

registerTools({
  findDrive,
  vaultFor,
  listCards: () => findCards(),
  prepare: () => refreshPlace().then(() => undefined),
  rootVault: () => currentVault()
})

let listedBefore = new Set<string>()
ipcMain.handle('cards:list', async (): Promise<Drive[]> => {
  const drives = await findCards()
  // Art kept for a card that is no longer on the list is dropped. The sample card is never in the list, so it is kept.
  const present = new Set([...drives.map((d) => d.id), 'sample'])
  // A card that was listed before and is gone now: its waiting background jobs are dropped.
  for (const id of listedBefore) if (!present.has(id)) dropBackgroundFor(id)
  listedBefore = new Set(drives.map((d) => d.id))
  const known = new Set([
    ...artReports.keys(),
    ...artReaders.keys(),
    ...logReports.keys(),
    ...[...artReferenceCache.keys()].map((k) => k.split('\n')[0]!)
  ])
  for (const id of known) if (!present.has(id)) forgetArt(id, true)
  return drives
})

ipcMain.handle('cards:scan', async (_event, id: unknown): Promise<CardReport | null> => {
  // Look the drive up again: cards get swapped, and drive names get reused.
  const drive = (await findCards()).find((d) => d.id === id)
  if (!drive) return null
  const kinds = await loadCorrectionsChecked()
  return withKindNote(withKindApplied(await scanShared(drive, () => scanCard(drive)), drive, kinds.choices), kinds.unreadable)
})

// The quick first look: names and layout at once. The full listing (with sizes) then runs as a background job and is
// sent to the window, which replaces the quick one. Until then the report says sizesPending.
ipcMain.handle('cards:scan-quick', async (_event, id: unknown): Promise<CardReport | null> => {
  const drive = (await findCards()).find((d) => d.id === id)
  if (!drive) return null
  const kinds = await loadCorrectionsChecked()
  const quick = withKindNote(withKindApplied(await scanCard(drive, false, { quick: true }), drive, kinds.choices), kinds.unreadable)
  void runInBackground(drive.id, 0, async () => {
    const kinds = await loadCorrectionsChecked()
    const full = withKindNote(withKindApplied(await scanShared(drive, () => scanCard(drive)), drive, kinds.choices), kinds.unreadable)
    const win = BrowserWindow.getAllWindows()[0]
    if (win && !win.isDestroyed()) win.webContents.send('cards:sizes-ready', full)
    return full
  }).catch(() => undefined)
  return quick
})

// The kind of every card now plugged in, after the person's choices. Only ids, names and kinds go to the window.
ipcMain.handle('cards:kinds', async (): Promise<{ id: string; name: string; kind: CardLayout; empty: boolean | null }[]> => {
  const saved = await loadCorrections()
  const out: { id: string; name: string; kind: CardLayout; empty: boolean | null }[] = []
  for (const drive of await findCards()) {
    const report = withKindApplied(await scanShared(drive, () => scanCard(drive)), drive, saved)
    out.push({ id: drive.id, name: drive.name, kind: report.layout, empty: report.empty ?? null })
  }
  return out
})

// The room a files backup of one card needs: its planned bytes plus the reserve. Read only. Null when it can't be told.
ipcMain.handle('backup:room', async (_event, id: unknown): Promise<{ neededBytes: number } | null> => {
  const drive = await findRawDrive(id)
  if (!drive) return null
  try {
    const needed = neededForFilesBackup(await planBackup(drive))
    return Number.isFinite(needed) ? { neededBytes: needed } : null
  } catch {
    return null
  }
})

// The person's kind for one card, remembered by its fingerprint. Only a kind word comes from the window.
ipcMain.handle('cards:set-kind', async (_event, id: unknown, kind: unknown): Promise<boolean> => {
  const drive = await findRawDrive(id)
  const fingerprint = drive ? fingerprintOf(drive) : null
  if (!drive || fingerprint === null) return false
  await saveCorrection(fingerprint, kind)
  return true
})

ipcMain.handle('cards:sample', async (): Promise<CardReport> => {
  sampleFolder ??= await mkdtemp(join(tmpdir(), 'rk3326-studio-sample-'))
  sampleBackupFolder ??= await mkdtemp(join(tmpdir(), 'rk3326-studio-backups-'))
  if (!sampleDrive) {
    sampleDrive = await makeSampleCard(sampleFolder)
    await addSampleHandheld(join(sampleFolder, 'EASYROMS')).catch(() => {})
  }
  return scanCard(sampleDrive, true)
})

// Ejecting: refused while anything else is moving files. The sample card isn't a real drive, so there is nothing to eject.
// Mac leftover files: cleared from a card on this computer's own choice. The choice lives in the app's data folder.
const cleanChoicePath = (): string => join(app.getPath('userData'), 'card-cleanup.json')

/** True when a job, plan, check or flash is running, so the card must not be changed now. */
/**
 * True while a job holds this card, or the whole app, or the app is stopping. Background copies yield to this and to
 * nothing else: a job on another card doesn't pause them.
 */
function cardBusy(cardId: string): boolean {
  return (
    appBusy() ||
    appLocks.onCard(cardId).length > 0 ||
    toolRunsOn().some((run) => run.driveId === cardId) ||
    isFlashRunning() ||
    handheldChecking() ||
    stoppingForQuit
  )
}

/** The names of the cards still being worked on, for the quit question. A whole-app job is named as the app. */
async function cardsBeingWorked(): Promise<string[]> {
  const ids = new Set<string>()
  let wholeApp = false
  for (const claim of appLocks.all()) {
    if (claim.wholeApp) wholeApp = true
    for (const use of claim.cards) ids.add(use.cardId)
  }
  for (const run of toolRunsOn()) ids.add(run.driveId)
  const cards = await findCards()
  const names = [...ids].map((id) => cards.find((d) => d.id === id)?.name ?? 'A card that is no longer plugged in')
  if (wholeApp) names.unshift('Work that uses the whole app')
  return [...new Set(names)]
}

function cleanupBlocked(): boolean {
  return appBusy() || toolsRunning() || isFlashRunning() || handheldChecking()
}

/** Clears the leftovers from one card and writes one ledger line with the count. Caller holds the busy flag. */
async function clearLeftovers(drive: Drive): Promise<SweepOutcome> {
  const outcome = await sweepCard(drive)
  if ((outcome.status === 'done' || outcome.status === 'timeout') && outcome.removed > 0) {
    const count = outcome.removed
    await recordEntry(drive, vaultFor(drive), 'cleanup', `Cleared ${count} hidden ${count === 1 ? 'file' : 'files'}`, 'done', [], {
      reason: 'Mac leftover files that this computer left on the card. They were removed for good, so History cannot put them back.'
    })
  }
  return outcome
}

/** Which cards this computer ejected, and when. Kept in the app's data folder, never on a card. */
const ejectMarkPath = (): string => join(app.getPath('userData'), 'after-eject.json')

/**
 * When a card this computer ejected comes back: compares the files of its last finished change with the hashes its
 * record holds. Reads only, and never while a job runs. Keeps the mark when the check was skipped, so it runs next time.
 */
ipcMain.handle('changes:after-eject', async (_event, id: unknown): Promise<AfterEject | null> => {
  if (id === 'sample') return null
  const drive = await findDrive(id)
  if (!drive) return null
  const fingerprint = fingerprintOf(drive)
  const at = await ejectedAt(ejectMarkPath(), fingerprint)
  if (at === null || fingerprint === null) return null
  const outcome = await checkAfterEject(drive, { blocked: () => cleanupBlocked(), ejectedAt: at })
  if (outcome.status !== 'skipped') await clearEjected(ejectMarkPath(), fingerprint)
  return outcome
})

ipcMain.handle('cards:cleanup-choice', async (): Promise<CleanChoice> => readCleanChoice(cleanChoicePath()))

ipcMain.handle('cards:cleanup-choice-set', async (_event, choice: unknown): Promise<boolean> => {
  if (choice !== 'ask' && choice !== 'always' && choice !== 'never') return false
  return writeCleanChoice(cleanChoicePath(), choice)
})

/** Only looks: how many leftover files are on the card. Changes nothing, so it doesn't take the busy flag. */
/** What the card's file list says, for the pages that show it. Only reads. Null when the card isn't there. */
ipcMain.handle('cards:file-list', async (_event, id: unknown): Promise<FileListStatus | null> => {
  const drive = await findDrive(id)
  if (!drive) return null
  return fileListStatusOf(await gateCardWrite(drive, vaultFor(drive)))
})

/** "I repaired this card": a new check, and the old result is lifted only when that check is free (see repairDecision). */
ipcMain.handle('cards:repaired', async (_event, id: unknown): Promise<RepairReply | null> => {
  const drive = await findDrive(id)
  if (!drive) return null
  const { outcome, checkedOn } = await repairCardCheck(drive, vaultFor(drive))
  return { ...outcome, checkedOn }
})

ipcMain.handle('cards:cleanup-look', async (_event, id: unknown): Promise<{ found: number } | null> => {
  if (id === 'sample' || cleanupBlocked()) return null
  const drive = await findDrive(id)
  if (!drive) return null
  const outcome = await runInBackground(drive.id, 3, () => sweepCard(drive, { look: true }))
  return outcome?.status === 'done' ? { found: outcome.found } : null
})

/** Clears the leftovers now (asked for by the person). Takes the whole-app claim for the short clean only. */
ipcMain.handle('cards:cleanup-now', async (_event, id: unknown): Promise<{ status: string; removed: number }> => {
  if (id === 'sample') return { status: 'skipped', removed: 0 }
  if (cleanupBlocked()) return { status: 'busy', removed: 0 }
  if (!claimApp()) return { status: 'busy', removed: 0 }
  try {
    if (await writeBlocked(id)) return { status: 'card-file-list', removed: 0 }
    const drive = await findDrive(id)
    if (!drive) return { status: 'failed', removed: 0 }
    const outcome = await clearLeftovers(drive)
    return { status: outcome.status, removed: 'removed' in outcome ? outcome.removed : 0 }
  } catch {
    return { status: 'failed', removed: 0 }
  } finally {
    releaseApp()
  }
})

ipcMain.handle('cards:eject', async (_event, id: unknown): Promise<EjectOutcome> => {
  if (id === 'sample') return { status: 'done' }
  // A tool running on this card, reading or changing it, keeps it in: the card is not taken out from under it.
  if (typeof id === 'string') {
    const running = toolsOnCard(id)
    if (running.length > 0) return { status: 'in-use', tool: running[0] }
  }
  if (!claimApp()) return { status: 'busy' }
  try {
    const drive = await findDrive(id)
    if (!drive) return { status: 'failed' }
    // Only when the person chose "always". Runs inside the busy flag, before the card is unmounted.
    const beforeUnmount = async () => {
      if (toolsRunning() || isFlashRunning() || handheldChecking()) return
      if ((await readCleanChoice(cleanChoicePath())) === 'always') {
        await clearLeftovers(drive)
      }
    }
    const outcome = await ejectDrive(drive, process.platform, undefined, beforeUnmount)
    if (outcome.status === 'done') {
      forgetArt(drive.id, true)
      artLookup = null
      // Remembered so the check runs when this card comes back. A failed mark only means no check later.
      const fingerprint = fingerprintOf(drive)
      if (fingerprint) await markEjected(ejectMarkPath(), fingerprint, Date.now()).catch(() => false)
    }
    return outcome
  } catch {
    return { status: 'failed' }
  } finally {
    releaseApp()
  }
})

// The report is built here from a fresh scan, so the window never supplies any of its text.
ipcMain.handle('cards:copy-report', async (_event, id: unknown): Promise<boolean> => {
  try {
    // The original drive, not the relabelled one: scanCard finds the games partition itself, so the real label shows.
    const drive = await findRawDrive(id)
    if (!drive) return false
    const report = await scanCard(drive, id === 'sample')
    clipboard.writeText(
      reportText(report, {
        appVersion: app.getVersion(),
        computer: `${computerName()} ${release()}`,
        cardSize: drive.size
      })
    )
    return true
  } catch {
    return false
  }
})

// Logs only read the card. The newest report is kept here, so copying can use its text without the window sending any.
ipcMain.handle('logs:read', async (_event, id: unknown): Promise<LogReport | null> => {
  const drive = await findRawDrive(id)
  if (!drive) return null
  const report = await readLogs(drive)
  logReports.set(drive.id, report)
  return report
})

function rememberOpened(log: LogFile): void {
  openedLogs.delete(log.id)
  openedLogs.set(log.id, log)
  if (openedLogs.size > OPENED_LOGS_MAX) openedLogs.delete(openedLogs.keys().next().value!)
}

// The file is chosen in a dialog here. The window never sends a path, so it can't point this at a file of its choosing.
ipcMain.handle('logs:open', async (event): Promise<LogFile | { problem: 'unreadable' } | null> => {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const options: OpenDialogOptions = {
    title: 'Open a log file',
    properties: ['openFile'],
    filters: [
      { name: 'Log files', extensions: ['log', 'txt'] },
      { name: 'All files', extensions: ['*'] }
    ]
  }
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  const path = picked.filePaths[0]
  if (picked.canceled || !path) return null
  const log = await readLogFile(path).catch(() => null)
  if (!log) return { problem: 'unreadable' }
  rememberOpened(log)
  return log
})

function isLogIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_LOG_IDS && value.every((id) => typeof id === 'string')
}

// Copies the text of the logs the window names, taken from the stored reports and opened logs only.
ipcMain.handle('logs:copy', (_event, id: unknown, logIds: unknown): boolean => {
  if (typeof id !== 'string' || !isLogIdList(logIds)) throw new Error('Invalid logs')
  try {
    const stored = new Map((logReports.get(id)?.logs ?? []).map((log) => [log.id, log]))
    const logs = logIds.map((logId) => stored.get(logId) ?? openedLogs.get(logId)).filter((log): log is LogFile => log !== undefined)
    const text = logText(logs)
    if (!text) return false
    clipboard.writeText(text)
    return true
  } catch {
    return false
  }
})

ipcMain.handle('backup:plan', async (_event, id: unknown): Promise<BackupPlan | null> => {
  const drive = await findDrive(id)
  return drive ? planBackup(drive) : null
})

ipcMain.handle('backup:list', async (_event, id: unknown): Promise<BackupSummary[] | null> => {
  const drive = await findDrive(id)
  const vault = drive && vaultFor(drive)
  if (!vault) return null
  const rows = await listBackups(vault)
  // Each manifest is read in turn, so the list shows how many BIOS files each earlier backup holds.
  for (const row of rows) row.bios = await biosTotals(vault, row.name)
  return rows
})

// Re-reads one earlier backup. Only reads, so it doesn't take the busy flag: a backup can run while a check reads an older zip.
// One check at a time. The window sends a name from the list only; anything else is refused.
let checkStop: AbortController | null = null

/** Where the last-check results live. Outside the backup folder, so checking never touches a backup. */
function checkRecordsFile(driveId: string): string {
  return join(app.getPath('userData'), driveId === 'sample' ? 'backup-checks-sample.json' : 'backup-checks.json')
}

ipcMain.handle('backup:check', async (event, id: unknown, name: unknown): Promise<BackupCheck | null> => {
  if (typeof name !== 'string' || name.length === 0 || /[\\/\0]/.test(name)) throw new Error('Not a listed backup')
  if (checkStop) throw new Error('Busy')
  // Claimed before anything is awaited, so a second press can't start a second check.
  const controller = new AbortController()
  checkStop = controller
  const progress = progressSender(event.sender, 'backup:check-progress')
  try {
    const drive = await findDrive(id)
    const vault = drive && vaultFor(drive)
    if (!drive || !vault) return null
    if (!(await listBackups(vault)).some((b) => b.name === name)) throw new Error('Not a listed backup')
    const result = await checkBackup(vault, name, { signal: controller.signal, onProgress: progress.send })
    if (result.status === 'good' || result.status === 'damaged' || result.status === 'no-record') {
      await saveCheckRecord(checkRecordsFile(drive.id), {
        name,
        checkedAt: new Date().toISOString(),
        status: result.status
      }).catch(() => {})
    }
    return result
  } finally {
    progress.flush()
    checkStop = null
  }
})

ipcMain.handle('backup:check-stop', (): void => {
  checkStop?.abort()
})

// "Backups on this computer": the cards with backups or kept saves, read from the remembered records. Only reads.
// A card is named by its record id; the window never gets or sends a path.
ipcMain.handle('kept:list', async (): Promise<KeptReport> => keptReport(MY_CARDS_DIR(), currentVault()))

ipcMain.handle('kept:check', async (event, id: unknown, ref: unknown): Promise<BackupCheck | null> => {
  if (typeof id !== 'string' || typeof ref !== 'number' || !Number.isSafeInteger(ref) || ref < 0) throw new Error('Not a backup of this card')
  if (checkStop) throw new Error('Busy')
  const vault = currentVault()
  if (!vault) return null
  const controller = new AbortController()
  checkStop = controller
  const progress = progressSender(event.sender, 'backup:check-progress')
  try {
    const found = await keptCheck(MY_CARDS_DIR(), vault, id, ref, { signal: controller.signal, onProgress: progress.send })
    if (!found) return null
    const { name, result } = found
    // The check record is kept by name, like the Backup page's own checks, so both pages agree.
    if (result.status === 'good' || result.status === 'damaged' || result.status === 'no-record') {
      await saveCheckRecord(checkRecordsFile(id), { name, checkedAt: new Date().toISOString(), status: result.status }).catch(() => {})
    }
    return result
  } finally {
    progress.flush()
    checkStop = null
  }
})

ipcMain.handle('kept:open', async (_event, id: unknown): Promise<boolean> => {
  if (typeof id !== 'string') return false
  const folder = await keptFolderOf(MY_CARDS_DIR(), currentVault(), id)
  if (!folder) return false
  await shell.openPath(folder)
  return true
})

/** The last finished check of each backup in this folder. Null when the card has gone. */
ipcMain.handle('backup:checks', async (_event, id: unknown): Promise<BackupCheckRecord[] | null> => {
  const drive = await findDrive(id)
  if (!drive || !vaultFor(drive)) return null
  return Object.values(await readCheckRecords(checkRecordsFile(drive.id)))
})

ipcMain.handle('backup:create', async (event, id: unknown): Promise<BackupOutcome | null> => {
  if (!claimApp()) return { status: 'failed', reason: 'other' }
  const progress = progressSender(event.sender)
  try {
    const drive = await findDrive(id)
    if (!drive) return null
    // Look at the chosen folder now, so a folder that went away since the last look stops the backup.
    if (drive.id !== 'sample' && (await refreshPlace()).kind !== 'ok') return { status: 'failed', reason: placeFailureReason() }
    const vault = vaultFor(drive)
    if (!vault) return { status: 'failed', reason: placeFailureReason() }
    return await createBackup(drive, vault, progress.send)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    releaseApp()
  }
})

ipcMain.handle('library:read', async (_event, id: unknown): Promise<Library | null> => {
  const drive = await findDrive(id)
  return drive ? readLibrary(drive) : null
})

ipcMain.handle('backup:open-folder', async (_event, id: unknown): Promise<void> => {
  const drive = await findDrive(id)
  const vault = drive && vaultFor(drive)
  if (!vault) return
  await mkdir(vault, { recursive: true })
  await shell.openPath(vault)
})

function isGameIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_GAME_IDS && value.every((id) => typeof id === 'string')
}

// Setting games aside. The window sends only game ids. The plan it gets back is kept here, and is the only one that can be applied.
ipcMain.handle('changes:plan', async (_event, id: unknown, gameIds: unknown): Promise<ChangePlan | null> => {
  if (!isGameIdList(gameIds)) throw new Error('Invalid game list')
  const drive = await findDrive(id)
  if (!drive) return null
  const plan = await planArchive(drive, gameIds)
  storedPlan = { driveId: drive.id, plan }
  return plan
})

ipcMain.handle('changes:apply', async (event, id: unknown, planId: unknown): Promise<ApplyOutcome | null> => {
  if (typeof planId !== 'string') throw new Error('Invalid plan')
  if (!claimApp()) return { status: 'failed', reason: 'other' }
  const progress = progressSender(event.sender, 'changes:progress')
  let touched: string | null = null
  try {
    if (await writeBlocked(id)) return { status: 'failed', reason: 'card-file-list' }
    const drive = await findDrive(id)
    if (!drive) return null
    touched = drive.id
    const stored = storedPlan
    if (!stored || stored.driveId !== drive.id || stored.plan.id !== planId) return { status: 'failed', reason: 'other' }
    // The stored plan is used up once an apply of it is attempted.
    storedPlan = null
    return await applyAndRecord(drive, vaultFor(drive), stored.plan, progress.send)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    // A change moves files, so the report and the reader for the card are out of date. Pictures are kept.
    if (touched) forgetArt(touched, false)
    releaseApp()
  }
})

// Byte-for-byte comparison of copies. Reads only. The window sends game ids and gets ids back, never paths.
let compareRun: AbortController | null = null
ipcMain.handle('duplicates:compare', async (event, id: unknown, gameIds: unknown): Promise<SameContentResult | null> => {
  if (!isGameIdList(gameIds)) throw new Error('Invalid game list')
  // Its own flag: a long read must not block set-aside, apply or undo.
  if (compareRun) return null
  // Claimed before anything is awaited, so a second press can't start a second read.
  const run = new AbortController()
  compareRun = run
  try {
    const drive = await findDrive(id)
    if (!drive) return null
    return await compareCopiesOnCard(drive, gameIds, {
      signal: run.signal,
      onProgress: (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('duplicates:progress', progress)
      }
    })
  } finally {
    compareRun = null
  }
})

ipcMain.handle('duplicates:stop', (): void => {
  compareRun?.abort()
})

ipcMain.handle('changes:list', async (_event, id: unknown): Promise<ChangeRecord[] | null> => {
  const drive = await findDrive(id)
  return drive ? listChanges(drive) : null
})

// Freeing space: a preview (reads only) and the delete itself. The window sends the id and the typed word, never a path.
ipcMain.handle('changes:freePreview', async (_event, id: unknown, changeId: unknown): Promise<FreePreviewOutcome | null> => {
  if (typeof changeId !== 'string') throw new Error('Invalid change')
  const drive = await findDrive(id)
  if (!drive) return null
  return planFreeSpace(drive, changeId)
})

ipcMain.handle('changes:free', async (event, id: unknown, changeId: unknown, typed: unknown): Promise<FreeOutcome | null> => {
  if (typeof changeId !== 'string') throw new Error('Invalid change')
  if (!claimApp()) return { status: 'failed', reason: 'other' }
  const progress = progressSender(event.sender, 'changes:progress')
  let touched: string | null = null
  try {
    if (await writeBlocked(id)) return { status: 'failed', reason: 'card-file-list' }
    const drive = await findDrive(id)
    if (!drive) return null
    touched = drive.id
    return await freeAndRecord(drive, vaultFor(drive), changeId, typed, progress.send)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    if (touched) forgetArt(touched, false)
    releaseApp()
  }
})

// Only reads. Skipped while a change is running, because its record is still "running" on purpose.
ipcMain.handle('changes:check', async (_event, id: unknown) => {
  if (appBusy()) return null
  const drive = await findDrive(id)
  return drive ? checkChanges(drive) : null
})

// Puts back a whole group. The title is the one History shows; the group id is checked again by undoGroup.
ipcMain.handle('changes:undoGroup', async (event, id: unknown, groupId: unknown, title: unknown, anyway: unknown): Promise<UndoOutcome | null> => {
  if (typeof groupId !== 'string' || typeof title !== 'string' || title.length > 300) throw new Error('Invalid group')
  if (!claimApp()) return { status: 'failed', reason: 'other' }
  const progress = progressSender(event.sender, 'changes:progress')
  let touched: string | null = null
  try {
    if (await writeBlocked(id)) return { status: 'failed', reason: 'card-file-list' }
    const drive = await findDrive(id)
    if (!drive) return null
    touched = drive.id
    return await undoGroupAndRecord(drive, vaultFor(drive), groupId, title, progress.send, anyway === true)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    if (touched) forgetArt(touched, false)
    releaseApp()
  }
})

ipcMain.handle('changes:undo', async (event, id: unknown, changeId: unknown, anyway: unknown): Promise<UndoOutcome | null> => {
  if (typeof changeId !== 'string') throw new Error('Invalid change')
  if (!claimApp()) return { status: 'failed', reason: 'other' }
  const progress = progressSender(event.sender, 'changes:progress')
  let touched: string | null = null
  try {
    if (await writeBlocked(id)) return { status: 'failed', reason: 'card-file-list' }
    const drive = await findDrive(id)
    if (!drive) return null
    touched = drive.id
    return await undoAndRecord(drive, vaultFor(drive), changeId, progress.send, anyway === true)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    // An undo moves files back, so the report and the reader for the card are out of date. Pictures are kept.
    if (touched) forgetArt(touched, false)
    releaseApp()
  }
})

// Artwork. Only reads the card. The check keeps its newest report here, and gameplay pictures are looked up from it.
async function runArtCheck(sender: WebContents, id: unknown): Promise<ArtReport | null> {
  const drive = await findDrive(id)
  if (!drive) return null
  const progress = progressSender(sender, 'art:progress')
  try {
    const report = await checkArtwork(drive, progress.send)
    artReports.set(drive.id, report)
    return report
  } finally {
    progress.flush()
    // The check reads the card again, so the reader is replaced: the next picture makes a new one.
    artReaders.delete(drive.id)
  }
}

ipcMain.handle('art:check', (event, id: unknown): Promise<ArtReport | null> => {
  if (runningArtCheck && runningArtCheck.driveId === id) return runningArtCheck.done
  const before = runningArtCheck?.done.catch(() => null) ?? Promise.resolve(null)
  const entry = { driveId: id, done: before.then(() => runArtCheck(event.sender, id)) }
  runningArtCheck = entry
  const clear = () => {
    if (runningArtCheck === entry) runningArtCheck = null
  }
  entry.done.then(clear, clear)
  return entry.done
})

ipcMain.handle('art:image', async (_event, id: unknown, gameId: unknown): Promise<ArtImage | null> => {
  if (typeof gameId !== 'string') return null
  return artImageLimit(async () => {
    try {
      // Artwork handlers use the short-lived lookup, so a picture doesn't list the whole card again.
      const drive = await findArtDrive(id)
      const reader = drive && (await artReaderFor(drive))
      return reader ? await reader(gameId) : null
    } catch {
      return null
    }
  })
})

ipcMain.handle('art:reference', async (_event, id: unknown, gameId: unknown): Promise<ArtImage | null> => {
  if (typeof gameId !== 'string') return null
  try {
    const drive = await findArtDrive(id)
    if (!drive) return null
    const reference = referenceFor(drive.id, gameId)
    const url = reference && referenceAddress(reference.url)
    if (!url) return null
    const key = `${drive.id}\n${gameId}\n${url.href}`
    const cached = artReferenceCache.get(key)
    if (cached) {
      // Moves to the newest end, so the oldest is the one dropped.
      artReferenceCache.delete(key)
      artReferenceCache.set(key, cached)
      return cached
    }
    const image = await artReferenceLimit(() => fetchReference(url))
    if (image) {
      artReferenceCache.set(key, image)
      if (artReferenceCache.size > ART_CACHE_MAX) artReferenceCache.delete(artReferenceCache.keys().next().value!)
    }
    return image
  } catch {
    return null
  }
})

ipcMain.handle('art:open-reference', async (_event, id: unknown, gameId: unknown): Promise<void> => {
  if (typeof gameId !== 'string') return
  const drive = await findArtDrive(id)
  const reference = drive && referenceFor(drive.id, gameId)
  const url = reference && referenceAddress(reference.url)
  if (url) await shell.openExternal(url.href)
})

// Change one game's picture. The file is chosen in a dialog here; the window gets a token and sizes, never a path.
// The new picture is resized here (nativeImage) and kept in memory until it is applied or dropped.
const PICTURE_TOKENS = 4
const pendingPictures = new Map<string, { driveId: string; png: Buffer }>()

function keepPicture(driveId: string, png: Buffer): string {
  const token = randomBytes(12).toString('hex')
  pendingPictures.set(token, { driveId, png })
  if (pendingPictures.size > PICTURE_TOKENS) pendingPictures.delete(pendingPictures.keys().next().value!)
  return token
}

async function preparePicture(driveId: string, path: string): Promise<PickedPicture> {
  // lstat, not stat: a link is refused, so the file read is the file the person picked.
  const kind = await lstat(path).catch(() => null)
  const refused = pictureFileProblem(kind ? { isFile: kind.isFile(), isDirectory: kind.isDirectory(), isSymbolicLink: kind.isSymbolicLink() } : null)
  if (refused || !kind) return { problem: refused ?? "That file couldn't be opened, so nothing was changed." }
  if (kind.size > MAX_SOURCE_BYTES) return { problem: 'This picture is too big to use.' }
  const bytes = await readFile(path).catch(() => null)
  if (!bytes) return { problem: "That file couldn't be opened." }
  // Size and pixels are checked from the header first, so nothing huge is decoded.
  const check = checkSource(bytes)
  if (!check.ok) return { problem: check.reason }
  const header = readPictureHeader(bytes)
  const orientation = header && 'orientation' in header ? header.orientation : 1
  let image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return { problem: "This picture couldn't be opened." }
  let size = image.getSize()
  // A phone photo may be stored sideways with an EXIF orientation tag. Turn the pixels first, then resize.
  if (orientation !== 1) {
    const turned = orientPixels(image.toBitmap(), size.width, size.height, orientation)
    image = nativeImage.createFromBitmap(Buffer.from(turned.px), { width: turned.width, height: turned.height })
    size = { width: turned.width, height: turned.height }
    if (image.isEmpty()) return { problem: "This picture couldn't be turned, so it wasn't used." }
  }
  const to = fitWithin(size.width, size.height)
  const scaled = to.width === size.width && to.height === size.height ? image : image.resize({ width: to.width, height: to.height, quality: 'best' })
  const png = scaled.toPNG()
  if (pictureSize(png)?.type !== 'png') return { problem: 'This picture could not be prepared.' }
  return { token: keepPicture(driveId, png), from: { width: size.width, height: size.height }, to }
}

ipcMain.handle('art:pick-picture', async (event, id: unknown, gameId: unknown) => {
  if (typeof gameId !== 'string') return { problem: 'Choose a game first.' }
  const drive = await findDrive(id)
  if (!drive) return { problem: 'That card is not on the computer.' }
  const owner = BrowserWindow.fromWebContents(event.sender)
  const options: OpenDialogOptions = {
    title: 'Choose a picture',
    properties: ['openFile'],
    filters: [
      { name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] },
      { name: 'All files', extensions: ['*'] }
    ]
  }
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  const path = picked.filePaths[0]
  if (picked.canceled || !path) return null
  return preparePicture(drive.id, path)
})

// Files and folders dropped on a card's Games tab. The preload sends the paths; they are checked and kept in the main process.
ipcMain.handle('games:drop', async (_event, id: unknown, dropped: unknown): Promise<{ ok: true; files: number; leftOut: { reason: string; count: number }[] } | { ok: false; reason: string }> => {
  const list = parseDropPaths(dropped)
  if (!list.ok) return list
  const drive = await findDrive(id)
  if (!drive) return { ok: false, reason: 'That card is not on the computer.' }
  return stageDrop(drive, list.paths)
})

// A picture file dropped on a game. The preload reads the path from the dropped File; the window sends only the card and the game.
ipcMain.handle('art:drop-picture', async (_event, id: unknown, gameId: unknown, dropped: unknown): Promise<PickedPicture | null> => {
  if (typeof gameId !== 'string' || gameId.length === 0) return { problem: 'Choose a game first.' }
  const request = parseDrop(dropped)
  if (!request.ok) return { problem: request.reason }
  const drive = await findDrive(id)
  if (!drive) return { problem: 'That card is not on the computer.' }
  return preparePicture(drive.id, request.path)
})

// A screenshot as a game's picture. Only reads the screenshot; the window sends its number from the last scan and a mode.
// The new picture goes into the same token store as a picture from the computer, so the preview and apply below are shared.
async function prepareShotPicture(driveId: unknown, shotId: unknown, mode: unknown): Promise<PickedPicture> {
  const number = parseShotNumber(shotId)
  const chosen = parseArtMode(mode)
  if (number === null || chosen === null) return { problem: 'Choose a screenshot and a way to fit it first.' }
  const drive = await findDrive(driveId)
  const shot = drive ? shotForArt(drive.id, number) : null
  if (!drive || !shot) return { problem: 'That screenshot is no longer listed. Look for screenshots again.' }
  const bytes = await readShotBytes(drive, shot.path, MAX_SHOT_BYTES)
  if (!bytes) return { problem: "This screenshot couldn't be read, so nothing was changed." }
  const check = checkSource(bytes)
  if (!check.ok) return { problem: check.reason }
  const image = nativeImage.createFromBuffer(Buffer.from(bytes))
  if (image.isEmpty()) return { problem: "This screenshot couldn't be opened, so nothing was changed." }
  const size = image.getSize()
  const geometry = artGeometry(size.width, size.height, chosen)
  let next = image
  if (geometry.crop.width !== size.width || geometry.crop.height !== size.height) next = next.crop(geometry.crop)
  if (geometry.to.width !== geometry.crop.width || geometry.to.height !== geometry.crop.height) {
    next = next.resize({ width: geometry.to.width, height: geometry.to.height, quality: 'best' })
  }
  const png = next.toPNG()
  if (pictureSize(png)?.type !== 'png') return { problem: 'This picture could not be prepared.' }
  return { token: keepPicture(drive.id, png), from: { width: size.width, height: size.height }, to: geometry.to }
}

ipcMain.handle('art:shot-picture', (_event, id: unknown, shotId: unknown, mode: unknown) => prepareShotPicture(id, shotId, mode))

// Crops a game's existing picture. Only the game id and the box (numbers) come from the window. The picture is read
// from the card afresh; a missing or unreadable one is refused, never cropped. The result goes through the same
// preview and save as "Change picture", so Undo is the same.
/** The game's picture as the card shows it now, or null. Reads the card afresh. */
async function readGameArt(drive: Drive, gameId: string): Promise<ArtImage | null> {
  const reader = await artReaderFor(drive)
  return reader ? reader(gameId).catch(() => null) : null
}

async function prepareCroppedPicture(driveId: unknown, gameId: unknown, box: unknown): Promise<PickedPicture> {
  const drive = await findDrive(driveId)
  if (!drive || typeof gameId !== 'string') return { problem: 'Choose a game first.' }
  const image = await readGameArt(drive, gameId)
  if (!image) return { problem: "This picture is missing or can't be read, so nothing was cropped." }
  const decoded = nativeImage.createFromBuffer(Buffer.from(image.data))
  if (decoded.isEmpty()) return { problem: "This picture couldn't be opened, so nothing was cropped." }
  const size = decoded.getSize()
  const checked = checkCropBox(box, size.width, size.height)
  if (!checked.ok) return { problem: checked.reason }
  let next = decoded
  const { x, y, width, height } = checked.box
  if (width !== size.width || height !== size.height) next = next.crop({ x, y, width, height })
  const to = fitWithin(width, height)
  if (to.width !== width || to.height !== height) next = next.resize({ width: to.width, height: to.height, quality: 'best' })
  const png = next.toPNG()
  if (pictureSize(png)?.type !== 'png') return { problem: 'This picture could not be prepared.' }
  return { token: keepPicture(drive.id, png), from: { width: size.width, height: size.height }, to }
}

ipcMain.handle('art:crop-picture', (_event, id: unknown, gameId: unknown, box: unknown) => prepareCroppedPicture(id, gameId, box))
// The screen size this card's files in use drive, or null. Reads only; the window shows it with its reason.
ipcMain.handle('art:screen-size', async (_event, id: unknown): Promise<{ width: number; height: number } | null> => {
  const drive = await findDrive(id)
  const boot = drive ? await findBootPartition(drive).catch(() => undefined) : undefined
  return boot?.mountPath ? await cardScreenSize(boot.mountPath).catch(() => null) : null
})

ipcMain.handle('art:crop-preset', async (_event, id: unknown, gameId: unknown, preset: unknown) => {
  const chosen = parseCropPreset(preset)
  const drive = await findDrive(id)
  const image = drive && chosen && typeof gameId === 'string' ? await readGameArt(drive, gameId) : null
  if (!image || !chosen) return null
  const size = nativeImage.createFromBuffer(Buffer.from(image.data)).getSize()
  return size.width > 0 && size.height > 0 ? presetBox(chosen, size.width, size.height) : null
})

ipcMain.handle('art:picture-preview', async (_event, id: unknown, gameId: unknown, token: unknown) => {
  const drive = await findDrive(id)
  const pending = typeof token === 'string' ? pendingPictures.get(token) : undefined
  if (!drive || !pending || pending.driveId !== drive.id) return { ok: false, reason: 'Choose a picture first.' }
  const request = parsePictureRequest({ gameId }, false)
  if (!request.ok) return { ok: false, reason: request.reason }
  const result = await previewPictureChange(drive, request.value, pending.png)
  if (!result.ok) return result
  return { ...result, newImage: { type: 'image/png' as const, data: new Uint8Array(pending.png) } }
})

ipcMain.handle('art:picture-apply', async (_event, id: unknown, gameId: unknown, version: unknown, token: unknown): Promise<ArtPictureOutcome> => {
  // Shares the busy flag with apply, undo and backup, and claims it before the first await.
  if (!claimApp()) return { status: 'failed', reason: 'Another change is running on this computer. Nothing was changed. Try again in a moment.' }
  let touched: string | null = null
  try {
    if (await writeBlocked(id)) return { status: 'failed', reason: BLOCK_SENTENCE }
    const drive = await findDrive(id)
    const pending = typeof token === 'string' ? pendingPictures.get(token) : undefined
    if (!drive || !pending || pending.driveId !== drive.id) return { status: 'failed', reason: 'Choose a picture first.' }
    touched = drive.id
    const outcome = await applyPictureChange(drive, { gameId, version }, pending.png)
    if (outcome.status === 'done' || outcome.status === 'partly') pendingPictures.delete(token as string)
    // Every outcome that got as far as writing is recorded in the repair ledger, including a stop part way.
    const result = outcome.status === 'done' ? 'done' : outcome.status === 'partly' ? 'partly' : 'failed'
    const reason = outcome.status === 'failed' || outcome.status === 'partly' ? outcome.reason : outcome.status === 'changed' ? 'The list changed after the preview.' : undefined
    const name = typeof gameId === 'string' ? gameId.split('/').slice(1).join('/') : ''
    await recordEntry(drive, vaultFor(drive), 'repair', `Change picture: ${name}`, result, [{ name: cardName(String(gameId)) }], { reason })
    return outcome
  } catch {
    return { status: 'failed', reason: 'The change could not be saved. Nothing was written.' }
  } finally {
    if (touched) forgetArt(touched, false)
    releaseApp()
  }
})

// Cheats. The window names a card and a game. Lists are worked out again here, and only https addresses in the Libretro folder are read.
ipcMain.handle('cheats:read', async (_event, id: unknown, gameId: unknown): Promise<GameCheats | null> => {
  if (typeof gameId !== 'string') return null
  const drive = await findDrive(id)
  return drive ? readGameCheats(drive, gameId) : null
})

ipcMain.handle('cheats:list', async (_event, id: unknown, gameId: unknown, index: unknown) => {
  if (typeof gameId !== 'string' || typeof index !== 'number' || !Number.isInteger(index) || index < 0) return null
  try {
    const drive = await findDrive(id)
    if (!drive) return null
    const cheats = await readGameCheats(drive, gameId)
    const ref = cheats?.lists[index]
    const url = ref && cheatAddress(ref.url)
    return url ? await fetchCheatList(url) : null
  } catch {
    return null
  }
})

ipcMain.handle('cheats:check', (_event, consoleFolder: unknown, typed: unknown) =>
  checkCode(typeof consoleFolder === 'string' ? consoleFolder : '', typeof typed === 'string' ? typed : '')
)

ipcMain.handle('cheats:folders', (): string[] => allConsoles().map((c) => c.folder).filter((folder) => hasCheatIndex(folder)))

// Saving shares the busy flag with apply, undo and backup, so a cheat file is never written while files are being moved.
ipcMain.handle('cheats:save', async (_event, id: unknown, gameId: unknown, codes: unknown, version: unknown): Promise<CheatSaveOutcome> => {
  if (!claimApp()) return { status: 'failed', reason: 'other' }
  try {
    if (await writeBlocked(id)) return { status: 'failed', reason: 'card-file-list' }
    if (typeof gameId !== 'string' || (version !== null && typeof version !== 'string')) return { status: 'failed', reason: 'invalid' }
    const drive = await findDrive(id)
    if (!drive) return { status: 'failed', reason: 'card-removed' }
    // saveGameCheats checks the codes itself; nothing here is trusted.
    return await saveCheatsAndRecord(drive, vaultFor(drive), gameId, codes as CheatCode[], version as string | null)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    releaseApp()
  }
})

registerThemeHandlers()
registerHelpLevelHandlers()
registerComputerRegion()
registerSafeFilesHandlers()

ipcMain.handle('links:project', () => shell.openExternal(SITE))
// Outside links from the Help tab. Only the allow list in src/core/help.ts can open (src/main/help-outside.ts).
ipcMain.handle('help:outside', (_event, url: unknown) => openHelpLink(url))
ipcMain.handle('links:handheld-app', () => shell.openExternal(handheldSourceUrl(__BUILD_COMMIT__)))
// macOS: the Removable Volumes page. The address is a constant; the window sends nothing.
ipcMain.handle('links:removable-settings', () => shell.openExternal(REMOVABLE_SETTINGS_URL))
// The window sends field texts only. The address is built in src/main/device-report.ts from a fixed base.
ipcMain.handle('links:report-device', (_event, fields: unknown) => openDeviceForm(fields, (url) => shell.openExternal(url)))
// Names of this computer (kept out of the report text) and the app version.
ipcMain.handle('links:device-context', () => ({
  privateWords: privateWordsFrom({ username: userInfo().username, hostname: hostname(), home: homedir() }),
  appVersion: app.getVersion()
}))

// Move to a new system. The flow's handlers share the busy flag above, so no copy, backup or write can overlap another.
const moveHost: MoveHost = {
  findCard: (id) => findRawDrive(id),
  findBackupDrive: (id) => findDrive(id),
  writeBlocked: cardWriteBlocked,
  claimBusy: () => {
    if (!claimApp()) return false
    return true
  },
  releaseBusy: () => {
    releaseApp()
  },
  vaultFor: (drive) => vaultFor(drive)
}
const move = registerMoveHandlers(moveHost, join(import.meta.dirname, 'helper.js'))
// The games-card formatter shares the move flow's busy flag through the same host.
registerFormatHandlers(moveHost, join(import.meta.dirname, 'helper.js'))

// Set up my new cards: the guided steps. The copy of the old card goes to the backup folder the person chose; the saved
// steps go to the app's data folder. Only card ids come from the window. They share the busy flag above.
const newCardsReal: NewCardsHost = {
  findCard: (id) => findRawDrive(id),
  writeBlocked: cardWriteBlocked,
  claimBusy: moveHost.claimBusy,
  releaseBusy: moveHost.releaseBusy,
  dataFolder: () => app.getPath('userData'),
  copiesFolder: () => currentVault(),
  afterWrite: async (before, after) => {
    const vault = moveHost.vaultFor(before)
    if (vault) await linkAfterWrite(vault, before, after)
  },
  freeBytes: (folder) => freeBytesOf(folder),
  context: () => ({ minSystemBytes: Math.min(...SYSTEMS.map((s) => s.minCardBytes)), minGamesBytes: Math.min(...SYSTEMS.map((s) => s.minCardBytes)) }),
  work: makeRealWork({
    platform: process.platform,
    helper: { platform: process.platform, execPath: process.execPath, helperPath: join(import.meta.dirname, 'helper.js') },
    minCardBytes: Math.min(...SYSTEMS.map((s) => s.minCardBytes)),
    // The card was formatted: the write gate's stored check for it no longer describes it.
    afterFormat: (drive) => forgetCardCheck(drive, moveHost.vaultFor(drive)),
    afterStep: (step) => recordSetUpStep(step),
    computerFolders: [app.getPath('home'), app.getPath('documents'), app.getPath('desktop'), app.getPath('downloads')],
    dataFolder: app.getPath('userData')
  })
}
// The practice cards: files in the app's temporary folder. Same steps and saved-state code; no drive, no helper.
const practiceFolder = practiceFolderOf(app.getPath('temp'))
const pulledPractice = new Set<string>()
const newCardsPractice: NewCardsHost = {
  practice: true,
  findCard: async (id) => (pulledPractice.has(id) ? null : practiceDrive(id)),
  writeBlocked: async () => false,
  claimBusy: moveHost.claimBusy,
  releaseBusy: moveHost.releaseBusy,
  dataFolder: () => practiceFolder,
  copiesFolder: () => practiceFolder,
  freeBytes: (folder) => freeBytesOf(folder),
  context: () => PRACTICE_CONTEXT,
  togglePulled: (id) => {
    if (pulledPractice.has(id)) pulledPractice.delete(id)
    else pulledPractice.add(id)
  },
  work: makePracticeWork(practiceFolder, (id) => pulledPractice.has(id))
}
registerNewCardsHandlers(newCardsReal, newCardsPractice)
// Two cards at once: the same real host, plus the drive listing the pair needs to prove two cards different.
registerPairHandlers({ ...newCardsReal, listDrives: () => listDrives() }, createPair)

// The Saves tab: copies of saves on this computer, and putting them back. They share the busy flag above.
registerSaveHandlers({
  findDrive: (id) => findDrive(id),
  writeBlocked: cardWriteBlocked,
  vaultFor: (drive) => vaultFor(drive),
  claimBusy: () => {
    if (!claimApp()) return false
    return true
  },
  releaseBusy: () => {
    releaseApp()
  },
  isBusy: (cardId) => cardBusy(cardId)
})

// Games that won't start, the handheld helper, Last Played, Play and the repair ledger. They share the busy flag above.
registerHandheld({
  findDrive: (id) => findDrive(id),
  writeBlocked: cardWriteBlocked,
  vaultFor: (drive) => vaultFor(drive),
  claimBusy: () => {
    if (!claimApp()) return false
    return true
  },
  releaseBusy: () => {
    releaseApp()
  }
})

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    title: 'RetroMaxxed',
    autoHideMenuBar: true,
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  // Closing while files are moving would leave the card half-changed, so the app asks first: keep going, or stop at the
  // end of the file in hand and quit. Files already copied stay on the card.
  window.on('close', (event) => {
    const busy = appBusy()
    if (!busy) return
    event.preventDefault()
    // A system quit does not wait for a person: askToQuitForSystem() stops the work and quits.
    if (systemQuit || stoppingForQuit || askingToQuit) return
    void askStopOrKeepGoing(window)
  })
  watchWindow(window, cleanupBlocked)
  window.webContents.once('did-finish-load', () => runForcedCrash(window))
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

/** Set when the system asks the app to quit with a terminate or hangup signal. */
let systemQuit = false
/** Set once the person chose "Stop and quit": the work is stopped, then the app quits. */
let stoppingForQuit = false
/** True while the question is on screen, so a second close does not ask again. */
let askingToQuit = false

/**
 * Asks in plain words while work is running. "Keep going" leaves everything as it is. "Stop and quit" stops the work at
 * the end of the file in hand, then quits. What was copied stays on the card, and the rest can be copied later.
 */
async function askStopOrKeepGoing(window: BrowserWindow): Promise<void> {
  askingToQuit = true
  try {
    const working = (await cardsBeingWorked()).join(', ')
    if (!toolsRunning()) {
      // Writing a whole card, a backup or a move: cutting it off could leave a card that doesn't start, so it is finished.
      const wait = await dialog.showMessageBox(window, {
        type: 'question',
        message: 'A card is still being worked on.',
        detail: `Still being worked on: ${working}. Stopping in the middle could leave the card half done. The app can close by itself as soon as it is finished.`,
        buttons: ['Keep going', 'Quit when finished'],
        defaultId: 0,
        cancelId: 0
      })
      if (wait.response === 1) stopAndQuit()
      return
    }
    const choice = await dialog.showMessageBox(window, {
      type: 'question',
      message: 'Files are still being copied.',
      detail: `Still being worked on: ${working}. Keep going, or stop and quit? Files already copied stay on the card. The rest can be copied later.`,
      buttons: ['Keep going', 'Stop and quit'],
      defaultId: 0,
      cancelId: 0
    })
    if (choice.response === 1) stopAndQuit()
  } finally {
    askingToQuit = false
  }
}

/** Stops the running work, waits until nothing is written (the file in hand finishes), then quits. */
function stopAndQuit(): void {
  if (stoppingForQuit) return
  stoppingForQuit = true
  cancelAllTools()
  const timer = setInterval(() => {
    if (appLocks.busy() || toolsRunning() || isFlashRunning()) return
    clearInterval(timer)
    app.quit()
  }, 250)
}

/**
 * The system asks the app to quit. With nothing being written it quits at once. While a card is being written it waits for
 * the current file to finish (the busy flag clears only then), and quits after that. It never shows a question, so the
 * shutdown is not held up by a dialog.
 */
function askToQuitForSystem(): void {
  if (systemQuit) return
  systemQuit = true
  if (!appBusy()) {
    app.quit()
    return
  }
  // The work is stopped at its next file, so a shutdown is not held up by a long copy.
  stopAndQuit()
}
process.on('SIGTERM', askToQuitForSystem)
process.on('SIGHUP', askToQuitForSystem)

/**
 * True when no card job, change plan, reading check, compare, tool, move step or flash is running. The update check and
 * its install wait for this. Open previews in the tool maps are not counted: nothing is written until an apply, and an
 * apply takes the busy flag, so they cannot change a card on their own.
 */
function updateIsFree(): boolean {
  return !appBusy() && storedPlan === null && checkStop === null && compareRun === null && runningArtCheck === null && !toolsRunning() && !handheldChecking() && !moveReading() && !isFlashRunning()
}

// Where settings live is set before the lock (which uses the user data folder) and before any window.
applySettingsPlace()

// One window at a time. A second start brings the first one forward and exits.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()
app.on('second-instance', () => {
  // The first window is brought back however it is: hidden, minimised, or closed while the app keeps running (macOS).
  const windows = BrowserWindow.getAllWindows()
  const steps = secondStartSteps(
    windows.map((w) => ({ destroyed: w.isDestroyed(), minimized: w.isMinimized(), visible: w.isVisible() })),
    process.platform,
    app.isReady()
  )
  const window = windows.find((w) => !w.isDestroyed())
  for (const step of steps) {
    if (step === 'create-window') createWindow()
    else if (!window) continue
    else if (step === 'restore') window.restore()
    else if (step === 'show') window.show()
    else if (step === 'focus') window.focus()
    else if (step === 'steal-focus') app.focus({ steal: true })
  }
})

// A crash note is written for any error nothing else caught. Installed before the app is ready, so an early error is caught too.
installCrashGuard(cleanupBlocked)

/** Whether the card's last change was finished. Reads the change log only; a busy app or no card gives "could not be checked". */
async function changeSentenceForBanner(): Promise<string> {
  let interrupted = 0
  let checked = 0
  if (!appBusy()) {
    for (const drive of await findCards().catch((): Drive[] => [])) {
      const result = await checkChanges(await withGamesPartition(drive)).catch(() => null)
      if (result) {
        checked++
        interrupted += result.interrupted.length
      }
    }
  }
  return changeSentence(checked > 0 ? interrupted : null)
}

void app.whenReady().then(() => {
  if (!gotLock) return
  // Handlers first: every window, the self-check's too, asks for the update state as soon as it loads.
  registerUpdateHandlers()
  registerCrashHandlers(cleanupBlocked, changeSentenceForBanner)
  registerSettingsPlaceHandlers()
  if (runSelfCheckIfRequested()) return
  // The answer to the first question is read before any card can be asked for.
  loadHelpLevel()
  // The theme is set before the window exists, so the first paint already uses it.
  applySavedTheme()
  createWindow()
  // An update install never starts while anything is written, read for a check, moved, flashed or planned.
  void startUpdateChecks(updateIsFree)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Removes the sample's and practice's temporary folders once. The flag stops the second quit from waiting again.
let cleanedUp = false
app.on('will-quit', (event) => {
  if (cleanedUp) return
  cleanedUp = true
  const folders = [sampleFolder, sampleBackupFolder].filter((f): f is string => f !== null)
  sampleFolder = null
  sampleBackupFolder = null
  sampleDrive = null
  event.preventDefault()
  void Promise.allSettled([...folders.map((f) => rm(f, { recursive: true, force: true })), move.cleanup()]).finally(() => {
    // Electron ignores a second app.quit() while this quit is still in progress, so the app stayed open with no window.
    // The update-on-quit step runs here first (what the 'quit' listener would have done), then app.exit ends the process.
    onAppQuit(0)
    app.exit(0)
  })
})
