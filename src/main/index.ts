import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, type WebContents } from 'electron'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkBackup, createBackup, listBackups, planBackup } from '../core/backup'
import { applyPlan, listChanges, planArchive, undoChange } from '../core/changes'
import { listDrives } from '../core/drives'
import { ejectDrive } from '../core/eject'
import { readLibrary } from '../core/library'
import { reportText } from '../core/report-text'
import { checkDrive } from '../core/safety'
import { makeSampleCard } from '../core/sample'
import { scanCard, withGamesPartition } from '../core/scan'
import type {
  ApplyOutcome,
  BackupCheck,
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
  UndoOutcome
} from '../core/types'

const SITE = 'https://github.com/go2max/rk3326-studio'
const PROGRESS_GAP_MS = 100
const MAX_GAME_IDS = 5000
let sampleFolder: string | null = null
/** The sample card lives only in memory. Its backups go to a temporary folder that is removed on quit. */
let sampleDrive: Drive | null = null
let sampleBackupFolder: string | null = null
/** One flag for backup, apply and undo: only one of them may move or copy files at a time. */
let busy = false
/** The newest preview only. An apply runs only this plan, for the same card, and then it is dropped. */
let storedPlan: { driveId: string; plan: ChangePlan } | null = null

async function findCards(): Promise<Drive[]> {
  return (await listDrives()).filter((drive) => checkDrive(drive).ok)
}

/** Looks the drive up again every time, so a swapped or unplugged card gives null. */
async function findRawDrive(id: unknown): Promise<Drive | null> {
  return id === 'sample' ? sampleDrive : ((await findCards()).find((d) => d.id === id) ?? null)
}

async function findDrive(id: unknown): Promise<Drive | null> {
  const found = await findRawDrive(id)
  return found ? withGamesPartition(found) : null
}

function computerName(): string {
  if (process.platform === 'win32') return 'Windows'
  if (process.platform === 'darwin') return 'macOS'
  return 'Linux'
}

function vaultFor(drive: Drive): string | null {
  if (drive.id === 'sample') return sampleBackupFolder
  return join(app.getPath('documents'), 'RK3326 Studio', 'Backups')
}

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

// The window can only ask for these things. It never sends a file path, so it can't point us at a computer's own files.
ipcMain.handle('cards:list', findCards)

ipcMain.handle('cards:scan', async (_event, id: unknown): Promise<CardReport | null> => {
  // Look the drive up again: cards get swapped, and drive names get reused.
  const drive = (await findCards()).find((d) => d.id === id)
  return drive ? scanCard(drive) : null
})

ipcMain.handle('cards:sample', async (): Promise<CardReport> => {
  sampleFolder ??= await mkdtemp(join(tmpdir(), 'rk3326-studio-sample-'))
  sampleBackupFolder ??= await mkdtemp(join(tmpdir(), 'rk3326-studio-backups-'))
  sampleDrive ??= await makeSampleCard(sampleFolder)
  return scanCard(sampleDrive, true)
})

// Ejecting: refused while anything else is moving files. The sample card isn't a real drive, so there is nothing to eject.
ipcMain.handle('cards:eject', async (_event, id: unknown): Promise<EjectOutcome> => {
  if (busy) return { status: 'in-use' }
  if (id === 'sample') return { status: 'done' }
  busy = true
  try {
    const drive = await findDrive(id)
    if (!drive) return { status: 'failed' }
    return await ejectDrive(drive)
  } catch {
    return { status: 'failed' }
  } finally {
    busy = false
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

ipcMain.handle('backup:plan', async (_event, id: unknown): Promise<BackupPlan | null> => {
  const drive = await findDrive(id)
  return drive ? planBackup(drive) : null
})

ipcMain.handle('backup:list', async (_event, id: unknown): Promise<BackupSummary[] | null> => {
  const drive = await findDrive(id)
  const vault = drive && vaultFor(drive)
  return vault ? listBackups(vault) : null
})

// Re-reads one earlier backup. Uses the shared busy flag, so it can't run during a backup, apply or undo.
ipcMain.handle('backup:check', async (_event, id: unknown, name: unknown): Promise<BackupCheck | null> => {
  if (typeof name !== 'string' || /[\\/]/.test(name)) throw new Error('Invalid backup')
  if (busy) throw new Error('Busy')
  busy = true
  try {
    const drive = await findDrive(id)
    const vault = drive && vaultFor(drive)
    return vault ? await checkBackup(vault, name) : null
  } finally {
    busy = false
  }
})

ipcMain.handle('backup:create', async (event, id: unknown): Promise<BackupOutcome | null> => {
  if (busy) return { status: 'failed', reason: 'other' }
  busy = true
  const progress = progressSender(event.sender)
  try {
    const drive = await findDrive(id)
    if (!drive) return null
    const vault = vaultFor(drive)
    if (!vault) return { status: 'failed', reason: 'other' }
    return await createBackup(drive, vault, progress.send)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    busy = false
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
  if (busy) return { status: 'failed', reason: 'other' }
  // Claim the flag before the first await, so no backup or second apply can start in between.
  busy = true
  const progress = progressSender(event.sender, 'changes:progress')
  try {
    const drive = await findDrive(id)
    if (!drive) return null
    const stored = storedPlan
    if (!stored || stored.driveId !== drive.id || stored.plan.id !== planId) return { status: 'failed', reason: 'other' }
    // The stored plan is used up once an apply of it is attempted.
    storedPlan = null
    return await applyPlan(drive, stored.plan, progress.send)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    busy = false
  }
})

ipcMain.handle('changes:list', async (_event, id: unknown): Promise<ChangeRecord[] | null> => {
  const drive = await findDrive(id)
  return drive ? listChanges(drive) : null
})

ipcMain.handle('changes:undo', async (event, id: unknown, changeId: unknown): Promise<UndoOutcome | null> => {
  if (typeof changeId !== 'string') throw new Error('Invalid change')
  if (busy) return { status: 'failed', reason: 'other' }
  busy = true
  const progress = progressSender(event.sender, 'changes:progress')
  try {
    const drive = await findDrive(id)
    if (!drive) return null
    return await undoChange(drive, changeId, progress.send)
  } catch {
    return { status: 'failed', reason: 'other' }
  } finally {
    progress.flush()
    busy = false
  }
})

ipcMain.handle('links:project', () => shell.openExternal(SITE))
ipcMain.handle('links:report-device', () => shell.openExternal(`${SITE}/issues/new?template=device-report.yml`))

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 640,
    minHeight: 480,
    title: 'RK3326 Studio',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  // Closing while files are moving would leave the card half-changed, so the window stays open until the work ends.
  window.on('close', (event) => {
    if (!busy) return
    event.preventDefault()
    void dialog.showMessageBox(window, {
      type: 'info',
      message: 'RK3326 Studio is still moving files. Wait for it to finish before closing.',
      buttons: ['OK']
    })
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) void window.loadURL(devUrl)
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

void app.whenReady().then(() => {
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', (event) => {
  const folders = [sampleFolder, sampleBackupFolder].filter((f): f is string => f !== null)
  if (folders.length === 0) return
  event.preventDefault()
  sampleFolder = null
  sampleBackupFolder = null
  sampleDrive = null
  void Promise.allSettled(folders.map((f) => rm(f, { recursive: true, force: true }))).finally(() => app.quit())
})
