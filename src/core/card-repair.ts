/**
 * The steps after a check finds errors. Nothing here repairs the card. The person repairs it with their own system
 * tool, and this file only says when the next step may open and what the backup and the card hold.
 *
 * - Record: the time this card's errors were last found, in one small file in the card's backup folder. The gate
 *   needs it. A file that can't be read means "unknown", which closes the gate. It never means "no errors".
 * - Gate: a backup opens the steps only when it was made from this card (by its sizes), was made after the errors
 *   were found, and passes the backup check from #19.
 * - Steps for this computer: text only, with the partition named by its label and size. No device name is guessed.
 * - Compare: reads the card and the chosen backup, and says which files are missing, changed or new. Reads only.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkBackup, collect, listBackups, readBackupIdentity, TEMP_SUFFIX } from './backup'
import { findBootPartition, gamesPartitions } from './scan'
import { fingerprintOf } from './save-vault'
import type { Drive, Partition } from './types'

/** The record file's name. It sits in the card's backup folder and is never a backup itself (it has no .zip ending). */
export const RECORD_NAME = '.card-repair.json'
/** Most files one comparison lists by name. The counts are always complete. */
export const LIST_CAP = 200

export interface CardRecord {
  /** When this card's errors were last found. Null when none were ever found. */
  foundAt: string | null
  /** When the last check ran, and what it said. */
  checkedAt: string
  answer: 'no-errors' | 'errors-found' | 'could-not-check'
  /** The checker's output, already without the card's own paths. */
  output: string
}

type RecordFile = { version: 1; cards: Record<string, CardRecord> }

/** The record file for a card's backup folder. */
export function recordFileOf(vault: string): string {
  return join(vault, RECORD_NAME)
}

/** The full output of this card's last check, as saved; null when there is none or it can't be read. */
export async function lastCheckOutput(drive: Drive, vault: string): Promise<string | null> {
  const fp = fingerprintOf(drive)
  if (fp === null) return null
  const read = await readRecord(recordFileOf(vault))
  return read.ok && read.cards[fp] ? read.cards[fp]!.output : null
}

/** A record read from disk. `ok: false` means the file exists but can't be read. */
export type RecordRead = { ok: true; cards: Record<string, CardRecord> } | { ok: false }

const EMPTY: RecordFile = { version: 1, cards: {} }
const MAX_CARDS = 50
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/

/** Reads the record file. A missing file is an empty record; a broken one is `ok: false`. */
export async function readRecord(file: string): Promise<RecordRead> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, cards: {} }
    return { ok: false }
  }
  try {
    const data: unknown = JSON.parse(text)
    if (!isRecord(data) || data.version !== 1 || !isRecord(data.cards)) return { ok: false }
    const cards: Record<string, CardRecord> = {}
    for (const [key, value] of Object.entries(data.cards)) {
      if (!isRecord(value) || !isIsoOrNull(value.foundAt) || typeof value.checkedAt !== 'string') return { ok: false }
      if (value.answer !== 'no-errors' && value.answer !== 'errors-found' && value.answer !== 'could-not-check') return { ok: false }
      if (typeof value.output !== 'string') return { ok: false }
      cards[key] = {
        foundAt: value.foundAt,
        checkedAt: value.checkedAt,
        answer: value.answer,
        output: value.output
      }
    }
    return { ok: true, cards }
  } catch {
    return { ok: false }
  }
}

/**
 * Saves one check's result for a card, keeping the time its errors were last found. Written to a temporary file and
 * then renamed, so a crash never leaves half a file. Returns false when nothing could be saved.
 */
export async function saveCheck(
  file: string,
  fingerprint: string,
  check: { answer: CardRecord['answer']; output: string; when: Date }
): Promise<boolean> {
  const read = await readRecord(file)
  // An unreadable record is replaced. Every card then needs a new backup, which is the safe side.
  const current: RecordFile = read.ok ? { version: 1, cards: { ...read.cards } } : { ...EMPTY, cards: {} }
  const before = current.cards[fingerprint]
  const when = check.when.toISOString()
  current.cards[fingerprint] = {
    foundAt: check.answer === 'errors-found' ? when : (before?.foundAt ?? null),
    checkedAt: when,
    answer: check.answer,
    output: check.output
  }
  // Oldest entries go first when there are too many cards.
  const keys = Object.keys(current.cards)
  while (keys.length > MAX_CARDS) delete current.cards[keys.shift()!]
  const temp = `${file}${TEMP_SUFFIX}`
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(temp, JSON.stringify(current, null, 2), 'utf8')
    await rename(temp, file)
    return true
  } catch {
    await unlink(temp).catch(() => undefined)
    return false
  }
}

const SAVE_FAILED =
  "This app couldn't save this result, so the repair steps stay closed. Make a backup, then check again."

/**
 * A check result whose record could not be saved. The answer and message stay as the checker gave them, so a finding
 * is never hidden. The steps stay closed, because the gate could otherwise match an older record.
 */
export function withSaveFailure<T extends { message: string; steps: RepairStep[] }>(result: T, saved: boolean): T & { recorded: boolean } {
  if (saved) return { ...result, recorded: true }
  return { ...result, message: `${result.message} ${SAVE_FAILED}`, steps: [], recorded: false }
}

/** Why the steps are closed, or that they are open and which backup opened them. */
export type Gate =
  | { open: true; foundAt: string; backup: { name: string; created: string; files: number } }
  | { open: false; foundAt: string | null; reason: string }

/** A start time for the gate, with the reason to show when no backup is after it. */
export interface GateStart {
  at: Date
  reason: string
}

/** macOS has no check, so its steps open on a backup made in the last 24 hours instead of after an error. */
export const MAC_WINDOW_MS = 24 * 60 * 60 * 1000
export function macGateStart(now: Date): GateStart {
  return {
    at: new Date(now.getTime() - MAC_WINDOW_MS),
    reason: 'No backup of this card was made in the last 24 hours. Make one with the Backup button.'
  }
}

/** Most backups one gate check reads in full, newest first. */
const MAX_GATE_READS = 3

/**
 * Decides whether the steps after the backup may open. Opens only for a good backup of THIS card (its sizes match),
 * made after the errors were last found. Reads each candidate's manifest, and checks at most MAX_GATE_READS in full.
 */
export async function repairGate(drive: Drive, vault: string, recordFile: string, start?: GateStart): Promise<Gate> {
  const fp = fingerprintOf(drive)
  if (fp === null) return closed(null, "This card's sizes can't be read, so no backup can be matched to it.")
  let foundAt: string
  if (start) {
    // A start time given by the caller (macOS: the last 24 hours) replaces the record of errors.
    foundAt = start.at.toISOString()
  } else {
    const read = await readRecord(recordFile)
    if (!read.ok) return closed(null, "The record of this card's errors couldn't be read. Press Check again first.")
    const entry = read.cards[fp]
    if (!entry || entry.foundAt === null) return closed(null, 'No errors are recorded for this card. Check it first.')
    foundAt = entry.foundAt
  }
  const after = Date.parse(foundAt)

  const sizes = cardSizes(drive)
  const candidates = (await listBackups(vault)).filter((b) => b.complete)
  let matchedSomething = false
  let reads = 0
  for (const candidate of candidates) {
    const identity = await readBackupIdentity(vault, candidate.name)
    if (!identity || identity.created === null || !sameCard(identity, sizes)) continue
    if (!(Date.parse(identity.created) > after)) continue
    matchedSomething = true
    if (reads >= MAX_GATE_READS) break
    reads++
    const check = await checkBackup(vault, candidate.name)
    if (check.status === 'good') {
      return { open: true, foundAt, backup: { name: candidate.name, created: identity.created, files: check.files } }
    }
  }
  if (!matchedSomething) {
    return closed(foundAt, start?.reason ?? 'No backup of this card was made after the errors were found. Make one with the Backup button.')
  }
  return closed(foundAt, 'The backups of this card made after the errors were found did not pass their check. Make a new backup.')
}

function closed(foundAt: string | null, reason: string): Gate {
  return { open: false, foundAt, reason }
}

function cardSizes(drive: Drive): { size: number | null; partitions: number[] } {
  return {
    size: drive.size,
    partitions: drive.partitions.map((p) => p.size).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b)
  }
}

/** True when a backup's recorded sizes are this card's sizes. Every size must be known on both sides. */
function sameCard(identity: { cardSize: number | null; partitionSizes: (number | null)[] }, sizes: { size: number | null; partitions: number[] }): boolean {
  if (sizes.size === null || identity.cardSize !== sizes.size) return false
  if (identity.partitionSizes.some((n) => n === null)) return false
  const theirs = (identity.partitionSizes as number[]).slice().sort((a, b) => a - b)
  return theirs.length === sizes.partitions.length && theirs.every((n, i) => n === sizes.partitions[i])
}

// ---- Steps for this computer ----

export interface RepairStep {
  text: string
  /** A command to copy into a terminal. Its <NAME> must be replaced with the name the person noted. */
  command?: string
}

export function sizeText(bytes: number | null): string {
  if (!bytes) return 'size unknown'
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`
}

/**
 * The steps for the person to run with their own system tool. The partition is named by its label and size, never by
 * a device name this app guessed. `platform` picks the system's wording. Other systems get no steps.
 */
export function repairSteps(platform: NodeJS.Platform, partition: Pick<Partition, 'label' | 'filesystem' | 'size'>): RepairStep[] {
  const name = partition.label ? `labelled "${partition.label}"` : 'with no name'
  const which = `the partition ${name}, ${sizeText(partition.size)}`
  const isFat = partition.filesystem === 'FAT32'
  if (platform === 'linux') {
    return [
      { text: `Eject the card in your file manager, so nothing is using it. Don't repair a card that is mounted.` },
      { text: `In a terminal, list the partitions. Find ${which}, and note its NAME.`, command: 'lsblk -o NAME,LABEL,SIZE,FSTYPE' },
      {
        text: `Check that partition's type with the same tool, then run the repair. Replace <NAME> with the NAME you noted. Answer each question only after reading it.`,
        command: isFat ? 'sudo fsck.fat -r /dev/<NAME>' : 'sudo fsck.exfat -r /dev/<NAME>'
      }
    ]
  }
  if (platform === 'win32') {
    return [
      { text: 'Close any program that uses the card.' },
      { text: `Open File Explorer. Right-click the drive for ${which}. Its letter may differ from before. Choose Properties, then the Tools tab.` },
      { text: 'Under Error checking, choose Check. If Windows finds errors and offers to repair them, accept. Never choose Format.' }
    ]
  }
  if (platform === 'darwin') {
    return [
      { text: 'Open Disk Utility (Applications, then Utilities).' },
      { text: `In the sidebar, select the volume for ${which}, under the card's name.` },
      {
        text: 'Click the First Aid button, then click Run. First Aid can repair the volume at once, not only check it, so the backup must come first. If it says the volume could not be repaired, stop using the card.'
      },
      { text: 'When it finishes, click Done. Then compare the card with your backup, below.' }
    ]
  }
  return []
}

// ---- Compare with a backup ----

export type Compare =
  | { status: 'refused'; reason: string }
  | {
      status: 'done'
      backup: { name: string; created: string }
      /** Files that match the backup exactly, by size and SHA-256. */
      matched: number
      /** Listed in the backup, not on the card. */
      missing: Counted
      /** On the card and in the backup, with different content. */
      changed: Counted
      /** On the card, not in the backup. Only start-up files, saves, BIOS and ArkOS settings are compared. */
      added: Counted
      /** In the backup, but the card couldn't be read there, so it is unknown whether it is missing or changed. */
      unreadable: Counted
      /** Places on the card that couldn't be read while the card was listed. Results may be incomplete. */
      cardGaps: number
      notes: string[]
    }

export interface Counted {
  count: number
  /** The first LIST_CAP paths, in order. */
  paths: string[]
}

/**
 * Compares the card with one backup, file by file, by size and then SHA-256. Only reads: nothing is written to the
 * card or the backup. `backupName` must come from repairGate. Never holds the app's busy flag, so it reads a live card.
 */
export async function compareWithBackup(drive: Drive, vault: string, backupName: string, signal: AbortSignal): Promise<Compare> {
  const identity = await readBackupIdentity(vault, backupName)
  if (!identity || identity.created === null) return { status: 'refused', reason: "This backup couldn't be read." }
  if (!sameCard(identity, cardSizes(drive))) {
    return { status: 'refused', reason: "This backup was made from another card, so it can't be compared with this one." }
  }

  // A backup's files come from places on the card. A place that isn't mounted now can't be read, so the files there
  // must not be called missing.
  const boot = await findBootPartition(drive)
  const games = new Set(gamesPartitions(drive).map((p) => p.label ?? ''))
  for (const file of identity.files) {
    const parts = file.path.split('/')
    if (parts[0] === 'boot' && !boot) {
      return { status: 'refused', reason: "The card's start-up partition isn't on this computer, so it can't be compared." }
    }
    if (parts[0] !== 'boot' && !games.has(parts[1] ?? '')) {
      return { status: 'refused', reason: `The games partition "${parts[1] ?? ''}" isn't on this computer, so it can't be compared.` }
    }
  }

  // A place that isn't there any more (the card was pulled out) is a failure, not a list of missing files.
  for (const partition of drive.partitions) {
    if (partition.mountPath && !(await stat(partition.mountPath).then(() => true, () => false))) {
      return { status: 'refused', reason: "The card couldn't be read, so nothing was compared. Check that the card is still in the computer." }
    }
  }

  let card
  try {
    card = await collect(drive)
  } catch {
    return { status: 'refused', reason: "The card couldn't be read." }
  }
  const onCard = new Map(card.items.map((item) => [item.zipPath, item]))
  const inBackup = new Set(identity.files.map((f) => f.path))
  const unreadablePlace = (path: string) => card.missed.some((m) => path === m || path.startsWith(`${m}/`))

  const result = { matched: 0, missing: [] as string[], changed: [] as string[], unreadable: [] as string[], added: [] as string[] }
  for (const file of identity.files.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    if (signal.aborted) return { status: 'refused', reason: 'The comparison was stopped.' }
    const item = onCard.get(file.path)
    if (!item) {
      if (unreadablePlace(file.path)) result.unreadable.push(file.path)
      else result.missing.push(file.path)
      continue
    }
    if (item.size !== file.size) {
      result.changed.push(file.path)
      continue
    }
    const hash = await sha256Of(item.abs)
    if (hash === null) result.unreadable.push(file.path)
    else if (hash !== file.sha256) result.changed.push(file.path)
    else result.matched++
  }
  // Nothing could be read at all (the card was removed, say): that is a failure, not a comparison.
  if (identity.files.length > 0 && result.unreadable.length === identity.files.length) {
    return { status: 'refused', reason: "The card couldn't be read, so nothing was compared. Check that the card is still in the computer." }
  }
  for (const item of card.items) {
    if (!inBackup.has(item.zipPath)) result.added.push(item.zipPath)
  }

  const notes: string[] = []
  if (card.missed.length > 0) notes.push("Some places on the card couldn't be read, so the results may be incomplete.")
  notes.push('Games and their pictures are not in a backup, so they are not compared.')
  return {
    status: 'done',
    backup: { name: backupName, created: identity.created },
    matched: result.matched,
    missing: counted(result.missing),
    changed: counted(result.changed),
    added: counted(result.added.sort()),
    unreadable: counted(result.unreadable),
    cardGaps: card.missed.length,
    notes
  }
}

function counted(paths: string[]): Counted {
  return { count: paths.length, paths: paths.slice(0, LIST_CAP) }
}

/** SHA-256 of one file, read in pieces. Null when the file can't be read. */
function sha256Of(path: string): Promise<string | null> {
  return new Promise((resolve) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', () => resolve(null))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isIsoOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && ISO.test(value) && !Number.isNaN(Date.parse(value)))
}

