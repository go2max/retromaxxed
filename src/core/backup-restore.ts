import { createHash, randomBytes } from 'node:crypto'
import { applySaves, saveRefusal, type SaveWrite } from './changes'
import { checkBackup, listBackups, readBackupFiles } from './backup'
import { consoleName } from './consoles'
import { groupOf, keyOf, readSaves, type SaveEntry } from './save-list'
import { fingerprintOf, keepSaves, MAX_RESTORE_BYTES, vaultIndexOf } from './save-vault'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, BackupProgress, ChangeFailure, Drive } from './types'
import type { PartOutcome, RestoreOutcome } from './save-restore'

/*
 * Putting saves back from a chosen backup. Only the saves are restored: start-up files and BIOS are never written here.
 * The whole backup is checked first, and a damaged one is refused. The preview lists every file to add or replace.
 * Applying writes only the saves the person ticked, and only if the card still matches the preview. The card's current
 * saves are kept in the vault first, as the Saves tab does, so each replaced file can be put back with undo.
 * Files are never removed: a file on the card that the backup doesn't have is left alone.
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
  /** The games partition the save goes to. */
  partition: string
  files: BackupSaveLine[]
  /** Bytes the save adds or replaces. */
  bytes: number
  /** True when the card's copy was changed after the backup was made. Such a save is unticked by default. */
  newer: boolean
  /** True when every file is already the same as the backup's. */
  unchanged: boolean
}

export interface BackupSaveRefusal {
  key: string
  title: string
  reason: string
}

export interface BackupRestorePreview {
  /** Empty when the whole backup is refused. */
  planId: string
  backupName: string
  /** ISO 8601 of the backup. */
  created: string
  items: BackupSaveItem[]
  refused: BackupSaveRefusal[]
  /** Set when nothing can be put back at all. Plain sentence. */
  blocked: string | null
  /** Plain sentences about what this restore leaves out or can't check. */
  notes: string[]
}

export interface BackupRestoreOutcome extends Omit<RestoreOutcome, 'failure'> {
  failure: ChangeFailure | null
}

interface PlannedWrite extends SaveWrite {
  key: string
  /** What the card held when the preview was made. Null when nothing did. */
  previousSha: string | null
}

interface StoredPlan {
  cardId: string
  writes: PlannedWrite[]
  items: BackupSaveItem[]
  createdMs: number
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

function blockedPreview(name: string, created: string, reason: string): BackupRestorePreview {
  return { planId: '', backupName: name, created, items: [], refused: [], blocked: reason, notes: NOTES }
}

/** Splits "saves/<label>/<folder>/<rel...>" into its parts, for a games partition that is on the card. */
function savePathParts(path: string, labels: string[]): { label: string; folder: string; rel: string[] } | null {
  for (const label of labels) {
    const prefix = `saves/${label}/`
    if (!path.startsWith(prefix)) continue
    const parts = path.slice(prefix.length).split('/')
    if (parts.length < 2 || parts.some((p) => p.length === 0)) return null
    return { label, folder: parts[0]!, rel: parts.slice(1) }
  }
  return null
}

/** Works out what putting the saves of one backup back would do. Only reads. Null when the card can't be read or told apart. */
export async function planBackupRestore(drive: Drive, vault: string, name: string): Promise<BackupRestorePreview | null> {
  if (!checkDrive(drive).ok || fingerprintOf(drive) === null) return null
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return null
  const listed = (await listBackups(vault)).find((b) => b.name === name)
  if (!listed) return blockedPreview(name, '', REFUSED_BACKUP.missing!)
  const created = listed.created
  const createdMs = Date.parse(created)

  // The whole backup is checked before anything is read for the saves.
  const check = await checkBackup(vault, name)
  if (check.status !== 'good') return blockedPreview(name, created, REFUSED_BACKUP[check.status] ?? REFUSED_BACKUP.damaged!)

  const labels = partitions.map((p) => p.label!).filter((l) => typeof l === 'string')
  const read = await readBackupFiles(vault, name, (path) => savePathParts(path, labels) !== null, MAX_RESTORE_BYTES)
  if (read.status === 'refused') {
    return blockedPreview(name, created, REFUSED_BACKUP[read.reason] ?? REFUSED_BACKUP.damaged!)
  }

  // Group the backup's files into saves, the same way the Saves tab groups a card's files.
  interface Group {
    label: string
    folder: string
    key: string
    /** The save's name as the backup has it, with its extension taken off. */
    title: string
    files: { rel: string; data: Buffer; sha256: string }[]
    refusal: string | null
  }
  const groups = new Map<string, Group>()
  for (const [path, data] of [...read.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const parts = savePathParts(path, labels)!
    const group = groupOf(parts.folder, parts.rel)
    const key = keyOf(parts.label, parts.folder, group.group)
    let entry = groups.get(key)
    if (!entry) {
      entry = { label: parts.label, folder: parts.folder, key, title: group.group.split('/').pop()!.replace(/\.[^.]*$/, '') || 'Save', files: [], refusal: null }
      groups.set(key, entry)
    }
    const rel = parts.rel.join('/')
    entry.refusal ??= saveRefusal(`${parts.folder}/${rel}`) === null ? null : "A file in this save has a name this app can't write to, so it wasn't put back."
    entry.files.push({ rel, data, sha256: createHash('sha256').update(data).digest('hex') })
  }

  const listing = await readSaves(drive)
  const cardSaves = new Map<string, SaveEntry>(listing.saves.map((s) => [s.key, s]))
  const items: BackupSaveItem[] = []
  const refused: BackupSaveRefusal[] = []
  const writes: PlannedWrite[] = []

  for (const group of groups.values()) {
    const card = cardSaves.get(group.key) ?? null
    const title = card?.game ?? group.title
    const fail = (reason: string) => refused.push({ key: group.key, title, reason })
    if (group.refusal) {
      fail(group.refusal)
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
    const now = new Map((card?.files ?? []).map((f) => [f.rel.toLowerCase(), f]))
    const lines: BackupSaveLine[] = []
    const saveWrites: PlannedWrite[] = []
    for (const file of group.files) {
      const had = now.get(file.rel.toLowerCase())
      const previousSha = had?.sha256 ?? null
      const action: BackupSaveLine['action'] = previousSha === file.sha256 ? 'same' : previousSha === null ? 'add' : 'replace'
      lines.push({ path: file.rel, action, bytes: file.data.length })
      saveWrites.push({
        key: group.key,
        label: group.label,
        path: `${group.folder}/${file.rel}`,
        sha256: file.sha256,
        data: file.data,
        previousSha
      })
    }
    const newer = card !== null && card.modifiedMs > createdMs
    items.push({
      key: group.key,
      title,
      consoleName: consoleName(group.folder),
      partition: group.label,
      files: lines,
      bytes: lines.reduce((sum, l) => sum + l.bytes, 0),
      newer,
      unchanged: lines.every((l) => l.action === 'same')
    })
    writes.push(...saveWrites)
  }

  items.sort((a, b) => a.partition.localeCompare(b.partition) || a.title.localeCompare(b.title))
  const planId = remember({ cardId: fingerprintOf(drive)!, writes, items, createdMs: Date.now() })
  return { planId, backupName: name, created, items, refused, blocked: null, notes: NOTES }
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

  // Nothing may have changed on the card since the preview.
  const now = await readSaves(drive)
  const current = new Map<string, string>()
  for (const save of now.saves) {
    for (const file of save.files) current.set(`${save.partition}|${save.folder}/${file.rel}`.toLowerCase(), file.sha256 ?? '?')
  }
  for (const write of writes) {
    const seen = current.get(`${write.label}|${write.path}`.toLowerCase()) ?? null
    if (seen !== write.previousSha) return failed('changed-since-preview')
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
    parts.push({ label, saves, outcome })
  }
  const goKeys = new Set(go.map((w) => w.key))
  const titles = stored.items.filter((i) => goKeys.has(i.key)).map((i) => i.title)
  return { parts, titles, skipped, failure: null }
}
