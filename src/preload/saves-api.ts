import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { BackupProgress } from '../core/types'
import type { CardQuestion, KeepOutcome } from '../core/save-vault'
import type { RestoreOutcome, RestorePreview, RestoreTarget } from '../core/save-restore'
import type { SavesView } from '../core/saves-view'
import type { BackupRestoreOutcome, BackupRestorePreview, PartitionAssignment } from '../core/backup-restore'
import type { BootRestoreOutcome, BootRestorePreview } from '../core/boot-restore'
import type { KeepChoice, RetentionOutcome, RetentionPreview } from '../core/save-prune'
import type { CardCheck, SharePreview } from '../core/save-share'

/** What a shared file holds, once it has been checked. Nothing here is a path. */
export type ShareOpen = { ok: true; view: OpenViewShape } | { ok: false; reason: string }
export type ShareReply<T = object> = ({ ok: true } & T) | { ok: false; reason: string }
type OpenViewShape = import('../core/save-share').OpenView

/*
 * The bridge for the Saves tab. Only card ids, save keys, version ids and a preview id go out. Paths are worked out
 * again in the main process, and no reply carries a path on the computer.
 */

type ApplyReply = RestoreOutcome | { status: 'busy' }

export const savesApi = {
  /** Works out the file a save would become. Writes nothing; the file is written only by shareWrite. */
  sharePlan: (id: string, key: string): Promise<ShareReply<{ preview: SharePreview }> | null> => ipcRenderer.invoke('saves:share-plan', id, key),
  /** Opens a shared file the person picks. Shows its details and notes; nothing on the card changes. Null when they cancel. */
  shareOpen: (id: string): Promise<ShareOpen | null> => ipcRenderer.invoke('saves:share-open', id),
  /** A copy of an opened file with one note added at the end. Earlier notes stay. */
  shareNote: (openId: string, nick: string, text: string): Promise<ShareReply<{ preview: SharePreview }>> =>
    ipcRenderer.invoke('saves:share-note', openId, nick, text),
  /** Keeps an opened save in the computer's copies, then the Saves tab previews putting it back. Nothing on the card changes here. */
  shareCheck: (id: string, openId: string, n: number): Promise<CardCheck> => ipcRenderer.invoke('saves:share-check', id, openId, n),
  /** Keeps an opened save in the computer's copies, for the game the person picked (n) or the one the app filled in (null). */
  shareAdd: (id: string, openId: string, acceptDifferent: boolean, n: number | null): Promise<ShareReply<{ key: string; versionId: string; title: string }> | null> =>
    ipcRenderer.invoke('saves:share-add', id, openId, acceptDifferent, n),
  /** Writes a previewed file to a place the person picks. */
  shareWrite: (planId: string): Promise<{ status: 'saved' | 'cancelled' | 'gone' }> => ipcRenderer.invoke('saves:share-write', planId),
  /** The save list as a spreadsheet file, previewed first. */
  csvPlan: (id: string): Promise<{ planId: string; text: string; rows: number } | null> => ipcRenderer.invoke('saves:csv-plan', id),
  csvWrite: (planId: string): Promise<{ status: 'saved' | 'cancelled' | 'gone' }> => ipcRenderer.invoke('saves:csv-write', planId),
  /** The details and notes the person wrote about one of their saves. */
  saveAboutGet: (id: string, key: string): Promise<{ details: Record<string, unknown>; notes: { nick: string; date: string; text: string }[] } | null> =>
    ipcRenderer.invoke('saves:about-get', id, key),
  saveAboutSet: (id: string, key: string, about: { details: Record<string, unknown>; notes: { nick: string; date: string; text: string }[] }): Promise<ShareReply | null> =>
    ipcRenderer.invoke('saves:about-set', id, key, about),
  /** The Saves tab's view of a card: saves, the ones gone or empty, and the computer's copies. Null when the card has gone. */
  savesView: (id: string): Promise<SavesView | null> => ipcRenderer.invoke('saves:view', id),
  /** Adds the card's changed saves to the computer's copies. Runs beside other work and stops when another job needs the card. */
  keepSaves: (id: string): Promise<KeepOutcome | null> => ipcRenderer.invoke('saves:keep', id),
  /** "Is this the card called ...?" for a card with old copies of the same size. Null when no question is open. */
  cardQuestion: (id: string): Promise<CardQuestion | null> => ipcRenderer.invoke('saves:card-question', id),
  /** The person's answer: yes, other, or not-sure. Returns what happened. Null when the card has gone or the word is wrong. */
  cardAnswer: (id: string, word: 'yes' | 'other' | 'not-sure'): Promise<{ status: string } | null> => ipcRenderer.invoke('saves:card-answer', id, word),
  /** "I removed these on purpose": hides missing saves from the top of the tab. Their copies stay. Null when nothing could be marked. */
  dismissSaves: (id: string, keys: string[] | 'all'): Promise<number | { status: 'busy' } | null> => ipcRenderer.invoke('saves:dismiss', id, keys),
  /** This card's copy setting: off or on (on by default), whether the one line was shown, and the last run. Null when the card has gone. */
  keepChoiceGet: (id: string): Promise<{ remembered: boolean; off: boolean; allOff: boolean; told: boolean; lastAt?: string | null; lastAdded?: number | null } | null> =>
    ipcRenderer.invoke('saves:keep-choice-get', id),
  /** Turns copying off (true) or back on (false) for this card. Never writes to the card. */
  keepChoiceSet: (id: string, off: boolean): Promise<boolean | null> => ipcRenderer.invoke('saves:keep-choice-set', id, off),
  /** Marks that the one calm line for this card has been shown. */
  keepTold: (id: string): Promise<boolean | null> => ipcRenderer.invoke('saves:keep-told', id),
  /** Whether copies are kept when a card is plugged in. On by default. */
  keepSavesOnPlug: (): Promise<boolean> => ipcRenderer.invoke('saves:setting-get'),
  setKeepSavesOnPlug: (on: boolean): Promise<boolean> => ipcRenderer.invoke('saves:setting-set', on),
  /** The versions of one save, newest first. */
  saveVersions: (id: string, key: string): Promise<{ id: string; seen: string; empty: boolean; shared: boolean; bytes: number; files: number; kept: boolean }[] | null> =>
    ipcRenderer.invoke('saves:versions', id, key),
  /** Marks one version Keep (true) or clears it (false). Never removes anything. Null when the vault's index can't be changed. */
  setVersionKept: (id: string, key: string, versionId: string, keep: boolean): Promise<boolean | { status: 'busy' } | null> =>
    ipcRenderer.invoke('saves:keep-version', id, key, versionId, keep),
  /** Works out what a keep count would remove from one save. Removes nothing. `'all'` removes nothing. */
  planKeepCount: (id: string, key: string, choice: KeepChoice): Promise<RetentionPreview | null> => ipcRenderer.invoke('saves:retention-plan', id, key, choice),
  /** Carries out a keep-count preview: removes the older versions it named, if they are still not protected. */
  applyKeepCount: (id: string, planId: string): Promise<RetentionOutcome | null> => ipcRenderer.invoke('saves:retention-apply', id, planId),
  /** The handheld's save copies on this card, each checked against its record. Reads only. */
  copiesView: (id: string): Promise<import('../core/handheld-copies').HandheldCopiesView | null> => ipcRenderer.invoke('saves:copies-view', id),
  /** Works out what putting handheld copies back would do. Writes nothing. */
  copiesPlan: (id: string, picks: import('../core/handheld-copies').CopyPick[]): Promise<import('../core/handheld-copies').CopyPreview | null> =>
    ipcRenderer.invoke('saves:copies-plan', id, picks),
  /** Carries out a preview of handheld copies. Each games partition is one change that History can undo. */
  copiesApply: (id: string, planId: string): Promise<import('../core/handheld-copies').CopyApplyOutcome | { status: 'busy' } | null> =>
    ipcRenderer.invoke('saves:copies-apply', id, planId),
  /** Works out what putting these saves back would do. Writes nothing. */
  planSaves: (id: string, targets: RestoreTarget[]): Promise<RestorePreview | null> => ipcRenderer.invoke('saves:plan', id, targets),
  /** Carries out a preview. Rejects while another card job runs. */
  applySaves: (id: string, planId: string): Promise<ApplyReply | null> => ipcRenderer.invoke('saves:apply', id, planId),
  /** Works out what putting the saves of one listed backup back would do. Writes nothing. Null when the card has gone. */
  planBackupRestore: (id: string, name: string, assign: PartitionAssignment[] = [], pick: PartitionAssignment[] = []): Promise<BackupRestorePreview | null> =>
    ipcRenderer.invoke('backuprestore:plan', id, name, assign, pick),
  /** Puts back the ticked saves from a preview. Rejects while another card job runs. */
  applyBackupRestore: (id: string, planId: string, chosen: string[]): Promise<BackupRestoreOutcome | { status: 'busy' } | null> =>
    ipcRenderer.invoke('backuprestore:apply', id, planId, chosen),
  /** Works out what putting the start-up files of one listed backup back would do. Writes nothing. */
  planBootRestore: (id: string, name: string): Promise<BootRestorePreview | null> => ipcRenderer.invoke('bootrestore:plan', id, name),
  /** Puts back the start-up files from a preview. secondConfirm is the person's yes to a different card or board. */
  applyBootRestore: (id: string, planId: string, secondConfirm: boolean): Promise<BootRestoreOutcome | { status: 'busy' } | null> =>
    ipcRenderer.invoke('bootrestore:apply', id, planId, secondConfirm),
  /** Progress for putting saves back. Returns a function that stops listening. */
  onSavesProgress: (callback: (progress: BackupProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: BackupProgress) => callback(progress)
    ipcRenderer.on('saves:progress', listener)
    return () => {
      ipcRenderer.removeListener('saves:progress', listener)
    }
  }
}
