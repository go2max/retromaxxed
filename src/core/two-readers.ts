/**
 * When may two card jobs run at the same time? Only when the app can prove that the two cards are different cards.
 * Everything else runs one after the other, as it does today.
 *
 * Proof, all of these at once (see provenSeparate):
 *   - two different drive ids, both present now
 *   - each card has its own partition devices, and no partition device is shared
 *   - no mount folder is shared (compared with / only, no case)
 *   - the sizes prove the cards differ (isDifferentCard: a size differs). Same-size cards are never proven apart.
 *
 * A running job keeps a snapshot of its card (snapshotCard). Before each step it checks the card again
 * (stillSameCard): a card that was pulled, or whose drive id now belongs to another card, stops the job.
 *
 * Pure: no Electron, no file, no timer. The caller reads the drives and decides what to do with the answer.
 */
import { isDifferentCard } from './different-card'
import type { Drive, Partition } from './types'

export type SeparationWhy = 'missing-id' | 'same-id' | 'missing-device' | 'shared-device' | 'shared-mount' | 'not-proven-different'

export type Separation = { ok: true } | { ok: false; why: SeparationWhy }

/** What the app remembers about a card while a job uses it. */
export interface CardSnapshot {
  id: string
  size: number | null
  /** One entry per partition, in the card's order: its size and its device name. */
  partitions: { size: number | null; device: string | null }[]
}

/** Folder names compared without case and with one separator style, so "E:\\" and "e:/" are the same folder. */
function folderKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function devicesOf(drive: Drive): string[] {
  return drive.partitions.map((p: Partition) => p.device ?? '')
}

/**
 * Whether two cards that are both in the computer now can be used at the same time. `false` means "one after the other".
 * The first reason that fails is returned, so a test can name it.
 */
export function provenSeparate(a: Drive, b: Drive): Separation {
  if (a.id === '' || b.id === '') return { ok: false, why: 'missing-id' }
  if (a.id === b.id) return { ok: false, why: 'same-id' }
  const devicesA = devicesOf(a)
  const devicesB = devicesOf(b)
  if (devicesA.length === 0 || devicesB.length === 0 || [...devicesA, ...devicesB].some((d) => d === '')) return { ok: false, why: 'missing-device' }
  if (devicesA.some((d) => devicesB.includes(d))) return { ok: false, why: 'shared-device' }
  const mountsA = a.partitions.flatMap((p) => (p.mountPath ? [folderKey(p.mountPath)] : []))
  const mountsB = b.partitions.flatMap((p) => (p.mountPath ? [folderKey(p.mountPath)] : []))
  if (mountsA.some((m) => mountsB.includes(m))) return { ok: false, why: 'shared-mount' }
  if (!isDifferentCard(a, b)) return { ok: false, why: 'not-proven-different' }
  return { ok: true }
}

/** The card as it is now, remembered when a job starts. */
export function snapshotCard(drive: Drive): CardSnapshot {
  return {
    id: drive.id,
    size: drive.size,
    partitions: drive.partitions.map((p) => ({ size: p.size, device: p.device ?? null }))
  }
}

/**
 * True only when the card now at this drive id is the card the job started with: same id, same size, same partition
 * sizes and devices. `now` is null when the card is no longer in the reader (pulled). Any doubt is a change.
 */
export function stillSameCard(started: CardSnapshot, now: Drive | null): boolean {
  if (now === null) return false
  if (now.id !== started.id || now.size !== started.size) return false
  if (now.partitions.length !== started.partitions.length) return false
  return now.partitions.every((p, i) => {
    const before = started.partitions[i]
    return before !== undefined && p.size === before.size && (p.device ?? null) === before.device && before.size !== null
  })
}
