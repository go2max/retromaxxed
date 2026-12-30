/*
 * Offers to put back damaged start-up files (issue #386). It reads only; putting files back goes through the
 * existing start-up restore (boot-restore.ts), which copies each file first so Undo can put it back byte for byte.
 *
 * What counts as "known good" here:
 * - A checked copy of THIS card. A backup made from this card (same card sizes), whose whole check passes, and
 *   whose start-up files pass their own checksums. Only these can give back boot.ini or a .dtb file. A copy made
 *   from another card is never offered, however it is confirmed.
 * - No published checksums are kept in this app for any system version, and the backups do not hold the tools
 *   folder. So a file with no checked copy is only named, never offered.
 *
 * Parts of the card: the start-up part (BOOT) and the games part, where the tools are. Only the start-up part is
 * compared with a copy. The expected tool files (expected-tools.ts) are named: present, missing or cut off. Never
 * offered. The Linux part is only reported.
 */
import { listBackups, readBackupIdentity } from './backup'
import { bootPartitions } from './changes'
import { planBootRestore, type BootRestorePreview } from './boot-restore'
import { checkExpectedTools, type ToolLine } from './expected-tools'
import { gamesPartitions } from './scan'
import { checkDrive } from './safety'
import { fingerprintOf, fingerprintOfSizes } from './save-vault'
import type { Drive } from './types'

/** How many of the newest copies are looked at before giving up. Each one is read in full, so the number is small. */
export const MAX_COPIES_TRIED = 3

export interface RepairOffer {
  name: string
  /** add: the card has no such file. replace: the card's file is not the copy's. */
  action: 'add' | 'replace'
  /** One plain sentence. */
  why: string
}

export interface RepairNamed {
  name: string
  why: string
}

export interface RepairReport {
  /** The checked copy the offers come from, or null when none could be used. */
  copy: { name: string; created: string | null } | null
  /** The preview id to pass to the restore. Null when there is nothing to offer. */
  planId: string | null
  offers: RepairOffer[]
  /** Files the copy has, that the restore won't put back, with the reason. */
  named: RepairNamed[]
  /** The expected tool files, each with its state. Never offered: the app keeps no checked copy of tools. */
  tools: ToolLine[]
  /** Plain sentences, in the order they should be read. */
  notes: string[]
}

/** The newest complete copies of this card (same card sizes), newest first, at most MAX_COPIES_TRIED of them. */
async function sameCardCopies(drive: Drive, vault: string): Promise<{ name: string; created: string | null }[]> {
  const cardId = fingerprintOf(drive)
  if (cardId === null) return []
  const found: { name: string; created: string | null }[] = []
  for (const backup of await listBackups(vault)) {
    if (!backup.complete) continue
    const identity = await readBackupIdentity(vault, backup.name)
    if (!identity || identity.cardSize === null) continue
    if (fingerprintOfSizes([identity.cardSize, ...identity.partitionSizes]) !== cardId) continue
    found.push({ name: backup.name, created: identity.created ?? backup.created ?? null })
    if (found.length === MAX_COPIES_TRIED) break
  }
  return found
}

function when(created: string | null): string {
  if (!created || Number.isNaN(Date.parse(created))) return 'a backup of this card'
  return `the backup of ${new Date(created).toISOString().slice(0, 10)}`
}

function offersFrom(preview: BootRestorePreview): RepairOffer[] {
  const source = when(preview.created)
  return preview.files
    .filter((f) => f.action !== 'same')
    .map((f) =>
      f.action === 'add'
        ? { name: f.name, action: 'add', why: `${f.name} is not on the card. ${capital(source)} has it.` }
        : {
            name: f.name,
            action: 'replace',
            why: `${f.name} on the card is not the same as ${source}. It may be damaged or changed. The card's copy is kept, so Undo can put it back.`
          }
    )
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Says which parts of the card can't be opened here. Only reports. */
function linuxNote(drive: Drive): string | null {
  const closed = drive.partitions.filter((p) => !p.mountPath)
  if (closed.length === 0) return null
  return `${closed.length === 1 ? 'One part of the card' : `${closed.length} parts of the card`} can't be opened from this computer, most likely the Linux part. It is only reported here, and nothing on it is checked or changed.`
}

/** Says what the tools part of the report means, in one sentence. */
function toolsNote(lines: ToolLine[], gamesOpen: boolean): string {
  if (!gamesOpen) return 'The games part is not open on this computer, so the tools folder was not looked at.'
  if (lines.length === 0) return 'The app is not on this card, so no tool file is expected here.'
  return 'The app keeps no checked copy of the tools folder, so a missing or damaged tool is only named. It is not offered for restore.'
}

/**
 * Compares the card's start-up files with the newest usable checked copy of this card. Only reads: the copy's
 * files are read, and a preview is kept (for the restore) only when something is offered.
 */
export async function planRepair(drive: Drive, vault: string): Promise<RepairReport> {
  const notes: string[] = []
  const linux = linuxNote(drive)
  if (linux) notes.push(linux)
  const safe = checkDrive(drive).ok
  // All the reading of the tools folder comes first; the notes are written after it.
  const games = safe ? gamesPartitions(drive) : []
  const tools = safe && games.length === 1 ? await checkExpectedTools(games[0]!.mountPath!) : []
  notes.push(toolsNote(tools, games.length === 1))
  const empty = (): RepairReport => ({ copy: null, planId: null, offers: [], named: [], tools, notes })
  if (!safe) return empty()
  if (bootPartitions(drive).length !== 1) {
    notes.push('The start-up part is not open on this computer, so no start-up file was compared.')
    return empty()
  }

  const copies = await sameCardCopies(drive, vault)
  if (copies.length === 0) {
    notes.push('No checked copy of this card is kept, so damaged start-up files are only named. Nothing is offered.')
    return empty()
  }
  for (const copy of copies) {
    const preview = await planBootRestore(drive, vault, copy.name)
    if (!preview) {
      notes.push(`The copy of ${when(copy.created)} couldn't be read, so it was not used. Nothing was changed.`)
      continue
    }
    if (preview.blocked) {
      notes.push(`The copy of ${when(copy.created)} can't be used: ${preview.blocked} Looking at an older copy.`)
      continue
    }
    if (preview.sameBoard !== true) {
      notes.push(
        preview.sameBoard === false
          ? `The screen file in ${when(copy.created)} is not the same as this card's, so nothing is offered from it.`
          : `This card has no screen file to compare with ${when(copy.created)}, so nothing is offered from it.`
      )
      return { copy: { name: copy.name, created: copy.created }, planId: null, offers: [], named: named(preview), tools, notes }
    }
    const offers = offersFrom(preview)
    if (offers.length === 0) notes.push(`The start-up files match ${when(copy.created)}. Nothing is offered.`)
    return {
      copy: { name: copy.name, created: copy.created },
      planId: offers.length > 0 ? preview.planId : null,
      offers,
      named: named(preview),
      tools,
      notes
    }
  }
  notes.push('None of the newer copies of this card can be used, so damaged start-up files are only named. Nothing is offered.')
  return empty()
}

function named(preview: BootRestorePreview): RepairNamed[] {
  return preview.refused.map((r) => ({ name: r.name, why: r.reason }))
}
