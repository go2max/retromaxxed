import { cardSizeWords } from './card-name'
import type { BackupCheck } from './types'

/*
 * The "Backups on this computer" page. Rows come from what is on the disk: every backup and every saves folder,
 * whether or not its card is in My cards. This file groups them. It has no Node code (the window reads it); the main
 * process reads the disk and hashes the sizes (src/main/kept-backups.ts).
 *
 * Which card a backup or a saves folder belongs to:
 * - A backup made by this version carries the card key (sizes plus volume ids). Its group is that key: it belongs to
 *   the remembered card with that key, or else to a row of its own ("A card that isn't in My cards").
 * - A backup made before this version carries sizes only. Its group is the sizes. One remembered card with those sizes
 *   takes it. Several cards of those sizes can't be told apart, so their backups are shown ONCE, in one "One of these
 *   cards" row, with the names of those cards.
 */

/** What the disk says about one backup. `fingerprint` is the card's sizes hash, computed by the main process. */
export interface BackupFacts {
  name: string
  /** ISO 8601. */
  created: string
  bytes: number
  complete: boolean
  fingerprint: string | null
  /** The card's key from the backup, when it was made by this version. */
  cardKey: string | null
  /** The card's name as the card had it, from the backup. */
  cardName: string | null
  cardSize: number | null
}

/** A card remembered in My cards. */
export interface Holder {
  id: string
  name: string
  fingerprint: string | null
  cardKey: string | null
}

/** One saves folder on the disk. `unreadable` when it is there but its index can't be read. */
export interface FolderFact {
  key: string
  fingerprint: string | null
  cardName: string
  saves: number
  bytes: number
  unreadable: boolean
}

export interface KeptRow {
  /** "r:<record id>" for a card in My cards; "k:<key>" or "old:<sizes>" for a row that is not. The window sends this back. */
  id: string
  kind: 'mine' | 'not-mine' | 'one-of'
  /** The row's first line. */
  heading: string
  /** For "one-of": the names of the cards this row may be. */
  candidates: string[]
  /** The card's name as its own backup says, when it is not in My cards. */
  cardName: string | null
  sizeBytes: number | null
  lastBackup: string | null
  backups: number
  backupsIncomplete: number
  backupBytes: number
  /** This row's backups, newest first. `ref` is the number the window sends back to check one. */
  items: { ref: number; created: string; bytes: number; complete: boolean }[]
  /** Saves kept for this row, or null when none are kept or the folder can't be read. */
  saves: number | null
  savesBytes: number | null
  /** Plain sentences, one per thing that couldn't be read for this row. */
  problems: string[]
}

export interface KeptReport {
  rows: KeptRow[]
  /** Plain sentences for the whole page. */
  notes: string[]
  /** True when the backup place can't be used at all. */
  noPlace: boolean
}

/** A strong key has the volume ids (it holds a space). A key of sizes alone is the old kind, and matches by sizes. */
function strongKey(key: string | null): string | null {
  return key !== null && key.includes(' ') ? key : null
}

/** The group a backup or a folder belongs to: its strong key, else its sizes, else none. */
function groupOf(key: string | null, fingerprint: string | null): string | null {
  const strong = strongKey(key)
  if (strong !== null) return `k:${strong}`
  if (fingerprint !== null) return `old:${fingerprint}`
  return null
}

interface Acc {
  id: string
  kind: KeptRow['kind']
  candidates: string[]
  holder: Holder | null
  backups: BackupFacts[]
  folder: FolderFact | null
  folderProblem: boolean
}

/**
 * Groups every backup and saves folder into rows. `items` maps each row id to its backups, newest first, in the order
 * the row numbers them. A row with no card in My cards and no backup or saves is never made.
 */
export function groupKept(holders: Holder[], backups: BackupFacts[], folders: FolderFact[]): { rows: KeptRow[]; items: Map<string, BackupFacts[]> } {
  // A group resolves to one row id: the remembered card it names, or the group itself (not in My cards, or one of several).
  const accs = new Map<string, Acc>()
  const resolve = (group: string): Acc => {
    const isKey = group.startsWith('k:')
    const match = holders.filter((h) => (isKey ? strongKey(h.cardKey) === group.slice(2) : h.fingerprint === group.slice(4)))
    let id = group
    let kind: KeptRow['kind'] = 'not-mine'
    let holder: Holder | null = null
    let candidates: string[] = []
    if (match.length === 1) {
      holder = match[0] ?? null
      id = `r:${holder?.id ?? ''}`
      kind = 'mine'
    } else if (match.length > 1) {
      kind = 'one-of'
      candidates = match.map((h) => h.name)
    }
    const found = accs.get(id)
    if (found) return found
    const acc: Acc = { id, kind, candidates, holder, backups: [], folder: null, folderProblem: false }
    accs.set(id, acc)
    return acc
  }

  for (const b of backups) {
    const group = groupOf(b.cardKey, b.fingerprint)
    if (group !== null) resolve(group).backups.push(b)
  }
  for (const f of folders) {
    const group = groupOf(f.key, f.fingerprint)
    if (!group) continue
    const acc = resolve(group)
    if (f.unreadable) acc.folderProblem = true
    else acc.folder = f
  }

  const items = new Map<string, BackupFacts[]>()
  const rows: KeptRow[] = []
  for (const acc of accs.values()) {
    if (acc.backups.length === 0 && acc.folder === null && !acc.folderProblem) continue
    const newest = [...acc.backups].sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    const first = newest[0]
    const cardName = acc.holder?.name ?? first?.cardName ?? acc.folder?.cardName ?? null
    const size = first?.cardSize ?? null
    items.set(acc.id, newest)
    const heading =
      acc.kind === 'mine'
        ? (acc.holder?.name ?? 'Card')
        : acc.kind === 'one-of'
          ? `One of these cards: ${acc.candidates.join(', ')}`
          : `A card that isn't in My cards${size !== null ? `, ${cardSizeWords(size)}` : ''}`
    const problems: string[] = []
    if (acc.folderProblem) problems.push("The kept saves for this card couldn't be read, so they are not counted.")
    if (acc.kind === 'one-of') problems.push("Backups made before this version don't say which of these cards they are from.")
    rows.push({
      id: acc.id,
      kind: acc.kind,
      heading,
      candidates: acc.candidates,
      cardName: acc.kind === 'mine' ? null : cardName,
      sizeBytes: size,
      lastBackup: first?.created ?? null,
      backups: newest.length,
      backupsIncomplete: newest.filter((b) => !b.complete).length,
      backupBytes: newest.reduce((sum, b) => sum + b.bytes, 0),
      items: newest.map((b, ref) => ({ ref, created: b.created, bytes: b.bytes, complete: b.complete })),
      saves: acc.folder && acc.folder.saves > 0 ? acc.folder.saves : null,
      savesBytes: acc.folder && acc.folder.saves > 0 ? acc.folder.bytes : null,
      problems
    })
  }
  return { rows, items }
}

/** Plain sentence for the whole page when the backup folder itself can't be read. */
export const BACKUP_FOLDER_UNREADABLE = "The backup folder couldn't be read, so the backups in it are not listed. The other cards are still shown."

/** Plain sentence when the saves folder of this computer can't be read. */
export const SAVES_FOLDER_UNREADABLE = "The kept saves folder couldn't be read, so the kept saves are not listed."

/** Plain sentence when the backup place can't be used at all. */
export const NO_PLACE = "The backup place isn't ready on this computer, so backups and kept saves can't be read."

/** Plain sentence when some remembered card records can't be read (they are left where they are). */
export function recordsUnreadableWords(count: number): string {
  return count === 1
    ? "One card's record couldn't be read, so that card is not shown here. Its record is kept as it is."
    : `${count} cards' records couldn't be read, so those cards are not shown here. Their records are kept as they are.`
}

/** Plain sentence when some backup files couldn't be read, so they belong to no row. */
export function unmatchedWords(count: number): string | null {
  if (count === 0) return null
  return count === 1
    ? "One backup file couldn't be read, so it is not shown under any card."
    : `${count} backup files couldn't be read, so they are not shown under any card.`
}

/** How to get a backup back. Saves go to any card in the reader; start-up files are stricter. */
export const PUT_BACK_LINE =
  'Saves go back to any card you put in: open it, press Backup, then Put saves back. Start-up files go back only to a card of the same size, or to another card after a second, clear confirmation.'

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
