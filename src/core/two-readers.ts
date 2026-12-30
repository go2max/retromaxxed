/**
 * When may two card jobs run at the same time? Only when the app can prove that the two cards are different cards.
 * Everything else runs one after the other, as it does today.
 *
 * Proof (provenSeparate), both cards are whole drives in ONE drive list, and:
 *   - two different drive ids; neither id is a part of, or a view of, the other
 *   - both removable (the computer says so: true)
 *   - each card has its own partition devices: none missing, none shared, and no partition is the other drive
 *   - no mount folder is shared (compared with / only, no case)
 *   - each has a known size
 *   - and the two can be told apart: their sizes differ, or both have a strong mark (a volume id on every partition,
 *     see card-mark.ts) that does not share an id with the other. Two cards of the same size with weak marks look
 *     the same to the computer, so they are done one after the other (SERIAL_SENTENCE says why to the person).
 *
 * Each running job keeps a snapshot of its card (snapshotCard): id, size, partition layout and the head hash of the
 * card (the same check as new-cards.ts). Right before its password window and right before the first erased byte, the
 * job checks the card again (stillSameCard). Any difference stops that job only, and nothing is written.
 *
 * Pure: no Electron, no file, no timer. The caller reads the drives, hashes the head and decides what to do.
 */
import type { Drive, Partition } from './types'
import { isStrongMark } from './card-mark'

export type SeparationWhy =
  | 'missing-id'
  | 'same-id'
  | 'not-in-one-list'
  | 'not-removable'
  | 'part-of-other'
  | 'missing-device'
  | 'shared-device'
  | 'shared-mount'
  | 'missing-size'
  | 'cannot-tell-apart'

/** The sentence the page shows when two cards are done one after the other, with the reason in plain words. */
export const SERIAL_SENTENCE =
  'These two cards look the same to this computer: the same size, and no volume ids to tell them apart. So they are done one after the other.'

export type Separation = { ok: true } | { ok: false; why: SeparationWhy }

/** What a job remembers about its card, taken when the job starts. */
export interface CardSnapshot {
  id: string
  size: number | null
  /** One entry per partition, in the card's order: its size and its device name. */
  partitions: { size: number | null; device: string | null }[]
  /** The head hash of the card at the start. Null when it could not be read: then the card can't be re-checked. */
  head: string | null
}

/** Folder names compared without case and with one separator style, so "E:\\" and "e:/" are the same folder. */
function folderKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function devicesOf(drive: Drive): string[] {
  return drive.partitions.map((p: Partition) => p.device ?? '')
}

/**
 * Whether two cards can be used at the same time. `list` is one listing of the computer; both cards must be in it.
 * `false` means "one after the other". The first reason that fails is returned, so a test can name it.
 */
export function provenSeparate(a: Drive, b: Drive, list: readonly Drive[]): Separation {
  if (a.id === '' || b.id === '') return { ok: false, why: 'missing-id' }
  if (a.id === b.id) return { ok: false, why: 'same-id' }
  if (!list.some((d) => d.id === a.id) || !list.some((d) => d.id === b.id)) return { ok: false, why: 'not-in-one-list' }
  if (a.removable !== true || b.removable !== true) return { ok: false, why: 'not-removable' }
  const devicesA = devicesOf(a)
  const devicesB = devicesOf(b)
  // A part or a view of the other drive: its id is the other's, or one of its partitions is the other drive itself.
  if (devicesA.includes(b.id) || devicesB.includes(a.id) || a.id.startsWith(b.id) || b.id.startsWith(a.id)) return { ok: false, why: 'part-of-other' }
  if (devicesA.length === 0 || devicesB.length === 0 || [...devicesA, ...devicesB].some((d) => d === '')) return { ok: false, why: 'missing-device' }
  if (devicesA.some((d) => devicesB.includes(d))) return { ok: false, why: 'shared-device' }
  const mountsA = a.partitions.flatMap((p) => (p.mountPath ? [folderKey(p.mountPath)] : []))
  const mountsB = b.partitions.flatMap((p) => (p.mountPath ? [folderKey(p.mountPath)] : []))
  if (mountsA.some((m) => mountsB.includes(m))) return { ok: false, why: 'shared-mount' }
  if (a.size === null || b.size === null) return { ok: false, why: 'missing-size' }
  if (a.size === b.size) {
    if (!isStrongMark(a) || !isStrongMark(b)) return { ok: false, why: 'cannot-tell-apart' }
    const volumesA = a.partitions.map((p) => p.volumeId ?? '')
    if (volumesA.some((v) => b.partitions.some((p) => (p.volumeId ?? '') === v))) return { ok: false, why: 'cannot-tell-apart' }
  }
  return { ok: true }
}

/** The card as it is now, remembered when a job starts. */
export function snapshotCard(drive: Drive, head: string | null): CardSnapshot {
  return {
    id: drive.id,
    size: drive.size,
    partitions: drive.partitions.map((p) => ({ size: p.size, device: p.device ?? null })),
    head
  }
}

/**
 * True only when the card now at this drive id is the card the job started with: same id, same size, same partition
 * sizes and devices, and the same head hash. `now` is null when the card is no longer in the reader (pulled), and
 * `headNow` is null when it could not be read. Any doubt is a change.
 */
export function stillSameCard(started: CardSnapshot, now: Drive | null, headNow: string | null): boolean {
  if (now === null) return false
  if (started.head === null || headNow === null || headNow !== started.head) return false
  if (now.id !== started.id || now.size !== started.size) return false
  if (now.partitions.length !== started.partitions.length) return false
  return now.partitions.every((p, i) => {
    const before = started.partitions[i]
    return before !== undefined && p.size === before.size && (p.device ?? null) === before.device && before.size !== null
  })
}
