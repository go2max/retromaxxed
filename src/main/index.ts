import { app, BrowserWindow, ipcMain, shell, type WebContents } from 'electron'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBackup, listBackups, planBackup } from '../core/backup'
import { listDrives } from '../core/drives'
import { readLibrary } from '../core/library'
import { checkDrive } from '../core/safety'
import { makeSampleCard } from '../core/sample'
import { scanCard } from '../core/scan'
import type { BackupOutcome, BackupPlan, BackupProgress, BackupSummary, CardReport, Drive, Library } from '../core/types'

const SITE = 'https://github.com/go2max/rk3326-studio'
const PROGRESS_GAP_MS = 100
let sampleFolder: string | null = null
/** The sample card lives only in memory. Its backups go to a temporary folder that is removed on quit. */
let sampleDrive: Drive | null = null
let sampleBackupFolder: string | null = null
let backupRunning = false

async function findCards(): Promise<Drive[]> {
  return (await listDrives()).filter((drive) => checkDrive(drive).ok)
}

/** Looks the drive up again every time, so a swapped or unplugged card gives null. */
async function findDrive(id: unknown): Promise<Drive | null> {
  if (id === 'sample') return sampleDrive
  return (await findCards()).find((d) => d.id === id) ?? null
}

function vaultFor(drive: Drive): string | null {
  if (drive.id === 'sample') return sampleBackupFolder
  return join(app.getPath('documents'), 'RK3326 Studio', 'Backups')
}

/** Sends progress at most about ten times a second, and always the last one. */
function progressSender(sender: WebContents) {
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
    if (!sender.isDestroyed()) sender.send('backup:progress', progress)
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

ipcMain.handle('backup:plan', async (_event, id: unknown): Promise<BackupPlan | null> => {
  const drive = await findDrive(id)
  return drive ? planBackup(drive) : null
})

ipcMain.handle('backup:list', async (_event, id: unknown): Promise<BackupSummary[] | null> => {
  const drive = await findDrive(id)
  const vault = drive && vaultFor(drive)
  return vault ? listBackups(vault) : null
})

ipcMain.handle('backup:create', async (event, id: unknown): Promise<BackupOutcome | null> => {
  if (backupRunning) return { status: 'failed', reason: 'other' }
  backupRunning = true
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
    backupRunning = false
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
