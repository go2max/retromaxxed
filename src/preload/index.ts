import { contextBridge, ipcRenderer } from 'electron'
import type { CardReport, Drive } from '../core/types'

const api = {
  listCards: (): Promise<Drive[]> => ipcRenderer.invoke('cards:list'),
  scanCard: (id: string): Promise<CardReport | null> => ipcRenderer.invoke('cards:scan', id),
  openSample: (): Promise<CardReport> => ipcRenderer.invoke('cards:sample'),
  openProject: (): Promise<void> => ipcRenderer.invoke('links:project'),
  reportDevice: (): Promise<void> => ipcRenderer.invoke('links:report-device')
}

export type StudioApi = typeof api

contextBridge.exposeInMainWorld('studio', api)
