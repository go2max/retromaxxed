/**
 * The basic refusals for a card that is about to be formatted: the guard, the card the person confirmed, the protected
 * folders, and the system cards when they are plugged in. Pure: nothing here reads the disk or runs a program.
 */
import type { Drive, Partition } from '../types'
import { checkDrive, MAX_CARD_BYTES } from '../safety'
import { isInside, isValidDriveId } from './guard'
import { isDifferentCard, partitionsMatch, WRITE_MAX_BYTES } from './check'
import { MIN_FORMAT_BYTES } from './format-plan'
import type { CardShape } from '../games-card'

export interface FormatTarget {
  id: string
  name: string
  size: number
  partitions: Partition[]
}

export type FormatRefusal =
  /** The card's file list is damaged. Making it new repairs that and erases everything: back up first. */
  | 'card-file-list'
  | 'unreadable'
  | 'not-allowed'
  | 'changed'
  | 'system-card'
  | 'too-small'
  | 'too-large'
  | 'label'
  | 'name-not-typed'
  | 'no-tool'
  | 'busy'
  | 'off'
  | 'unsafe-path'

export type FormatCheck = { ok: true } | { ok: false; reason: FormatRefusal; text: string }

const refuse = (reason: FormatRefusal, text: string): FormatCheck => ({ ok: false, reason, text })

/**
 * Decides whether `target` may be formatted. `fresh` is a new listing of the computer. `systemCards` are the cards that
 * must never be formatted (the system card and the one this flow wrote). Mount paths must already be resolved.
 * A card is the system card unless the sizes and partitions show it is a different card: when they can't tell, it is refused.
 */
export function checkFormatTarget(
  target: FormatTarget,
  fresh: Drive[],
  systemCards: CardShape[] | { size: number | null; partitions: Partition[] }[],
  platform: NodeJS.Platform,
  protectedPaths: string[]
): FormatCheck {
  if (!isValidDriveId(target.id, platform)) return refuse('not-allowed', 'This is not a drive the app can format.')
  const now = fresh.find((d) => d.id === target.id)
  if (!now) return refuse('changed', 'The card is no longer plugged in. Look again.')
  const safety = checkDrive(now)
  if (!safety.ok) return refuse('not-allowed', safety.reason)
  if (now.size === null || now.size > MAX_CARD_BYTES || now.size > WRITE_MAX_BYTES) return refuse('too-large', 'This card is too large to be a games card.')
  if (now.size < MIN_FORMAT_BYTES) return refuse('too-small', 'This card is too small to be a games card.')
  for (const part of now.partitions) {
    if (!part.mountPath) continue
    for (const place of protectedPaths) {
      if (isInside(place, part.mountPath, platform)) return refuse('not-allowed', 'This card holds the app or your home folder, so it is not a card the app can format.')
    }
  }
  if (target.name !== now.name || target.size !== now.size || !partitionsMatch(target.partitions, now.partitions)) {
    return refuse('changed', 'The card changed after you chose it. Look again before formatting.')
  }
  for (const known of systemCards) {
    if (!isDifferentCard(known, now)) {
      return refuse('system-card', 'This is your system card (or the card this flow wrote). It is never formatted here.')
    }
  }
  return { ok: true }
}

