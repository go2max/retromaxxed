import { app } from 'electron'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { randomBytes } from 'node:crypto'
import {
  cleanupRun,
  describeJudgement,
  describeNotFinished,
  fileRunStore,
  isOnThisComputer,
  nodeCardFiles,
  planRun,
  previewCard,
  verifyRun,
  writeRun,
  type RunState,
  type RunStore,
  type StopReason
} from '../../core/card-capacity'
import { checkDrive } from '../../core/safety'
import { recordCapacityJudgement } from './card-health'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

/*
 * Is this card's size real? The window asks for these steps: status, preview, start (writes), verify (reads back after
 * the card is taken out and put back in), cleanup, and forget. The test folder and the saved state are kept here and are
 * never sent to the window. The window only gets a one-time token for the preview, valid for ten minutes.
 *
 * The card is found again by its test folder's random name, not by its drive ID, because the ID can change when the card
 * goes back in or moves to another port. The ID is shown, never relied on.
 */

const TOKEN_MS = 10 * 60_000
/** Stops that leave the files in place and can be read again: the person puts the card back in and goes on. */
const REPEATABLE: StopReason[] = ['cancelled', 'card-removed', 'read-errors']
/** The last check per card. A card's approval is used once and never by another card. */
const pending = new Map<string, { token: string; driveId: string; mount: string; expires: number }>()

function runStore(): RunStore {
  return fileRunStore(join(app.getPath('userData'), 'card-capacity'))
}

/** Folders the test must never fill: the computer's own home folder and the top of its drive. */
function forbiddenFolders(): string[] {
  return [homedir(), parse(homedir()).root]
}

/** The computer's own temporary and home folders. A drive inside either one is a folder on this computer, not a card. */
function computerFolders(): string[] {
  return [tmpdir(), homedir()]
}

const NOT_A_CARD = 'This is a folder on this computer, not a card, so there is nothing to test.'
const SAVED = 'An earlier test is saved on this computer. Remove its files, or forget it, first.'

function refused(reason: string) {
  return { status: 'refused' as const, reason }
}

function tokenOf(args: unknown): string | null {
  if (typeof args !== 'object' || args === null) return null
  const token = (args as { token?: unknown }).token
  return typeof token === 'string' && /^[0-9a-f]{32}$/.test(token) ? token : null
}

function mountsOf(drive: Drive): string[] {
  return drive.partitions.flatMap((p) => (p.mountPath ? [p.mountPath] : []))
}

async function recordRun(context: ToolContext, result: 'done' | 'partly' | 'failed', reason: string): Promise<void> {
  await context.record({ action: 'repair', title: 'Card capacity test (its own test files only)', items: [], result, reason })
}

const status: ToolAction = async () => {
  const run = await runStore().load()
  if (!run) return { run: null }
  return { run: { phase: run.phase, totalBytes: run.totalBytes, folderName: run.folderName } }
}

const preview: ToolAction = async (context) => {
  if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
  if (await runStore().load()) return refused(SAVED)
  const safe = checkDrive(context.drive)
  if (!safe.ok) return refused(safe.reason)
  const result = await previewCard(context.drive, nodeCardFiles(), {
    forbiddenFolders: forbiddenFolders(),
    signal: context.signal
  })
  if (result.status === 'refused') return result
  const token = randomBytes(16).toString('hex')
  pending.set(context.drive.id, { token, driveId: context.drive.id, mount: result.mount, expires: Date.now() + TOKEN_MS })
  return {
    status: 'ready',
    token,
    freeBytes: result.freeBytes,
    testBytes: result.testBytes,
    fileCount: result.fileCount,
    existingEntries: result.existingEntries,
    seconds: result.seconds,
    bytesPerSecond: result.bytesPerSecond
  }
}

const start: ToolAction = async (context, args) => {
  const token = tokenOf(args)
  const approved = pending.get(context.drive.id)
  pending.delete(context.drive.id) // one use only, whatever happens next
  if (!approved || token !== approved.token || Date.now() > approved.expires || approved.driveId !== context.drive.id) {
    return refused('Check the card again before starting.')
  }
  if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
  const safe = checkDrive(context.drive)
  if (!safe.ok) return refused(safe.reason)
  if (!context.drive.partitions.some((p) => p.mountPath === approved.mount)) return refused('The card changed. Check it again.')
  const store = runStore()
  if (await store.load()) return refused(SAVED)
  const files = nodeCardFiles()
  return context.change(async () => {
    const planned = planRun(await files.freeBytes(approved.mount))
    if (!planned.ok) return refused(planned.reason)
    const state: RunState = {
      ...planned.plan,
      driveId: context.drive.id,
      driveSize: context.drive.size,
      phase: 'writing',
      mountHint: approved.mount,
      startedAt: new Date().toISOString()
    }
    await store.save(state)
    const outcome = await writeRun({
      state,
      mount: approved.mount,
      files,
      store,
      signal: context.signal,
      progress: context.progress
    })
    if (outcome.status === 'written') return { status: 'written', bytes: outcome.bytes }
    await store.save({ ...state, phase: 'leftover' })
    return { status: 'not-finished', reason: outcome.reason, atBytes: outcome.atBytes, ...describeNotFinished(outcome.reason, outcome.atBytes, 'write') }
  })
}

const verify: ToolAction = async (context) =>
  context.change(async () => {
    const store = runStore()
    const run = await store.load()
    // "reading" is accepted too: a read that the app stopped in the middle (a crash) is read again.
    if (!run || (run.phase !== 'waiting' && run.phase !== 'reading')) return refused('There is no finished write to read back.')
    if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
    const safe = checkDrive(context.drive)
    if (!safe.ok) return refused(safe.reason)
    const files = nodeCardFiles()
    const mounts = mountsOf(context.drive)
    await store.save({ ...run, phase: 'reading' })
    const outcome = await verifyRun({ state: run, mounts, files, signal: context.signal, progress: context.progress })
    if (outcome.status === 'not-finished') {
      if (REPEATABLE.includes(outcome.reason)) {
        // The files are still there and the read can be done again. Nothing is lost.
        await store.save({ ...run, phase: 'waiting' })
        const text = describeNotFinished(outcome.reason, outcome.atBytes, 'read')
        return { status: 'stopped', heading: text.heading, lines: text.lines }
      }
      // Files are missing or changed after a complete write. Left for the person to look at; nothing is deleted here.
      await store.save({ ...run, phase: 'leftover' })
      const text = describeNotFinished(outcome.reason, outcome.atBytes, 'read')
      await recordRun(context, 'partly', text.heading)
      return { status: 'not-finished', reason: outcome.reason, atBytes: outcome.atBytes, heading: text.heading, lines: text.lines }
    }
    const cleanup = await cleanupRun({ state: run, mounts, files })
    if (cleanup.complete) await store.save(null)
    else await store.save({ ...run, phase: 'leftover' })
    const text = describeJudgement(outcome.judgement)
    await recordRun(context, outcome.judgement.kind === 'pass' ? 'done' : 'partly', text.heading)
    await recordCapacityJudgement(context.drive, outcome.judgement, Date.parse(run.startedAt) || null)
    return {
      status: 'finished',
      kind: outcome.judgement.kind,
      heading: text.heading,
      lines: text.lines,
      cleanup: { removed: cleanup.removed, kept: cleanup.kept, complete: cleanup.complete }
    }
  })

const clean: ToolAction = async (context) =>
  context.change(async () => {
    const store = runStore()
    const run = await store.load()
    if (!run) return { status: 'nothing' }
    if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
    const result = await cleanupRun({ state: run, mounts: mountsOf(context.drive), files: nodeCardFiles() })
    if (!result.found) return { status: 'not-here', folderName: run.folderName }
    if (result.complete) await store.save(null)
    return { status: result.complete ? 'cleaned' : 'partly', removed: result.removed, kept: result.kept, folderName: run.folderName }
  })

/** Clears the saved state on this computer only. Touches no card, so it works even when the card is gone for good. */
const forget: ToolAction = async (context) => {
  const store = runStore()
  const run = await store.load()
  if (!run) return { status: 'nothing' }
  await store.save(null)
  pending.delete(context.drive.id)
  return { status: 'forgotten', folderName: run.folderName }
}

export const tool: MainTool = {
  id: 'card-capacity',
  actions: { status, preview, start, verify, cleanup: clean, forget }
}
