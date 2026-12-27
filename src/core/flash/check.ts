/**
 * The refusals that decide whether a write may start. They run in a fixed order and the first
 * one that applies wins. Nothing here changes a drive. The privileged helper runs them again.
 */
import { homedir, tmpdir } from 'node:os'
import { dirname } from 'node:path'
import type { Drive, Partition } from '../types'
import type { FlashRefusal, FlashTarget, ImageCheck } from '../move-types'
import { checkDrive, MAX_CARD_BYTES } from '../safety'
import { isInside, isValidDriveId, samePath } from './guard'

/** The card we are moving from. It must stay untouched, because it is the way back. */
/** Writing refuses cards over this size. Handheld cards are smaller; bigger drives are likelier to be someone's backup disk. */
export const WRITE_MAX_BYTES = 1_100_000_000_000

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
}

export type FlashCheck = { ok: true } | { ok: false; reason: FlashRefusal }

type OkImage = Extract<ImageCheck, { ok: true }>

const refuse = (reason: FlashRefusal): FlashCheck => ({ ok: false, reason })

/** Same fields as the confirmed partition, ignoring where the computer has mounted it. Mounts change on their own. */
function partitionsMatch(a: Partition[], b: Partition[]): boolean {
  if (a.length !== b.length) return false
  return a.every((p, i) => {
    const q = b[i]!
    return p.label === q.label && p.filesystem === q.filesystem && p.size === q.size
  })
}

function sameLayout(a: { size: number | null; partitions: Partition[] }, b: { size: number | null; partitions: Partition[] }): boolean {
  return a.size === b.size && partitionsMatch(a.partitions, b.partitions)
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
  const protectedPaths = options.protectedPaths ?? [homedir(), tmpdir(), dirname(process.execPath)]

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
    if (samePath(sourceCard.id, fresh.id, platform) || sameLayout(sourceCard, fresh)) {
      return refuse('is-source-card')
    }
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
