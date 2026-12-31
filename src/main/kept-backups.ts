import { stat } from 'node:fs/promises'
import { checkBackup, listBackupsStatus, readBackupIdentity, type CheckOptions } from '../core/backup'
import {
  BACKUP_FOLDER_UNREADABLE,
  groupKept,
  NO_PLACE,
  recordsUnreadableWords,
  SAVES_FOLDER_UNREADABLE,
  unmatchedWords,
  type BackupFacts,
  type FolderFact,
  type Holder,
  type KeptReport,
  type Words
} from '../core/kept-backups'
import { loadCards, type RememberedCard } from '../core/my-cards'
import { fingerprintOfSizes, savesFolderFacts, savesFolders } from '../core/save-vault'
import type { BackupCheck } from '../core/types'

/*
 * Reading for the "Backups on this computer" page. Starts from the disk: every backup and every saves folder, whether or
 * not its card is in My cards. Only reads: never moves a record, never writes a backup or a card. The window never gets
 * or sends a path: a row is named by its id, and a backup by its number in that row.
 */

interface Read {
  report: KeptReport
  items: Map<string, BackupFacts[]>
}

async function loadRecords(dir: string): Promise<{ cards: RememberedCard[]; unreadable: string[] }> {
  const loaded = await loadCards(dir, { moveDamaged: false }).catch(() => ({ cards: [] as RememberedCard[], unreadable: [] as string[] }))
  return { cards: loaded.cards, unreadable: loaded.unreadable }
}

async function readAll(dir: string, vault: string): Promise<Read> {
  const { cards, unreadable } = await loadRecords(dir)
  const notes: Words[] = []
  if (unreadable.length > 0) notes.push(recordsUnreadableWords(unreadable.length))
  const holders: Holder[] = cards.map((c) => ({
    id: c.id,
    name: c.name,
    fingerprint: c.snapshot.fingerprint,
    cardKey: c.snapshot.cardKey ?? null
  }))

  const backups: BackupFacts[] = []
  const listed = await listBackupsStatus(vault)
  if (!listed.readable) notes.push(BACKUP_FOLDER_UNREADABLE)
  let unmatched = 0
  if (listed.readable) {
    for (const row of listed.rows) {
      const identity = await readBackupIdentity(vault, row.name)
      if (identity === null) {
        unmatched += 1
        continue
      }
      const fingerprint =
        identity.cardSize !== null ? fingerprintOfSizes([identity.cardSize, ...identity.partitionSizes]) : null
      backups.push({
        name: row.name,
        created: identity.created ?? row.created,
        bytes: row.bytes,
        complete: row.complete,
        fingerprint,
        cardKey: identity.cardKey,
        cardName: identity.cardName,
        cardSize: identity.cardSize
      })
    }
  }
  const unmatchedLine = unmatchedWords(unmatched)
  if (unmatchedLine) notes.push(unmatchedLine)

  const folders: FolderFact[] = []
  const saves = await savesFolders(vault)
  if (saves === 'unreadable') notes.push(SAVES_FOLDER_UNREADABLE)
  else {
    for (const folder of saves) {
      const facts = await savesFolderFacts(folder.dir)
      if (facts === null) continue
      if (facts === 'unreadable') {
        folders.push({ key: folder.key, fingerprint: folder.key.includes(' ') ? null : folder.key, cardName: folder.readableName, saves: 0, bytes: 0, unreadable: true })
        continue
      }
      folders.push({ key: folder.key, fingerprint: facts.fingerprint, cardName: facts.cardName || folder.readableName, saves: facts.saves, bytes: facts.bytes, unreadable: false })
    }
  }

  const { rows, items } = groupKept(holders, backups, folders)
  return { report: { rows, notes, noPlace: false }, items }
}

/** What the page shows. `vault` is the backup place, or null when it isn't ready. */
export async function keptReport(dir: string, vault: string | null): Promise<KeptReport> {
  if (vault === null) {
    const { unreadable } = await loadRecords(dir)
    return { rows: [], notes: [NO_PLACE, ...(unreadable.length > 0 ? [recordsUnreadableWords(unreadable.length)] : [])], noPlace: true }
  }
  return (await readAll(dir, vault)).report
}

/**
 * Checks one backup of one row. `rowId` must be a row the disk gives now, and `ref` a number in that row. Refuses
 * anything else. The name stays here.
 */
export async function keptCheck(dir: string, vault: string, rowId: string, ref: number, options: CheckOptions): Promise<{ name: string; result: BackupCheck } | null> {
  const read = await readAll(dir, vault)
  if (!read.report.rows.some((r) => r.id === rowId)) return null
  const item = read.items.get(rowId)?.[ref]
  if (!item) throw new Error('Not a backup of this card')
  return { name: item.name, result: await checkBackup(vault, item.name, options) }
}

/** The folder to open: the backup folder, when a row of the disk has this id and the folder exists. Never creates it. */
export async function keptFolderOf(dir: string, vault: string | null, rowId: string): Promise<string | null> {
  if (vault === null) return null
  const read = await readAll(dir, vault)
  if (!read.report.rows.some((r) => r.id === rowId)) return null
  const info = await stat(vault).catch(() => null)
  return info?.isDirectory() ? vault : null
}
