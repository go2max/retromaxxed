import { fingerprintOfSizes } from './save-vault'
import type { BackupCheck } from './types'

/*
 * The "Backups on this computer" page: one row for each remembered card that has a backup or kept saves on this
 * computer. This file has no reading of its own. The main process reads the backups (listBackupsStatus, readBackupIdentity,
 * checkBackup) and the kept saves (keptSavesFor); this file decides which of them belong to which card and what the
 * row says. Electron-free, so the tests can read it.
 *
 * Backups are matched to a card by card size, the only card identity a backup records. Two cards of the same size can't
 * be told apart by their backups, so both would show the same backups. That is said on the page.
 */

/** What the backup list knows about one backup: its manifest's sizes, read by readBackupIdentity. */
export interface BackupFacts {
  name: string
  /** ISO 8601. */
  created: string
  bytes: number
  complete: boolean
  cardSize: number | null
  partitionSizes: (number | null)[]
}

/** What the page shows: the rows, and plain sentences for the whole page. */
export interface KeptReport {
  rows: KeptRow[]
  /** Plain sentences for the whole page: the place, the backup folder, records that can't be read, unmatched backups. */
  notes: string[]
  /** True when the backup place can't be used at all. */
  noPlace: boolean
}

export interface KeptRow {
  /** The card's record id. The window never gets a path. */
  id: string
  name: string
  /** ISO time of the newest backup of this card, or null when it has none. */
  lastBackup: string | null
  backups: number
  backupsIncomplete: number
  backupBytes: number
  /** This card's backups, newest first. `ref` is the number the window sends back to check one. */
  items: { ref: number; created: string; bytes: number; complete: boolean }[]
  /** Saves kept for this card, or null when its saves folder can't be read or none is kept. */
  saves: number | null
  savesBytes: number | null
  /** Plain sentences, one per thing that couldn't be read for this card. */
  problems: string[]
}

/**
 * The backups that were made from a card of this fingerprint (its sizes), newest first. Every size must be known on both
 * sides. A row's backups are numbered by this order (ref 0 is the newest), so the window names a backup by its number.
 */
export function backupsOfCard(fingerprint: string | null, facts: BackupFacts[]): BackupFacts[] {
  if (fingerprint === null) return []
  return facts
    .filter((f) => f.cardSize !== null && fingerprintOfSizes([f.cardSize, ...f.partitionSizes]) === fingerprint)
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
}

/** What the saves lookup found for one card: a folder with its counts, no folder, or a folder that couldn't be read. */
export type SavesLook = { kind: 'found'; saves: number; bytes: number } | { kind: 'none' } | { kind: 'unreadable' }

/**
 * One row for a card, or null when the card has neither backups nor kept saves (those are not listed). A folder that
 * couldn't be read is listed, with its sentence, so it never looks like "nothing kept".
 */
export function keptRowOf(card: { id: string; name: string }, backups: BackupFacts[], saves: SavesLook): KeptRow | null {
  const problems: string[] = []
  const newest = backups.reduce<string | null>((best, b) => (best === null || Date.parse(b.created) > Date.parse(best) ? b.created : best), null)
  if (saves.kind === 'unreadable') problems.push("The kept saves for this card couldn't be read, so they are not counted.")
  const hasSaves = saves.kind === 'found' && saves.saves > 0
  if (backups.length === 0 && !hasSaves && saves.kind !== 'unreadable') return null
  return {
    id: card.id,
    name: card.name,
    lastBackup: newest,
    backups: backups.length,
    backupsIncomplete: backups.filter((b) => !b.complete).length,
    backupBytes: backups.reduce((sum, b) => sum + b.bytes, 0),
    items: backups.map((b, ref) => ({ ref, created: b.created, bytes: b.bytes, complete: b.complete })),
    saves: saves.kind === 'found' && saves.saves > 0 ? saves.saves : null,
    savesBytes: saves.kind === 'found' && saves.saves > 0 ? saves.bytes : null,
    problems
  }
}

/** Plain sentence for the whole page when the backup folder itself can't be read. */
export const BACKUP_FOLDER_UNREADABLE = "The backup folder couldn't be read, so the backups in it are not listed. The other cards are still shown."

/** Plain sentence when the backup place can't be used at all. */
export const NO_PLACE = "The backup place isn't ready on this computer, so backups and kept saves can't be read."

/** Plain sentence when some remembered card records can't be read (they are left where they are). */
export function recordsUnreadableWords(count: number): string {
  return count === 1
    ? "One card's record couldn't be read, so that card is not shown here. Its record is kept as it is."
    : `${count} cards' records couldn't be read, so those cards are not shown here. Their records are kept as they are.`
}

/** Plain sentence when some backup files couldn't be matched to any card. */
export function unmatchedWords(count: number): string | null {
  if (count === 0) return null
  return count === 1
    ? "One backup file couldn't be read, so it is not shown under any card."
    : `${count} backup files couldn't be read, so they are not shown under any card.`
}

/** The line that says how to get a backup back. Same wording for every card; the start-up files are the one exception. */
export const PUT_BACK_LINE =
  'To get it back: put the card in, open it, press Backup, then Put saves back on the backup you want. Start-up files go back to another card only after a second, clear confirmation.'

/** The page when nothing is kept: one sentence and how to make the first backup. */
export const EMPTY_WORDS = {
  sentence: 'Nothing is backed up or kept on this computer yet.',
  how: 'To make the first backup, put a card in, open it, and press Backup.'
}

/** The words under one backup after its check. Never "fine" for a backup that couldn't be read. */
export function checkWordsOf(result: BackupCheck): string {
  switch (result.status) {
    case 'good':
      return result.files === 1 ? 'Checked: the one file in it matches its list.' : `Checked: all ${result.files} files match their list.`
    case 'damaged':
      return `Damaged: ${result.problems[0] ?? "some files don't match their list."}`
    case 'no-record':
      return "Can't be checked: this backup has no list inside it, so there is nothing to compare its files with."
    case 'missing':
      return 'Not found any more. Nothing was decided about it.'
    case 'stopped':
      return 'Stopped. Nothing was decided about this backup.'
  }
}

/** Whether a window-sent id is one of the remembered cards' record ids. */
export function isKnownRecordId(id: unknown, knownIds: readonly string[]): id is string {
  return typeof id === 'string' && knownIds.includes(id)
}
