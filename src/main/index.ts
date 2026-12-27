import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listDrives } from '../core/drives'
import { checkDrive } from '../core/safety'
import { makeSampleCard } from '../core/sample'
import { scanCard } from '../core/scan'
import type { CardReport, Drive } from '../core/types'

const SITE = 'https://github.com/go2max/rk3326-studio'
let sampleFolder: string | null = null

async function findCards(): Promise<Drive[]> {
  return (await listDrives()).filter((drive) => checkDrive(drive).ok)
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
  return scanCard(await makeSampleCard(sampleFolder), true)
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
  if (!sampleFolder) return
  event.preventDefault()
  const folder = sampleFolder
  sampleFolder = null
  void rm(folder, { recursive: true, force: true }).finally(() => app.quit())
})
