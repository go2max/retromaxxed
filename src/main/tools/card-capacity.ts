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
  type RunStore
} from '../../core/card-capacity'
import { checkDrive } from '../../core/safety'
import type { MainTool, ToolAction, ToolContext } from '../../core/tool-types'
import type { Drive } from '../../core/types'

/*
 * Is this card's size real? The window asks for four steps: preview, start (writes), verify (reads back after the
 * card is taken out and put back in), and clean-up. The test folder and the run's state are kept here, never sent to
 * the window. The window only gets a one-time token for the preview, which must come back within ten minutes.
 */

const TOKEN_MS = 10 * 60_000
let pending: { token: string; driveId: string; mount: string; expires: number } | null = null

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

function mountsOf(drive: Drive): string[] {
  return drive.partitions.flatMap((p) => (p.mountPath ? [p.mountPath] : []))
}

function refused(reason: string) {
  return { status: 'refused' as const, reason }
}

function tokenOf(args: unknown): string | null {
  if (typeof args !== 'object' || args === null) return null
  const token = (args as { token?: unknown }).token
  return typeof token === 'string' && /^[0-9a-f]{32}$/.test(token) ? token : null
}

async function recordRun(context: ToolContext, result: 'done' | 'partly' | 'failed', reason: string): Promise<void> {
  await context.record({ action: 'repair', title: 'Card capacity test (its own test files only)', items: [], result, reason })
}

const status: ToolAction = async (context) => {
  const run = await runStore().load()
  if (!run) return { run: null }
  return { run: { phase: run.phase, totalBytes: run.totalBytes, onThisCard: run.driveId === context.drive.id } }
}

const preview: ToolAction = async (context) => {
  if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
  if (await runStore().load()) return refused('An earlier test is still on a card. Clean it up first.')
  const safe = checkDrive(context.drive)
  if (!safe.ok) return refused(safe.reason)
  const result = await previewCard(context.drive, nodeCardFiles(), {
    forbiddenFolders: forbiddenFolders(),
    signal: context.signal
  })
  if (result.status === 'refused') return result
  const token = randomBytes(16).toString('hex')
  pending = { token, driveId: context.drive.id, mount: result.mount, expires: Date.now() + TOKEN_MS }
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
  const approved = pending
  pending = null // one use only, whatever happens next
  if (!approved || token !== approved.token || Date.now() > approved.expires || approved.driveId !== context.drive.id) {
    return refused('Check the card again before starting.')
  }
  if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
  const safe = checkDrive(context.drive)
  if (!safe.ok) return refused(safe.reason)
  if (!context.drive.partitions.some((p) => p.mountPath === approved.mount)) return refused('The card changed. Check it again.')
  const store = runStore()
  if (await store.load()) return refused('An earlier test is still on a card. Clean it up first.')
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
    return { status: 'not-finished', reason: outcome.reason, atBytes: outcome.atBytes, ...describeNotFinished(outcome.reason, outcome.atBytes) }
  })
}

const verify: ToolAction = async (context) =>
  context.change(async () => {
    const store = runStore()
    const run = await store.load()
    if (!run || run.phase !== 'waiting') return refused('There is no finished write to read back.')
    if (run.driveId !== context.drive.id) return refused('This is not the card the test was written to.')
    if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
    const safe = checkDrive(context.drive)
    if (!safe.ok) return refused(safe.reason)
    const files = nodeCardFiles()
    const mounts = mountsOf(context.drive)
    await store.save({ ...run, phase: 'reading' })
    const outcome = await verifyRun({ state: run, mounts, files, signal: context.signal, progress: context.progress })
    if (outcome.status === 'not-finished') {
      // Files may remain. They are not deleted here: the owner is offered the clean-up.
      await store.save({ ...run, phase: 'leftover' })
      const text = describeNotFinished(outcome.reason, outcome.atBytes)
      await recordRun(context, 'partly', text.heading)
      return { status: 'not-finished', reason: outcome.reason, atBytes: outcome.atBytes, ...text }
    }
    const cleanup = await cleanupRun({ state: run, mounts, files })
    if (cleanup.complete) await store.save(null)
    else await store.save({ ...run, phase: 'leftover' })
    const text = describeJudgement(outcome.judgement)
    await recordRun(context, outcome.judgement.kind === 'pass' ? 'done' : 'partly', text.heading)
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
    if (run.driveId !== context.drive.id) return refused('The test files are on another card. Put that card in to clean them up.')
    if (isOnThisComputer(context.drive, computerFolders())) return refused(NOT_A_CARD)
    const result = await cleanupRun({ state: run, mounts: mountsOf(context.drive), files: nodeCardFiles() })
    if (result.complete) await store.save(null)
    return { status: result.complete ? 'cleaned' : 'partly', removed: result.removed, kept: result.kept }
  })

export const tool: MainTool = {
  id: 'card-capacity',
  actions: { status, preview, start, verify, cleanup: clean }
}
