import { randomBytes } from 'node:crypto'
import { applySaves, saveRefusal, type SaveWrite } from './changes'
import { consoleName } from './consoles'
import { shownPartitionName } from './card-kind'
import { readSaves, type SaveEntry, type SaveKind } from './save-list'
import {
  fingerprintOf,
  keepSaves,
  MAX_RESTORE_BYTES,
  isOwnVersion,
  nextGoodFrom,
  readObject,
  vaultIndexOf,
  vaultSnapshot,
  versionBytes,
  versionFrom,
  versionPathsRefusal
} from './save-vault'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import { readWifiStore, splitRel, versionsForSave, WIFI_DAMAGED_TEXT, WIFI_ID_PREFIX } from './wifi-copies'
import type { ApplyOutcome, BackupProgress, ChangeFailure, Drive } from './types'

/*
 * Putting saves back from the computer's copies. A preview always comes first. Applying a preview writes exactly what
 * it showed, and only if the card still has what the preview saw. The card's current saves are added to the computer's
 * copies before anything is written, so every replaced save has two copies: one in the vault and one on the card.
 * A preview may cover more than one games partition. It is still one preview, and each partition is one change.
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
  /** The games partition the save is on. */
  partition: string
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
  /** Set when the saves together are too big to hold in memory. Nothing is planned; put fewer saves back at a time. */
  tooLarge?: boolean
}

interface PlannedWrite extends SaveWrite {
  key: string
  label: string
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

/** Works out what putting these saves back would do. Only reads. Null when the card can't be read or told apart. */
export async function planRestore(drive: Drive, vault: string, targets: RestoreTarget[]): Promise<RestorePreview | null> {
  if (!checkDrive(drive).ok || fingerprintOf(drive) === null) return null
  const partitions = gamesPartitions(drive)
  if (partitions.length === 0) return null
  if (!Array.isArray(targets) || targets.length === 0 || targets.length > MAX_TARGETS) return null
  const listing = await readSaves(drive)
  const snapshot = await vaultSnapshot(drive, vault)
  const items: RestoreItem[] = []
  const refused: RestoreRefusal[] = []
  const writes: PlannedWrite[] = []

  // The size check comes first, from the records alone: nothing big is read into memory for a preview that is refused.
  if (snapshot !== null) {
    let total = 0
    for (const target of targets) {
      const version = snapshot.index.saves[target.key]?.versions.find((v) => v.id === target.versionId)
      if (version) total += versionBytes(version)
    }
    if (total > MAX_RESTORE_BYTES) return { planId: '', items: [], refused: [], tooLarge: true }
  }

  let wifiBytes = 0
  for (const target of targets) {
    const title = snapshot?.index.saves[target.key]?.game ?? snapshot?.index.saves[target.key]?.group ?? 'Save'
    const fail = (reason: string) =>
      refused.push({ key: target.key, title, reason, nextGoodVersionId: snapshot ? null : null })
    // A copy made over Wi-Fi (its id starts with WIFI_ID_PREFIX): only the exact same save is put back, checksum first.
    if (target.versionId.startsWith(WIFI_ID_PREFIX)) {
      const wifi = await planWifiPut(drive, vault, listing.saves, partitions, target, title, wifiBytes)
      if (wifi.kind === 'refused') refused.push({ key: target.key, title, reason: wifi.reason, nextGoodVersionId: null })
      else {
        wifiBytes += wifi.bytes
        items.push(wifi.item)
        writes.push(...wifi.writes)
      }
      continue
    }
    if (snapshot === null) {
      fail("This version isn't in the computer's copies.")
      continue
    }
    const loaded = await versionFrom(snapshot, target.key, target.versionId)
    if (loaded.status === 'missing') {
      fail("This version isn't in the computer's copies.")
      continue
    }
    const offerNext = async (reason: string) => {
      refused.push({
        key: target.key,
        title,
        reason,
        nextGoodVersionId: await nextGoodFrom(snapshot, target.key, target.versionId)
      })
    }
    if (loaded.status === 'damaged') {
      await offerNext("This copy is damaged, so it wasn't put back. Choose the next good version.")
      continue
    }
    if (loaded.version.empty) {
      await offerNext('This version is empty, so it is not put back.')
      continue
    }
    const record = loaded.record
    if (!partitions.some((p) => p.label === record.partition)) {
      fail("This save belongs to a games partition that isn't on the card.")
      continue
    }
    const refusal = versionPathsRefusal(record.folder, loaded.version)
    if (refusal !== null) {
      fail(`A file in this save ${refusal}, so it wasn't put back.`)
      continue
    }
    const current = listing.saves.find((s) => s.key === record.key)
    if (current?.state === 'unreadable') {
      fail("The card's copy of this save couldn't be read, so it was left alone.")
      continue
    }
    if (current?.state === 'too-big') {
      fail("The card's copy of this save is too big to keep a copy of here, so it was left alone. Use the Backup tab.")
      continue
    }
    const planned = planItemWrites(record.folder, record.key, record.partition, loaded.files, loaded.version.files, current ?? null)
    items.push({
      key: record.key,
      title,
      consoleName: consoleName(record.folder),
      kind: record.kind,
      partition: record.partition,
      versionId: loaded.version.id,
      seen: loaded.version.seen,
      files: planned.map((w) => ({
        path: w.path.slice(record.folder.length + 1),
        action: w.previousSha === w.sha256 ? 'same' : w.sha256 === null ? 'remove' : w.previousSha === null ? 'add' : 'replace',
        bytes: w.data?.length ?? 0
      })),
      replacedBytes: current ? current.files.reduce((sum, f) => sum + f.bytes, 0) : 0
    })
    writes.push(...planned)
  }
  const planId = remember({ cardId: fingerprintOf(drive)!, writes, items, createdMs: Date.now() })
  return { planId, items, refused }
}

/**
 * One Wi-Fi copy put back: only when it is the exact same save on this card (not "likely"), its checksum matches the
 * object's name, and the card's save is one file (a copy holds one file). Writes nothing: the preview holds the plan.
 */
async function planWifiPut(
  drive: Drive,
  vault: string,
  saves: SaveEntry[],
  partitions: { label: string | null }[],
  target: RestoreTarget,
  title: string,
  bytesSoFar: number
): Promise<{ kind: 'refused'; reason: string } | { kind: 'ok'; item: RestoreItem; writes: PlannedWrite[]; bytes: number }> {
  const store = await readWifiStore(vault)
  if (store.state === 'damaged') return { kind: 'refused', reason: WIFI_DAMAGED_TEXT }
  if (store.state === 'none') return { kind: 'refused', reason: "This version isn't in the computer's copies." }
  const save = saves.find((s) => s.key === target.key)
  if (!save) return { kind: 'refused', reason: "This save isn't on the card." }
  const id = target.versionId.slice(WIFI_ID_PREFIX.length)
  const copy = versionsForSave(drive, store.index, save).find((v) => v.id === id)
  if (!copy) return { kind: 'refused', reason: "This version isn't in the computer's copies." }
  if (copy.match !== 'same') return { kind: 'refused', reason: 'Most likely the same game, but not the same save on this card, so it was not put back.' }
  if (!partitions.some((p) => p.label === save.partition)) return { kind: 'refused', reason: "This save belongs to a games partition that isn't on the card." }
  const split = splitRel(copy.rel)
  if (split === null || split.folder !== save.folder) return { kind: 'refused', reason: "This copy's name doesn't match this save, so it wasn't put back." }
  const rel = split.inside.join('/')
  if (saveRefusal(`${save.folder}/${rel}`) !== null) return { kind: 'refused', reason: "A file in this copy isn't a save, so it wasn't put back." }
  if (save.state === 'unreadable') return { kind: 'refused', reason: "The card's copy of this save couldn't be read, so it was left alone." }
  if (save.state === 'too-big') return { kind: 'refused', reason: "The card's copy of this save is too big to keep a copy of here, so it was left alone. Use the Backup tab." }
  if (save.files.length > 1) return { kind: 'refused', reason: "The card's copy of this save has more files than this copy holds, so it was left alone." }
  if (bytesSoFar + copy.bytes > MAX_RESTORE_BYTES) return { kind: 'refused', reason: 'Too many copies at once. Put fewer back.' }
  const data = await readObject(store.folder, copy.sha256)
  if (data === null) return { kind: 'refused', reason: 'This copy is damaged, so it was not put back. Choose another copy.' }
  if (data.length === 0 || data.every((b) => b === 0)) return { kind: 'refused', reason: 'This version is empty, so it is not put back.' }
  const planned = planItemWrites(save.folder, save.key, save.partition, [{ rel, data }], [{ rel, sha256: copy.sha256 }], save)
  const item: RestoreItem = {
    key: save.key,
    title,
    consoleName: consoleName(save.folder),
    kind: save.kind,
    partition: save.partition,
    versionId: target.versionId,
    seen: copy.seen,
    files: planned.map((w) => ({
      path: w.path.slice(save.folder.length + 1),
      action: w.previousSha === w.sha256 ? 'same' : w.sha256 === null ? 'remove' : w.previousSha === null ? 'add' : 'replace',
      bytes: w.data?.length ?? 0
    })),
    replacedBytes: save.files.reduce((sum, f) => sum + f.bytes, 0)
  }
  return { kind: 'ok', item, writes: planned, bytes: copy.bytes }
}

/** The writes that put one save back. Files the card has that the version doesn't are removed, after their copy is kept. */
function planItemWrites(
  folder: string,
  key: string,
  label: string,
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
      label,
      path: `${folder}/${file.rel}`,
      sha256: versionFiles.find((v) => v.rel === file.rel)?.sha256 ?? null,
      data: file.data,
      previousSha: had?.sha256 ?? null
    })
  }
  for (const [lower, file] of now) {
    if (wanted.has(lower)) continue
    out.push({ key, label, path: `${folder}/${file.rel}`, sha256: null, data: null, previousSha: file.sha256 })
  }
  return out
}

/** What one games partition's part of a put-back did. */
export interface PartOutcome {
  /** The stored label. Keys use it, so it is never changed for display. */
  label: string
  /** The name to show a person (ROMS2 where the app uses EASYROMS inside). Text only. */
  shown: string
  saves: number
  outcome: ApplyOutcome
}

export interface RestoreOutcome {
  /** One entry per games partition that had anything to write. Empty when nothing was written. */
  parts: PartOutcome[]
  /** Set when nothing was written at all, with the plain reason. */
  failure: ChangeFailure | null
  /** Titles of the saves this put-back wrote, for the ledger. */
  titles: string[]
  /** Keys of saves left alone because their current copy could not be kept in the vault first. */
  skipped: string[]
}

const NOTHING: Omit<RestoreOutcome, 'failure'> = { parts: [], titles: [], skipped: [] }

/** A put-back refused because the card's file list is damaged: nothing was written. */
export function blockedRestore(): RestoreOutcome {
  return { ...NOTHING, failure: 'card-file-list' }
}

/**
 * Carries out a preview: checks the card still matches it, keeps the card's current saves in the vault, then writes
 * the files, one change per games partition. A part that fails leaves the other parts as they are, and each part can be undone.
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
  const failed = (failure: ChangeFailure): RestoreOutcome => ({ ...NOTHING, failure })
  if (!stored || stored.cardId !== fingerprintOf(drive) || !checkDrive(drive).ok) return failed('changed-since-preview')

  // Nothing may have changed on the card since the preview.
  const now = await readSaves(drive)
  // Files are told apart by partition too: the same save can exist on two games partitions.
  const current = new Map<string, string>()
  for (const save of now.saves) {
    for (const file of save.files) current.set(`${save.partition}|${save.folder}/${file.rel}`.toLowerCase(), file.sha256 ?? '?')
  }
  for (const write of stored.writes) {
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
    const latest = record?.versions.filter(isOwnVersion).at(-1)
    if (!latest) return false
    const want = write.path.toLowerCase()
    const folder = record!.folder.toLowerCase()
    return latest.files.some((f) => `${folder}/${f.rel}`.toLowerCase() === want && f.sha256 === write.previousSha)
  }
  const badKeys = new Set(stored.writes.filter((w) => !keepOk(w)).map((w) => w.key))
  const kept2 = stored.writes.filter((w) => !badKeys.has(w.key))
  const skipped = [...badKeys]
  if (kept2.length === 0) return { ...NOTHING, failure: 'other', skipped }

  const parts: PartOutcome[] = []
  const labels = [...new Set(kept2.map((w) => w.label))]
  for (const label of labels) {
    const writes = kept2.filter((w) => w.label === label)
    const keys = new Set(writes.map((w) => w.key))
    const saves = stored.items.filter((i) => keys.has(i.key) && i.partition === label).length
    const changed = writes.filter((w) => w.previousSha !== w.sha256).length
    const title = `Put back ${saves} ${saves === 1 ? 'save' : 'saves'} from the computer's copies (${changed} ${changed === 1 ? 'file' : 'files'} changed)`
    const outcome = await applySaves(
      drive,
      writes.map((w) => ({ label, path: w.path, sha256: w.sha256, data: w.data })),
      title,
      onProgress,
      signal
    )
    const part = drive.partitions.find((p) => p.label === label)
    parts.push({ label, shown: part ? shownPartitionName(part) : label, saves, outcome })
  }
  const titles = stored.items.filter((i) => !badKeys.has(i.key)).map((i) => i.title)
  return { parts, failure: null, titles, skipped }
}
