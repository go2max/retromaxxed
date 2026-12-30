import { createHash, randomBytes } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { applyBootFiles, bootPartitions, bootRefusal, MAX_BOOT_FILES, NOT_START_UP } from './changes'
import { checkStartUpFolder } from './start-up-check'
import { checkBackup, listBackups, readBackupFiles, readBackupIdentity } from './backup'
import { checkDrive } from './safety'
import { readDtb } from './dtb'
import { fingerprintOf, fingerprintOfSizes } from './save-vault'
import type { ApplyOutcome, BackupProgress, ChangeFailure, Drive } from './types'

/*
 * Putting the start-up files (the screen file, .dtb, and boot.ini) back from a backup. A wrong start-up file can stop a
 * handheld from starting, so this is strict:
 * - Only from a backup made from THIS card (same card sizes). Any other card needs a second, clear confirmation, and
 *   only when the backup's file names match the card's own screen files (the same board or system).
 * - Only when every file in the backup passes its checksum. A damaged backup is refused.
 * - Only boot.ini and .dtb files in the BOOT top folder. Nothing is removed. A link or a folder with the same name is refused.
 * - Each file that differs is copied first (the copy is the Undo), then written by a temporary file and a rename, read
 *   back and compared. Applying writes only what the preview showed, and only if the card still matches the preview.
 */

/** A card path, built with "/" on every computer (never path.join). */
function cardPath(mount: string, name: string): string {
  return `${mount}/${name}`
}

export const BOOT_FILE_MAX_BYTES = 16 * 1024 * 1024

export interface BootFileLine {
  /** The name as the card holds it (the card's name when the file is already there). */
  name: string
  action: 'add' | 'replace' | 'same'
  /** What the card holds now. Null when there is no file. */
  card: { bytes: number; modified: string } | null
  /** What the backup holds. */
  backup: { bytes: number; created: string | null }
}

export interface BootRefusedLine {
  name: string
  reason: string
}

export interface BootRestorePreview {
  /** Empty when nothing can be put back at all. */
  planId: string
  backupName: string
  /** ISO 8601 of the backup, or null when the backup has no time. */
  created: string | null
  /** True when the backup was made from this card (same card sizes). */
  sameCard: boolean
  /**
   * True when the backup's screen files are the same names as the card's. False when they differ. Null when the card
   * has no screen file to compare with, so this can't be told.
   */
  sameBoard: boolean | null
  /** Set when nothing can be put back at all. Plain sentence. */
  blocked: string | null
  files: BootFileLine[]
  refused: BootRefusedLine[]
  /** Files past MAX_BOOT_FILES, counted here so the preview can say so. */
  overLimit: number
  notes: string[]
}

/** What the start-up check says about the card after the write. */
export interface BootCheckLine {
  complete: boolean
  /** Plain sentences: each problem the check found, or "Looks complete." */
  lines: string[]
}

export type BootRestoreOutcome =
  | { status: 'done'; changeId: string | null; files: number; check: BootCheckLine | null }
  | { status: 'interrupted'; changeId: string; reason: ChangeFailure }
  | { status: 'refused'; reason: string }
  | { status: 'failed'; reason: ChangeFailure }

interface StoredFile {
  name: string
  action: BootFileLine['action']
  sha256: string
  data: Buffer
  previousSha: string | null
}

interface StoredPlan {
  cardId: string
  sameCard: boolean
  sameBoard: boolean | null
  files: StoredFile[]
  createdMs: number
}

const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const plans = new Map<string, StoredPlan>()

const NOTES = [
  'Only the start-up files are put back: the screen file (.dtb) and boot.ini. Nothing is removed.'
]

const REFUSED_BACKUP: Record<string, string> = {
  missing: "This backup isn't in the list. Nothing was restored.",
  'no-record': "This backup has no list of its files, so it can't be checked. Nothing was restored.",
  damaged: 'This backup is damaged, so nothing was restored. Choose another backup.',
  stopped: "The check didn't finish. Nothing was restored.",
  'too-big': 'These start-up files are too big to put back. Nothing was restored.'
}

function remember(plan: StoredPlan): string {
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  const now = Date.now()
  for (const [key, value] of plans) if (now - value.createdMs > PLAN_MAX_AGE_MS) plans.delete(key)
  while (plans.size > PLAN_LIMIT) plans.delete(plans.keys().next().value!)
  return id
}

function blocked(name: string, created: string | null, reason: string, sameCard = false): BootRestorePreview {
  return { planId: '', backupName: name, created, sameCard, sameBoard: null, blocked: reason, files: [], refused: [], overLimit: 0, notes: NOTES }
}

/** The screen file names (.dtb) in a list, lower-cased, sorted. */
function dtbNames(names: string[]): string[] {
  return names.filter((n) => /\.dtb$/i.test(n)).map((n) => n.toLowerCase()).sort()
}

/** Runs the app's start-up check on the card's BOOT folder and says what it found, in plain sentences. */
async function checkCard(mount: string): Promise<BootCheckLine | null> {
  try {
    const report = await checkStartUpFolder(mount, 'card')
    const problems = report.findings.filter((f) => f.severity === 'error')
    if (problems.length === 0) return { complete: true, lines: ['Looks complete.'] }
    return { complete: false, lines: problems.map((f) => (f.file ? `${f.file}: ${f.message}` : f.message)) }
  } catch {
    return { complete: false, lines: ["The start-up check couldn't read the card, so it couldn't tell whether it is complete."] }
  }
}

/** Compares a backup's start-up files with the card's BOOT partition. Only reads. Nothing is written here. */
export async function planBootRestore(drive: Drive, vault: string, name: string): Promise<BootRestorePreview | null> {
  if (!checkDrive(drive).ok) return null
  const cardId = fingerprintOf(drive)
  if (cardId === null) return null
  const boots = bootPartitions(drive)
  if (boots.length !== 1) return blocked(name, null, 'This card has no single BOOT partition, so nothing was restored.')
  const mount = boots[0]!.mountPath!

  const listed = (await listBackups(vault)).find((b) => b.name === name)
  if (!listed) return blocked(name, null, REFUSED_BACKUP.missing!)
  const identity = await readBackupIdentity(vault, name)
  const created = identity?.created ?? listed.created ?? null
  const sameCard =
    identity !== null && identity.cardSize !== null && fingerprintOfSizes([identity.cardSize, ...identity.partitionSizes]) === cardId

  // The whole backup is checked first, as for saves. Then the start-up files are read, each one checked by its hash.
  const check = await checkBackup(vault, name)
  if (check.status !== 'good') return blocked(name, created, REFUSED_BACKUP[check.status] ?? REFUSED_BACKUP.damaged!, sameCard)
  const read = await readBackupFiles(vault, name, (path) => path.startsWith('boot/') && !path.slice(5).includes('/'), BOOT_FILE_MAX_BYTES)
  if (read.status === 'refused') return blocked(name, created, REFUSED_BACKUP[read.reason] ?? REFUSED_BACKUP.damaged!, sameCard)

  const refused: BootRefusedLine[] = []
  const backupFiles: { name: string; data: Buffer }[] = []
  for (const [path, data] of [...read.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const base = path.slice('boot/'.length)
    const why = bootRefusal(base)
    if (why === NOT_START_UP) refused.push({ name: base, reason: "Only boot.ini and screen files (.dtb) are put back, so this file was left as it is on the card." })
    else if (why !== null) refused.push({ name: base, reason: `This file ${why}, so it wasn't put back.` })
    else if (data.length === 0 || data.every((b) => b === 0)) refused.push({ name: base, reason: "This file is empty in the backup, so it wasn't put back." })
    else backupFiles.push({ name: base, data })
  }
  // At most MAX_BOOT_FILES are put back at once. The rest are counted and named in the preview, not left to fail at the end.
  const overLimit = Math.max(0, backupFiles.length - MAX_BOOT_FILES)
  for (const extra of backupFiles.splice(MAX_BOOT_FILES)) {
    refused.push({ name: extra.name, reason: `Only ${MAX_BOOT_FILES} start-up files can be put back at once, so this one wasn't put back.` })
  }
  if (backupFiles.length === 0) return blocked(name, created, 'This backup holds no start-up files. Nothing would be put back.', sameCard)

  // The card's BOOT top folder. A name is matched without case, as the card is a FAT-style card.
  let entries: { name: string; isFile: boolean; isLink: boolean; isDir: boolean }[]
  try {
    const dirents = await readdir(mount, { withFileTypes: true })
    entries = []
    for (const d of dirents) {
      const info = await lstat(cardPath(mount, d.name))
      entries.push({ name: d.name, isFile: info.isFile(), isLink: info.isSymbolicLink(), isDir: info.isDirectory() })
    }
  } catch {
    return blocked(name, created, "The card's start-up partition couldn't be read, so nothing was restored.", sameCard)
  }
  const cardDtbs = dtbNames(entries.filter((e) => e.isFile).map((e) => e.name))
  let sameBoard: boolean | null =
    cardDtbs.length === 0 ? null : JSON.stringify(cardDtbs) === JSON.stringify(dtbNames(backupFiles.map((f) => f.name)))
  // Same file names are not enough: two boards can share a name. When both screen files say which screen they drive
  // and the screens differ, the backup is from another board.
  if (sameBoard === true) {
    for (const file of backupFiles.filter((f) => /\.dtb$/i.test(f.name))) {
      const here = entries.find((e) => e.name.toLowerCase() === file.name.toLowerCase())
      if (!here || !here.isFile || here.isLink) continue
      const cardInfo = readDtb(await readFile(cardPath(mount, here.name)))
      const backupInfo = readDtb(file.data)
      if (cardInfo?.screenKey && backupInfo?.screenKey && cardInfo.screenKey !== backupInfo.screenKey) sameBoard = false
    }
  }

  const files: BootFileLine[] = []
  const stored: StoredFile[] = []
  for (const file of backupFiles) {
    const sameName = entries.filter((e) => e.name.toLowerCase() === file.name.toLowerCase())
    if (sameName.length > 1) {
      refused.push({ name: file.name, reason: 'The card has two files with this name, so it was left alone.' })
      continue
    }
    const here = sameName[0]
    if (here && (!here.isFile || here.isLink)) {
      refused.push({ name: file.name, reason: "The card has a folder or link with this name, so it was left alone." })
      continue
    }
    const target = here ? here.name : file.name
    const sha256 = createHash('sha256').update(file.data).digest('hex')
    let previousSha: string | null = null
    let card: BootFileLine['card'] = null
    if (here) {
      const now = await lstat(cardPath(mount, target))
      if (now.size > BOOT_FILE_MAX_BYTES) {
        refused.push({ name: file.name, reason: "The card's copy is too big to keep a copy of here, so it was left alone." })
        continue
      }
      const bytes = await readFile(cardPath(mount, target))
      previousSha = createHash('sha256').update(bytes).digest('hex')
      card = { bytes: bytes.length, modified: now.mtime.toISOString() }
    }
    const action: BootFileLine['action'] = previousSha === null ? 'add' : previousSha === sha256 ? 'same' : 'replace'
    files.push({ name: target, action, card, backup: { bytes: file.data.length, created } })
    stored.push({ name: target, action, sha256, data: file.data, previousSha })
  }

  const planId = remember({ cardId, sameCard, sameBoard, files: stored, createdMs: Date.now() })
  return {
    planId,
    backupName: name,
    created,
    sameCard,
    sameBoard,
    blocked: null,
    files,
    refused,
    overLimit,
    notes: NOTES
  }
}

/**
 * Carries out a start-up files preview. Refuses when the backup is from another card or board, unless `secondConfirm`
 * is true (the person has said yes to the warning). Checks the card's files still match the preview before writing.
 * Files that are the same are left alone. Writes one undoable change.
 */
export async function applyBootRestore(
  drive: Drive,
  planId: string,
  options: { secondConfirm: boolean },
  onProgress: (progress: BackupProgress) => void = () => {},
  signal?: AbortSignal
): Promise<BootRestoreOutcome> {
  const stored = plans.get(planId)
  plans.delete(planId)
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return { status: 'failed', reason: 'changed-since-preview' }
  if ((!stored.sameCard || stored.sameBoard !== true) && !options.secondConfirm) {
    return {
      status: 'refused',
      reason: stored.sameCard
        ? "The card's screen files are not the same names as the backup's. Nothing was restored unless you confirm."
        : 'This backup was made from another card. Nothing was restored unless you confirm.'
    }
  }
  const boots = bootPartitions(drive)
  if (boots.length !== 1) return { status: 'failed', reason: 'other' }
  const mount = boots[0]!.mountPath!

  // Each file must still be what the preview saw.
  const writes: { path: string; sha256: string; data: Buffer }[] = []
  for (const file of stored.files) {
    let now: string | null = null
    try {
      const info = await lstat(cardPath(mount, file.name))
      if (info.isFile() && !info.isSymbolicLink()) now = createHash('sha256').update(await readFile(cardPath(mount, file.name))).digest('hex')
      else if (info.isDirectory() || info.isSymbolicLink()) return { status: 'failed', reason: 'changed-since-preview' }
    } catch {
      now = null
    }
    if (now !== file.previousSha) return { status: 'failed', reason: 'changed-since-preview' }
    if (file.action !== 'same') writes.push({ path: file.name, sha256: file.sha256, data: file.data })
  }
  if (writes.length === 0) return { status: 'done', changeId: null, files: 0, check: null }

  const outcome: ApplyOutcome = await applyBootFiles(drive, writes, `Put back ${writes.length} start-up ${writes.length === 1 ? 'file' : 'files'} from a backup`, onProgress, signal)
  if (outcome.status === 'done') {
    return { status: 'done', changeId: outcome.changeId ?? null, files: outcome.files, check: await checkCard(mount) }
  }
  if (outcome.status === 'interrupted') return { status: 'interrupted', changeId: outcome.changeId, reason: outcome.reason }
  return { status: 'failed', reason: outcome.reason }
}
