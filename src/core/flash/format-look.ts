/**
 * The rules that protect the system card when it is NOT plugged in (most people have one card reader).
 * A card is refused when it LOOKS like a system card, when it is remembered as one, or when it can't be read well enough
 * to tell. Both the app and the privileged helper run these on their own fresh listing. The job file is never enough.
 */
import { readdir } from 'node:fs/promises'
import type { Drive } from '../types'
import { fingerprintOfSizes } from '../save-vault'
import { defaultProtectedPaths } from './check'
import { checkFormatTarget, type FormatTarget } from './format-check'
import type { CardShape } from '../games-card'

/** Start-up labels, the games partition label of a system card, and the files that start a handheld. */
const START_UP_LABELS = new Set(['BOOT', 'EMUELEC', 'EASYROMS', 'ROOTFS', 'ROOT'])
const START_UP_FILES = (name: string): boolean => {
  const low = name.toLowerCase()
  return low === 'boot.ini' || low === 'extlinux' || low.endsWith('.dtb')
}
/** Linux file systems. A games card is never one of these. */
const LINUX_FILESYSTEMS = new Set(['ext2', 'ext3', 'ext4', 'linux', 'btrfs', 'xfs', 'f2fs'])
/** File types a new games card is made of. A partition of one of these that can't be read needs the name typed. */
const COMMON_TYPES = new Set(['vfat', 'fat32', 'exfat', 'fat16', 'fat', 'microsoft basic data'])
/** Folders the computer adds to any card. They are not files the person put there, so they are not counted. */
const HIDDEN_SYSTEM_NAMES = new Set(['system volume information', '.trashes', '.fseventsd', '.spotlight-v100', '$recycle.bin', 'desktop.ini', 'thumbs.db', '.metadata_never_index'])

/** The names a person would count as files: hidden and system folders the computer makes are left out. */
export function visibleNames(names: string[]): string[] {
  return names.filter((n) => !n.startsWith('.') && !HIDDEN_SYSTEM_NAMES.has(n.toLowerCase()))
}

/** Top-level names of a mounted partition, or null when they can't be read. Unmounted partitions give null. */
export async function topNamesOf(mountPath: string | null): Promise<string[] | null> {
  if (!mountPath) return null
  try {
    return await readdir(mountPath)
  } catch {
    return null
  }
}

/** A partition that can't be read well enough to tell what it holds. */
export function unreadable(top: string[] | null): boolean {
  return top === null
}

/**
 * Why a card looks like a system card, or null. Runs without the system card: only the card's own partitions count.
 * Always refuses: a start-up label, an EASYROMS partition, a Linux partition, more than two partitions, or start-up
 * files at the top of a mounted partition.
 */
export function systemLook(drive: Drive, tops: Map<string, string[] | null>): string | null {
  if (drive.partitions.length > 2) return 'This card has more than two partitions, so it looks like a system card. It is not formatted here.'
  for (const p of drive.partitions) {
    const label = (p.label ?? '').toUpperCase()
    if (START_UP_LABELS.has(label)) {
      return `This card has a partition named ${p.label}, which a system card has. It is not formatted here.`
    }
    const fs = (p.filesystem ?? '').toLowerCase()
    if (LINUX_FILESYSTEMS.has(fs)) return 'This card has a Linux partition, so it looks like a system card. It is not formatted here.'
    const top = p.mountPath ? tops.get(p.mountPath) : null
    if (top && top.some(START_UP_FILES)) return 'This card holds start-up files at its top, so it is a system card. It is not formatted here.'
  }
  return null
}

/**
 * Whether the card is unreadable in a way that needs a decision. Zero partitions are fine. One partition of a common
 * type that can't be read is allowed only when the person types the card's name. Any other unreadable partition is refused.
 */
export function unreadableDecision(drive: Drive, tops: Map<string, string[] | null>): { refuse: string | null; needsName: boolean } {
  const bad = drive.partitions.filter((p) => unreadable(p.mountPath ? (tops.get(p.mountPath) ?? null) : null))
  if (bad.length === 0) return { refuse: null, needsName: false }
  if (drive.partitions.length === 0) return { refuse: null, needsName: false }
  const only = drive.partitions.length === 1 ? drive.partitions[0]! : null
  const type = (only?.filesystem ?? '').toLowerCase()
  if (only && COMMON_TYPES.has(type)) return { refuse: null, needsName: true }
  const which = bad[0]!
  return {
    refuse: `This computer can't read one of the card's partitions${which.label ? ` (${which.label})` : ''}, so it can't tell what the card holds. Plug the card in again, or check it on a computer that can read it. It is not formatted here.`,
    needsName: false
  }
}

/** Refused when the card's fingerprint is one of the remembered system cards. Fingerprints come from the app's records. */
export function rememberedSystem(drive: Drive, fingerprints: string[]): boolean {
  const fp = fingerprintOfSizes([drive.size, ...drive.partitions.map((p) => p.size)])
  return fp !== null && fingerprints.includes(fp)
}

export interface Decision {
  ok: boolean
  /** Plain words when refused. */
  text: string
  reason: 'system-card' | 'unreadable' | 'checked' | null
  /** True when the person must type the card's name, because the card may hold files or can't be read. */
  needsName: boolean
  /** Number of visible top-level entries, or null when they can't be counted. */
  files: number | null
}

/** Reads each mounted partition's top level, once. Shared by the app and the helper. */
export async function readTops(drive: Drive): Promise<Map<string, string[] | null>> {
  const tops = new Map<string, string[] | null>()
  for (const p of drive.partitions) if (p.mountPath) tops.set(p.mountPath, await topNamesOf(p.mountPath))
  return tops
}

/**
 * The whole decision for one card: the base checks, the system-card look, the remembered system cards, the known system
 * cards when they are plugged in, and the unreadable rule. `fresh` is the same listing the caller just made.
 */
export async function decideFormat(
  target: FormatTarget,
  fresh: Drive[],
  systemCards: CardShape[],
  platform: NodeJS.Platform,
  rememberedFingerprints: string[],
  protectedPaths: string[] = defaultProtectedPaths(),
  /**
   * The helper's second look, after it has unmounted the card: the top-level files can't be read then, so only the labels,
   * file systems, partition count and the card's identity are checked. The first look has already read the files.
   */
  recheck = false
): Promise<Decision> {
  const now = fresh.find((d) => d.id === target.id)
  const base = checkFormatTarget(target, fresh, systemCards, platform, protectedPaths)
  if (!now || !base.ok) {
    return { ok: false, text: base.ok ? 'The card is no longer plugged in.' : base.text, reason: base.ok ? null : base.reason === 'system-card' ? 'system-card' : 'checked', needsName: false, files: null }
  }
  const tops = recheck ? new Map<string, string[] | null>() : await readTops(now)
  const look = systemLook(now, tops)
  if (look) return { ok: false, text: look, reason: 'system-card', needsName: false, files: null }
  if (rememberedSystem(now, rememberedFingerprints)) {
    return { ok: false, text: 'This card is remembered as a system card. It is never formatted here.', reason: 'system-card', needsName: false, files: null }
  }
  if (recheck) return { ok: true, text: '', reason: null, needsName: false, files: null }
  const unread = unreadableDecision(now, tops)
  if (unread.refuse) return { ok: false, text: unread.refuse, reason: 'unreadable', needsName: false, files: null }
  let files: number | null = 0
  for (const p of now.partitions) {
    const top = p.mountPath ? tops.get(p.mountPath) ?? null : null
    if (top === null) {
      if ((p.size ?? 0) > 0) files = null
      continue
    }
    if (files !== null) files += visibleNames(top).length
  }
  const needsName = unread.needsName || files === null || files > 0
  return { ok: true, text: '', reason: null, needsName, files }
}

