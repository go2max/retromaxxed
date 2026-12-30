import { app } from 'electron'
import { applyPlan, freeSpace, listChanges, undoChange, undoGroup } from '../core/changes'
import { saveGameCheats } from '../core/cheats'
import { addToLedger, type LedgerAction, type LedgerEntry, type LedgerItem } from '../core/ledger'
import type { ApplyOutcome, BackupProgress, CheatCode, CheatSaveOutcome, ChangePlan, Drive, FreeOutcome, UndoOutcome } from '../core/types'

/*
 * Writes one line of the repair ledger for a change. addToLedger never throws, so a ledger problem can't change
 * the result the person sees. Items are always card-relative names: the card's own paths, never computer paths.
 */

const MAX_ITEMS_RECORDED = 200

type Result = LedgerEntry['result']

async function write(drive: Drive, vault: string | null, entry: Omit<LedgerEntry, 'when' | 'appVersion'>): Promise<void> {
  await addToLedger(drive, vault, { ...entry, when: new Date(), appVersion: app.getVersion() })
}

export { cardName } from './card-name'
import { cardName } from './card-name'

function limited(items: LedgerItem[]): LedgerItem[] {
  return items.slice(0, MAX_ITEMS_RECORDED)
}

/** A game fix, a cheat save, a helper or settings change: one entry with its own action. */
export async function recordEntry(
  drive: Drive,
  vault: string | null,
  action: LedgerAction,
  title: string,
  result: Result,
  items: LedgerItem[] = [],
  extra: { reason?: string; undo?: string } = {}
): Promise<void> {
  await write(drive, vault, { action, title, items: limited(items), result, ...extra })
}

/** Setting games aside, from the preview's own steps. Paths are card-relative. */
export async function recordApply(drive: Drive, vault: string | null, plan: ChangePlan, outcome: ApplyOutcome): Promise<void> {
  const result: Result = outcome.status === 'done' ? 'done' : outcome.status === 'interrupted' ? 'partly' : 'failed'
  const items = plan.steps.map((step) => ({ name: cardName(step.from), to: cardName(step.to) }))
  const undo = 'changeId' in outcome ? outcome.changeId : undefined
  await write(drive, vault, { action: 'set-aside', title: plan.title, items: limited(items), result, undo })
}

/** Putting a change back. `title` is the change's own title, as listed in History. */
export async function recordUndo(drive: Drive, vault: string | null, title: string, outcome: UndoOutcome): Promise<void> {
  const result: Result = outcome.status === 'done' ? 'done' : outcome.status === 'partial' ? 'partly' : 'failed'
  const items: LedgerItem[] = outcome.status === 'partial' ? outcome.left.map((item) => ({ name: cardName(item.path) })) : []
  await write(drive, vault, {
    action: 'undo',
    title: `Put back: ${title}`,
    items: limited(items),
    result,
    reason: outcome.status === 'partial' ? outcome.left.map((item) => `${item.path}: ${item.reason}`).join('; ') : undefined
  })
}

/** Applies a set-aside plan and records the result. Returns the same outcome the window would have had. */
export async function applyAndRecord(
  drive: Drive,
  vault: string | null,
  plan: ChangePlan,
  onProgress: (progress: BackupProgress) => void
): Promise<ApplyOutcome> {
  const outcome = await applyPlan(drive, plan, onProgress)
  await recordApply(drive, vault, plan, outcome)
  return outcome
}

/** Puts a change back and records it, titled as the History tab titles the change. */
export async function undoAndRecord(
  drive: Drive,
  vault: string | null,
  changeId: string,
  onProgress: (progress: BackupProgress) => void,
  anyway = false
): Promise<UndoOutcome> {
  const title = (await listChanges(drive).catch(() => [])).find((change) => change.id === changeId)?.title ?? 'a change'
  const outcome = await undoChange(drive, changeId, onProgress, { anyway })
  await recordUndo(drive, vault, title, outcome)
  return outcome
}

/** Puts back a whole group (undoGroup) and records the outcome, the same way as one change. */
export async function undoGroupAndRecord(
  drive: Drive,
  vault: string | null,
  groupId: string,
  title: string,
  onProgress: (progress: BackupProgress) => void,
  anyway = false
): Promise<UndoOutcome> {
  const outcome = await undoGroup(drive, groupId, onProgress, { anyway })
  await recordUndo(drive, vault, title, outcome)
  return outcome
}

/**
 * Frees the space of one set-aside change and records what was removed and what was kept, with the reason.
 * Recorded for every outcome that touched a file. A refusal before anything was touched is not recorded.
 */
export async function freeAndRecord(
  drive: Drive,
  vault: string | null,
  changeId: string,
  typed: unknown,
  onProgress: (progress: BackupProgress) => void
): Promise<FreeOutcome> {
  const title = (await listChanges(drive).catch(() => [])).find((change) => change.id === changeId)?.title ?? 'a change'
  const outcome = await freeSpace(drive, changeId, typed, onProgress)
  if (outcome.status === 'failed') return outcome
  const result: Result = outcome.status === 'done' ? 'done' : 'partly'
  const removed = outcome.removed.map((path) => ({ name: cardName(path) }))
  const kept = outcome.kept.map((item) => ({ name: cardName(item.path) }))
  const reason = outcome.kept.length > 0 ? outcome.kept.map((item) => `${item.path}: ${item.reason}`).join('; ') : undefined
  await write(drive, vault, {
    action: 'free',
    title: `Free space: ${title}`,
    items: limited([...removed, ...kept]),
    result,
    reason: outcome.status === 'interrupted' ? `Stopped part way: ${outcome.reason}. ${reason ?? ''}`.trim() : reason
  })
  return outcome
}

/** Saves a game's cheats and records it when the file was written or the write failed. Nothing is recorded when nothing was tried. */
export async function saveCheatsAndRecord(
  drive: Drive,
  vault: string | null,
  gameId: string,
  codes: CheatCode[],
  version: string | null
): Promise<CheatSaveOutcome> {
  const outcome = await saveGameCheats(drive, gameId, codes, version)
  if (outcome.status === 'saved') {
    await recordEntry(drive, vault, 'cheats', `Saved cheats for ${gameTitleOf(gameId)}`, 'done', [{ name: cardName(outcome.cheats.file) }])
  } else if (outcome.status === 'failed') {
    await recordEntry(drive, vault, 'cheats', `Saving cheats for ${gameTitleOf(gameId)} failed`, 'failed', [{ name: cardName(gameId) }])
  }
  return outcome
}

function gameTitleOf(gameId: string): string {
  return gameId.split('/').pop()?.replace(/\.[^.]*$/, '') ?? gameId
}
