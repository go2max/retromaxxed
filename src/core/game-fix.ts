import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { applyEdits, applyPlan, planArchive, planMoveToFolder, type TextEdit } from './changes'
import { emulatorChoices, inspectGame, locate, sha256, type FixPayload, type Proposal } from './game-check'
import { setGameTags } from './gamelist-edit'
import type { GameFix, GameFixOutcome } from './handheld-types'
import { checkDrive } from './safety'
import { gamesPartitions } from './scan'
import type { ApplyOutcome, Drive, Partition } from './types'

/*
 * Carries out one fix that the checker offered. Every fix:
 *   1. checks the drive is a handheld card,
 *   2. checks the game again, and refuses unless the same fix is still offered (so nothing changed since the check),
 *   3. writes through the changes engine, which keeps the original bytes so Undo can put them back.
 * Nothing is deleted or overwritten, and games and saves are never edited.
 */

export interface FixOptions {
  /** Passed to the checker when the game is checked again. */
  deep?: boolean
}

/** Applies one fix to one game. `fix` must be one the checker offered for that game, as it is now. */
export async function applyGameFix(drive: Drive, gameId: string, fix: GameFix, options: FixOptions = {}): Promise<GameFixOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  const partitions = gamesPartitions(drive)
  const located = locate(partitions, gameId)
  if (!located) return { status: 'failed', reason: 'other' }
  const partition = partitions.find((p) => p.mountPath === located.root)
  if (!partition) return { status: 'failed', reason: 'other' }

  const now = await inspectGame(drive, gameId, { deep: options.deep }).catch(() => null)
  if (!now) return { status: 'changed' }
  const proposal = now.proposals.find((p: Proposal) => p.fix.id === fix.id && p.fix.kind === fix.kind)
  if (!proposal) return { status: 'changed' }

  const payload = proposal.payload
  let outcome: GameFixOutcome
  switch (payload.type) {
    case 'switch':
      outcome = await switchEmulator(drive, partition, gameId, located.root, payload, fix)
      break
    case 'track':
      outcome = await fixTrackNames(drive, partition, payload, fix)
      break
    case 'move':
      outcome = outcomeOf(await moveGame(drive, gameId, payload.folder))
      break
    case 'set-aside':
      outcome = outcomeOf(await setAside(drive, gameId))
      break
  }
  return outcome
}

/**
 * Sets one emulator for one game the person picked, even when the checker offers nothing for it (a game that
 * starts and breaks later). Only an emulator the app lists for that console is used. It goes through the same
 * game-list edit as #175, so Undo works the same way.
 */
export async function applyEmulatorChoice(drive: Drive, gameId: string, emulator: string, core: string | null): Promise<GameFixOutcome> {
  if (!checkDrive(drive).ok) return { status: 'failed', reason: 'other' }
  const partitions = gamesPartitions(drive)
  const located = locate(partitions, gameId)
  if (!located) return { status: 'failed', reason: 'other' }
  const partition = partitions.find((p) => p.mountPath === located.root)
  if (!partition) return { status: 'failed', reason: 'other' }
  const folder = located.localId.split('/')[0] ?? ''
  const rel = located.localId.slice(folder.length + 1)
  if (!folder || !rel) return { status: 'failed', reason: 'other' }
  const known = emulatorChoices(folder).some((c) => c.emulator === emulator && c.core === core)
  if (!known) return { status: 'changed' }
  const fix: GameFix = { id: `choice:${emulator}/${core ?? ''}`, kind: 'switch-emulator', emulator, core, label: `Use ${emulator}${core ? ` (${core})` : ''}` }
  const payload = { type: 'switch' as const, folder, rel, emulator, core }
  return switchEmulator(drive, partition, gameId, located.root, payload, fix)
}

function isUtf8(buf: Buffer, text: string): boolean {
  return Buffer.from(text, 'utf8').equals(buf)
}

async function switchEmulator(
  drive: Drive,
  partition: Partition,
  gameId: string,
  root: string,
  payload: Extract<FixPayload, { type: 'switch' }>,
  fix: GameFix
): Promise<GameFixOutcome> {
  const folderAbs = join(root, payload.folder)
  const names = await readdir(folderAbs).catch(() => null)
  if (names === null) return { status: 'failed', reason: 'other' }
  const listName = names.find((n) => n.toLowerCase() === 'gamelist.xml') ?? null
  let original: Buffer | null = null
  let text = ''
  if (listName) {
    original = await readFile(join(folderAbs, listName)).catch(() => null)
    if (original === null) return { status: 'failed', reason: 'other' }
    text = original.toString('utf8')
    if (!isUtf8(original, text)) return { status: 'failed', reason: 'other' }
  } else {
    text = '<?xml version="1.0" encoding="UTF-8"?>\n<gameList>\n</gameList>\n'
  }
  const next = setGameTags(text, payload.rel, [
    { tag: 'emulator', value: payload.emulator },
    { tag: 'core', value: payload.core }
  ])
  if (next === null) return { status: 'failed', reason: 'other' }
  if (next === text) return { status: 'changed' }
  const edit: TextEdit = {
    path: `${payload.folder}/${listName ?? 'gamelist.xml'}`,
    next: Buffer.from(next, 'utf8'),
    expectSha: original ? sha256(original) : null
  }
  const title = `Use ${payload.emulator}${payload.core ? ` (${payload.core})` : ''} for ${gameId.split('/').pop()}`
  return outcomeOf(await applyEdits(drive, { label: partition.label, title, edits: [edit] }))
}

async function fixTrackNames(
  drive: Drive,
  partition: Partition,
  payload: Extract<FixPayload, { type: 'track' }>,
  fix: GameFix
): Promise<GameFixOutcome> {
  void fix
  const edit: TextEdit = { path: payload.path, next: Buffer.from(payload.next, 'utf8'), expectSha: payload.sourceSha }
  return outcomeOf(await applyEdits(drive, { label: partition.label, title: `Fix the file names listed in ${payload.path}`, edits: [edit] }))
}

async function moveGame(drive: Drive, gameId: string, folder: string): Promise<ApplyOutcome> {
  const plan = await planMoveToFolder(drive, gameId, folder)
  if (plan.steps.length === 0) return { status: 'failed', reason: 'other' }
  return applyPlan(drive, plan)
}

async function setAside(drive: Drive, gameId: string): Promise<ApplyOutcome> {
  const plan = await planArchive(drive, [gameId])
  if (plan.steps.length === 0) return { status: 'failed', reason: 'other' }
  return applyPlan(drive, plan)
}

function outcomeOf(result: ApplyOutcome): GameFixOutcome {
  if (result.status === 'done') return { status: 'done', undoId: result.changeId }
  if (result.status === 'interrupted') return { status: 'failed', reason: 'other' }
  if (result.reason === 'changed-since-preview') return { status: 'changed' }
  if (result.reason === 'card-removed') return { status: 'failed', reason: 'card-removed' }
  if (result.reason === 'read-only') return { status: 'failed', reason: 'not-supported' }
  return { status: 'failed', reason: 'other' }
}
