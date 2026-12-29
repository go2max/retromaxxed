/*
 * Crash guard (issue #337). Catches the errors nothing else caught in the main process and the window, writes one
 * cleaned note on this computer (src/core/crash-note.ts), and tells the person what happened the next time the app opens.
 *
 * Rules kept here:
 * - A note is written; nothing is sent.
 * - If a card job is running when the main process fails, the note is written, the person is told, and the app
 *   stops. Changes write their record before each step, so History can show what was finished.
 * - Otherwise the app keeps running, and the window is told a note was kept.
 * - Reporting never throws, and a second error while reporting is ignored, so a failing disk can't loop.
 * - RK3326_FORCE_CRASH is read only when the app is not packaged. It makes a real crash in one part, for tests.
 */
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, hostname, release, type, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import {
  bannerLines,
  makeNote,
  markSeen,
  notesText,
  readNotes,
  readSeenThrough,
  saveNote,
  type CrashNote,
  type NoteIo,
} from '../core/crash-note'
import { osText } from '../core/help-bundle'

/** The folder the notes live in, inside the app's own data folder. */
export function notesFolder(): string {
  return join(app.getPath('userData'), 'crash-notes')
}

export const realNoteIo: NoteIo = {
  mkdir: (dir) => mkdir(dir, { recursive: true }),
  // "wx": never replaces a file that is already there.
  writeNew: (path, text) => writeFile(path, text, { flag: 'wx' }),
  list: (dir) => readdir(dir),
  read: (path) => readFile(path, 'utf8'),
  remove: (path) => rm(path, { force: true })
}

const FORCED_MODES = ['main', 'job', 'window', 'render', 'gone'] as const
export type ForcedCrash = (typeof FORCED_MODES)[number]

/** A test-only switch. Null in a packaged app, and when the variable is not one of the known words. */
export function forcedCrash(): ForcedCrash | null {
  if (app.isPackaged) return null
  const value = process.env['RK3326_FORCE_CRASH']
  return FORCED_MODES.find((m) => m === value) ?? null
}

/** Names the cleaning removes: this computer's user and host names, and the names of cards seen in this run. */
let cardNames: string[] = []
export function rememberCardNames(names: string[]): void {
  cardNames = names.filter((n) => typeof n === 'string').slice(0, 50)
}

function knownNames(): string[] {
  const out: string[] = [...cardNames]
  try {
    out.push(userInfo().username)
  } catch {
    // Some systems have no user name to read. Nothing to remove then.
  }
  try {
    out.push(hostname())
  } catch {
    // Same: no host name to remove.
  }
  out.push(basename(homedir()))
  return out.filter((n) => typeof n === 'string' && n.trim() !== '')
}

/** Notes that could not be written to disk. Kept for this run only, so the banner can still show them. */
let fallback: CrashNote[] = []
let reporting = false
let windowReports = 0
const WINDOW_REPORTS_MAX = 20
const SAVE_MS = 3000

function withLimit<T>(work: Promise<T>, fallbackValue: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallbackValue), SAVE_MS)
    timer.unref?.()
  })
  return Promise.race([work.catch(() => fallbackValue), stop]).finally(() => clearTimeout(timer))
}

/** Writes one note. Never throws. A second call while one is being written is ignored. */
export async function reportCrash(where: CrashNote['where'], error: unknown, running: boolean): Promise<void> {
  if (reporting) return
  reporting = true
  try {
    const note = makeNote({
      error,
      where,
      running,
      app: app.getVersion(),
      system: osText(type(), release()),
      names: knownNames(),
      now: new Date()
    })
    const result = await withLimit(saveNote(notesFolder(), note, realNoteIo, randomBytes(4).toString('hex')), { status: 'failed' as const })
    if (result.status === 'failed') fallback = [note, ...fallback].slice(0, 10)
  } catch {
    // Nothing else to do: the note is a courtesy and the app must not fail again because of it.
  } finally {
    reporting = false
  }
}

function jobRunning(base: () => boolean): boolean {
  try {
    return forcedCrash() === 'job' || base()
  } catch {
    // If the check itself fails, treat a job as running: stopping is the safe side.
    return true
  }
}

/** Installed once, before the app is ready, so an early failure is caught too. */
export function installCrashGuard(isJobRunning: () => boolean): void {
  const onMainError = async (error: unknown): Promise<void> => {
    try {
      const running = jobRunning(isJobRunning)
      await reportCrash('main', error, running)
      if (running) {
        try {
          dialog.showErrorBox(
            'RK3326 Studio',
            'RK3326 Studio stopped because of an unexpected error while a card job was running. Open the app again: it will say whether the card\'s last change was finished.'
          )
        } catch {
          // The message is a courtesy. The app stops either way.
        }
        app.exit(1)
        return
      }
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('crash:notice')
      }
    } catch {
      // Ignored on purpose: see reportCrash.
    }
  }
  process.on('uncaughtException', (error) => void onMainError(error))
  process.on('unhandledRejection', (reason) => void onMainError(reason))
}

/** Called for every new window. A stopped page is noted, and the person is offered "Open again". */
export function watchWindow(window: BrowserWindow, isJobRunning: () => boolean): void {
  window.webContents.on('render-process-gone', (_event, details) => {
    const running = jobRunning(isJobRunning)
    void reportCrash('renderer', new Error(`The window's page stopped (${details.reason}).`), running).then(async () => {
      if (window.isDestroyed()) return
      const choice = await dialog.showMessageBox(window, {
        type: 'error',
        message: 'The window stopped working.',
        detail: running ? 'A card job is still running and keeps going. Open again to see the window.' : 'Open again to carry on.',
        buttons: ['Open again', 'Close'],
        defaultId: 0,
        cancelId: 1
      })
      if (choice.response === 0 && !window.isDestroyed()) window.webContents.reload()
    })
  })
}

/** Runs the test-only crash for this part, once the window exists. Does nothing unless RK3326_FORCE_CRASH is set. */
export function runForcedCrash(window: BrowserWindow | null): void {
  const mode = forcedCrash()
  if (!mode) return
  if (mode === 'main' || mode === 'job') {
    setTimeout(() => {
      throw new Error('Forced crash for a test, at C:\\Users\\Ana Lopez\\Games\\Zelda Link.zip in /home/ana/roms/Moon Garden.zip')
    }, 300)
    return
  }
  if (!window) return
  if (mode === 'window') {
    void window.webContents.executeJavaScript(
      'setTimeout(() => { throw new Error("Forced window error at /home/ana/roms/Zelda.zip") }, 0)'
    )
  }
  if (mode === 'gone') setTimeout(() => window.webContents.forcefullyCrashRenderer(), 300)
}

export interface BannerData {
  show: boolean
  lines: string[]
}

/** Reads the notes and works out what the start-up banner says. Never throws. */
export async function crashBanner(changeSentenceFor: (newest: CrashNote) => Promise<string | null>): Promise<BannerData> {
  try {
    const dir = notesFolder()
    const read = await readNotes(dir, realNoteIo)
    const through = await readSeenThrough(dir, realNoteIo)
    const unseen = read.notes.filter((n) => through === null || n.name > through).map((n) => n.note)
    const unseenFallback = fallback
    const all = [...unseenFallback, ...unseen]
    const unreadable = read.listed ? read.unreadable : 0
    if (all.length === 0 && unreadable === 0) return { show: false, lines: [] }
    const newest = all[0]
    const change = newest && newest.running === 'change' ? await changeSentenceFor(newest) : null
    return { show: true, lines: bannerLines(all, unreadable, change, unseenFallback.length) }
  } catch {
    return { show: false, lines: [] }
  }
}

/** Marks every note as seen, so the banner stops showing them. Never throws. */
export async function dismissBanner(): Promise<boolean> {
  try {
    fallback = []
    const dir = notesFolder()
    const read = await readNotes(dir, realNoteIo)
    if (!read.listed) return false
    if (read.newestName === null) return true
    return await markSeen(dir, read.newestName, realNoteIo)
  } catch {
    return false
  }
}

/** The help bundle's text: every readable note, cleaned again. Never throws. */
export async function crashNotesForBundle(): Promise<string> {
  try {
    const read = await readNotes(notesFolder(), realNoteIo)
    const notes = [...fallback, ...read.notes.map((n) => n.note)]
    const text = notesText(notes, knownNames())
    return read.unreadable > 0 ? `${read.unreadable} note file(s) could not be read, so they are left out.\n\n${text}` : text
  } catch {
    return 'The crash notes could not be read, so they are left out.\n'
  }
}

/** Checks what the window sent with a report: a short message and an optional stack. Null when anything is off. */
export function windowReportArgs(args: unknown): { message: string; stack: string } | null {
  if (typeof args !== 'object' || args === null) return null
  const { message, stack } = args as { message?: unknown; stack?: unknown }
  if (typeof message !== 'string' || message.length > 2000) return null
  if (stack !== undefined && (typeof stack !== 'string' || stack.length > 8000)) return null
  return { message, stack: typeof stack === 'string' ? stack : '' }
}

/** The IPC the window uses for notes, banner and reports. Ids and text only: no paths are ever sent to the window. */
export function registerCrashHandlers(isJobRunning: () => boolean, changeSentenceFor: (newest: CrashNote) => Promise<string | null>): void {
  ipcMain.handle('crash:banner', () => crashBanner(changeSentenceFor))
  ipcMain.handle('crash:dismiss', () => dismissBanner())
  ipcMain.handle('crash:forced', () => forcedCrash())
  ipcMain.handle('crash:report', async (_event: unknown, args: unknown) => {
    const parsed = windowReportArgs(args)
    if (!parsed || windowReports >= WINDOW_REPORTS_MAX) return false
    windowReports++
    const error = new Error(parsed.message)
    error.stack = parsed.stack || undefined
    await reportCrash('window', error, jobRunning(isJobRunning))
    return true
  })
}
