/*
 * The copies made over Wi-Fi (handheld-wifi-saves.ts), as the Saves tab, the restore and the Tools page see them.
 *
 * A copy belongs to the handheld, not to the card in the computer. It is shown on a card's save when:
 *   - "same": the console folder and the save's name match, and the handheld folder (roms or roms2) is the card's games
 *     partition in the same place (first or second). Partitions are compared by path only, never by label.
 *   - "likely": only the save's name fits (another folder or partition). Shown as "most likely the same game", and never
 *     put back, because it may be a different game with the same name.
 *
 * Only reads here. A put-back goes through save-restore.ts, which checks the copy's checksum before anything is written.
 */
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HANDHELD_ROOTS, parseStoredIndex, STORE_FOLDER, type StoredIndex, type StoredSave } from './handheld-wifi-saves'
import { groupOf, readSaves, type SaveEntry } from './save-list'
import { gamesPartitions } from './scan'
import type { Drive } from './types'

/** The id prefix a Wi-Fi version has in the Saves tab, so a put-back knows which store to read. */
export const WIFI_ID_PREFIX = 'wifi-'
const MAX_INDEX_BYTES = 64 * 1024 * 1024

export const WIFI_DAMAGED_TEXT = "The copies made over Wi-Fi can't be read, so none are listed here. The card's own copies are unchanged."

export type WifiStore = { state: 'none' } | { state: 'damaged' } | { state: 'ok'; index: StoredIndex; folder: string }

/** Reads the Wi-Fi copies' list from the vault. Missing is "none"; a list that does not check out is "damaged". */
export async function readWifiStore(vault: string): Promise<WifiStore> {
  const folder = join(vault, STORE_FOLDER)
  const path = join(folder, 'index.json')
  const info = await lstat(path).catch(() => null)
  if (info === null) return { state: 'none' }
  if (!info.isFile() || info.size > MAX_INDEX_BYTES) return { state: 'damaged' }
  try {
    const index = parseStoredIndex(JSON.parse(await readFile(path, 'utf8')))
    return index === null ? { state: 'damaged' } : { state: 'ok', index, folder }
  } catch {
    return { state: 'damaged' }
  }
}

export interface WifiVersion {
  /** The version's id as the store has it (no prefix). */
  id: string
  /** The Wi-Fi id as the Saves tab sends it: WIFI_ID_PREFIX + id. */
  versionId: string
  /** The store's key for the save: "roms/gba/Zelda.srm". Never a computer path. */
  storeKey: string
  root: (typeof HANDHELD_ROOTS)[number]
  /** Path inside the console folder. */
  rel: string
  seen: string
  bytes: number
  sha256: string
  /** Much smaller than the copy before it. Kept, and marked so. */
  smaller: boolean
}

/** Splits a store record's path into its console folder and the parts inside it. Null when there are none. */
export function splitRel(rel: string): { folder: string; inside: string[] } | null {
  const parts = rel.split('/')
  if (parts.length < 2) return null
  return { folder: parts[0]!, inside: parts.slice(1) }
}

function partIndexOf(drive: Drive, label: string): number {
  return gamesPartitions(drive).findIndex((p) => p.label === label)
}

/** "same", "likely", or null, for one store record against one save on the card. */
export function matchOf(drive: Drive, record: StoredSave, save: SaveEntry): 'same' | 'likely' | null {
  const split = splitRel(record.rel)
  if (split === null) return null
  const group = groupOf(split.folder, split.inside).group
  if (save.group.toLowerCase() !== group.toLowerCase()) return null
  const samePlace = save.folder.toLowerCase() === split.folder.toLowerCase() && partIndexOf(drive, save.partition) === HANDHELD_ROOTS.indexOf(record.root as (typeof HANDHELD_ROOTS)[number])
  return samePlace ? 'same' : 'likely'
}

/** Every version in the store, flattened, newest first. */
export function allWifiVersions(index: StoredIndex): WifiVersion[] {
  const out: WifiVersion[] = []
  for (const record of Object.values(index.saves)) {
    for (const v of record.versions) {
      out.push({
        id: v.id,
        versionId: `${WIFI_ID_PREFIX}${v.id}`,
        storeKey: record.key,
        root: record.root as WifiVersion['root'],
        rel: record.rel,
        seen: v.seen,
        bytes: v.bytes,
        sha256: v.sha256,
        smaller: v.smaller === true
      })
    }
  }
  return out.sort((a, b) => (a.seen < b.seen ? 1 : a.seen > b.seen ? -1 : 0))
}

export interface WifiMatched extends WifiVersion {
  match: 'same' | 'likely'
}

/** The Wi-Fi versions that belong on one card save. Empty when none, or when the store is missing or damaged. */
export function versionsForSave(drive: Drive, index: StoredIndex, save: SaveEntry): WifiMatched[] {
  const out: WifiMatched[] = []
  for (const record of Object.values(index.saves)) {
    const match = matchOf(drive, record, save)
    if (match === null) continue
    for (const v of allWifiVersions({ format: 1, saves: { [record.key]: record } })) out.push({ ...v, match })
  }
  return out
}

/** For the Saves tab: the Wi-Fi versions of one save on the card now. Only reads. */
export async function wifiVersionsForKey(drive: Drive, vault: string, key: string): Promise<{ state: WifiStore['state']; versions: WifiMatched[] }> {
  const store = await readWifiStore(vault)
  if (store.state !== 'ok') return { state: store.state, versions: [] }
  const listing = await readSaves(drive)
  const save = listing.saves.find((s) => s.key === key)
  if (!save) return { state: 'ok', versions: [] }
  return { state: 'ok', versions: versionsForSave(drive, store.index, save).sort((a, b) => (a.seen < b.seen ? 1 : a.seen > b.seen ? -1 : 0)) }
}
