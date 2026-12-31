import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { assertNoFlash, isFlashRunning } from '../core/flash/lock'
import type { BackupProgress, Drive } from '../core/types'
import { recordEntry } from './record'
import { cardName } from './card-name'
import { buildSavesView, type SavesView } from '../core/saves-view'
import { cardQuestion, fingerprintOf, keepSaves, recordCardAnswer, setDismissed, vaultIndexOf, type CardQuestion, type KeepOutcome, type VersionRef } from '../core/save-vault'
import { wifiVersionsForKey } from '../core/wifi-copies'
import { isNewerFile, markTold, readRecords, recordKeepRun, setCopyOff } from '../core/save-keep-choice'
import { runInBackground } from './background'
import { applyRestore, blockedRestore, planRestore, type RestoreOutcome, type RestorePreview, type RestoreTarget } from '../core/save-restore'
import { applyBackupRestore, planBackupRestore, type BackupRestoreOutcome, type BackupRestorePreview, type PartitionAssignment } from '../core/backup-restore'
import { listBackups } from '../core/backup'
import { applyBootRestore, planBootRestore, type BootRestoreOutcome, type BootRestorePreview } from '../core/boot-restore'
import { applyRetention, KEEP_CHOICES, planRetention, setVersionKept, type KeepChoice, type RetentionOutcome, type RetentionPreview } from '../core/save-prune'
import type { LedgerItem } from '../core/ledger'
import { readHandheldCopies, planHandheldRestore, applyHandheldRestore, type CopyPick } from '../core/handheld-copies'
import { registerShareHandlers } from './save-share'
import { registerLibraryHandlers } from './library'
import { registerIndieHandlers } from './indie-library'

/*
 * The Saves tab's handlers. The window sends ids and save keys only, never paths. Putting saves back shares the busy
 * flag with every other card action. Keeping copies does NOT take the busy flag: it stops when another job claims the
 * flag or a card is being written, so other work is never held up by it.
 */

export interface SavesDeps {
  findDrive: (id: unknown) => Promise<Drive | null>
  /** The same lookup for handlers that only read; it may reuse a list a few seconds old. Writers never use it. */
  readDrive: (id: unknown) => Promise<Drive | null>
  /** True when the card's file-list check says don't write. Every change to the card asks it first. */
  writeBlocked: (drive: Drive) => Promise<boolean>
  vaultFor: (drive: Drive) => string | null
  claimBusy: () => boolean
  releaseBusy: () => void
  /** True while another card job holds the busy flag. */
  /** True while a job holds this card (or the whole app). The background copy yields to it and no other card. */
  isBusy: (cardId: string) => boolean
}

/** One version of a save, as the Saves tab lists it. */
export interface SaveVersionInfo {
  id: string
  seen: string
  empty: boolean
  /** True for a version that came from a shared file. Never chosen automatically. */
  shared: boolean
  bytes: number
  files: number
  /** True when the person marked this version Keep. It is never removed. */
  kept: boolean
  /** Where the version is kept: on the card's vault ("card", the default) or a copy made over Wi-Fi. */
  source?: 'card' | 'wifi'
  /** For a Wi-Fi copy: "same" (the same save) or "likely" (only the name fits; never put back). */
  match?: 'same' | 'likely'
  /** Much smaller than the copy before it. Shown as a short word. */
  smaller?: boolean
}

const KEY = /^[^\n\r]{1,600}$/
const VERSION_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/
const MAX_TARGETS = 500
const PLAN_ID = /^[0-9a-f]{24}$/

interface SavesSettings {
  keepOnPlug: boolean
}

const DEFAULT_SETTINGS: SavesSettings = { keepOnPlug: true }

/** The per-card "keep a copy each time" choices, in the app's data folder on this computer. */
function keepChoiceFile(): string {
  return join(app.getPath('userData'), 'save-keep-choices.json')
}

/** What the Saves tab and the Overview need to know about a card's choice. */
export interface KeepChoiceView {
  /** False when the card can't be told apart: no copies are kept for it. */
  remembered: boolean
  /** True when nothing is copied for this card: turned off for it, or for every card. Copying is on by default. */
  off: boolean
  /** True when copying is turned off for every card, with the tick box in the Saves tab. */
  allOff: boolean
  /** True once the one calm line for this card has been shown. */
  told: boolean
  lastAt?: string | null
  lastAdded?: number | null
  /** Set when the choices can't be shown or changed here: written by a newer app, or the file couldn't be read. */
  note?: 'newer-app' | 'unreadable'
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'saves-settings.json')
}

/** On by default. A missing or unreadable settings file gives the default. */
export async function readSavesSettings(): Promise<SavesSettings> {
  try {
    const data = JSON.parse(await readFile(settingsPath(), 'utf8')) as { keepOnPlug?: unknown }
    return { keepOnPlug: typeof data.keepOnPlug === 'boolean' ? data.keepOnPlug : DEFAULT_SETTINGS.keepOnPlug }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

async function writeSavesSettings(settings: SavesSettings): Promise<void> {
  const path = settingsPath()
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(settings, null, 2), 'utf8')
  await rename(temp, path)
}

function isAssignment(value: unknown): value is PartitionAssignment {
  const v = value as PartitionAssignment
  return typeof value === 'object' && value !== null && Number.isSafeInteger(v.from) && v.from >= 0 && v.from < 50 && Number.isSafeInteger(v.to) && v.to >= 0 && v.to < 50
}

function isKey(value: unknown): value is string {
  return typeof value === 'string' && KEY.test(value)
}

function isChoice(value: unknown): value is KeepChoice {
  return value === 'all' || (typeof value === 'number' && (KEEP_CHOICES as readonly number[]).includes(value))
}

function isCopyPicks(value: unknown): value is CopyPick[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 200 && value.every((p) =>
    typeof p === 'object' && p !== null && typeof (p as CopyPick).store === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test((p as CopyPick).store) &&
    Number.isSafeInteger((p as CopyPick).id) && (p as CopyPick).id >= 0 && Number.isSafeInteger((p as CopyPick).counter) && (p as CopyPick).counter >= 0)
}

function isTargets(value: unknown): value is RestoreTarget[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_TARGETS &&
    value.every((t) => typeof t === 'object' && t !== null && isKey((t as RestoreTarget).key) && typeof (t as RestoreTarget).versionId === 'string' && VERSION_ID.test((t as RestoreTarget).versionId))
  )
}

/** Runs one write under the busy flag. A flash in progress means busy, not a crash. */
async function locked<R>(deps: SavesDeps, task: () => Promise<R>): Promise<R | { status: 'busy' }> {
  if (!deps.claimBusy()) return { status: 'busy' }
  try {
    assertNoFlash()
    return await task()
  } catch (error) {
    if (error instanceof Error && error.name === 'FlashBusyError') return { status: 'busy' }
    throw error
  } finally {
    deps.releaseBusy()
  }
}

function progressSender(sender: WebContents, channel: string) {
  let last = 0
  let pending: BackupProgress | null = null
  return {
    send(progress: BackupProgress) {
      const now = Date.now()
      if (now - last >= 100) {
        last = now
        pending = null
        if (!sender.isDestroyed()) sender.send(channel, progress)
      } else {
        pending = progress
      }
    },
    flush() {
      if (pending && !sender.isDestroyed()) sender.send(channel, pending)
      pending = null
    }
  }
}

export function registerSaveHandlers(deps: SavesDeps): void {
  registerShareHandlers(deps)
  registerLibraryHandlers(deps)
  registerIndieHandlers(deps)
  ipcMain.handle('saves:view', async (_event: IpcMainInvokeEvent, id: unknown): Promise<SavesView | null> => {
    const drive = await deps.readDrive(id)
    const vault = drive && deps.vaultFor(drive)
    return drive && vault ? buildSavesView(drive, vault) : null
  })

  // Copies are kept without the busy flag. The keep stops before each save if another job has the flag or a card is being written.
  ipcMain.handle('saves:keep', async (_event, id: unknown): Promise<KeepOutcome | null> => {
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    // Queued as a background job: one at a time, stopped at its next save when the person starts something.
    const outcome = await runInBackground(drive.id, 1, (stop) => keepSaves(drive, vault, { shouldStop: () => stop() || deps.isBusy(drive.id) || isFlashRunning() }))
    if (!outcome) return null
    // Only a run that finished is recorded, and only for a card that has a choice. Never written to the card.
    const fingerprint = fingerprintOf(drive)
    if (outcome.status === 'kept' && !outcome.incomplete && fingerprint) {
      await recordKeepRun(keepChoiceFile(), fingerprint, new Date().toISOString(), outcome.added).catch(() => undefined)
    }
    return outcome
  })

  // "Is this the card called ...?" for a card with old copies of the same size. Reads only. The window never gets a path.
  ipcMain.handle('saves:card-question', async (_event: IpcMainInvokeEvent, id: unknown): Promise<CardQuestion | null> => {
    const drive = await deps.readDrive(id)
    const vault = drive && deps.vaultFor(drive)
    return drive && vault ? cardQuestion(drive, vault) : null
  })

  // The person's answer: "yes" links the old folder to this card; "other" and "not-sure" are remembered in the card's
  // own folder on this computer. Nothing is written to the card.
  ipcMain.handle('saves:card-answer', async (_event: IpcMainInvokeEvent, id: unknown, word: unknown): Promise<{ status: string } | null> => {
    if (word !== 'yes' && word !== 'other' && word !== 'not-sure') return null
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return { status: await recordCardAnswer(drive, vault, word) }
  })

  // "Keep a copy each time you put it in": one choice per card, kept in the app's data folder on this computer. Never on the card.
  // Copying is on by default for a card that can be told apart. Only "off" and "told" are kept, in the app's data folder, never on the card.
  ipcMain.handle('saves:keep-choice-get', async (_event, id: unknown): Promise<KeepChoiceView | null> => {
    const drive = await deps.readDrive(id)
    if (!drive) return null
    const fingerprint = fingerprintOf(drive)
    const allOff = !(await readSavesSettings()).keepOnPlug
    if (fingerprint === null) return { remembered: false, off: allOff, allOff, told: false }
    try {
      const record = (await readRecords(keepChoiceFile())).get(fingerprint)
      const newer = await isNewerFile(keepChoiceFile())
      return {
        remembered: true,
        off: allOff || (record?.off ?? false),
        allOff,
        told: record?.told ?? false,
        lastAt: record?.lastAt ?? null,
        lastAdded: record?.lastAdded ?? null,
        ...(newer ? { note: 'newer-app' as const } : {})
      }
    } catch {
      return { remembered: true, off: allOff, allOff, told: true, note: 'unreadable' }
    }
  })
  ipcMain.handle('saves:keep-choice-set', async (_event, id: unknown, off: unknown): Promise<boolean | null> => {
    if (typeof off !== 'boolean') throw new Error('Invalid choice')
    const drive = await deps.findDrive(id)
    const fingerprint = drive ? fingerprintOf(drive) : null
    if (!drive || fingerprint === null) return null
    await setCopyOff(keepChoiceFile(), fingerprint, off)
    return true
  })
  ipcMain.handle('saves:keep-told', async (_event, id: unknown): Promise<boolean | null> => {
    const drive = await deps.findDrive(id)
    const fingerprint = drive ? fingerprintOf(drive) : null
    if (!drive || fingerprint === null) return null
    await markTold(keepChoiceFile(), fingerprint)
    return true
  })

  ipcMain.handle('saves:setting-get', async (): Promise<boolean> => (await readSavesSettings()).keepOnPlug)

  ipcMain.handle('saves:setting-set', async (_event, on: unknown): Promise<boolean> => {
    if (typeof on !== 'boolean') throw new Error('Invalid setting')
    await writeSavesSettings({ keepOnPlug: on })
    return on
  })

  ipcMain.handle('saves:versions', async (_event, id: unknown, key: unknown): Promise<SaveVersionInfo[] | null> => {
    if (!isKey(key)) throw new Error('Invalid save')
    const drive = await deps.readDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    const found = await vaultIndexOf(drive, vault)
    const record = found?.index.saves[key]
    const own: SaveVersionInfo[] = record
      ? [...record.versions].reverse().map((v: VersionRef) => ({
          id: v.id,
          seen: v.seen,
          empty: v.empty,
          shared: v.from === 'shared',
          bytes: v.files.reduce((sum, f) => sum + f.bytes, 0),
          files: v.files.length,
          kept: v.keep === true,
          source: 'card' as const
        }))
      : []
    // Copies made over Wi-Fi that belong to this save: listed with their day, and kept apart from the card's own list.
    const wifi = await wifiVersionsForKey(drive, vault, key)
    const copies: SaveVersionInfo[] = wifi.versions.map((v) => ({
      id: v.versionId,
      seen: v.seen,
      empty: false,
      shared: false,
      bytes: v.bytes,
      files: 1,
      kept: false,
      source: 'wifi' as const,
      match: v.match,
      smaller: v.smaller
    }))
    return [...own, ...copies].sort((a, b) => (a.seen < b.seen ? 1 : a.seen > b.seen ? -1 : 0))
  })

  // The handheld's save copies: shown from the card, and put back through the same change record (Undo in History).
  ipcMain.handle('saves:copies-view', async (_event, id: unknown) => {
    const drive = await deps.readDrive(id)
    return drive ? readHandheldCopies(drive) : null
  })
  ipcMain.handle('saves:copies-plan', async (_event, id: unknown, picks: unknown) => {
    if (!isCopyPicks(picks)) throw new Error('Invalid copies')
    const drive = await deps.findDrive(id)
    return drive ? planHandheldRestore(drive, picks) : null
  })
  ipcMain.handle('saves:copies-apply', async (_event, id: unknown, planId: unknown) => {
    if (typeof planId !== 'string' || !PLAN_ID.test(planId)) throw new Error('Invalid preview')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      if (drive && (await deps.writeBlocked(drive))) return { parts: [], refused: [], failure: 'card-file-list' as const }
      return drive ? applyHandheldRestore(drive, planId) : null
    })
  })

  ipcMain.handle('saves:plan', async (_event, id: unknown, targets: unknown): Promise<RestorePreview | null> => {
    if (!isTargets(targets)) throw new Error('Invalid saves')
    const drive = await deps.readDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return planRestore(drive, vault, targets)
  })

  ipcMain.handle('saves:apply', async (event, id: unknown, planId: unknown): Promise<RestoreOutcome | { status: 'busy' } | null> => {
    if (typeof planId !== 'string' || !PLAN_ID.test(planId)) throw new Error('Invalid preview')
    const progress = progressSender(event.sender, 'saves:progress')
    return locked(deps, async () => {
      try {
        const drive = await deps.findDrive(id)
        if (drive && (await deps.writeBlocked(drive))) return blockedRestore()
        const vault = drive && deps.vaultFor(drive)
        if (!drive || !vault) return null
        const restore = await applyRestore(drive, vault, planId, progress.send)
        await recordRestore(drive, vault, restore)
        return restore
      } finally {
        progress.flush()
      }
    })
  })

  // Saves from one listed backup. The window sends the backup's listed name and save keys only; never a path.
  ipcMain.handle(
    'backuprestore:plan',
    async (_event, id: unknown, name: unknown, assign: unknown = [], pick: unknown = []): Promise<BackupRestorePreview | null> => {
      if (typeof name !== 'string' || /[\\/\0]/.test(name) || name.length === 0) throw new Error('Not a listed backup')
      if (!Array.isArray(assign) || assign.length > 50 || !assign.every(isAssignment)) throw new Error('Invalid choice')
      if (!Array.isArray(pick) || pick.length > 50 || !pick.every(isAssignment)) throw new Error('Invalid choice')
      const drive = await deps.findDrive(id)
      const vault = drive && deps.vaultFor(drive)
      if (!drive || !vault) return null
      if (!(await listBackups(vault)).some((b) => b.name === name)) throw new Error('Not a listed backup')
      return planBackupRestore(drive, vault, name, assign as PartitionAssignment[], pick as PartitionAssignment[])
    }
  )

  ipcMain.handle(
    'backuprestore:apply',
    async (event, id: unknown, planId: unknown, chosen: unknown): Promise<BackupRestoreOutcome | { status: 'busy' } | null> => {
      if (typeof planId !== 'string' || !PLAN_ID.test(planId)) throw new Error('Invalid preview')
      if (!Array.isArray(chosen) || chosen.length > MAX_TARGETS || !chosen.every(isKey)) throw new Error('Invalid saves')
      const progress = progressSender(event.sender, 'saves:progress')
      return locked(deps, async () => {
        try {
          const drive = await deps.findDrive(id)
          if (drive && (await deps.writeBlocked(drive))) return blockedRestore()
          const vault = drive && deps.vaultFor(drive)
          if (!drive || !vault) return null
          const restore = await applyBackupRestore(drive, vault, planId, chosen as string[], progress.send)
          await recordRestore(drive, vault, restore, 'Put back saves from a backup')
          return restore
        } finally {
          progress.flush()
        }
      })
    }
  )

  // Start-up files (screen file and boot.ini) from one listed backup. Ids, the listed name and a yes or no only.
  ipcMain.handle('bootrestore:plan', async (_event, id: unknown, name: unknown): Promise<BootRestorePreview | null> => {
    if (typeof name !== 'string' || /[\\/\0]/.test(name) || name.length === 0) throw new Error('Not a listed backup')
    const drive = await deps.readDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    if (!(await listBackups(vault)).some((b) => b.name === name)) throw new Error('Not a listed backup')
    return planBootRestore(drive, vault, name)
  })

  ipcMain.handle(
    'bootrestore:apply',
    async (event, id: unknown, planId: unknown, secondConfirm: unknown): Promise<BootRestoreOutcome | { status: 'busy' } | null> => {
      if (typeof planId !== 'string' || !PLAN_ID.test(planId) || typeof secondConfirm !== 'boolean') throw new Error('Invalid preview')
      const progress = progressSender(event.sender, 'saves:progress')
      return locked(deps, async () => {
        try {
          const drive = await deps.readDrive(id)
          if (drive && (await deps.writeBlocked(drive))) return { status: 'failed', reason: 'card-file-list' }
          if (!drive) return null
          const outcome = await applyBootRestore(drive, planId, { secondConfirm }, progress.send)
          await recordBootRestore(drive, deps.vaultFor(drive), outcome)
          return outcome
        } finally {
          progress.flush()
        }
      })
    }
  )

  // "Keep" marks one version: it is then never removed. Writes the vault's index only; the card is not touched.
  ipcMain.handle('saves:keep-version', async (_event, id: unknown, key: unknown, versionId: unknown, keep: unknown): Promise<boolean | { status: 'busy' } | null> => {
    if (!isKey(key) || typeof versionId !== 'string' || !VERSION_ID.test(versionId) || typeof keep !== 'boolean') throw new Error('Invalid version')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      const vault = drive && deps.vaultFor(drive)
      if (!drive || !vault) return null
      return setVersionKept(drive, vault, key, versionId, keep)
    })
  })

  // Lowering the count: a preview first. Reads the card and the vault; removes nothing and takes no busy flag.
  ipcMain.handle('saves:retention-plan', async (_event, id: unknown, key: unknown, choice: unknown): Promise<RetentionPreview | null> => {
    if (!isKey(key) || !isChoice(choice)) throw new Error('Invalid keep count')
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return planRetention(drive, vault, key, choice)
  })

  // Carries out a preview. Removes only the files the index no longer names. Takes no busy flag: it writes only the vault.
  ipcMain.handle('saves:retention-apply', async (_event, id: unknown, planId: unknown): Promise<RetentionOutcome | null> => {
    if (typeof planId !== 'string' || !PLAN_ID.test(planId)) throw new Error('Invalid preview')
    const drive = await deps.findDrive(id)
    const vault = drive && deps.vaultFor(drive)
    if (!drive || !vault) return null
    return applyRetention(drive, vault, planId)
  })

  // "I removed these on purpose": flags missing saves only. Their copies stay.
  ipcMain.handle('saves:dismiss', async (_event, id: unknown, keys: unknown): Promise<number | { status: 'busy' } | null> => {
    if (keys !== 'all' && (!Array.isArray(keys) || keys.length > MAX_TARGETS || !keys.every(isKey))) throw new Error('Invalid saves')
    return locked(deps, async () => {
      const drive = await deps.findDrive(id)
      const vault = drive && deps.vaultFor(drive)
      if (!drive || !vault) return null
      return setDismissed(drive, vault, keys === 'all' ? 'all' : (keys as string[]))
    })
  })
}

/** A start-up put-back that changed the card goes in the repair ledger too. "Already the same" changed nothing, so it isn't. */
async function recordBootRestore(drive: Drive, vault: string | null, outcome: BootRestoreOutcome): Promise<void> {
  if (outcome.status === 'done' && outcome.files > 0) {
    await recordEntry(drive, vault, 'repair', `Put back ${outcome.files} start-up ${outcome.files === 1 ? 'file' : 'files'} from a backup`, 'done')
  } else if (outcome.status === 'interrupted') {
    await recordEntry(drive, vault, 'repair', 'Put back start-up files from a backup', 'partly')
  }
}

/** Every put-back is written to the repair ledger, as the other changes are. Names are card-relative, never computer paths. */
async function recordRestore(drive: Drive, vault: string, restore: RestoreOutcome, what = "Put back saves from the computer's copies"): Promise<void> {
  if (restore.parts.length === 0) return
  const results = restore.parts.map((p) => (p.outcome.status === 'done' ? 'done' : p.outcome.status === 'interrupted' ? 'partly' : 'failed'))
  const result = results.every((r) => r === 'done') ? 'done' : results.every((r) => r === 'failed') ? 'failed' : 'partly'
  const items: LedgerItem[] = restore.titles.slice(0, 200).map((title) => ({ name: cardName(title) }))
  await recordEntry(drive, vault, 'saves', what, result, items)
}
