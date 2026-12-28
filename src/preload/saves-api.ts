import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { BackupProgress } from '../core/types'
import type { KeepOutcome } from '../core/save-vault'
import type { RestoreOutcome, RestorePreview, RestoreTarget } from '../core/save-restore'
import type { SavesView } from '../core/saves-view'

/*
 * The bridge for the Saves tab. Only card ids, save keys, version ids and a preview id go out. Paths are worked out
 * again in the main process, and no reply carries a path on the computer.
 */

type ApplyReply = RestoreOutcome | { status: 'busy' }

export const savesApi = {
  /** The Saves tab's view of a card: saves, the ones gone or empty, and the computer's copies. Null when the card has gone. */
  savesView: (id: string): Promise<SavesView | null> => ipcRenderer.invoke('saves:view', id),
  /** Adds the card's changed saves to the computer's copies. Runs beside other work and stops when another job needs the card. */
  keepSaves: (id: string): Promise<KeepOutcome | null> => ipcRenderer.invoke('saves:keep', id),
  /** "I removed these on purpose": hides missing saves from the top of the tab. Their copies stay. Null when nothing could be marked. */
  dismissSaves: (id: string, keys: string[] | 'all'): Promise<number | { status: 'busy' } | null> => ipcRenderer.invoke('saves:dismiss', id, keys),
  /** Whether copies are kept when a card is plugged in. On by default. */
  keepSavesOnPlug: (): Promise<boolean> => ipcRenderer.invoke('saves:setting-get'),
  setKeepSavesOnPlug: (on: boolean): Promise<boolean> => ipcRenderer.invoke('saves:setting-set', on),
  /** The versions of one save, newest first. */
  saveVersions: (id: string, key: string): Promise<{ id: string; seen: string; empty: boolean; bytes: number; files: number }[] | null> =>
    ipcRenderer.invoke('saves:versions', id, key),
  /** Works out what putting these saves back would do. Writes nothing. */
  planSaves: (id: string, targets: RestoreTarget[]): Promise<RestorePreview | null> => ipcRenderer.invoke('saves:plan', id, targets),
  /** Carries out a preview. Rejects while another card job runs. */
  applySaves: (id: string, planId: string): Promise<ApplyReply | null> => ipcRenderer.invoke('saves:apply', id, planId),
  /** Progress for putting saves back. Returns a function that stops listening. */
  onSavesProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('saves:progress', listener)
    return () => {
      ipcRenderer.removeListener('saves:progress', listener)
    }
  }
}
