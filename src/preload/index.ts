import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { BackupOutcome, BackupPlan, BackupProgress, BackupSummary, CardReport, Drive, Library } from '../core/types'

const api = {
  listCards: (): Promise<Drive[]> => ipcRenderer.invoke('cards:list'),
  scanCard: (id: string): Promise<CardReport | null> => ipcRenderer.invoke('cards:scan', id),
  openSample: (): Promise<CardReport> => ipcRenderer.invoke('cards:sample'),
  planBackup: (id: string): Promise<BackupPlan | null> => ipcRenderer.invoke('backup:plan', id),
  createBackup: (id: string): Promise<BackupOutcome | null> => ipcRenderer.invoke('backup:create', id),
  listBackups: (id: string): Promise<BackupSummary[] | null> => ipcRenderer.invoke('backup:list', id),
  readLibrary: (id: string): Promise<Library | null> => ipcRenderer.invoke('library:read', id),
  openBackupFolder: (id: string): Promise<void> => ipcRenderer.invoke('backup:open-folder', id),
  /** Returns a function that stops listening. */
  onBackupProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('backup:progress', listener)
    return () => {
      ipcRenderer.removeListener('backup:progress', listener)
    }
  },
  openProject: (): Promise<void> => ipcRenderer.invoke('links:project'),
  reportDevice: (): Promise<void> => ipcRenderer.invoke('links:report-device')
}

export type StudioApi = typeof api

contextBridge.exposeInMainWorld('studio', api)
