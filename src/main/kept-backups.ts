import { stat } from 'node:fs/promises'
import { checkBackup, listBackupsStatus, readBackupIdentity, type CheckOptions } from '../core/backup'
import {
  BACKUP_FOLDER_UNREADABLE,
  keptRowOf,
  NO_PLACE,
  recordsUnreadableWords,
  unmatchedWords,
  type BackupFacts,
  type KeptReport,
  type KeptRow,
  type SavesLook
} from '../core/kept-backups'
import { loadCards, type RememberedCard } from '../core/my-cards'
import { fingerprintOfSizes, keptSavesFor } from '../core/save-vault'
import type { BackupCheck } from '../core/types'

/*
 * Reading for the "Backups on this computer" page. Only reads: it never moves a record, never writes a backup or a card.
 * Every card is found by its record id from the remembered cards; the window never sends or gets a path.
 */

async function loadRecords(dir: string): Promise<{ cards: RememberedCard[]; unreadable: string[] }> {
  const loaded = await loadCards(dir, { moveDamaged: false }).catch(() => ({ cards: [] as RememberedCard[], unreadable: [] as string[] }))
  return { cards: loaded.cards, unreadable: loaded.unreadable }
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

/** The backups of this vault, one fact row each, and how many backup files could not be read at all. */
async function backupFacts(vault: string): Promise<{ facts: BackupFacts[] | null; unmatched: number }> {
  const listed = await listBackupsStatus(vault)
  if (!listed.readable) return { facts: null, unmatched: 0 }
  const facts: BackupFacts[] = []
  let unmatched = 0
  for (const row of listed.rows) {
    const identity = await readBackupIdentity(vault, row.name)
    if (identity === null) {
      unmatched += 1
      continue
    }
    facts.push({
      name: row.name,
      created: identity.created ?? row.created,
      bytes: row.bytes,
      complete: row.complete,
      cardSize: identity.cardSize,
      partitionSizes: identity.partitionSizes
    })
  }
  return { facts, unmatched }
}

async function savesLookOf(vault: string, card: RememberedCard): Promise<SavesLook> {
  const fingerprint = card.snapshot.fingerprint
  if (fingerprint === null) return { kind: 'none' }
  try {
    const found = await keptSavesFor(vault, { name: card.name, fingerprint, key: card.snapshot.cardKey ?? fingerprint })
    return found ? { kind: 'found', saves: found.saves, bytes: found.bytes } : { kind: 'none' }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** What the page shows. `vault` is the backup place, or null when it isn't ready. */
export async function keptReport(dir: string, vault: string | null): Promise<KeptReport> {
  const { cards, unreadable } = await loadRecords(dir)
  const notes: string[] = []
  if (unreadable.length > 0) notes.push(recordsUnreadableWords(unreadable.length))
  if (vault === null) return { rows: [], notes: [NO_PLACE, ...notes], noPlace: true }
  const { facts, unmatched } = await backupFacts(vault)
  if (facts === null) notes.push(BACKUP_FOLDER_UNREADABLE)
  const unmatchedLine = unmatchedWords(unmatched)
  if (unmatchedLine) notes.push(unmatchedLine)
  const rows: KeptRow[] = []
  for (const card of cards) {
    const mine = facts === null ? [] : backupsOfCard(card.snapshot.fingerprint, facts)
    const row = keptRowOf({ id: card.id, name: card.name }, mine, await savesLookOf(vault, card))
    if (row) rows.push(row)
  }
  return { rows, notes, noPlace: false }
}

/**
 * Checks one backup of one remembered card. The card is its record id and the backup its number in that card's list
 * (see backupsOfCard). Refuses an unknown card, and a number that is not one of its backups. The name stays here.
 */
export async function keptCheck(
  dir: string,
  vault: string,
  id: string,
  ref: number,
  options: CheckOptions
): Promise<{ name: string; result: BackupCheck } | null> {
  const card = (await loadRecords(dir)).cards.find((c) => c.id === id)
  if (!card) return null
  const { facts } = await backupFacts(vault)
  const item = facts ? backupsOfCard(card.snapshot.fingerprint, facts)[ref] : undefined
  if (!item) throw new Error('Not a backup of this card')
  return { name: item.name, result: await checkBackup(vault, item.name, options) }
}

/** The folder to open for one remembered card: the backup folder, when it exists. Null for an unknown id. Never creates it. */
export async function keptFolderOf(dir: string, vault: string | null, id: string): Promise<string | null> {
  if (vault === null) return null
  const card = (await loadRecords(dir)).cards.find((c) => c.id === id)
  if (!card) return null
  const info = await stat(vault).catch(() => null)
  return info?.isDirectory() ? vault : null
}
