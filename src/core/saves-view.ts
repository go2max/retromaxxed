import { consoleName } from './consoles'
import { readSaves, type SaveEntry, type SaveKind, type SaveListing } from './save-list'
import { cardKeyOf, fingerprintOf, isOwnVersion, vaultIndexOf, vaultSummary, type SaveRecord, type VersionRef } from './save-vault'
import { readWifiStore, WIFI_DAMAGED_TEXT } from './wifi-copies'
import type { Drive } from './types'

/*
 * What the Saves tab shows, built from the card as read now and the computer's copies. Only reads. Ids are save keys,
 * never paths. Nothing here names a folder on the computer.
 */

export interface SaveRow {
  id: string
  title: string
  consoleName: string
  kind: SaveKind
  state: SaveEntry['state']
  files: number
  bytes: number
  /** ISO 8601 of the newest file, or null. */
  modified: string | null
  versions: number
  /** The newest version that is not empty, or null. */
  newestGoodId: string | null
  newestGoodSeen: string | null
  /** The count of versions to keep, or null for All. */
  keepLast: number | null
}

export interface GoneRow {
  id: string
  title: string
  consoleName: string
  kind: SaveKind
  /** ISO 8601 of the last time this save was seen on the card, or null. */
  lastSeen: string | null
  newestGoodId: string | null
  /** True when the save is on the card now but empty. False when it is missing. */
  emptyNow: boolean
  /** True when the person removed this save on purpose. It is listed under "Not on the card any more". */
  dismissed: boolean
}

export interface SavesView {
  cardName: string
  /** ISO 8601 of the last read of this card that the computer kept, or null. */
  comparedWith: string | null
  /** A plain sentence when the saves list had to be rebuilt. */
  recovered: string | null
  /** Plain sentences about saves that couldn't be read. */
  notes: string[]
  /** Missing saves the person hasn't dismissed. */
  gone: GoneRow[]
  /** Missing saves the person removed on purpose, with their copies still there. */
  notOnCard: GoneRow[]
  empty: GoneRow[]
  saves: SaveRow[]
  /** True when the card's size can't be read, so no copies are kept for it. */
  unidentified: boolean
  /** True when the card has no volume ids, so its copies are shared with every other card of the same size. */
  sharedSize: boolean
  vaultBytes: number
  /** Count of saves the computer knows about, on this card or not. */
  known: number
}

/** The newest version that isn't empty. */
export function newestGood(record: SaveRecord | undefined): VersionRef | null {
  if (!record) return null
  for (let i = record.versions.length - 1; i >= 0; i--) {
    const v = record.versions[i]!
    if (!v.empty && isOwnVersion(v)) return v
  }
  return null
}

/** Builds the Saves tab's view of one card. Null when the card can't be read. */
export async function buildSavesView(drive: Drive, vault: string): Promise<SavesView | null> {
  const listing: SaveListing = await readSaves(drive)
  const summary = await vaultSummary(drive, vault, listing)
  const indexed = await vaultIndexOf(drive, vault)
  const records = indexed?.index.saves ?? {}

  const saves: SaveRow[] = listing.saves.map((save) => {
    const record = records[save.key]
    const good = newestGood(record)
    return {
      id: save.key,
      title: save.game ?? save.group,
      consoleName: save.consoleName,
      kind: save.kind,
      state: save.state,
      files: save.files.length,
      bytes: save.bytes,
      modified: save.modifiedMs > 0 ? new Date(save.modifiedMs).toISOString() : null,
      versions: record?.versions.filter(isOwnVersion).length ?? 0,
      newestGoodId: good?.id ?? null,
      newestGoodSeen: good?.seen ?? null,
      keepLast: record?.keepLast ?? null
    }
  })

  const empty: GoneRow[] = saves
    .filter((row) => row.state === 'empty')
    .map((row) => ({
      id: row.id,
      title: row.title,
      consoleName: row.consoleName,
      kind: row.kind,
      lastSeen: summary.lastSeen,
      newestGoodId: row.newestGoodId,
      emptyNow: true,
      dismissed: false
    }))

  const missing: GoneRow[] = summary.missing.map((record) => ({
    id: record.key,
    title: record.game ?? record.group,
    consoleName: consoleName(record.folder),
    kind: record.kind,
    lastSeen: record.lastSeen,
    newestGoodId: newestGood(record)?.id ?? null,
    emptyNow: false,
    dismissed: record.dismissed === true
  }))
  const gone = missing.filter((row) => !row.dismissed)
  const notOnCard = missing.filter((row) => row.dismissed)

  const notes = [...listing.notes]
  if (listing.saves.some((s) => s.state === 'unreadable')) {
    notes.push("Some saves on the card couldn't be read, so they are not counted as missing.")
  }
  if (listing.saves.some((s) => s.state === 'too-big')) {
    notes.push('Some saves are too big to keep copies of here. Use the Backup tab to copy them.')
  }
  if ((await readWifiStore(vault)).state === 'damaged') notes.push(WIFI_DAMAGED_TEXT)
  return {
    cardName: drive.name,
    comparedWith: summary.lastSeen,
    recovered: summary.recovered,
    notes,
    gone,
    notOnCard,
    empty,
    saves,
    unidentified: summary.unidentified,
    sharedSize: fingerprintOf(drive) !== null && cardKeyOf(drive) === fingerprintOf(drive),
    vaultBytes: summary.sizeBytes,
    known: summary.saves
  }
}
