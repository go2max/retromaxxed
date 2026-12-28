import { randomBytes } from 'node:crypto'
import { checkDrive } from './safety'
import { folderReadable, readSaves, type SaveListing } from './save-list'
import {
  changeIndex,
  fingerprintOf,
  isKeepLast,
  objectsNamedBy,
  removeObjectFile,
  removeVersionRecord,
  vaultSnapshot,
  versionMatches,
  type SaveRecord,
  type VaultIndex,
  type VersionRef
} from './save-vault'
import { newestGood } from './saves-view'
import type { Drive } from './types'

/*
 * Keeping versions on purpose, and keeping only a set number of them. Everything here is an explicit action by the
 * person. Nothing is removed by a keep, a plug-in or a read.
 *
 * A version is never removed when it is: the newest version, the newest good one (not empty), marked Keep, added from
 * someone else's shared save, or the same as what the card holds now. A save is skipped, not guessed at, when its
 * copy on the card couldn't be read or is too big, or when its folder on the card couldn't be read.
 *
 * Removing is in two steps. The index is written first, without the versions. Then the files are removed one at a
 * time: only object files and version records whose names the index named. A stop in between leaves extra files,
 * never an index that names a missing file. A file still used by another version (same checksum) stays. A damaged
 * index stops everything: nothing is removed from a copy that isn't the current index.
 */

/** The keep counts the Saves tab offers. "All" is kept as null. */
export const KEEP_CHOICES = [5, 10, 20, 50] as const

export type KeepChoice = number | 'all'

/** What a preview of a keep count would remove. Nothing is changed by a preview. */
export interface RetentionPreview {
  planId: string
  key: string
  /** The count the save would have, or null for All. */
  keepLast: number | null
  /** Versions that would be removed. */
  count: number
  /** Bytes that would be freed: each object counted once, and only when no kept version still names it. */
  bytes: number
  /** Plain reason the save was not checked, when it wasn't. Its versions are never removed then. */
  blocked: string | null
  /** Plain reason nothing can be done here (the saves list is damaged, or the save has no copies). */
  refused: string | null
}

export interface RetentionOutcome {
  status: 'done' | 'stopped' | 'failed'
  removed: number
  /** Object files and version records that could not be removed. They are left in place and are harmless. */
  filesLeft: number
}

interface StoredRetention {
  cardId: string
  key: string
  keepLast: number | null
  removeIds: string[]
  createdMs: number
}

const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const plans = new Map<string, StoredRetention>()

function remember(plan: StoredRetention): string {
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  const now = Date.now()
  for (const [key, value] of plans) {
    if (now - value.createdMs > PLAN_MAX_AGE_MS) plans.delete(key)
  }
  while (plans.size > PLAN_LIMIT) plans.delete(plans.keys().next().value!)
  return id
}

/** Whether a version is protected for a reason other than its position. Null when it is not. */
function protectedReason(record: SaveRecord, version: VersionRef, listing: SaveListing): string | null {
  if (version.keep === true) return 'kept'
  if (version.origin !== undefined && version.origin !== null && version.origin !== false) return 'shared'
  if (newestGood(record)?.id === version.id) return 'newest-good'
  const card = listing.saves.find((s) => s.key === record.key)
  if (card && (card.state === 'ok' || card.state === 'empty') && versionMatches(version, card.files)) return 'on-card'
  return null
}

/**
 * The versions a keep count would remove from one save, oldest first. `blocked` names why the save was not checked; then
 * nothing is removed. The newest version is never in the list, whatever the count.
 */
export function removalsFor(
  record: SaveRecord,
  keepLast: number | null,
  listing: SaveListing
): { remove: VersionRef[]; blocked: string | null } {
  if (keepLast === null) return { remove: [], blocked: null }
  const card = listing.saves.find((s) => s.key === record.key)
  if (card?.state === 'unreadable') return { remove: [], blocked: "The card's copy couldn't be read, so nothing was removed." }
  if (card?.state === 'too-big') return { remove: [], blocked: "The card's copy is too big to check here, so nothing was removed." }
  if (!card && !folderReadable(listing, record.partition, record.folder)) {
    return { remove: [], blocked: "Its folder on the card couldn't be read, so nothing was removed." }
  }
  const n = record.versions.length
  const remove: VersionRef[] = []
  for (let i = 0; i < n - keepLast; i++) {
    const version = record.versions[i]!
    if (i === n - 1) continue
    if (protectedReason(record, version, listing) !== null) continue
    remove.push(version)
  }
  return { remove, blocked: null }
}

/** Bytes that removing these versions would free: each object once, and only when no other version still names it. */
function bytesFreedBy(index: VaultIndex, key: string, removeIds: Set<string>): number {
  const record = index.saves[key]
  if (!record) return 0
  const sizes = new Map<string, number>()
  for (const version of record.versions) {
    if (!removeIds.has(version.id)) continue
    for (const file of version.files) sizes.set(file.sha256, file.bytes)
  }
  if (sizes.size === 0) return 0
  const kept = new Set<string>()
  for (const other of Object.values(index.saves)) {
    for (const version of other.versions) {
      if (other.key === key && removeIds.has(version.id)) continue
      for (const file of version.files) kept.add(file.sha256)
    }
  }
  let total = 0
  for (const [sha, bytes] of sizes) if (!kept.has(sha)) total += bytes
  return total
}

/** Sets or clears the Keep mark on one version. Writes the index only. Null when the index can't be changed. */
export async function setVersionKept(drive: Drive, vault: string, key: string, versionId: string, keep: boolean): Promise<boolean | null> {
  if (!checkDrive(drive).ok || fingerprintOf(drive) === null) return null
  return changeIndex(drive, vault, async (index) => {
    const version = index.saves[key]?.versions.find((v) => v.id === versionId)
    if (!version) return { result: false, changed: false }
    if (keep) version.keep = true
    else delete version.keep
    return { result: true, changed: true }
  })
}

/** Works out what a keep count would remove from one save. Reads the card and the vault; changes nothing. */
export async function planRetention(drive: Drive, vault: string, key: string, choice: KeepChoice): Promise<RetentionPreview | null> {
  if (!checkDrive(drive).ok || fingerprintOf(drive) === null) return null
  if (choice !== 'all' && !isKeepLast(choice)) return null
  const keepLast = choice === 'all' ? null : choice
  const snapshot = await vaultSnapshot(drive, vault)
  const base = { planId: '', key, keepLast, count: 0, bytes: 0, blocked: null as string | null }
  if (snapshot === null) return { ...base, refused: "This save has no copies on this computer yet." }
  if (snapshot.source !== 'current') {
    return { ...base, refused: 'The saves list is damaged or from a newer version of the app, so nothing can be removed here.' }
  }
  const record = snapshot.index.saves[key]
  if (!record) return { ...base, refused: 'This save has no copies on this computer.' }
  const listing = await readSaves(drive)
  const { remove, blocked } = removalsFor(record, keepLast, listing)
  const removeIds = remove.map((v) => v.id)
  const bytes = bytesFreedBy(snapshot.index, key, new Set(removeIds))
  const planId = remember({ cardId: fingerprintOf(drive)!, key, keepLast, removeIds, createdMs: Date.now() })
  return { planId, key, keepLast, count: removeIds.length, bytes, blocked, refused: null }
}

/**
 * Carries out a preview: writes the index with the new count and without the removed versions, then removes the files
 * the index no longer needs, one at a time. Only the versions the preview named are removed, and only if they are still
 * not protected. `hooks.afterIndex` runs between the two steps; a throw there is a stop, and the files are left.
 */
export async function applyRetention(
  drive: Drive,
  vault: string,
  planId: string,
  hooks: { afterIndex?: () => void | Promise<void> } = {}
): Promise<RetentionOutcome | null> {
  const stored = plans.get(planId)
  plans.delete(planId)
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return null
  const listing = await readSaves(drive)
  const outcome: RetentionOutcome = { status: 'done', removed: 0, filesLeft: 0 }
  const allowed = new Set(stored.removeIds)
  let doomedShas: string[] = []
  let doomedIds: string[] = []

  let result: boolean | null
  try {
    result = await changeIndex(
    drive,
    vault,
    async (index) => {
      const record = index.saves[stored.key]
      if (!record) return { result: false, changed: false }
      const { remove } = removalsFor(record, stored.keepLast, listing)
      const removing = remove.filter((v) => allowed.has(v.id))
      const removeSet = new Set(removing.map((v) => v.id))
      const before = record.keepLast ?? null
      if (removing.length === 0 && before === stored.keepLast) return { result: true, changed: false }
      doomedIds = removing.map((v) => v.id)
      doomedShas = [...new Set(removing.flatMap((v) => v.files.map((f) => f.sha256)))]
      record.keepLast = stored.keepLast
      record.versions = record.versions.filter((v) => !removeSet.has(v.id))
      outcome.removed = removing.length
      return { result: true, changed: true }
    },
    async (dir, index) => {
      // The index now names none of the doomed versions. Files go next, one at a time, and only if nothing names them.
      try {
        if (hooks.afterIndex) await hooks.afterIndex()
      } catch {
        // A stop: the index is already right, and the files that were due to go stay where they are.
        outcome.status = 'stopped'
        outcome.filesLeft = doomedShas.length + doomedIds.length
        return
      }
      const named = objectsNamedBy(index)
      for (const sha of doomedShas) {
        if (named.has(sha)) continue
        if (!(await removeObjectFile(dir, sha))) outcome.filesLeft++
      }
      for (const id of doomedIds) {
        if (!(await removeVersionRecord(dir, id))) outcome.filesLeft++
      }
    }
    )
  } catch {
    // The index could not be written, so nothing was removed.
    return { status: 'failed', removed: 0, filesLeft: 0 }
  }
  if (result === null) return null
  return outcome
}
