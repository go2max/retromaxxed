import { createHash, randomBytes } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { applySaves, saveRefusal, type SaveWrite } from './changes'
import { shownPartitionName } from './card-kind'
import { checkBackup, listBackups, readBackupFiles } from './backup'
import { consoleName } from './consoles'
import { groupOf, keyOf, readSaves, type SaveEntry, type SaveListing } from './save-list'
import { newerCopy } from './save-fill'
import { fingerprintOf, keepSaves, MAX_RESTORE_BYTES, vaultIndexOf } from './save-vault'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, BackupProgress, ChangeFailure, Drive } from './types'
import type { PartOutcome, RestoreOutcome } from './save-restore'

/*
 * Putting saves back from a chosen backup. Only saves are restored: start-up files and BIOS are never written here.
 *
 * The backup's games partitions are matched to the card's. A name that matches is used. When the card has one games
 * partition, the rest go to it. Otherwise the person picks by number. A save that can't be planned is counted and named.
 * The whole backup is checked first. A damaged backup is refused. Each save is refused, with a reason, when it is empty,
 * when the card's folder couldn't be read, or when a file is on the card but couldn't be listed. Applying writes only the
 * ticked saves, and only if the card still matches the preview. The card's current saves are kept in the vault first.
 * Files are added or replaced, never removed.
 */

export interface BackupSaveLine {
  /** Path inside the console folder, "/" separated, as the card holds it. */
  path: string
  action: 'add' | 'replace' | 'same'
  bytes: number
}

export interface BackupSaveItem {
  key: string
  title: string
  consoleName: string
  /** The card's games partition the save goes to. */
  partition: string
  /** The games partition the save was on in the backup. */
  from: string
  files: BackupSaveLine[]
  /** Bytes the save adds or replaces. */
  bytes: number
  /** True when the card's copy was changed after the backup was made. Such a save is unticked by default. */
  newer: boolean
  /** True when every file is already the same as the backup's. */
  unchanged: boolean
  /**
   * Which copy is newer, by the rule in save-fill.ts. 'ask' when the card's date can't be trusted (a handheld date with
   * no clock proof): both copies are shown and nothing is ticked for the person. 'card' or 'backup' only when it can tell.
   * Null when the card has no copy of this save.
   */
  newerVerdict: 'ask' | 'card' | 'backup' | null
  /** Both copies' dates in words, when the card has a copy. Null otherwise. */
  copies: { backup: string; card: string } | null
}

export interface BackupSaveRefusal {
  key: string
  title: string
  reason: string
}

export interface PartitionMapping {
  from: string
  to: string
  saves: number
  /** Index into the list of the backup's games partitions, the same numbering `pick` uses. */
  fromIndex: number
  /** Index into the preview's `cardPartitions`. */
  toIndex: number
  /** Why this partition goes there, in plain words. "You chose this." when the person picked it. */
  reason: string
}

export interface BackupRestorePreview {
  /** Empty when nothing can be put back at all. */
  planId: string
  backupName: string
  /** ISO 8601 of the backup. */
  created: string
  /** True when the backup holds no saves at all. */
  empty: boolean
  items: BackupSaveItem[]
  refused: BackupSaveRefusal[]
  /** Set when nothing can be put back at all. Plain sentence. */
  blocked: string | null
  /** How the backup's partitions were matched to the card's. */
  mappings: PartitionMapping[]
  /** Backup partitions that need a choice. `index` goes back to planBackupRestore as `from`. */
  choices: { index: number; label: string; saves: number }[]
  /** The card's games partitions. `index` goes back as `to`. */
  cardPartitions: { index: number; label: string }[]
  /** Saves not planned, counted and named. Nothing here is dropped silently. */
  notPlanned: { label: string; saves: number }[]
  /** Plain sentences about what this restore leaves out or can't check. */
  notes: string[]
}

/** Dates in words for a person to compare, in this computer's time zone. */
function dateWords(ms: number): string {
  return new Date(ms).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })
}

export interface BackupRestoreOutcome extends Omit<RestoreOutcome, 'failure'> {
  failure: ChangeFailure | null
}

interface PlannedWrite extends SaveWrite {
  key: string
  /** What the card held when the preview was made. Null when nothing did. */
  previousSha: string | null
  /** The card's full path to the file, with "/" on every computer. */
  full: string
}

interface StoredPlan {
  cardId: string
  writes: PlannedWrite[]
  items: BackupSaveItem[]
  createdMs: number
}

export interface PartitionAssignment {
  /** Index into the preview's `choices`. */
  from: number
  /** Index into the preview's `cardPartitions`. */
  to: number
}

const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const NOTES = [
  "Start-up files (dtb, boot.ini) and BIOS files are not restored here. There is no safe way to write them back with undo yet.",
  "Backups made by this app don't record the board or the partition sizes, so they couldn't be compared with this card."
]
const plans = new Map<string, StoredPlan>()

function remember(plan: StoredPlan): string {
  const id = randomBytes(12).toString('hex')
  plans.set(id, plan)
  const now = Date.now()
  for (const [key, value] of plans) {
    if (now - value.createdMs > PLAN_MAX_AGE_MS) plans.delete(key)
  }
  while (plans.size > PLAN_LIMIT) plans.delete(plans.keys().next().value!)
  return id
}

const REFUSED_BACKUP: Record<string, string> = {
  missing: "This backup isn't in the list. Nothing was restored.",
  'no-record': "This backup has no list of its files, so it can't be checked. Nothing was restored.",
  damaged: 'This backup is damaged, so nothing was restored. Choose another backup.',
  stopped: "The check didn't finish. Nothing was restored.",
  'too-big': 'These saves are too big to put back at once. Nothing was restored.'
}

function blockedPreview(name: string, created: string, reason: string, empty = false): BackupRestorePreview {
  return {
    planId: '',
    backupName: name,
    created,
    empty,
    items: [],
    refused: [],
    blocked: reason,
    mappings: [],
    choices: [],
    cardPartitions: [],
    notPlanned: [],
    notes: NOTES
  }
}

/** "saves/<label>/<folder>/<rel...>" split into parts. Null for anything else. */
function savePath(path: string): { label: string; folder: string; rel: string[] } | null {
  const parts = path.split('/')
  if (parts.length < 4 || parts[0] !== 'saves' || parts.some((p) => p.length === 0)) return null
  return { label: parts[1]!, folder: parts[2]!, rel: parts.slice(3) }
}

/**
 * Only reads, except that a backup's files are read into memory once. Null when the card can't be read or told apart.
 * `assign` answers the choices the app couldn't make. `pick` is the person's Change: it sets where any backup partition
 * goes, and wins over the app's own reason. Both use the numbers the last preview showed.
 */
export async function planBackupRestore(
  drive: Drive,
  vault: string,
  name: string,
  assign: PartitionAssignment[] = [],
  pick: PartitionAssignment[] = []
): Promise<BackupRestorePreview | null> {
  if (!checkDrive(drive).ok || fingerprintOf(drive) === null) return null
  const partitions = gamesPartitions(drive).filter((p): p is typeof p & { label: string; mountPath: string } => !!p.label && !!p.mountPath)
  if (partitions.length === 0) return null
  const listed = (await listBackups(vault)).find((b) => b.name === name)
  if (!listed) return blockedPreview(name, '', REFUSED_BACKUP.missing!)
  const created = listed.created
  const createdMs = Date.parse(created)

  // The whole backup is checked before anything is read for the saves.
  const check = await checkBackup(vault, name)
  if (check.status !== 'good') return blockedPreview(name, created, REFUSED_BACKUP[check.status] ?? REFUSED_BACKUP.damaged!)

  const read = await readBackupFiles(vault, name, (path) => savePath(path) !== null, MAX_RESTORE_BYTES)
  if (read.status === 'refused') return blockedPreview(name, created, REFUSED_BACKUP[read.reason] ?? REFUSED_BACKUP.damaged!)
  if (read.files.size === 0) {
    return blockedPreview(name, created, 'This backup holds no saves. Nothing would be put back.', true)
  }

  // Which games partitions the backup holds saves for, sorted so the numbers in a choice stay the same each time.
  const backupLabels = [...new Set([...read.files.keys()].map((p) => savePath(p)!.label))].sort()
  const cardLabels = partitions.map((p) => p.label)
  const mapTo = new Map<string, string>()
  const why = new Map<string, string>()
  for (const label of backupLabels) {
    if (cardLabels.includes(label)) {
      mapTo.set(label, label)
      why.set(label, `The card has a games partition named ${label}, the same as the backup's.`)
    }
  }
  const unmatched = backupLabels.filter((l) => !mapTo.has(l))
  if (cardLabels.length === 1) {
    for (const label of unmatched) {
      mapTo.set(label, cardLabels[0]!)
      why.set(label, 'The card has one games partition, so these saves go to it.')
    }
  } else {
    for (const choice of assign) {
      const from = unmatched[choice.from]
      const to = cardLabels[choice.to]
      if (from !== undefined && to !== undefined && !mapTo.has(from)) {
        mapTo.set(from, to)
        why.set(from, 'You chose this.')
      }
    }
  }
  for (const change of pick) {
    const from = backupLabels[change.from]
    const to = cardLabels[change.to]
    if (Number.isSafeInteger(change.from) && Number.isSafeInteger(change.to) && from !== undefined && to !== undefined) {
      mapTo.set(from, to)
      why.set(from, 'You chose this.')
    }
  }
  const countSaves = (label: string) => new Set([...read.files.keys()].filter((p) => savePath(p)!.label === label).map((p) => savePath(p)!.folder + '/' + groupOf(savePath(p)!.folder, savePath(p)!.rel).group)).size
  // The index is the label's place in `unmatched`, the same list planBackupRestore's `assign` refers to.
  const choices = unmatched
    .filter((l) => !mapTo.has(l))
    .map((label) => ({ index: unmatched.indexOf(label), label, saves: countSaves(label) }))
  const notPlanned = choices.map((c) => ({ label: c.label, saves: c.saves }))
  const mappings: PartitionMapping[] = backupLabels
    .filter((l) => mapTo.has(l))
    .map((from) => ({
      from,
      to: mapTo.get(from)!,
      saves: countSaves(from),
      fromIndex: backupLabels.indexOf(from),
      toIndex: cardLabels.indexOf(mapTo.get(from)!),
      reason: why.get(from) ?? ''
    }))

  const listing: SaveListing = await readSaves(drive)
  const cardSaves = new Map<string, SaveEntry>(listing.saves.map((s) => [s.key, s]))
  const mountOf = new Map(partitions.map((p) => [p.label, p.mountPath]))
  const unreadablePartition = new Set(listing.partitions.filter((p) => !p.readable).map((p) => p.label))

  interface Group {
    key: string
    to: string
    folder: string
    group: string
    sources: Set<string>
    title: string
    files: { rel: string; data: Buffer; sha256: string; from: string }[]
  }
  const groups = new Map<string, Group>()
  for (const [path, data] of [...read.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const parts = savePath(path)!
    const to = mapTo.get(parts.label)
    if (to === undefined) continue
    const grouped = groupOf(parts.folder, parts.rel)
    const key = keyOf(to, parts.folder, grouped.group)
    let entry = groups.get(key)
    if (!entry) {
      entry = {
        key,
        to,
        folder: parts.folder,
        group: grouped.group,
        sources: new Set(),
        title: grouped.group.split('/').pop()!.replace(/\.[^.]*$/, '') || 'Save',
        files: []
      }
      groups.set(key, entry)
    }
    entry.sources.add(parts.label)
    entry.files.push({ rel: parts.rel.join('/'), data, sha256: createHash('sha256').update(data).digest('hex'), from: parts.label })
  }

  const items: BackupSaveItem[] = []
  const refused: BackupSaveRefusal[] = []
  const writes: PlannedWrite[] = []

  for (const group of groups.values()) {
    const card = cardSaves.get(group.key) ?? null
    const title = card?.game ?? group.title
    const from = [...group.sources].sort().join(', ')
    const fail = (reason: string) => refused.push({ key: group.key, title, reason })
    const folderPrefix = `saves/${group.to}/${group.folder}`.toLowerCase()
    const folderMissed = listing.missed.some((m) => m === folderPrefix || m.startsWith(folderPrefix + '/'))

    if (group.sources.size > 1) {
      fail(`${[...group.sources].sort().join(' and ')} both hold this save, and both would go to ${group.to}. Neither was put back.`)
      continue
    }
    const badName = group.files.map((f) => saveRefusal(`${group.folder}/${f.rel}`)).find((r) => r !== null)
    if (badName !== undefined && badName !== null) {
      fail(`A file in this save ${badName}, so it wasn't put back.`)
      continue
    }
    if (group.files.some((f) => f.data.length === 0 || f.data.every((b) => b === 0))) {
      fail("This save is empty in the backup, so it wasn't put back.")
      continue
    }
    if (unreadablePartition.has(group.to)) {
      fail("This games partition couldn't be read, so this save was left alone.")
      continue
    }
    if (folderMissed) {
      fail("Some of this console folder couldn't be read, so this save was left alone.")
      continue
    }
    if (card?.state === 'unreadable') {
      fail("The card's copy of this save couldn't be read, so it was left alone.")
      continue
    }
    if (card?.state === 'too-big') {
      fail("The card's copy of this save is too big to keep a copy of here, so it was left alone.")
      continue
    }
    const mount = mountOf.get(group.to)!
    const now = new Map((card?.files ?? []).map((f) => [f.rel.toLowerCase(), f]))
    const lines: BackupSaveLine[] = []
    const saveWrites: PlannedWrite[] = []
    let unlisted: string | null = null
    for (const file of group.files) {
      const had = now.get(file.rel.toLowerCase())
      const previousSha = had?.sha256 ?? null
      const full = `${mount}/${group.folder}/${file.rel}`
      if (had === undefined && (await present(full))) {
        unlisted = file.rel
        break
      }
      const action: BackupSaveLine['action'] = previousSha === file.sha256 ? 'same' : previousSha === null ? 'add' : 'replace'
      lines.push({ path: file.rel, action, bytes: file.data.length })
      saveWrites.push({ key: group.key, label: group.to, path: `${group.folder}/${file.rel}`, sha256: file.sha256, data: file.data, previousSha, full })
    }
    if (unlisted !== null) {
      fail("A file with this name is on the card but couldn't be listed, so this save was left alone.")
      continue
    }
    // The backup's date is this computer's; the card's is the handheld's, so it is trusted only with a clock proof.
    const verdict = card === null ? null : newerCopy(
      { fileName: 'the backup', savedAt: createdMs, clock: 'computer' },
      { fileName: 'the card', savedAt: card.modifiedMs, clock: 'handheld' },
      Date.now(),
      null
    )
    const newerVerdict: BackupSaveItem['newerVerdict'] =
      verdict === null ? null : verdict.kind === 'filled' ? (verdict.value === 'the card' ? 'card' : 'backup') : verdict.kind === 'ask' ? 'ask' : null
    items.push({
      newerVerdict,
      newer: newerVerdict === 'ask' || newerVerdict === 'card',
      copies: card === null ? null : { backup: dateWords(createdMs), card: dateWords(card.modifiedMs) },
      key: group.key,
      title,
      consoleName: consoleName(group.folder),
      partition: group.to,
      from,
      files: lines,
      bytes: lines.reduce((sum, l) => sum + l.bytes, 0),
      unchanged: lines.every((l) => l.action === 'same')
    })
    writes.push(...saveWrites)
  }

  items.sort((a, b) => a.partition.localeCompare(b.partition) || a.title.localeCompare(b.title))
  const planId = remember({ cardId: fingerprintOf(drive)!, writes, items, createdMs: Date.now() })
  return {
    planId,
    backupName: name,
    created,
    empty: false,
    items,
    refused,
    blocked: null,
    mappings,
    choices,
    cardPartitions: partitions.map((p, index) => ({ index, label: p.label })),
    notPlanned,
    notes: NOTES
  }
}

/** True when anything is at this path on the card, including a link that points nowhere. Only looks. */
async function present(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

/**
 * Carries out a preview for the saves the person ticked. Checks the card still matches the preview, keeps the card's
 * current saves in the vault, then writes, one change per games partition. Nothing is written for a save whose current
 * copy couldn't be kept.
 */
export async function applyBackupRestore(
  drive: Drive,
  vault: string,
  planId: string,
  chosen: string[],
  onProgress: (progress: BackupProgress) => void = () => {},
  signal?: AbortSignal
): Promise<BackupRestoreOutcome> {
  const stored = plans.get(planId)
  plans.delete(planId)
  const failed = (failure: ChangeFailure): BackupRestoreOutcome => ({ parts: [], titles: [], skipped: [], failure })
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return failed('changed-since-preview')
  const storedKeys = new Set(stored.items.map((i) => i.key))
  if (chosen.length === 0 || !chosen.every((k) => storedKeys.has(k))) return failed('other')
  const pick = new Set(chosen)
  const writes = stored.writes.filter((w) => pick.has(w.key))

  // Nothing may have changed on the card since the preview. A file that was not listed then must still be absent.
  const now = await readSaves(drive)
  const current = new Map<string, string>()
  for (const save of now.saves) {
    for (const file of save.files) current.set(`${save.partition}|${save.folder}/${file.rel}`.toLowerCase(), file.sha256 ?? '?')
  }
  for (const write of writes) {
    const seen = current.get(`${write.label}|${write.path}`.toLowerCase()) ?? null
    if (seen !== write.previousSha) return failed('changed-since-preview')
    if (write.previousSha === null && (await present(write.full))) return failed('changed-since-preview')
  }

  // The card's current saves go into the vault first. If that fails, nothing is written.
  const kept = await keepSaves(drive, vault, { signal })
  if (kept.status !== 'kept') return failed('other')
  const found = await vaultIndexOf(drive, vault)
  if (found === null) return failed('other')

  // A save whose current copy isn't in the vault is left alone. The rest go ahead.
  const keepOk = (write: PlannedWrite): boolean => {
    if (write.previousSha === null) return true
    const record = found.index.saves[write.key]
    const latest = record?.versions[record.versions.length - 1]
    if (!latest) return false
    const want = write.path.toLowerCase()
    const folder = record.folder.toLowerCase()
    return latest.files.some((f) => `${folder}/${f.rel}`.toLowerCase() === want && f.sha256 === write.previousSha)
  }
  const badKeys = new Set(writes.filter((w) => !keepOk(w)).map((w) => w.key))
  const go = writes.filter((w) => !badKeys.has(w.key))
  const skipped = [...badKeys]
  if (go.length === 0) return { parts: [], titles: [], skipped, failure: 'other' }

  const parts: PartOutcome[] = []
  for (const label of [...new Set(go.map((w) => w.label!))]) {
    const part = go.filter((w) => w.label === label)
    const keys = new Set(part.map((w) => w.key))
    const saves = stored.items.filter((i) => keys.has(i.key) && i.partition === label).length
    const changed = part.filter((w) => w.previousSha !== w.sha256).length
    const title = `Put back ${saves} ${saves === 1 ? 'save' : 'saves'} from a backup (${changed} ${changed === 1 ? 'file' : 'files'} changed)`
    const outcome: ApplyOutcome = await applySaves(
      drive,
      part.map((w) => ({ label, path: w.path, sha256: w.sha256, data: w.data })),
      title,
      onProgress,
      signal
    )
    const onCard = drive.partitions.find((p) => p.label === label)
    parts.push({ label, shown: onCard ? shownPartitionName(onCard) : label, saves, outcome })
  }
  const goKeys = new Set(go.map((w) => w.key))
  const titles = stored.items.filter((i) => goKeys.has(i.key)).map((i) => i.title)
  return { parts, titles, skipped, failure: null }
}
