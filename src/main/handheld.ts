import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell, type IpcMainInvokeEvent, type NativeImage, type OpenDialogOptions, type SaveDialogOptions, type WebContents } from 'electron'
import { lstat, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { applyGameFix } from '../core/game-fix'
import { registerRecipeIpc } from './fix-recipe-ipc'
import { duplicateChoicesFor } from './computer-region'
import { validChosenDuplicates } from '../core/duplicate-choices'
import { checkGamesWithStats } from '../core/game-check'
import { cleanLastPlayed, planLastPlayed } from '../core/last-played'
import { buildMenuCsv, readMenuStats } from '../core/menu-stats'
import { isOnCard, writeExportFile } from '../core/library-export'
import { allConsoles, consoleInfo, consoleName } from '../core/consoles'
import { countKidGames, kidSaveRefusal, type KidGamesCount } from '../core/kid-mode'
import { readConsoleCores, saveConsoleCores, type ConsoleCoresRead } from '../core/console-cores-card'
import { readButtonLayouts, saveButtonLayouts, type ButtonLayoutsRead } from '../core/button-layouts-card'
import { readBorderPicture, readBorders, recordBorderCheck, saveBorder, type BorderContext, type BorderPick, type BordersRead } from '../core/border-card'
import { borderScreenOf, borderShapeOf, checkBorder, MAX_BORDER_BYTES, BORDER_CORES, BORDER_SCREENS, type BorderCore, type BorderScreen, type BorderShape, type DecodedPicture } from '../core/border'
import { cardScreenSize } from '../core/card-screen'
import { checkLine, type LayoutLine } from '../core/button-layouts'
import { readFacts } from '../core/handheld-facts'
import { addBackground, HELPER_FILE, installHelper, isZoneName, readConsoleMenu, readHandheld, readHandheldReport, readWifiCheck, removeBackground, requestRemoval, saveConsoleMenu, saveSettings, type ConsoleMenuStatus } from '../core/handheld'
import type { GameCheckReport, GameFix, HandheldSettings } from '../core/handheld-types'
import { lastPlayedByGame, playReport, readPlays, suggestNext, writeBadges, writeSuggestions } from '../core/play'
import { nextQuestion, playedGames, readQuestions, recordAnswer, withCard, withSwitch, writeQuestions, type QuestionChoice } from '../core/play-questions'
import { readLibrary } from '../core/library'
import { stripExtension } from '../core/listing'
import { readLedger } from '../core/ledger'
import { readAsks, setAsk } from '../core/clock-asks'
import { fingerprintOf } from '../core/save-vault'
import { assertNoFlash } from '../core/flash/lock'
import { findBootPartition, gamesPartitions, withGamesPartition } from '../core/scan'
import type { BackupProgress, Drive } from '../core/types'
import { cardName, recordEntry, undoAndRecord } from './record'

/** The clock questions this computer has been told not to ask again, one file in the app's data folder. */
function clockAsksFile(): string {
  return join(app.getPath('userData'), 'clock-asks.json')
}

/** Cards where the person chose "Not for this card" on the Saves tab's save-setting line. The app's data folder, never the card. */
function autosaveAsksFile(): string {
  return join(app.getPath('userData'), 'autosave-asks.json')
}

/** What the Tools menu on the handheld calls the handheld app: the file name without ".sh". Never copied by hand. */
export const TOOL_NAME = HELPER_FILE.replace(/\.sh$/i, '')
import type { Busy, PictureOutcome, PlayQuestion, ProblemRow, ProblemsCheck, ProblemsFix, PlaysSync, ProblemsReport } from '../preload/handheld-api'
import { currentHelpLevel } from './help-level'
import { AUTOSAVE_WORDS, autosaveLineShown, isAutosaveValue } from '../core/autosave-offer'

/*
 * Every handler for the Problems, Handheld, Play and Repairs screens. Registered by one call from index.ts.
 * Each one looks the card up again, and each write holds the shared busy flag from before its first await
 * until it ends, and checks assertNoFlash first. Every change is written to the repair ledger. The window only
 * ever gets names, text and outcomes: never a path.
 */

export interface HandheldDeps {
  /** A fresh lookup of the card, with its games partition chosen the same way as the rest of the app. */
  findDrive(id: unknown): Promise<Drive | null>
  /** The same lookup for handlers that only read; it may reuse a list a few seconds old. Writers never use it. */
  readDrive(id: unknown): Promise<Drive | null>
  /** True when the card's file-list check says don't write. Every change to the card asks it first. */
  writeBlocked(drive: Drive): Promise<boolean>
  /** The computer's folder for this card's ledger copy and backups. */
  vaultFor(drive: Drive): string | null
  /** Sets the shared busy flag. Returns false when another job holds it. Must be called before any await. */
  claimBusy(): boolean
  releaseBusy(): void
}

const FIX_KINDS = new Set(['switch-emulator', 'fix-track-names', 'move-to-folder', 'set-aside'])
const SETTING_KEYS = ['startupVolume', 'startupBrightness', 'timeZone', 'backgrounds', 'screensaver', 'recordGames', 'saveCopies', 'setClock'] as const
const PICTURE_ID = /^bg-[0-9a-f]{12}-[A-Za-z0-9_-]{0,40}\.(png|jpg)$/
const MAX_PICTURE_BYTES = 2 * 1024 * 1024
const MAX_SOURCE_BYTES = 25 * 1024 * 1024
const SCREEN_WIDTH = 640
const SCREEN_HEIGHT = 480
const PROGRESS_GAP_MS = 100
const MAX_IDS = 5000
const RECENT_PICKS = 30

/** Shared with nothing else: one check at a time, and its stop button. */
let checkRun: { driveId: string | null; controller: AbortController } | null = null
/** True while a card check runs. The update check waits for it. */
export function handheldChecking(): boolean {
  return checkRun !== null
}
/** Games offered recently, per card, so "Another one" doesn't repeat itself. */
const recentPicks = new Map<string, string[]>()

type Failed = { status: 'failed'; reason: 'other' }

/**
 * Runs one write under the busy flag. The flag is taken synchronously, before any await. A write that finds a flash
 * running, or that throws, is reported as busy or failed rather than crashing the window.
 */
async function locked<R>(deps: HandheldDeps, task: () => Promise<R>): Promise<R | Busy | Failed> {
  if (!deps.claimBusy()) return { status: 'busy' }
  try {
    assertNoFlash()
    return await task()
  } catch (error) {
    if (error instanceof Error && error.name === 'FlashBusyError') return { status: 'busy' }
    return { status: 'failed', reason: 'other' }
  } finally {
    deps.releaseBusy()
  }
}

function progressSender(sender: WebContents, channel: string) {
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

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_IDS && value.every((id) => typeof id === 'string')
}

function isFix(value: unknown): value is GameFix {
  if (typeof value !== 'object' || value === null) return false
  const fix = value as { id?: unknown; kind?: unknown; label?: unknown }
  return typeof fix.id === 'string' && fix.id.length <= 200 && typeof fix.kind === 'string' && FIX_KINDS.has(fix.kind) && typeof fix.label === 'string'
}

function isSettings(value: unknown): value is HandheldSettings {
  if (typeof value !== 'object' || value === null) return false
  const s = value as Record<string, unknown>
  const volumeOk = s.startupVolume === null || (typeof s.startupVolume === 'number' && Number.isInteger(s.startupVolume) && s.startupVolume >= 0 && s.startupVolume <= 100)
  const brightnessOk = s.startupBrightness === undefined || s.startupBrightness === null || (typeof s.startupBrightness === 'number' && Number.isInteger(s.startupBrightness) && s.startupBrightness >= 20 && s.startupBrightness <= 100)
  const zoneOk = s.timeZone === null || isZoneName(s.timeZone)
  return volumeOk && brightnessOk && zoneOk && (s.backgrounds === 'off' || s.backgrounds === 'every-start' || s.backgrounds === 'every-day') && typeof s.screensaver === 'boolean' && typeof s.recordGames === 'boolean' && typeof s.saveCopies === 'boolean' && typeof s.setClock === 'boolean'
}

/** The console a game id belongs to: the first path part that is a known console folder. */
function consoleOf(gameId: string): { folder: string; name: string } {
  for (const part of gameId.split('/')) {
    if (consoleInfo(part)) return { folder: part, name: consoleName(part) }
  }
  return { folder: '', name: 'Other' }
}

function titleOf(gameId: string): string {
  return (gameId.split('/').pop() ?? gameId).replace(/\.[^.]*$/, '')
}

/* ---- Problems ---- */

/** The checker's report, with each game's console and title worked out for the screen. */
function withConsoles(report: GameCheckReport): ProblemsReport {
  const problems: ProblemRow[] = report.problems.map((problem) => {
    const where = consoleOf(problem.gameId)
    return { ...problem, title: titleOf(problem.gameId), consoleFolder: where.folder, consoleName: where.name }
  })
  return { checked: report.checked, problems, recording: report.recording, notes: report.notes }
}

/* ---- Picture handling ---- */

/**
 * Lays a picture over black, so a see-through part comes out black rather than whatever colour its hidden pixels had.
 * JPEG has no transparency, so this must happen before saving. Electron's bitmap is 32-bit BGRA.
 */
function onBlack(image: NativeImage): NativeImage {
  const { width, height } = image.getSize()
  const pixels = Buffer.from(image.toBitmap())
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]! / 255
    pixels[i] = Math.round(pixels[i]! * alpha)
    pixels[i + 1] = Math.round(pixels[i + 1]! * alpha)
    pixels[i + 2] = Math.round(pixels[i + 2]! * alpha)
    pixels[i + 3] = 255
  }
  return nativeImage.createFromBitmap(pixels, { width, height })
}

/** Crops a picture to fill the screen and returns it as a JPEG under the size limit, or null. */
function fitToScreen(source: Buffer): Buffer | null {
  const image = nativeImage.createFromBuffer(source)
  if (image.isEmpty()) return null
  const { width, height } = image.getSize()
  if (width <= 0 || height <= 0) return null
  const scale = Math.max(SCREEN_WIDTH / width, SCREEN_HEIGHT / height)
  const w = Math.max(SCREEN_WIDTH, Math.round(width * scale))
  const h = Math.max(SCREEN_HEIGHT, Math.round(height * scale))
  const cropped = onBlack(
    image
      .resize({ width: w, height: h, quality: 'best' })
      .crop({ x: Math.floor((w - SCREEN_WIDTH) / 2), y: Math.floor((h - SCREEN_HEIGHT) / 2), width: SCREEN_WIDTH, height: SCREEN_HEIGHT })
  )
  for (const quality of [90, 75, 60]) {
    const jpeg = cropped.toJPEG(quality)
    if (jpeg.length <= MAX_PICTURE_BYTES) return jpeg
  }
  return null
}

function pictureKindOf(bytes: Uint8Array): 'image/png' | 'image/jpeg' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  return null
}

/** The games partition's folder for a card, or null. Used only to read thumbnails. */
async function gamesRoot(drive: Drive): Promise<string | null> {
  const partitions = gamesPartitions(await withGamesPartition(drive))
  return partitions.length === 1 ? partitions[0]!.mountPath ?? null : null
}

/** Finds the ledger copy kept on this computer for a card, and opens it. Falls back to the folder. */
async function openComputerCopy(vault: string, text: string): Promise<void> {
  const cardId = /^Card ID: ([0-9a-f]{8})\r?$/m.exec(text)?.[1] ?? null
  const entries = await readdir(vault, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const file = join(vault, entry.name, 'repairs.txt')
    const copy = await readFile(file, 'utf8').catch(() => null)
    if (copy === null) continue
    if (copy === text || (cardId !== null && copy.includes(`Card ID: ${cardId}`))) {
      await shell.openPath(file)
      return
    }
  }
  await mkdir(vault, { recursive: true })
  await shell.openPath(vault)
}

export function registerHandheld(deps: HandheldDeps): void {
  /* -- Problems -- */

  ipcMain.handle('problems:check', async (event: IpcMainInvokeEvent, id: unknown, deep: unknown): Promise<ProblemsCheck | null> => {
    if (checkRun) return { status: 'busy' }
    const controller = new AbortController()
    checkRun = { driveId: null, controller }
    const progress = progressSender(event.sender, 'problems:progress')
    try {
      const drive = await deps.findDrive(id)
      if (!drive) return { status: 'card-removed' }
      checkRun.driveId = drive.id
      const stats = await checkGamesWithStats(drive, { deep: deep === true, signal: controller.signal, onProgress: progress.send })
      return { status: 'done', report: withConsoles(stats.report), stopped: controller.signal.aborted }
    } catch {
      // A check that breaks is not a missing card. Only a card that really isn't there reads as removed.
      return { status: 'failed' }
    } finally {
      progress.flush()
      checkRun = null
    }
  })

  ipcMain.handle('problems:cancel', (): boolean => {
    if (!checkRun) return false
    checkRun.controller.abort()
    return true
  })

  ipcMain.handle('problems:fix', (_event, id: unknown, gameId: unknown, fix: unknown, deep: unknown): Promise<ProblemsFix | null> => {
    if (typeof gameId !== 'string' || gameId.length > 1000 || !isFix(fix)) throw new Error('Invalid fix')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return { status: 'failed', reason: 'card-removed' }
      const outcome = await applyGameFix(drive, gameId, fix, { deep: deep === true })
      // A fix that is no longer offered changed nothing, so there is nothing to record.
      if (outcome.status !== 'changed') {
        const result = outcome.status === 'done' ? 'done' : 'failed'
        await recordEntry(drive, deps.vaultFor(drive), 'repair', `${fix.label}: ${titleOf(gameId)}`, result, [{ name: cardName(gameId), console: consoleOf(gameId).name }], {
          undo: outcome.status === 'done' && outcome.undoId ? outcome.undoId : undefined
        })
      }
      return outcome
    })
  })

  registerRecipeIpc({
    findDrive: deps.findDrive,
    writeBlocked: deps.writeBlocked,
    vaultFor: deps.vaultFor,
    run: (task) => locked(deps, task),
    titleOf,
    consoleOf
  })

  ipcMain.handle('repairs:undo', (_event, id: unknown, changeId: unknown) => {
    if (typeof changeId !== 'string' || changeId.length > 200) throw new Error('Invalid change')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      return undoAndRecord(drive, deps.vaultFor(drive), changeId, () => {})
    })
  })

  /* -- Menu counts (play stats) -- */

  ipcMain.handle('menustats:read', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    return drive ? readMenuStats(drive) : null
  })

  /** Reads the menu's counts and saves them as CSV to a folder the person picks. The card is only read. */
  ipcMain.handle('menustats:save', async (event: IpcMainInvokeEvent, id: unknown) => {
    const drive = await deps.findDrive(id)
    if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
    if (!drive) return { status: 'failed', reason: 'card-removed' }
    const stats = await readMenuStats(drive)
    if (!stats) return { status: 'failed', reason: 'other' }
    if (stats.rows.length === 0) return { status: 'nothing' }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: SaveDialogOptions = {
      title: 'Save play counts',
      defaultPath: 'menu-play-counts.csv',
      filters: [{ name: 'Spreadsheet', extensions: ['csv'] }]
    }
    const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) return { status: 'cancelled' }
    if (isOnCard(picked.filePath, drive)) return { status: 'failed', reason: 'on-card' }
    try {
      await writeExportFile(picked.filePath, Buffer.from(buildMenuCsv(stats.rows), 'utf8'))
    } catch {
      return { status: 'failed', reason: 'write' }
    }
    return { status: 'saved', games: stats.rows.length }
  })

  /* -- Last played -- */

  ipcMain.handle('lastplayed:plan', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    return drive ? planLastPlayed(drive) : null
  })

  ipcMain.handle('lastplayed:clean', (_event, id: unknown, gameIds: unknown, version: unknown) => {
    if (!(gameIds === 'all-not-recorded' || isIdList(gameIds)) || typeof version !== 'string') throw new Error('Invalid list')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      // The games cleared are listed by name, including when the choice was "all not recorded here".
      const listed = gameIds === 'all-not-recorded'
        ? (await planLastPlayed(drive)).games.filter((g) => !g.recordedHere).map((g) => g.gameId)
        : gameIds
      const outcome = await cleanLastPlayed(drive, gameIds, version)
      if (outcome.status !== 'changed') {
        const ids = listed
        const title = `Cleared Last Played for ${ids.length} ${ids.length === 1 ? 'game' : 'games'}`
        await recordEntry(
          drive,
          deps.vaultFor(drive),
          'repair',
          title,
          outcome.status === 'done' ? 'done' : 'failed',
          ids.map((gameId) => ({ name: cardName(gameId), console: consoleOf(gameId).name })),
          { undo: outcome.status === 'done' && outcome.undoId ? outcome.undoId : undefined }
        )
      }
      return outcome
    })
  })

  /* -- Handheld -- */

  ipcMain.handle('handheld:tool-name', (): string => TOOL_NAME)
  // "Don't ask for this card": kept in the app's data folder on this computer, keyed by the card's sizes. Never on the card.
  ipcMain.handle('handheld:clock-ask-get', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    if (!drive) return null
    const fingerprint = fingerprintOf(drive)
    // Runs as soon as a card is opened, so it must never write to it: no themes refresh, no busy flag.
    const { helper, settings } = await readHandheld(drive, { refreshThemes: false })
    const card = { helperOnCard: helper !== 'not-installed', setClock: settings.setClock, timeZone: settings.timeZone }
    if (fingerprint === null) return { remembered: false, dontAsk: false, card }
    const off = await readAsks(clockAsksFile())
    return { remembered: true, dontAsk: off.has(fingerprint), card }
  })
  ipcMain.handle('handheld:clock-ask-set', async (_event, id: unknown, dontAsk: unknown) => {
    if (typeof dontAsk !== 'boolean') throw new Error('Invalid choice')
    const drive = await deps.findDrive(id)
    if (!drive) return null
    const fingerprint = fingerprintOf(drive)
    if (fingerprint === null) return null
    await setAsk(clockAsksFile(), fingerprint, dontAsk)
    return true
  })

  ipcMain.handle('handheld:read', (_event, id: unknown) => {
    // Reading keeps the themes list on the card up to date, so it takes the flag too.
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      return drive ? readHandheld(drive) : null
    })
  })

  // The Wi-Fi check only reads two small files, so it does not take the busy flag.
  ipcMain.handle('handheld:wifi', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    return drive ? readWifiCheck(drive) : null
  })

  // The facts file only reads two small things on the card, so it does not take the busy flag.
  ipcMain.handle('handheld:facts', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    return drive ? readFacts(drive) : null
  })

  // The save setting comes only with a yes to the install: null (not now, or a choice already on the card) writes nothing.
  ipcMain.handle('handheld:install', (_event, id: unknown, autosave: unknown = null) => {
    if (autosave !== null && !isAutosaveValue(autosave)) throw new Error('Invalid choice')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const outcome = await installHelper(drive, currentHelpLevel(), autosave)
      if (outcome.status !== 'changed') {
        await recordEntry(
          drive,
          deps.vaultFor(drive),
          'helper',
          autosave === null ? 'Added the handheld app to this card' : `Added the handheld app to this card, and set in-game saves to ${AUTOSAVE_WORDS[autosave]}`,
          outcome.status === 'done' ? 'done' : 'failed',
          [{ name: cardName(`tools/${HELPER_FILE}`) }, { name: cardName('rk3326-studio/settings.conf') }]
        )
      }
      return outcome
    })
  })

  // The Saves tab's quiet line (#383): only when the card's own report says saves are written on closing, and only
  // until "Not for this card" for this card. Reads the card and the app's data; never writes to the card.
  ipcMain.handle('handheld:autosave-offer', async (_event, id: unknown): Promise<{ show: boolean } | null> => {
    const drive = await deps.findDrive(id)
    if (!drive) return null
    const report = await readHandheldReport(drive)
    const fingerprint = fingerprintOf(drive)
    const dismissed = fingerprint !== null && (await readAsks(autosaveAsksFile())).has(fingerprint)
    return { show: fingerprint !== null && autosaveLineShown(report, dismissed) }
  })
  ipcMain.handle('handheld:autosave-dismiss', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    if (!drive) return null
    const fingerprint = fingerprintOf(drive)
    if (fingerprint === null) return null
    await setAsk(autosaveAsksFile(), fingerprint, true)
    return true
  })

  ipcMain.handle('handheld:remove-helper', (_event, id: unknown) => {
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const outcome = await requestRemoval(drive)
      await recordEntry(drive, deps.vaultFor(drive), 'helper', 'Asked the handheld app to remove itself', outcome.status === 'done' || outcome.status === 'changed' ? 'done' : 'failed', [
        { name: cardName('rk3326-studio/settings.conf') }
      ])
      return outcome
    })
  })

  ipcMain.handle('handheld:save', (_event, id: unknown, settings: unknown, version: unknown, choices: unknown, removeCopies: unknown, duplicates: unknown) => {
    if (!isSettings(settings) || (version !== null && typeof version !== 'string')) throw new Error('Invalid settings')
    if (typeof removeCopies !== 'boolean') throw new Error('Invalid settings')
    const picked = validChosenDuplicates(duplicates)
    if (picked === null) throw new Error('Invalid settings')
    if (typeof choices !== 'object' || choices === null || Array.isArray(choices)) throw new Error('Invalid settings')
    const chosen = choices as Record<string, string>
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      // Kid mode with no games marked for children would show an empty menu. It is refused before anything is written.
      // A list that could not be read may hide marked games, so that is refused too, and never read as "none".
      if (chosen.ui_mode === 'Kid') {
        const refusal = kidSaveRefusal(await countKidGames(drive))
        if (refusal !== null) return { status: 'failed', reason: refusal }
      }
      const before = await readHandheld(drive)
      // The answer to the first question goes into the same save, so the card's helper and the app agree.
      const outcome = await saveSettings(drive, settings, version, chosen, currentHelpLevel(), removeCopies, duplicateChoicesFor(picked))
      if (outcome.status === 'done') {
        const changed = SETTING_KEYS.filter((key) => JSON.stringify(before.settings[key]) !== JSON.stringify(settings[key]))
        const choiceIds = [...new Set([...Object.keys(before.choices), ...Object.keys(chosen)])].filter(
          (id) => before.choices[id] !== chosen[id]
        )
        const all = [...changed, ...choiceIds.map((id) => `set.${id}`)]
        await recordEntry(
          drive,
          deps.vaultFor(drive),
          'settings',
          all.length === 0 ? 'Saved handheld settings' : `Changed handheld settings: ${all.join(', ')}`,
          'done',
          [
            ...changed.map((key) => ({
              name: `${cardName('rk3326-studio/settings.conf')}: ${key}`,
              from: String(before.settings[key]),
              to: String(settings[key])
            })),
            ...choiceIds.map((id) => ({
              name: `${cardName('rk3326-studio/settings.conf')}: set.${id}`,
              from: before.choices[id] ?? 'left as it is',
              to: chosen[id] ?? 'left as it is'
            }))
          ]
        )
      } else if (outcome.status === 'failed') {
        await recordEntry(drive, deps.vaultFor(drive), 'settings', 'Saving handheld settings failed', 'failed', [{ name: cardName('rk3326-studio/settings.conf') }])
      }
      return outcome
    })
  })

  // Reading only: how many games are marked for children. Kid mode is not saved without at least one.
  ipcMain.handle('handheld:kid-count', async (_event, id: unknown): Promise<KidGamesCount | null> => {
    const drive = await deps.findDrive(id)
    return drive ? countKidGames(drive) : null
  })

  // Reading only: no busy flag, so a long count does not hold up other jobs on the card.
  ipcMain.handle('handheld:consoles-read', async (_event, id: unknown): Promise<ConsoleMenuStatus | null> => {
    const drive = await deps.findDrive(id)
    return drive ? readConsoleMenu(drive) : null
  })

  ipcMain.handle('handheld:consoles-save', async (_event, id: unknown, hidden: unknown, sort: unknown, version: unknown) => {
    if (!Array.isArray(hidden) || typeof sort !== 'string' || (version !== null && typeof version !== 'string')) throw new Error('Invalid console list')
    // The "before" reading is outside the busy flag: it counts games, which can take a while.
    const drive = await deps.findDrive(id)
    if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
    if (!drive) return null
    const before = await readConsoleMenu(drive)
    // With no games on this card, every known console counts as showable: a second games card may hold them.
    const withGames = before.status === 'ok' ? (before.rows.length > 0 ? before.rows.map((row) => row.folder) : allConsoles().map((c) => c.folder)) : null
    return locked(deps, async () => {
      const outcome = await saveConsoleMenu(drive, hidden, sort, version, withGames)
      if (outcome.status === 'done') {
        const was = before.status === 'ok' ? before.hidden : []
        const now = hidden as string[]
        const sortWas = before.status === 'ok' ? before.sort ?? 'none' : 'unknown'
        await recordEntry(drive, deps.vaultFor(drive), 'settings', 'Changed consoles in the menu', 'done', [
          { name: `${cardName('rk3326-studio/settings.conf')}: hidden`, from: was.join(', ') || 'none', to: now.join(', ') || 'none' },
          { name: `${cardName('rk3326-studio/settings.conf')}: sort`, from: sortWas, to: sort }
        ])
      } else if (outcome.status === 'failed') {
        await recordEntry(drive, deps.vaultFor(drive), 'settings', 'Saving the console list failed', 'failed', [{ name: cardName('rk3326-studio/settings.conf') }])
      }
      return outcome
    })
  })

  // Reading only: the report the handheld wrote at its last start, and the choice on the card.
  ipcMain.handle('handheld:cores-read', async (_event, id: unknown): Promise<ConsoleCoresRead | null> => {
    const drive = await deps.findDrive(id)
    return drive ? readConsoleCores(drive) : null
  })

  ipcMain.handle('handheld:cores-save', async (_event, id: unknown, choices: unknown, version: unknown) => {
    if (!Array.isArray(choices) || choices.length > 200 || (version !== null && typeof version !== 'string')) throw new Error('Invalid console choice')
    const clean = choices.map((c) => {
      const row = c as { system?: unknown; emulator?: unknown; core?: unknown }
      if (typeof row.system !== 'string' || typeof row.emulator !== 'string' || typeof row.core !== 'string') throw new Error('Invalid console choice')
      return { system: row.system, emulator: row.emulator, core: row.core }
    })
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const outcome = await saveConsoleCores(drive, clean, version)
      if (outcome.status === 'done') {
        await recordEntry(drive, deps.vaultFor(drive), 'settings', 'Chose the emulator per console', 'done', [
          ...clean.map((c) => ({ name: `${cardName('rk3326-studio/console-cores.txt')}: ${c.system}`, to: `${c.emulator} / ${c.core}` }))
        ])
      }
      return outcome
    })
  })

  // Button layouts: reading the card's choices, and saving them all at once (see src/core/button-layouts.ts).
  ipcMain.handle('handheld:layouts-read', async (_event, id: unknown): Promise<ButtonLayoutsRead | null> => {
    const drive = await deps.findDrive(id)
    return drive ? readButtonLayouts(drive) : null
  })

  ipcMain.handle('handheld:layouts-save', async (_event, id: unknown, lines: unknown, version: unknown) => {
    if (!Array.isArray(lines) || lines.length > 100 || (version !== null && typeof version !== 'string')) throw new Error('Invalid button layout')
    const clean: LayoutLine[] = lines.map((raw) => {
      const row = raw as { scope?: unknown; core?: unknown; target?: unknown; values?: unknown }
      const scope = row.scope
      if ((scope !== 'core' && scope !== 'folder' && scope !== 'game') || typeof row.core !== 'string' || typeof row.target !== 'string') throw new Error('Invalid button layout')
      if (!Array.isArray(row.values) || !row.values.every((v) => typeof v === 'number')) throw new Error('Invalid button layout')
      const line: LayoutLine = { scope, core: row.core, target: row.target, values: row.values as number[] }
      if (!checkLine(line).ok) throw new Error('Invalid button layout')
      return line
    })
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const outcome = await saveButtonLayouts(drive, clean, version)
      if (outcome.status === 'done') {
        await recordEntry(drive, deps.vaultFor(drive), 'settings', 'Set the button layouts', 'done', [
          { name: cardName('rk3326-studio/button-layouts.txt'), to: `${clean.length} layout${clean.length === 1 ? '' : 's'}` }
        ])
      }
      return outcome
    })
  })

  // Borders the person brings: one PNG per console. The main process reads the card's screen and the card's saved
  // screen shape, decodes and checks the picture every time (the window's word is never enough), and sends the window
  // only the PNG bytes and the reason when it is refused.
  ipcMain.handle('handheld:border-read', async (_event, id: unknown): Promise<BordersRead | null> => {
    const drive = await deps.findDrive(id)
    return drive ? readBorders(drive) : null
  })

  // What the card says for one console: the screen (null when the card does not give it) and the saved screen shape
  // (null for "leave as it is"). The window asks the person for the screen only when the card does not give one.
  ipcMain.handle('handheld:border-context', async (_event, id: unknown, core: unknown): Promise<BorderContext | null> => {
    if (!isBorderCore(core)) throw new Error('Invalid console')
    const drive = await deps.findDrive(id)
    if (!drive) return null
    return { screen: await cardBorderScreen(drive), shape: await savedShape(drive, core) }
  })

  ipcMain.handle('handheld:border-pick', async (event: IpcMainInvokeEvent, id: unknown, core: unknown, asked: unknown): Promise<BorderPick | null> => {
    if (!isBorderCore(core)) throw new Error('Invalid console')
    const drive = await deps.findDrive(id)
    if (!drive) return null
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: OpenDialogOptions = { title: 'Choose a border picture', properties: ['openFile'], filters: [{ name: 'PNG picture', extensions: ['png'] }] }
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return { status: 'cancelled' }
    const bounds = await borderBounds(drive, core, asked)
    if (!bounds.ok) return { status: 'refused', reason: bounds.reason }
    const info = await stat(path).catch(() => null)
    if (!info || !info.isFile()) return { status: 'refused', reason: 'The file could not be read.' }
    if (info.size > MAX_BORDER_BYTES) return { status: 'refused', reason: 'The picture file is too big. A border is at most 2 MB.' }
    const bytes = await readFile(path).catch(() => null)
    if (!bytes) return { status: 'refused', reason: 'The file could not be read.' }
    const check = checkBorder(core, decodeBorder(bytes), bytes.length, bounds.screen, bounds.shape)
    if (!check.ok) return { status: 'refused', reason: check.reason }
    return { status: 'ok', png: new Uint8Array(bytes), screen: bounds.screen, shape: bounds.shape }
  })

  ipcMain.handle('handheld:border-save', async (_event, id: unknown, core: unknown, png: unknown, version: unknown, asked: unknown) => {
    if (!isBorderCore(core)) throw new Error('Invalid console')
    if (png !== null && !(png instanceof Uint8Array)) throw new Error('Invalid border')
    if (version !== null && typeof version !== 'string') throw new Error('Invalid border')
    const bytes = png === null ? null : Buffer.from(png as Uint8Array)
    const drive0 = await deps.findDrive(id)
    if (!drive0) return null
    const bounds = bytes ? await borderBounds(drive0, core, asked) : null
    if (bytes && bounds && !bounds.ok) return { status: 'failed', reason: 'refused', detail: bounds.reason }
    if (bytes && bounds && bounds.ok) {
      const check = checkBorder(core, decodeBorder(bytes), bytes.length, bounds.screen, bounds.shape)
      if (!check.ok) return { status: 'failed', reason: 'refused', detail: check.reason }
    }
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      // Off needs no screen or shape: the list only loses the console.
      const at = bounds && bounds.ok ? bounds : { screen: BORDER_SCREENS[0], shape: 'original' as BorderShape }
      const outcome = await saveBorder(drive, core, bytes, version, at.screen, at.shape)
      if (outcome.status === 'done') {
        await recordEntry(drive, deps.vaultFor(drive), 'settings', bytes ? `Set the border for ${core}` : `Turned off the border for ${core}`, 'done', [
          { name: cardName('rk3326-studio/borders.txt'), to: bytes ? core : 'off' }
        ])
      }
      return outcome
    })
  })

  // Checks the picture already on the card again, for the screen shape the card has now. The list changes only when the
  // check passes; a refused check says why and leaves the list as it was.
  ipcMain.handle('handheld:border-recheck', async (_event, id: unknown, core: unknown, version: unknown, asked: unknown) => {
    if (!isBorderCore(core)) throw new Error('Invalid console')
    if (version !== null && typeof version !== 'string') throw new Error('Invalid border')
    const drive0 = await deps.findDrive(id)
    if (!drive0) return null
    const bounds = await borderBounds(drive0, core, asked)
    if (!bounds.ok) return { status: 'refused', reason: bounds.reason }
    const bytes = await readBorderPicture(drive0, core)
    if (!bytes) return { status: 'refused', reason: 'The border picture on the card could not be read.' }
    const check = checkBorder(core, decodeBorder(bytes), bytes.length, bounds.screen, bounds.shape)
    if (!check.ok) return { status: 'refused', reason: check.reason }
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const outcome = await recordBorderCheck(drive, core, version, bounds.screen, bounds.shape)
      if (outcome.status === 'done') {
        await recordEntry(drive, deps.vaultFor(drive), 'settings', `Checked the border for ${core} for ${bounds.shape}`, 'done', [
          { name: cardName('rk3326-studio/borders.txt'), to: core }
        ])
      }
      return outcome
    })
  })

  ipcMain.handle('handheld:pick-picture', async (event: IpcMainInvokeEvent, id: unknown): Promise<PictureOutcome | null> => {
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return { status: 'failed', reason: 'card-removed' }
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: OpenDialogOptions = {
        title: 'Choose a picture',
        properties: ['openFile'],
        filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] }]
      }
      const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
      const path = picked.filePaths[0]
      if (picked.canceled || !path) return { status: 'cancelled' }
      const info = await stat(path).catch(() => null)
      if (!info || !info.isFile()) return { status: 'failed', reason: 'unreadable' }
      if (info.size > MAX_SOURCE_BYTES) return { status: 'failed', reason: 'too-large' }
      const source = await readFile(path).catch(() => null)
      if (!source) return { status: 'failed', reason: 'unreadable' }
      if (!pictureKindOf(source)) return { status: 'failed', reason: 'not-picture' }
      const fitted = fitToScreen(source)
      if (!fitted) return { status: 'failed', reason: 'too-large' }
      const before = new Set((await readHandheld(drive)).backgrounds.map((p) => p.id))
      const outcome = await addBackground(drive, basename(path), fitted)
      if (outcome.status !== 'done') {
        if (outcome.status === 'failed') {
          await recordEntry(drive, deps.vaultFor(drive), 'backgrounds', 'Adding a picture failed', 'failed', [])
          return { status: 'failed', reason: outcome.reason }
        }
        return { status: 'failed', reason: 'other' }
      }
      const added = (await readHandheld(drive)).backgrounds.find((p) => !before.has(p.id))
      const name = added?.name ?? basename(path)
      await recordEntry(drive, deps.vaultFor(drive), 'backgrounds', `Added a picture: ${name}`, 'done', [
        { name: cardName(`rk3326-studio/backgrounds/${added?.name ?? name}`) }
      ])
      return { status: 'added', name }
    })
  })

  ipcMain.handle('handheld:remove-picture', (_event, id: unknown, pictureId: unknown) => {
    if (typeof pictureId !== 'string' || !PICTURE_ID.test(pictureId)) return { status: 'failed', reason: 'invalid' } as const
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const outcome = await removeBackground(drive, pictureId)
      if (outcome.status === 'done') {
        await recordEntry(drive, deps.vaultFor(drive), 'backgrounds', `Took a picture out of the rotation: ${pictureId}`, 'done', [
          { name: cardName(`rk3326-studio/backgrounds/${pictureId}`), to: cardName(`.rk3326-studio/archive/backgrounds/${pictureId}`) }
        ])
      } else if (outcome.status === 'failed') {
        await recordEntry(drive, deps.vaultFor(drive), 'backgrounds', 'Taking a picture out of the rotation failed', 'failed', [
          { name: cardName(`rk3326-studio/backgrounds/${pictureId}`) }
        ])
      }
      return outcome
    })
  })

  ipcMain.handle('handheld:picture', async (_event, id: unknown, pictureId: unknown) => {
    if (typeof pictureId !== 'string' || !PICTURE_ID.test(pictureId)) return null
    const drive = await deps.findDrive(id)
    const root = drive ? await gamesRoot(drive) : null
    if (!root) return null
    const path = join(root, 'rk3326-studio', 'backgrounds', pictureId)
    const info = await lstat(path).catch(() => null)
    if (!info || !info.isFile() || info.isSymbolicLink() || info.size > MAX_PICTURE_BYTES) return null
    const bytes = new Uint8Array(await readFile(path))
    const type = pictureKindOf(bytes)
    return type ? { type, data: bytes } : null
  })

  /* -- Play -- */

  ipcMain.handle('plays:read', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    return drive ? playReport(drive) : null
  })

  // Last played per game, for the Games list. Read only; no busy flag.
  ipcMain.handle('plays:lastPlayed', async (_event, id: unknown) => {
    const drive = await deps.readDrive(id)
    return drive ? lastPlayedByGame(drive) : null
  })

  // The "did you like it?" question for new games. Answers live in the app's data folder, never on the card.
  // Each call is short: the card is read, the answers file is read and written, and no busy flag is held.
  const questionsFile = (): string => join(app.getPath('userData'), 'play-questions.json')
  let questionQueue: Promise<unknown> = Promise.resolve()
  const inQueue = <T>(task: () => Promise<T>): Promise<T> => {
    const run = questionQueue.then(task, task)
    questionQueue = run.catch(() => undefined)
    return run
  }
  const QUESTION_CHOICES: ReadonlySet<unknown> = new Set<QuestionChoice>(['keep', 'close', 'aside', 'move'])

  ipcMain.handle('plays:question', (_event, id: unknown): Promise<PlayQuestion | null> =>
    inQueue(async (): Promise<PlayQuestion | null> => {
      const drive = await deps.findDrive(id)
      const fingerprint = drive ? fingerprintOf(drive) : null
      if (!drive || fingerprint === null) return null
      const stored = await readQuestions(questionsFile())
      if (stored.state.off) return { status: 'off' }
      const read = await readPlays(drive)
      if (!read.recording) return { status: 'none' }
      const next = nextQuestion(read, stored.state.cards[fingerprint])
      if (next.changed) {
        await writeQuestions(questionsFile(), withCard(stored.state, fingerprint, next.card))
      }
      if (next.game === null) return { status: 'none' }
      const library = await readLibrary(drive).catch(() => null)
      const game = library?.games.find((g) => g.id === next.game)
      const folder = game?.consoleFolder ?? next.game.split('/')[0] ?? ''
      return {
        status: 'ask',
        game: next.game,
        title: game?.title ?? stripExtension(next.game.split('/').pop() ?? next.game),
        console: consoleInfo(folder) ? consoleName(folder) : 'No console folder'
      }
    })
  )

  ipcMain.handle('plays:answer', (_event, id: unknown, game: unknown, choice: unknown): Promise<boolean> =>
    inQueue(async (): Promise<boolean> => {
      if (typeof game !== 'string' || !QUESTION_CHOICES.has(choice)) return false
      const drive = await deps.findDrive(id)
      const fingerprint = drive ? fingerprintOf(drive) : null
      if (!drive || fingerprint === null) return false
      const read = await readPlays(drive)
      // Only a game the card has played can be answered about. The window's text is never trusted as a path.
      if (!read.recording || !playedGames(read).includes(game)) return false
      const stored = await readQuestions(questionsFile())
      const card = nextQuestion(read, stored.state.cards[fingerprint]).card
      await writeQuestions(questionsFile(), recordAnswer(stored.state, fingerprint, game, card))
      return true
    })
  )

  ipcMain.handle('plays:questions-switch', (_event, id: unknown, on: unknown): Promise<boolean> =>
    inQueue(async (): Promise<boolean> => {
      if (typeof on !== 'boolean') return false
      const drive = await deps.findDrive(id)
      if (!drive) return false
      const stored = await readQuestions(questionsFile())
      await writeQuestions(questionsFile(), withSwitch(stored.state, !on))
      return true
    })
  )

  ipcMain.handle('plays:suggest', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    if (!drive) return null
    const key = drive.id
    const recent = recentPicks.get(key) ?? []
    const plays = await readPlays(drive)
    const [pick] = await suggestNext(drive, plays, { count: 1, seed: randomUUID(), recent })
    if (!pick) return null
    recentPicks.set(key, [...recent, pick.id].slice(-RECENT_PICKS))
    return pick
  })

  ipcMain.handle('plays:sync', async (_event, id: unknown): Promise<PlaysSync | null> => {
    const outcome = await locked(deps, async (): Promise<PlaysSync | null> => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
      if (!drive) return null
      const status = await readHandheld(drive)
      // Quiet by design: nothing is written unless the person has turned recording on.
      if (!status.settings.recordGames) return { status: 'skipped' }
      const report = await playReport(drive)
      const plays = await readPlays(drive)
      const picks = await suggestNext(drive, plays, { count: 5, seed: `sync-${new Date().toISOString().slice(0, 10)}` })
      const badges = await writeBadges(drive, report)
      const suggestions = await writeSuggestions(drive, picks)
      return badges.status === 'failed' || suggestions.status === 'failed' ? { status: 'skipped' } : { status: 'written' }
    })
    // Quiet: a failed sync reads as skipped, and a busy card as busy. Nothing is shown either way.
    return outcome?.status === 'failed' ? { status: 'skipped' } : outcome
  })

  /* -- Repairs -- */

  ipcMain.handle('repairs:read', async (_event, id: unknown) => {
    const drive = await deps.findDrive(id)
    if (!drive) return null
    // No ledger yet is not a missing card: it reads as an empty ledger.
    const read = await readLedger(drive, deps.vaultFor(drive))
    return read ?? { text: '', entries: 0, source: 'card', differs: false, notes: [] }
  })

  ipcMain.handle('repairs:copy', async (_event, id: unknown): Promise<boolean> => {
    const drive = await deps.findDrive(id)
    const read = drive ? await readLedger(drive, deps.vaultFor(drive)) : null
    if (!read || read.entries === 0) return false
    clipboard.writeText(read.text)
    return true
  })

  ipcMain.handle('repairs:open', async (_event, id: unknown): Promise<void> => {
    const drive = await deps.findDrive(id)
    const vault = drive ? deps.vaultFor(drive) : null
    if (!drive || !vault) return
    const read = await readLedger(drive, vault)
    await openComputerCopy(vault, read?.text ?? '')
  })
}

/** Decodes a PNG in the main process (nativeImage). Null when it is not a picture this app can read. */
function isBorderCore(value: unknown): value is BorderCore {
  return typeof value === 'string' && BORDER_CORES.some((c) => c.core === value)
}

/** The screen the card's start-up files drive, when they say; null when the card does not give one. */
async function cardBorderScreen(drive: Drive): Promise<BorderScreen | null> {
  const boot = await findBootPartition(drive).catch(() => undefined)
  const size = boot?.mountPath ? await cardScreenSize(boot.mountPath).catch(() => null) : null
  return size ? borderScreenOf(size.width, size.height) : null
}

/** The screen shape the card has saved for one console, or null for "leave as it is". */
async function savedShape(drive: Drive, core: BorderCore): Promise<BorderShape | null> {
  const setting = BORDER_CORES.find((c) => c.core === core)?.shape
  const status = await readHandheld(drive, { refreshThemes: false }).catch(() => null)
  return borderShapeOf(setting && status ? status.choices[setting] : null)
}

/** The screen the person named, when the card gives none. Only the two sizes count. */
function askedScreenOf(asked: unknown): BorderScreen | null {
  if (typeof asked !== 'object' || asked === null) return null
  const { width, height } = asked as { width?: unknown; height?: unknown }
  return typeof width === 'number' && typeof height === 'number' ? borderScreenOf(width, height) : null
}

/**
 * The screen and shape a border is checked for. The card's own screen comes first. Only when the card gives none does
 * the person's answer count, and only one of the two sizes. A shape "leave as it is" is never guessed.
 */
async function borderBounds(drive: Drive, core: BorderCore, asked: unknown): Promise<{ ok: true; screen: BorderScreen; shape: BorderShape } | { ok: false; reason: string }> {
  const fromCard = await cardBorderScreen(drive)
  const askedScreen = askedScreenOf(asked)
  const screen = fromCard ?? askedScreen
  if (!screen) return { ok: false, reason: 'The screen size of this card is not known. Say which screen the handheld has.' }
  const shape = await savedShape(drive, core)
  if (!shape) return { ok: false, reason: 'Choose Original shape or Sharp pixels for this console in Screen shape, so the border can be checked.' }
  return { ok: true, screen, shape }
}

function decodeBorder(bytes: Buffer): DecodedPicture | null {
  const image = nativeImage.createFromBuffer(bytes)
  if (image.isEmpty()) return null
  const size = image.getSize()
  const bitmap = image.toBitmap()
  return { width: size.width, height: size.height, bgra: new Uint8Array(bitmap.buffer, bitmap.byteOffset, bitmap.byteLength) }
}
