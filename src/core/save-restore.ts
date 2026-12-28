import { randomBytes } from 'node:crypto'
import { applySaves, type SaveWrite } from './changes'
import { consoleName } from './consoles'
import { readSaves, type SaveEntry, type SaveKind } from './save-list'
import { keepSaves, loadVersion, nextGoodVersion, vaultIndexOf, versionPathsRefusal, fingerprintOf } from './save-vault'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, BackupProgress, Drive } from './types'

/*
 * Putting saves back from the computer's copies. A preview always comes first. Applying a preview writes exactly what
 * it showed, and only if the card still has what the preview saw. The card's current saves are added to the computer's
 * copies before anything is written, so every replaced save has two copies: one in the vault and one on the card.
 */

export interface RestoreTarget {
  key: string
  versionId: string
}

export interface RestoreFileLine {
  /** Path inside the console folder, as the card holds it. */
  path: string
  action: 'add' | 'replace' | 'remove' | 'same'
  bytes: number
}

export interface RestoreItem {
  key: string
  title: string
  consoleName: string
  kind: SaveKind
  versionId: string
  /** ISO 8601 of the version's copy. */
  seen: string
  files: RestoreFileLine[]
  /** Bytes of the card's current save that will be replaced or removed. The current copy is kept. */
  replacedBytes: number
}

export interface RestoreRefusal {
  key: string
  title: string
  reason: string
  /** The newest version before this one that can be put back, or null. */
  nextGoodVersionId: string | null
}

export interface RestorePreview {
  planId: string
  items: RestoreItem[]
  refused: RestoreRefusal[]
}

interface PlannedWrite extends SaveWrite {
  key: string
  /** What the card held when the preview was made. Null when nothing did. */
  previousSha: string | null
}

interface StoredPlan {
  cardId: string
  writes: PlannedWrite[]
  items: RestoreItem[]
  createdMs: number
}

const PLAN_LIMIT = 10
const PLAN_MAX_AGE_MS = 60 * 60 * 1000
const MAX_TARGETS = 500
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

/** Works out what putting these saves back would do. Only reads. Null when the card isn't readable. */
export async function planRestore(drive: Drive, vault: string, targets: RestoreTarget[]): Promise<RestorePreview | null> {
  if (!checkDrive(drive).ok) return null
  const partitions = gamesPartitions(drive)
  if (partitions.length !== 1 || !partitions[0]!.label) return null
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > MAX_TARGETS) return null
  const listing = await readSaves(drive)
  const items: RestoreItem[] = []
  const refused: RestoreRefusal[] = []
  const writes: PlannedWrite[] = []

  for (const target of targets) {
    const loaded = await loadVersion(vault, drive, target.key, target.versionId)
    if (loaded.status === 'missing') {
      refused.push({ key: target.key, title: 'Save', reason: "This version isn't in the computer's copies.", nextGoodVersionId: null })
      continue
    }
    const title = loaded.record.game ?? loaded.record.group
    const fail = async (reason: string) =>
      refused.push({
        key: target.key,
        title,
        reason,
        nextGoodVersionId: await nextGoodVersion(vault, drive, target.key, target.versionId)
      })
    if (loaded.status === 'damaged') {
      await fail("This copy is damaged, so it wasn't put back. Choose the next good version.")
      continue
    }
    if (loaded.version.empty) {
      await fail('This version is empty, so it is not put back.')
      continue
    }
    const record = loaded.record
    if (record.partition !== partitions[0]!.label) {
      await fail("This save belongs to a games partition that isn't on the card.")
      continue
    }
    const refusal = versionPathsRefusal(record.folder, loaded.version)
    if (refusal !== null) {
      await fail(`A file in this save ${refusal}, so it wasn't put back.`)
      continue
    }
    const current = listing.saves.find((s) => s.key === record.key)
    if (current?.state === 'unreadable') {
      await fail("The card's copy of this save couldn't be read, so it was left alone.")
      continue
    }
    const plannedWrites = planItemWrites(record.folder, record.key, loaded.files, loaded.version.files, current ?? null)
    const replacedBytes = (current?.files ?? []).reduce((sum, f) => sum + f.bytes, 0)
    items.push({
      key: record.key,
      title,
      consoleName: consoleName(record.folder),
      kind: record.kind,
      versionId: loaded.version.id,
      seen: loaded.version.seen,
      files: plannedWrites.map((w) => ({
        path: w.path.slice(record.folder.length + 1),
        action: w.previousSha === w.sha256 ? 'same' : w.sha256 === null ? 'remove' : w.previousSha === null ? 'add' : 'replace',
        bytes: w.data?.length ?? 0
      })),
      replacedBytes: current ? replacedBytes : 0
    })
    writes.push(...plannedWrites)
  }
  const planId = remember({ cardId: fingerprintOf(drive), writes, items, createdMs: Date.now() })
  return { planId, items, refused }
}

/** The writes that put one save back. Files the card has that the version doesn't are removed, after their copy is kept. */
function planItemWrites(
  folder: string,
  key: string,
  files: { rel: string; data: Buffer }[],
  versionFiles: { rel: string; sha256: string }[],
  current: SaveEntry | null
): PlannedWrite[] {
  const out: PlannedWrite[] = []
  const now = new Map((current?.files ?? []).map((f) => [f.rel.toLowerCase(), f]))
  const wanted = new Set<string>()
  for (const file of files) {
    const lower = file.rel.toLowerCase()
    wanted.add(lower)
    const had = now.get(lower)
    out.push({
      key,
      label: null,
      path: `${folder}/${file.rel}`,
      sha256: versionFiles.find((v) => v.rel === file.rel)?.sha256 ?? null,
      data: file.data,
      previousSha: had?.sha256 ?? null
    })
  }
  for (const [lower, file] of now) {
    if (wanted.has(lower)) continue
    out.push({ key, label: null, path: `${folder}/${file.rel}`, sha256: null, data: null, previousSha: file.sha256 })
  }
  return out
}

export interface RestoreOutcome {
  outcome: ApplyOutcome
  /** Titles of the saves this change wrote, for the ledger. */
  titles: string[]
  /** Keys of saves left alone because their current copy could not be kept in the vault first. */
  skipped: string[]
}

/**
 * Carries out a preview: checks the card still matches it, keeps the card's current saves in the vault, then writes
 * the files. Returns the outcome of the change, or a plain reason in `outcome` when nothing was written.
 */
export async function applyRestore(
  drive: Drive,
  vault: string,
  planId: string,
  onProgress: (progress: BackupProgress) => void = () => {},
  signal?: AbortSignal
): Promise<RestoreOutcome> {
  const stored = plans.get(planId)
  plans.delete(planId)
  const failed = (reason: 'changed-since-preview' | 'other'): RestoreOutcome => ({ outcome: { status: 'failed', reason }, titles: [], skipped: [] })
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return failed('changed-since-preview')

  // Nothing may have changed on the card since the preview.
  const now = await readSaves(drive)
  const current = new Map<string, string>()
  for (const save of now.saves) {
    for (const file of save.files) current.set(`${save.folder}/${file.rel}`.toLowerCase(), file.sha256 ?? '?')
  }
  for (const write of stored.writes) {
    const seen = current.get(write.path.toLowerCase()) ?? null
    if (seen !== write.previousSha) return failed('changed-since-preview')
  }

  // The card's current saves go into the vault first. If that fails for a save, that save is left alone.
  const kept = await keepSaves(drive, vault, { signal })
  if (kept.status !== 'kept') return failed('other')
  const index = await vaultIndexOf(drive, vault)
  if (index === null) return failed('other')
  const skipped: string[] = []
  const keepOk = (write: PlannedWrite): boolean => {
    if (write.previousSha === null) return true
    const record = index.index.saves[write.key]
    const latest = record?.versions[record.versions.length - 1]
    if (!latest) return false
    const want = write.path.toLowerCase()
    const folder = record.folder.toLowerCase()
    return latest.files.some((f) => `${folder}/${f.rel}`.toLowerCase() === want && f.sha256 === write.previousSha)
  }
  const writes: PlannedWrite[] = []
  const badKeys = new Set<string>()
  for (const write of stored.writes) if (!keepOk(write)) badKeys.add(write.key)
  for (const key of badKeys) skipped.push(key)
  for (const write of stored.writes) if (!badKeys.has(write.key)) writes.push(write)
  if (writes.length === 0) return { outcome: { status: 'failed', reason: 'other' }, titles: [], skipped }

  const label = gamesPartitions(drive)[0]!.label
  const changed = writes.filter((w) => w.previousSha !== w.sha256).length
  const saves = stored.items.filter((i) => !badKeys.has(i.key)).length
  const title = `Put back ${saves} ${saves === 1 ? 'save' : 'saves'} from the computer's copies (${changed} ${changed === 1 ? 'file' : 'files'} changed)`
  const outcome = await applySaves(
    drive,
    writes.map((w) => ({ label, path: w.path, sha256: w.sha256, data: w.data })),
    title,
    onProgress,
    signal
  )
  const titles = stored.items.filter((i) => !badKeys.has(i.key)).map((i) => i.title)
  return { outcome, titles, skipped }
}
