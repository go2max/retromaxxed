/**
 * The refusals that decide whether a write may start. They run in a fixed order and the first
 * one that applies wins. Nothing here changes a drive. The privileged helper runs them again.
 */
import { homedir, tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { realpathOfNearest } from '../real-path'
import type { Drive, Partition } from '../types'
import type { FlashRefusal, FlashTarget, ImageCheck } from '../move-types'
import { checkDrive, MAX_CARD_BYTES } from '../safety'
import { isInside, isValidDriveId } from './guard'

/** Writing refuses cards over this size. Handheld cards are smaller; bigger drives are likelier to be someone's backup disk. */
export const WRITE_MAX_BYTES = 1_100_000_000_000

/** The card we are moving from. It must stay untouched, because it is the way back. */
export interface SourceCard {
  id: string
  size: number
  partitions: Partition[]
}

export interface CheckOptions {
  platform?: NodeJS.Platform
  /** The system's minimum card size, from data/systems.json. */
  minCardBytes: number
  /** Folders a drive must not hold: the app, the home folder, the temporary folder. Defaults to those three. */
  protectedPaths?: string[]
  /**
   * Set only for the helper's second look, after it has itself removed this card's partitions. The first look proved
   * that this isn't the old card, and an empty card can't prove it again.
   */
  clearedByUs?: boolean
}

export type FlashCheck = { ok: true } | { ok: false; reason: FlashRefusal }

type OkImage = Extract<ImageCheck, { ok: true }>

const refuse = (reason: FlashRefusal): FlashCheck => ({ ok: false, reason })

/** Same fields as the confirmed partition, ignoring where the computer has mounted it. Mounts change on their own. */
export function partitionsMatch(a: Partition[], b: Partition[]): boolean {
  if (a.length !== b.length) return false
  return a.every((p, i) => {
    const q = b[i]!
    return p.label === q.label && p.filesystem === q.filesystem && p.size === q.size
  })
}

function sameLayout(a: { size: number | null; partitions: Partition[] }, b: { size: number | null; partitions: Partition[] }): boolean {
  return a.size === b.size && partitionsMatch(a.partitions, b.partitions)
}

/** The folders a drive must not hold when the caller gives none. */
export function defaultProtectedPaths(): string[] {
  return [homedir(), tmpdir(), dirname(process.execPath)]
}

/**
 * Makes the paths that checkFlash compares the real ones: links and Windows short names resolved, letter case
 * fixed, also for an image or folder that does not exist yet. Every caller of checkFlash goes through this first.
 */
export async function resolveForCheck(
  freshDrives: Drive[],
  image: OkImage,
  options: CheckOptions
): Promise<{ drives: Drive[]; image: OkImage; options: CheckOptions }> {
  const drives = await Promise.all(
    freshDrives.map(async (d) => ({
      ...d,
      partitions: await Promise.all(
        d.partitions.map(async (p) => ({ ...p, mountPath: p.mountPath ? await realpathOfNearest(resolve(p.mountPath)) : null }))
      )
    }))
  )
  const protectedPaths = await Promise.all((options.protectedPaths ?? defaultProtectedPaths()).map((p) => realpathOfNearest(resolve(p))))
  return {
    drives,
    image: { ...image, path: await realpathOfNearest(resolve(image.path)) },
    options: { ...options, protectedPaths }
  }
}

/**
 * True only when `card` can't be the card in `known`: its size in bytes differs, or its partitions have other sizes.
 * The drive id is not used: with one card reader every card gets the same id, and the same card can come back under
 * another. Names and formats are not used either, because a computer can take a moment to read them. Sizes come from
 * the card's own partition table. When the sizes can't tell the two apart, the answer is false, so the card is kept.
 */
export function isDifferentCard(
  known: { size: number | null; partitions: Partition[] },
  card: { size: number | null; partitions: Partition[] }
): boolean {
  if (known.size === null || card.size === null) return false
  if (known.size !== card.size) return true
  const sizes = (list: Partition[]) => list.map((p) => p.size).sort((a, b) => (a ?? 0) - (b ?? 0))
  const a = sizes(known.partitions)
  const b = sizes(card.partitions)
  // An empty or half-read list proves nothing.
  if (a.length === 0 || b.length === 0 || a.includes(null) || b.includes(null)) return false
  return a.length !== b.length || a.some((size, i) => size !== b[i])
}

/**
 * Decides whether `target` may be written with `image`. `freshDrives` is a new listing of the computer.
 * `sourceCard` is the card the handheld came from, or null when there is none.
 */
export function checkFlash(
  target: FlashTarget,
  freshDrives: Drive[],
  image: OkImage,
  sourceCard: SourceCard | null,
  options: CheckOptions
): FlashCheck {
  const platform = options.platform ?? process.platform
  const protectedPaths = options.protectedPaths ?? defaultProtectedPaths()

  // 1. not-allowed
  if (!isValidDriveId(target.id, platform)) return refuse('not-allowed')
  const fresh = freshDrives.find((d) => d.id === target.id)
  if (!fresh) return refuse('not-allowed')
  if (!checkDrive(fresh).ok) return refuse('not-allowed')
  if (fresh.size === null || fresh.size > MAX_CARD_BYTES || fresh.size > WRITE_MAX_BYTES) return refuse('not-allowed')
  for (const part of fresh.partitions) {
    if (!part.mountPath) continue
    for (const place of protectedPaths) {
      if (isInside(place, part.mountPath, platform)) return refuse('not-allowed')
    }
  }

  // 2. changed: what the person confirmed is no longer what is in the reader
  if (
    target.name !== fresh.name ||
    target.size !== fresh.size ||
    !partitionsMatch(target.partitions, fresh.partitions)
  ) {
    return refuse('changed')
  }

  // 3. is-source-card
  if (sourceCard) {
    const cleared = options.clearedByUs === true && fresh.partitions.length === 0
    if (sameLayout(sourceCard, fresh) || (!cleared && !isDifferentCard(sourceCard, fresh))) return refuse('is-source-card')
  }

  // 4. image-on-card: writing a card over the file it holds would destroy the image.
  // Only mounted partitions can be seen here. For an unmounted card the image is not detected: the computer
  // does not say which device a file lives on. The helper's own check runs after the unmount, where mounts are gone.
  for (const part of fresh.partitions) {
    if (part.mountPath && isInside(image.path, part.mountPath, platform)) return refuse('image-on-card')
  }

  // 5. too-small
  if (image.size > fresh.size || fresh.size < options.minCardBytes) return refuse('too-small')

  return { ok: true }
}
