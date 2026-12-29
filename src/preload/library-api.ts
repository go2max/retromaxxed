import { ipcRenderer } from 'electron'
import type { LibraryLoad } from '../main/library'
import type { OpenView } from '../core/save-share'

/*
 * The bridge for the shared library page. Only item ids, card ids, plan ids and plain text go out. Replies carry no paths.
 */

export interface MineLine {
  sent: { file: string; save: string; game: string; console: string; day: string; issue: number | null }
  text: string
  state: string
  position: number | null
  reason: string | null
}

export const libraryApi = {
  /** Opens the library's list. Goes online only when called from the page (opening it or Refresh). */
  libraryLoad: (): Promise<LibraryLoad> => ipcRenderer.invoke('library:load'),
  /** Downloads one listed save, checks it, and returns the same preview as opening a shared file. */
  libraryTake: (id: string, cardId: string): Promise<{ ok: true; view: OpenView; openId: string } | { ok: false; reason: string }> =>
    ipcRenderer.invoke('library:take', id, cardId),
  /** The status of a save before sharing it. Null when the preview is gone. */
  libraryCheck: (planId: string): Promise<{ allowed: boolean; text: string } | null> => ipcRenderer.invoke('library:check', planId),
  /** Remembers a file that was written, for My submissions. */
  libraryRecord: (planId: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('library:record', planId),
  libraryMine: (): Promise<{ setAside: boolean; lines: MineLine[] }> => ipcRenderer.invoke('library:mine'),
  libraryForget: (): Promise<{ ok: true }> => ipcRenderer.invoke('library:forget'),
  libraryReport: (id: string): Promise<{ ok: boolean }> => ipcRenderer.invoke('library:report', id)
}
